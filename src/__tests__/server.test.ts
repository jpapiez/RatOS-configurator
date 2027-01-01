/* eslint-disable no-console */
import { awdCommissioningUrl } from '@/templates/printers/voron-trident-awd';
import {
	deserializePartialPrinterConfiguration,
	getPrinters,
	loadSerializedConfig,
	getFilesToWrite,
	compareSettings,
	deserializePrinterConfiguration,
	printerRouter,
} from '@/server/routers/printer';
import { describe, expect, test } from 'vitest';
import { extractToolheadFromPrinterConfiguration, serializePartialToolheadConfiguration } from '@/utils/serialization';
import path from 'path';
import { replaceLinesStartingWith, stripCommentLines, stripIncludes } from '@/server/helpers/metadata';
import { compileFirmware } from '@/server/routers/mcu';
import { ToolheadHelper } from '@/helpers/toolhead';
import { getBoardChipId } from '@/helpers/board';
import { constructKlipperConfigUtils } from '@/server/helpers/klipper-config';
import { sensorlessXTemplate, sensorlessYTemplate } from '@/templates/extras/sensorless-homing';
import { readFile } from 'fs/promises';
import { PrinterConfiguration, SerializedPrinterConfiguration } from '@/zods/printer-configuration';
import { PrinterDefinition } from '@/zods/printer';
import { Accelerometer } from '@/zods/hardware';
import { z } from 'zod';
import { serializePrinterConfiguration } from '@/hooks/usePrinterConfiguration';
import { glob } from 'glob';
import { serverSchema } from '@/env/schema.mjs';
import { existsSync } from 'fs';
import { PrinterAxis } from '@/zods/motion';

// Flattens a generated config the way Klipper loads it: includes expand in place and later options win.
const resolveKlipperSections = async (files: { fileName: string; content: string }[], root: string) => {
	const sections = new Map<string, Map<string, string>>();
	const configRoot = process.env.RATOS_CONFIGURATION_PATH!;
	const load = async (content: string, dir: string | null) => {
		let section: Map<string, string> | null = null;
		let lastKey: string | null = null;
		for (const raw of content.split('\n')) {
			// Klipper cuts every line at the first '#', even inside a value; ';' only starts a comment after whitespace.
			const line = raw
				.replace(/#.*$/, '')
				.replace(/\s;.*$/, '')
				.replace(/^;.*$/, '');
			const include = line.match(/^\[include\s+([^\]]+)\]\s*$/);
			if (include) {
				const target = include[1].trim();
				if (target.includes('*')) continue;
				const generated = dir == null ? files.find((file) => file.fileName === target) : undefined;
				if (generated) {
					await load(generated.content, null);
				} else {
					const file = target.startsWith('RatOS/')
						? path.join(configRoot, target.slice('RatOS/'.length))
						: path.join(dir ?? configRoot, target);
					if (existsSync(file)) {
						await load(await readFile(file, 'utf8'), path.dirname(file));
					}
				}
				section = null;
				lastKey = null;
				continue;
			}
			const header = line.match(/^\[([^\]]+)\]\s*$/);
			if (header) {
				const name = header[1].trim();
				section = sections.get(name) ?? new Map<string, string>();
				sections.set(name, section);
				lastKey = null;
				continue;
			}
			if (section == null || line.trim() === '') continue;
			if (/^\s/.test(line) && lastKey != null) {
				section.set(lastKey, `${section.get(lastKey) ?? ''}\n${line.trim()}`);
				continue;
			}
			const option = line.match(/^([A-Za-z0-9_]+)\s*[:=]\s*(.*)$/);
			if (option) {
				lastKey = option[1];
				section.set(lastKey, option[2].trim());
			}
		}
	};
	const rootFile = files.find((file) => file.fileName === root);
	if (rootFile == null) {
		throw new Error(`Missing generated ${root}`);
	}
	await load(rootFile.content, null);
	return sections;
};

// Final dir_pin inversion per stepper, for printers whose directions have been verified on hardware.
const expectedDirInverted: Record<string, Record<string, boolean>> = {
	// Printers for Ants Micron firmware 73c99523, Firmware/printer_data/config/printer.cfg.
	'pfa-micron': {
		stepper_x: true,
		stepper_y: true,
		stepper_z: true,
		stepper_z1: false,
		stepper_z2: true,
		stepper_z3: false,
	},
	// VoronDesign Voron-Trident 7fcb3257, Firmware/Octopus/Trident_Octopus_Config.cfg.
	'voron-trident': {
		stepper_x: true,
		stepper_y: true,
		stepper_z: false,
		stepper_z1: false,
		stepper_z2: false,
		extruder: false,
	},
	// The Trident's rear motors; the AWD front motors have no known direction (checked separately).
	'voron-trident-awd': {
		stepper_x: true,
		stepper_y: true,
		stepper_z: false,
		stepper_z1: false,
		stepper_z2: false,
		extruder: false,
	},
};

// Heater PIDs from the maker's reference config, same sources as above.
const expectedPids: Record<string, [section: string, pid: [string, string, string]][]> = {
	'pfa-micron': [
		['extruder', ['21.527', '1.063', '108.982']],
		['heater_bed', ['58.437', '2.347', '363.769']],
	],
	'voron-trident': [
		['extruder', ['26.213', '1.304', '131.721']],
		['heater_bed', ['58.437', '2.347', '363.769']],
	],
	'voron-trident-awd': [
		['extruder', ['26.213', '1.304', '131.721']],
		['heater_bed', ['58.437', '2.347', '363.769']],
	],
};

const serializedConfigFromDefaults = (printer: PrinterDefinition): SerializedPrinterConfiguration => {
	return SerializedPrinterConfiguration.strip().parse({
		...printer,
		...printer.defaults,
		toolheads: printer.defaults.toolheads.map((t) => {
			if (t.xAccelerometer == null) {
				if (t.toolboard != null) {
					t.xAccelerometer = 'toolboard';
				}
			}
			if (t.yAccelerometer == null) {
				if (t.toolboard != null) {
					t.yAccelerometer = 'toolboard';
				}
			}
			return t;
		}),
		size: printer.sizes[Object.keys(printer.sizes)[0] as keyof typeof printer.sizes],
		controlboard: printer.defaults.board,
		printer: printer.id,
		performanceMode: false,
		standstillStealth: false,
		stealthchop: false,
		controllerFan: printer.defaults.controllerFan ?? '2pin',
		chamberLighting: printer.defaults.chamberLighting,
		toolheadAlignmentSystem: printer.defaults.toolheadAlignmentSystem,
		chamberAirFilter: printer.defaults.chamberAirFilter,
	} satisfies SerializedPrinterConfiguration);
};

const loadConfig = async (path: string) => {
	const config = await loadSerializedConfig(path);
	const files = await getFilesToWrite(config);
	const res: string = files.find((f) => f.fileName === 'RatOS.cfg')?.content ?? '';
	const splitRes = res.split('\n');
	const annotatedLines = splitRes.map((l: string, i: number) => `Line-${i + 1}`.padEnd(10, '-') + `|${l}`);
	return {
		splitRes,
		annotatedLines,
		config,
		files,
	};
};

const expectValidConfig = async (config: PrinterConfiguration, splitRes: string[], annotatedLines: string[]) => {
	const noUndefined = splitRes.filter((l: string) => l.includes('undefined')).join('\n');
	const noPromises = splitRes.filter((l: string) => l.includes('[object Promise]')).join('\n');
	const noObjects = splitRes.filter((l: string) => l.includes('[object Object]')).join('\n');
	if (noUndefined || noPromises || noObjects) {
		console.log(annotatedLines.join('\n'));
	}
	expect(noUndefined, 'Expected no undefined values in config').to.eq('');
	expect(noPromises, 'Expected no promises in config').to.eq('');
	expect(noObjects, 'Expected no objects in config').to.eq('');
};

describe('server', async () => {
	const parsedPrinters = await getPrinters();
	describe('metadata', async () => {
		test.concurrent('can strip comments', () => {
			const test = `
				# this is a comment
				[include]
			`;
			const result = stripCommentLines(test);
			expect(result).toEqual(`
				[include]
			`);
		});
		test.concurrent('can strip includes', () => {
			const test = `
				# this is a comment
				[include RatOS/extruder/test.cfg]
			`;
			const result = stripIncludes(test);
			expect(result).toEqual(`
				# this is a comment
			`);
		});
		test.concurrent('can replace a pin', () => {
			const test = `
				# this is a comment
				[include RatOS/extruder/test.cfg]
				[extruder]
				heater_pin: bad_pin
			`;
			const result = replaceLinesStartingWith(test, 'heater_pin', '				heater_pin: good_pin');
			expect(result).toEqual(`
				# this is a comment
				[include RatOS/extruder/test.cfg]
				[extruder]
				heater_pin: good_pin
			`);
		});
	});
	describe('serialization', async () => {
		test.concurrent('can deserialize toolheads from printer configuration files', async () => {
			const parsedPrintersWithDeserializedToolheads = await getPrinters(true);
			expect(parsedPrintersWithDeserializedToolheads.length).toEqual(parsedPrinters.length);
			parsedPrinters.forEach((p) => {
				expect(p.defaults.toolheads.length).toBeGreaterThan(0);
				p.defaults.toolheads.forEach((t) => {
					expect(t).not.toBeNull();
				});
			});
		});
		test.concurrent('can deserialize toolheads from a partial printer config', async () => {
			await Promise.all(
				parsedPrinters.map(async (p) => {
					const config = await deserializePartialPrinterConfiguration({
						printer: p.id,
						rails: p.defaults.rails,
						toolheads: p.defaults.toolheads,
						controlboard: p.defaults.board,
					});
					expect(config).not.toBeNull();
					expect(config?.printer?.id).toEqual(p.id);
					expect(config?.toolheads).toBeDefined();
					expect(config?.toolheads?.length).toEqual(p.defaults.toolheads.length);
					expect(config?.rails?.length).toEqual(p.defaults.rails.length);
					for (const toolhead of config!.toolheads!) {
						expect(toolhead).toBeDefined();
						if (toolhead == null) {
							return;
						}
						const th = extractToolheadFromPrinterConfiguration(toolhead.axis!, config)?.serialize();
						expect(th).toBeDefined();
						const reserialized = serializePartialToolheadConfiguration(toolhead)!;
						expect(th).toEqual(reserialized);
						Object.keys(toolhead).forEach((key) => {
							if (key === 'axis') {
								return;
							}
							expect(th?.[key as keyof typeof toolhead]).toEqual(reserialized[key as keyof typeof reserialized]);
						});
					}
				}),
			);
		});
		test.concurrent('results in the same serialized config after reserializing a deserialized config', async () => {
			await Promise.all(
				parsedPrinters
					.map((p) => {
						return serializedConfigFromDefaults(p);
					})
					.concat(
						await Promise.all(
							(await glob('**/*.json', { cwd: path.join(__dirname, 'fixtures') })).map(async (fixtureFile) => {
								const file = await readFile(path.join(__dirname, 'fixtures', fixtureFile));
								return SerializedPrinterConfiguration.parse(JSON.parse(file.toString()));
							}),
						),
					)
					.map(async (serialized) => {
						const deserialized = await deserializePrinterConfiguration(serialized);
						const reserialized = serializePrinterConfiguration(deserialized);
						if (
							(serialized.size == null || typeof serialized.size !== 'object') &&
							typeof reserialized.size === 'object'
						) {
							// Handle PrinterConfiguration zod transform
							if (serialized.size == null) {
								expect(reserialized.size).toEqual(
									deserialized.printer.sizes[Object.keys(deserialized.printer.sizes)[0]],
								);
							} else {
								expect(reserialized.size?.x).toEqual(serialized.size);
							}
							serialized.size = reserialized.size;
						}
						expect(reserialized).toEqual(serialized);
					}),
			);
		});
	});

	describe('printer schema validation', async () => {
		test.concurrent('rejects template with directory traversal (..)', async () => {
			const p = { ...parsedPrinters[0], template: '../evil-printer-printer.template.cfg' };
			expect(() => PrinterDefinition.parse(p)).toThrow(/Invalid template filename/);
		});

		test.concurrent('rejects absolute template paths', async () => {
			const p = { ...parsedPrinters[0], template: '/etc/passwd-printer.template.cfg' };
			expect(() => PrinterDefinition.parse(p)).toThrow(/Invalid template filename/);
		});

		test.concurrent('accepts normal relative template paths', async () => {
			const p = { ...parsedPrinters[0], template: 'v-core-200-printer.template.cfg' };
			expect(PrinterDefinition.parse(p).template).toEqual(p.template);
		});
	});
	describe('regression tests', async () => {
		describe('can generate a default v-core config', async () => {
			const vCoreConfigPath = path.join(__dirname, 'fixtures', 'v-core-200.json');
			const { splitRes, annotatedLines, config } = await loadConfig(vCoreConfigPath);
			const gcodeBlocks: number[] = [];
			splitRes.forEach((l, i) => l.includes('gcode:') && gcodeBlocks.push(i));
			test('produces valid config', async () => {
				expectValidConfig(config, splitRes, annotatedLines);
			});
			test('can diff files', async () => {
				const configJson = await readFile(vCoreConfigPath);
				const serializedConfig = SerializedPrinterConfiguration.parse(JSON.parse(configJson.toString()));
				compareSettings(serializedConfig);
			});
			test.runIf(gcodeBlocks.length > 0)('correctly indents gcode blocks', async () => {
				for (const block of gcodeBlocks) {
					try {
						expect(splitRes[block + 1].startsWith('\t') || splitRes[block + 1].startsWith('  ')).toBeTruthy();
					} catch (e) {
						throw new Error(
							`Failed to indent gcode block at line ${block + 1}:\n${annotatedLines.slice(block - 4, block + 5).join('\n')}`,
						);
					}
				}
			});
		});
		/*
		describe('can generate config with filament sensor', async () => {			
			const vCoreWithSensorConfigPath = path.join(__dirname, 'fixtures', 'v-core-200-with-filament-sensor.json');
			const { splitRes, annotatedLines, config } = await loadConfig(vCoreWithSensorConfigPath);
			test('produces valid config', async () => {
				expectValidConfig(config, splitRes, annotatedLines);
			});
			test('does not include filament sensor when pins are not defined', async () => {
				// Since boards don't have filament_sensor_runout_pin and filament_sensor_motion_pin defined yet,
				// the filament sensor section should NOT be rendered
				const sensorSection = splitRes.find((l) => l.includes('[filament_switch_sensor'));
				expect(sensorSection).toBeUndefined();
			});		
		});
		*/
		describe('can generate idex config', async () => {
			const idexConfigPath = path.join(__dirname, 'fixtures', 'idex-config.json');
			const { splitRes, annotatedLines, config } = await loadConfig(idexConfigPath);
			const gcodeBlocks: number[] = [];
			splitRes.forEach((l, i) => l.includes('gcode:') && gcodeBlocks.push(i));
			test('produces valid config', async () => {
				expectValidConfig(config, splitRes, annotatedLines);
			});
			test.runIf(gcodeBlocks.length > 0)('correctly indents gcode blocks', async () => {
				for (const block of gcodeBlocks) {
					try {
						expect(splitRes[block + 1].startsWith('\t') || splitRes[block + 1].startsWith('  ')).toBeTruthy();
					} catch (e) {
						throw new Error(
							`Failed to indent gcode block at line ${block + 1}:\n${annotatedLines.slice(block - 4, block + 5).join('\n')}`,
						);
					}
				}
			});
		});
		describe('can generate a valid mk3s config', async () => {
			const prusaMk3sConfigPath = path.join(__dirname, 'fixtures', 'prusa-mk3s.json');
			const { splitRes, annotatedLines, config, files } = await loadConfig(prusaMk3sConfigPath);
			test('produces valid config', async () => {
				expectValidConfig(config, splitRes, annotatedLines);
			});
			const resonanceTesterBlocks: number[] = [];
			splitRes.forEach((l, i) => l.includes('[resonance_tester]') && resonanceTesterBlocks.push(i));
			test('does not include resonance tester in the config', async () => {
				for (const block of resonanceTesterBlocks) {
					try {
						expect(splitRes[block].includes('[resonance_tester]')).toBeFalsy();
					} catch (e) {
						throw new Error(
							`Found resonance tester in the config:\n${annotatedLines.slice(block - 4, block + 5).join('\n')}`,
						);
					}
				}
			});
			const sensorlessBlocks: number[] = [];
			const endstopBlocks: number[] = [];
			splitRes.forEach((l, i) => l.includes('[include sensorless-homing') && sensorlessBlocks.push(i));
			splitRes.forEach((l, i) => l.includes('variable_homing_x: "endstop"') && endstopBlocks.push(i));
			splitRes.forEach((l, i) => l.includes('variable_homing_y: "endstop"') && endstopBlocks.push(i));
			test('correctly configures sensorless homing', async () => {
				try {
					expect(endstopBlocks.length).toBeLessThan(1);
				} catch (e) {
					throw new Error(
						`Found endstop configuration:\n${annotatedLines.slice(endstopBlocks[0] - 4, endstopBlocks[0] + 5).join('\n')}`,
					);
				}
				expect(sensorlessBlocks.length).toBe(2);
			});
			test('correctly comments out generated sensorless defaults', async () => {
				expect(files.find((f) => f.fileName === 'sensorless-homing-x.cfg')?.content).toContain(
					'#variable_sensorless_x_current: ',
				);
				expect(files.find((f) => f.fileName === 'sensorless-homing-y.cfg')?.content).toContain(
					'#variable_sensorless_y_current: ',
				);
				expect(files.find((f) => f.fileName === 'sensorless-homing-x.cfg')?.content).toContain('#driver_SGT: 0');
				expect(files.find((f) => f.fileName === 'sensorless-homing-y.cfg')?.content).toContain('#driver_SGT: 0');
			});
		});
		describe('can generate another idex config', async () => {
			const idexConfigPath = path.join(__dirname, 'fixtures', 'another-idex.json');
			const { splitRes, annotatedLines, config } = await loadConfig(idexConfigPath);
			const gcodeBlocks: number[] = [];
			splitRes.forEach((l, i) => l.includes('gcode:') && gcodeBlocks.push(i));
			test('produces valid config', async () => {
				expect(splitRes.length).toBeGreaterThan(0);
				const noUndefined = splitRes.filter((l: string) => l.includes('undefined')).join('\n');
				const noNull = splitRes.filter((l: string) => l.includes(':null')).join('\n');
				const noPromises = splitRes.filter((l: string) => l.includes('[object Promise]')).join('\n');
				const noObjects = splitRes.filter((l: string) => l.includes('[object Object]')).join('\n');
				if (noUndefined || noPromises || noObjects) {
					console.log(annotatedLines.join('\n'));
				}
				expect(noUndefined, 'Expected no undefined values in config').to.eq('');
				expect(noNull, 'Expected no null values in config').to.eq('');
				expect(noPromises, 'Expected no promises in config').to.eq('');
				expect(noObjects, 'Expected no objects in config').to.eq('');
			});
			test.runIf(gcodeBlocks.length > 0)('correctly indents gcode blocks', async () => {
				for (const block of gcodeBlocks) {
					try {
						expect(splitRes[block + 1].startsWith('\t') || splitRes[block + 1].startsWith('  ')).toBeTruthy();
					} catch (e) {
						throw new Error(
							`Failed to indent gcode block at line ${block + 1}:\n${annotatedLines.slice(block - 4, block + 5).join('\n')}`,
						);
					}
				}
			});
		});
		describe('can resolve pins that are only defined in motorslots and not aliases', async () => {
			const idexConfigPath = path.join(__dirname, 'fixtures', 'idex-undefined-pins.json');
			const { splitRes, annotatedLines, config } = await loadConfig(idexConfigPath);
			const suspectedMissingPins: string[] = [
				`y1_step_pin=`,
				`y1_dir_pin=`,
				`y1_enable_pin=`,
				`y1_uart_pin=`,
				`y1_diag_pin=`,
				`y1_endstop_pin=`,
				`dual_carriage_step_pin=`,
				`dual_carriage_dir_pin=`,
				`dual_carriage_enable_pin=`,
				`dual_carriage_uart_pin=`,
				`dual_carriage_diag_pin=`,
				`dual_carriage_endstop_pin=`,
				`dual_carriage_step_pin=`,
				`dual_carriage_dir_pin=`,
				`dual_carriage_enable_pin=`,
				`dual_carriage_uart_pin=`,
				`dual_carriage_diag_pin=`,
				`dual_carriage_endstop_pin=`,
			];
			test('produces valid config', async () => {
				expect(splitRes.length).toBeGreaterThan(0);
				const noUndefined = splitRes.filter((l: string) => l.includes('undefined')).join('\n');
				const noNull = splitRes.filter((l: string) => l.includes(':null')).join('\n');
				const noPromises = splitRes.filter((l: string) => l.includes('[object Promise]')).join('\n');
				const noObjects = splitRes.filter((l: string) => l.includes('[object Object]')).join('\n');
				if (noUndefined || noPromises || noObjects) {
					console.log(annotatedLines.join('\n'));
				}
				expect(noUndefined, 'Expected no undefined values in config').to.eq('');
				expect(noNull, 'Expected no null values in config').to.eq('');
				expect(noPromises, 'Expected no promises in config').to.eq('');
				expect(noObjects, 'Expected no objects in config').to.eq('');
			});
			test('contains undefined motor slot pins', async () => {
				const errors: string[] = [];
				suspectedMissingPins.forEach((pin) => {
					try {
						expect(
							splitRes.some((l) => l.includes(`\t` + pin)),
							`Expected config to contain "${pin}" alias.`,
						).toBeTruthy();
					} catch (e) {
						if (!(e instanceof Error)) {
							throw e;
						}
						errors.push(e.message);
					}
				});
				if (errors.length > 0) {
					throw new Error('\n' + errors.join('\n'));
				}
			});
		});
		describe('can generate hybrid config with toolboard', async () => {
			let debugLines: string[] = [];
			let generatedLines: string[] = [];
			test('produces valid config', async () => {
				const hybridConfigPath = path.join(__dirname, 'fixtures', 'hybrid-config.json');
				const { splitRes, annotatedLines, config } = await loadConfig(hybridConfigPath);
				expect(config.printer.kinematics).toEqual('hybrid-corexy');
				debugLines = annotatedLines;
				generatedLines = splitRes;
				expectValidConfig(config, splitRes, annotatedLines);
				expect(generatedLines.includes(`variable_x_axes: ["x"]`)).toBeTruthy();
				expect(generatedLines.includes(`variable_x_driver_types: ["tmc2209"]`)).toBeTruthy();
				expect(generatedLines.includes(`variable_y_axes: ["x1", "y", "y1"]`)).toBeTruthy();
				expect(generatedLines.includes(`variable_y_driver_types: ["tmc2209", "tmc2209", "tmc2209"]`)).toBeTruthy();
			});
			test.concurrent('uses the correct heater fan', async () => {
				const sectionIndex = debugLines.findIndex((l) => l.includes('[heater_fan toolhead_cooling_fan]'));
				const commentIndex = debugLines
					.slice(sectionIndex > -1 ? sectionIndex : 0)
					.findIndex((l) => l.includes(`# 2-pin fan connected to 2-pin header on T0 (EBB42 v1.2) - input voltage pwm`));
				const pinIndex = debugLines
					.slice(sectionIndex > -1 ? sectionIndex : 0)
					.findIndex((l) => l.includes('pin: toolboard_t0:PA1'));
				expect(sectionIndex, 'Expected [heater_fan toolhead_cooling_fan] section present').toBeGreaterThan(-1);
				expect(commentIndex, 'Expected 2-pin toolboard fan comment').toEqual(3);
				expect(pinIndex, 'expected toolboard fan pin').toEqual(commentIndex! + 1);
			});
			test.concurrent('uses the correct part fan', async () => {
				const sectionIndex = debugLines.findIndex((l) => l.includes('[fan]'));
				const commentIndex = debugLines
					.slice(sectionIndex > -1 ? sectionIndex : 0)
					.findIndex((l) => l.includes(`# 4-pin fan connected to 2-pin header on T0 (EBB42 v1.2) - digital pwm`));
				const pinIndex = debugLines
					.slice(sectionIndex > -1 ? sectionIndex : 0)
					.findIndex((l) => l.includes('pin: !toolboard_t0:PA0'));
				expect(sectionIndex, 'Expected [fan] section present').toBeGreaterThan(-1);
				expect(commentIndex, 'Expected 4-pin toolboard fan comment').toEqual(1);
				expect(pinIndex, 'expected toolboard fan pin').toEqual(commentIndex! + 1);
			});
			test.concurrent('can render sensorless homing files', async () => {
				const config = await loadSerializedConfig(path.join(__dirname, 'fixtures', 'hybrid-config.json'));
				const utils = await constructKlipperConfigUtils(config);
				const x = sensorlessXTemplate(config, utils, false);
				const y = sensorlessYTemplate(config, utils, false);
				expect(x).toContain('variable_sensorless_x_current:');
				expect(y).toContain('variable_sensorless_y_current:');
				expect(x).toContain('driver_SGTHRS:');
				expect(y).toContain('driver_SGTHRS:');
			});
		});
		describe('can generate v-minion config', async () => {
			const minionConfigPath = path.join(__dirname, 'fixtures', 'minion-config.json');
			const { splitRes, annotatedLines, config, files } = await loadConfig(minionConfigPath);
			const printerCfg = files.find((f) => f.fileName === 'printer.cfg')?.content ?? '';
			const splitPrinterCfg = printerCfg.split('\n');
			const annotatedPrinterCfgLines = splitPrinterCfg.map(
				(l: string, i: number) => `Line-${i + 1}`.padEnd(10, '-') + `|${l}`,
			);
			const gcodeBlocks: number[] = [];
			splitRes.forEach((l, i) => l.includes('gcode:') && gcodeBlocks.push(i));
			test('produces valid config', async () => {
				expectValidConfig(config, splitRes, annotatedLines);
			});
			test.runIf(gcodeBlocks.length > 0)('correctly indents gcode blocks', async () => {
				for (const block of gcodeBlocks) {
					try {
						expect(splitRes[block + 1].startsWith('\t') || splitRes[block + 1].startsWith('  ')).toBeTruthy();
					} catch (e) {
						throw new Error(
							`Failed to indent gcode block at line ${block + 1}:\n${annotatedLines.slice(block - 4, block + 5).join('\n')}`,
						);
					}
				}
			});
			test.concurrent('properly sets x and y accelerometers', () => {
				const xSections: number[] = [];
				const ySections: number[] = [];
				const getAccelChipName = (id: z.infer<typeof Accelerometer>['id']) => {
					switch (id) {
						case 'none':
							return 'none';
						case 'sbc':
							return 'rpi';
						case 'controlboard':
							return 'controlboard';
						case 'toolboard':
							return 'toolboard_t0';
					}
				};
				splitRes.forEach((l, i) => {
					if (l.startsWith('accel_chip_x')) {
						xSections.push(i);
						if (l !== `accel_chip_x: adxl345 ${getAccelChipName(config.toolheads[0].xAccelerometer?.id ?? 'none')}`) {
							throw new Error(
								`Incorrect accel_chip_x at at line ${i + 1}:\n${annotatedLines.slice(Math.max(i - 4, 0), Math.min(i + 5, annotatedLines.length)).join('\n')}`,
							);
						}
					}
					if (l.startsWith('accel_chip_y')) {
						ySections.push(i);
						if (l !== `accel_chip_y: adxl345 ${getAccelChipName(config.toolheads[0].yAccelerometer?.id ?? 'none')}`) {
							throw new Error(
								`Incorrect accel_chip_y at at line ${i + 1}:\n${annotatedLines.slice(Math.max(i - 4, 0), Math.min(i + 5, annotatedLines.length)).join('\n')}`,
							);
						}
					}
				});
				if (config.toolheads[0].xAccelerometer?.id !== 'none') {
					expect(xSections.length).toBeGreaterThan(0);
				}
				if (config.toolheads[0].yAccelerometer?.id !== 'none') {
					expect(ySections.length).toBeGreaterThan(0);
				}
			});
			test.concurrent('contains position_min/max/endstop for x/y', () => {
				const combined = [...splitRes, ...splitPrinterCfg];
				const xSections: number[] = [];
				const ySections: number[] = [];
				combined.forEach((l, i) => {
					l.startsWith('[stepper_x]') && xSections.push(i);
					l.startsWith('[stepper_y]') && ySections.push(i);
				});
				[xSections, ySections].forEach((sections, i) => {
					const sectionName = ['x', 'y', 'z'][i];
					let hasMin = false;
					let hasMax = false;
					let hasEndstop = false;
					sections.forEach((i) => {
						const nextSection = combined.slice(i + 1).findIndex((l) => l.trim().startsWith('['));
						hasMin = combined.slice(i, i + nextSection).find((l) => l.includes('position_min:')) != null || hasMin;
						hasMax = combined.slice(i, i + nextSection).find((l) => l.includes('position_max:')) != null || hasMax;
						hasEndstop =
							combined.slice(i, i + nextSection).find((l) => l.includes('position_endstop:')) != null || hasEndstop;
					});
					try {
						expect(hasMin, `[stepper_${sectionName}] is missing position_min`).toBeTruthy();
						expect(hasMax, `[stepper_${sectionName}] is missing position_max`).toBeTruthy();
						expect(hasEndstop, `[stepper_${sectionName}] is missing position_endstop`).toBeTruthy();
					} catch (e) {
						console.log(annotatedLines.join('\n'));
						console.log(annotatedPrinterCfgLines.join('\n'));
						throw e;
					}
				});
			});
		});
		describe('can generate idex-with-double-orbitools config', async () => {
			const idexWithDoubleOrbitoolsConfigPath = path.join(__dirname, 'fixtures', 'idex-with-double-orbitools.json');
			const { splitRes, annotatedLines, config, files } = await loadConfig(idexWithDoubleOrbitoolsConfigPath);
			const gcodeBlocks: number[] = [];
			splitRes.forEach((l, i) => l.includes('gcode:') && gcodeBlocks.push(i));
			test('produces valid config', async () => {
				expectValidConfig(config, splitRes, annotatedLines);
			});
			test('contains correct lis2dw accelerometers', () => {
				const accelLineIndex = splitRes.findIndex((l) => l.includes('variable_adxl_chip: '));
				expect(accelLineIndex).toBeGreaterThan(-1);
				const accelLine = splitRes[accelLineIndex];
				const x = accelLine.includes('lis2dw toolboard_t0');
				const y = accelLine.includes('lis2dw toolboard_t1');
				try {
					expect(x, 'Expected lis2dw toolboard_t0 in accelLine').toBeTruthy();
				} catch (e) {
					throw new Error(
						`Incorrect variable_adxl_chip, expected lis2dw toolboard_t0 to be found in line ${accelLineIndex + 1}:\n${annotatedLines.slice(Math.max(accelLineIndex - 4, 0), Math.min(accelLineIndex + 5, annotatedLines.length)).join('\n')}`,
					);
				}
				try {
					expect(y, 'Expected lis2dw toolboard_t1 in accelLine').toBeTruthy();
				} catch (e) {
					throw new Error(
						`Incorrect variable_adxl_chip, expected lis2dw toolboard_t1 to be found in line ${accelLineIndex + 1}:\n${annotatedLines.slice(Math.max(accelLineIndex - 4, 0), Math.min(accelLineIndex + 5, annotatedLines.length)).join('\n')}`,
					);
				}
			});
		});
		describe('can generate voron-v24 config', async () => {
			const voronV24ConfigPath = path.join(__dirname, 'fixtures', 'voron-v24-300.json');
			const { splitRes, annotatedLines, config, files } = await loadConfig(voronV24ConfigPath);
			const gcodeBlocks: number[] = [];
			splitRes.forEach((l, i) => l.includes('gcode:') && gcodeBlocks.push(i));
			test('produces valid config', async () => {
				expectValidConfig(config, splitRes, annotatedLines);
				// Expect gear_ratio to be set for z1, z2, z3, z4
				expect(config.rails.find((r) => r.axis === PrinterAxis.z)?.gearRatio).toEqual('80:16');
				expect(config.rails.find((r) => r.axis === PrinterAxis.z1)?.gearRatio).toEqual('80:16');
				expect(config.rails.find((r) => r.axis === PrinterAxis.z2)?.gearRatio).toEqual('80:16');
				expect(config.rails.find((r) => r.axis === PrinterAxis.z3)?.gearRatio).toEqual('80:16');
				// Expect gear_ratio to be present in splitRes
				expect(splitRes.filter((l) => l.includes('gear_ratio:')).length).toBe(5);
			});
		});
		describe.each([
			{
				id: 'pfa-micron',
				size: 180,
				zAxisCount: 4,
				rotationDistance: '32',
				gearRatio: '64:16',
				meshMaximum: 'mesh_max: 160,140',
			},
			{
				id: 'voron-trident',
				size: 300,
				sizeConfig: '300',
				zAxisCount: 3,
				rotationDistance: '4',
				gearRatio: undefined,
				meshMaximum: 'mesh_max: 260,260',
			},
		])(
			'can generate $id $size config',
			async ({ id, size, sizeConfig = size, zAxisCount, rotationDistance, gearRatio, meshMaximum }) => {
				const printer = parsedPrinters.find((candidate) => candidate.id === id);
				if (printer == null) {
					throw new Error(`Missing printer definition for ${id}`);
				}
				const serialized = {
					...serializedConfigFromDefaults(printer),
					size,
				};
				const config = await deserializePrinterConfiguration(serialized);
				const files = await getFilesToWrite(config);
				const generated = files.map((file) => file.content).join('\n');
				const zRails = config.rails.filter((rail) => rail.axis.startsWith('z'));
				const printerDirectory = id;
				const sizeConfigContent = await readFile(
					path.join(process.env.RATOS_CONFIGURATION_PATH!, 'printers', printerDirectory, `${sizeConfig}.cfg`),
					'utf8',
				);

				test('uses the expected motion configuration', () => {
					expect(config.size).toEqual(printer.sizes[size.toString()]);
					expect(zRails).toHaveLength(zAxisCount);
					zRails.forEach((rail) => {
						expect(rail.rotationDistance.toString()).toEqual(rotationDistance);
						expect(rail.gearRatio).toEqual(gearRatio);
					});
					expect(generated).toContain(`[include RatOS/printers/${printerDirectory}/${sizeConfig}.cfg]`);
					expect(sizeConfigContent).toContain(meshMaximum);
					// printer.cfg is rendered after the includes, so its limits must agree with the size config.
					for (const axis of ['x', 'y']) {
						const endstop = sizeConfigContent.match(
							new RegExp(`\\[stepper_${axis}\\][^[]*?position_endstop:\\s*(\\d+)`),
						)?.[1];
						expect(endstop).toBeDefined();
						const rendered = [
							...generated.matchAll(new RegExp(`\\[stepper_${axis}\\][^[]*?position_endstop:\\s*(\\d+)`, 'g')),
						].map((m) => m[1]);
						expect(rendered.at(-1)).toEqual(endstop);
					}
				});
			},
		);
		describe.each([
			{
				toolboard: 'btt-ebb36-gen2-10',
				// BIGTREETECH EBB 2b839d62, EBB_GEN2/EBB36_GEN2: sample cfg, pinout and schematic.
				pins: {
					x_endstop_pin: 'PA15',
					e_step_pin: 'PB14',
					e_dir_pin: 'PA8',
					e_enable_pin: 'PB6',
					e_uart_pin: 'PB3',
					e_diag_pin: 'PD1',
					e_heater_pin: 'PB4',
					e_sensor_pin: 'PA3',
					bltouch_sensor_pin: 'PB8',
					bltouch_control_pin: 'PB5',
					probe_pin: 'PB8',
					fan_part_cooling_pin: 'PD3',
					fan_toolhead_cooling_pin: 'PA5',
					filament_sensor_runout_pin: 'PD0',
					filament_sensor_motion_pin: 'PA7',
				},
			},
			{
				toolboard: 'btt-ebb42-gen2-10',
				// BIGTREETECH EBB 2b839d62, EBB_GEN2/EBB42_GEN2. The hotend fan is on FAN2 (PB4) as in RatOS's wiring diagram.
				pins: {
					x_endstop_pin: 'PA2',
					e_step_pin: 'PD3',
					e_dir_pin: 'PD2',
					e_enable_pin: 'PB6',
					e_uart_pin: 'PB3',
					e_diag_pin: 'PD1',
					e_heater_pin: 'PB0',
					e_sensor_pin: 'PA1',
					bltouch_sensor_pin: 'PA5',
					bltouch_control_pin: 'PA4',
					probe_pin: 'PA5',
					fan_part_cooling_pin: 'PB8',
					fan_toolhead_cooling_pin: 'PB4',
					filament_sensor_runout_pin: 'PA3',
					filament_sensor_motion_pin: 'PA9',
				},
			},
		])('can generate a config with the $toolboard toolboard', async ({ toolboard, pins }) => {
			const fixture = JSON.parse(await readFile(path.join(__dirname, 'fixtures', 'minion-config.json'), 'utf8'));
			const serialized = SerializedPrinterConfiguration.parse({
				...fixture,
				toolheads: fixture.toolheads.map((toolhead: object) => ({
					...toolhead,
					toolboard,
					xEndstop: 'endstop-toolboard',
					hotendFan: '2pin-toolboard',
					partFan: '2pin-toolboard',
					xAccelerometer: 'toolboard',
					yAccelerometer: 'toolboard',
				})),
			});
			const config = await deserializePrinterConfiguration(serialized);
			const files = await getFilesToWrite(config);
			const sections = await resolveKlipperSections(files, 'printer.cfg');
			// Klipper's board_pins parser: split on ",", then each alias must split into exactly two parts on "=".
			const parseAliases = (value: string) =>
				Object.fromEntries(
					value
						.split(',')
						.map((alias) => alias.trim())
						.filter((alias) => alias !== '')
						.map((alias) => {
							const parts = alias.split('=').map((part) => part.trim());
							expect(parts, `alias "${alias}" must be name=pin`).toHaveLength(2);
							return parts;
						}),
				);

			test('is selectable', async () => {
				expect(config.toolheads[0].toolboard?.id).toEqual(toolboard);
				const generated = files
					.map((file) => file.content)
					.join('\n')
					.split('\n');
				await expectValidConfig(config, generated, generated);
			});
			test('drives the fans from the official headers', () => {
				expect(sections.get('fan')?.get('pin')).toMatch(new RegExp(`toolboard_t0:${pins.fan_part_cooling_pin}$`));
				expect(sections.get('heater_fan toolhead_cooling_fan')?.get('pin')).toMatch(
					new RegExp(`toolboard_t0:${pins.fan_toolhead_cooling_pin}$`),
				);
			});
			test('maps the official pins', () => {
				const aliases = sections.get('board_pins toolboard_t0')?.get('aliases');
				expect(aliases).toBeDefined();
				// The X endstop isn't aliased; the generator writes the toolboard pin into [stepper_x] directly.
				const { x_endstop_pin, ...aliased } = pins;
				expect(parseAliases(aliases!)).toMatchObject(aliased);
				expect(sections.get('stepper_x')?.get('endstop_pin')).toMatch(new RegExp(`toolboard_t0:${x_endstop_pin}$`));
			});
			test('uses the per-tool USB serial path', () => {
				expect(sections.get('mcu toolboard_t0')?.get('serial')).toEqual(`/dev/RatOS/${toolboard}-t0`);
			});
			test('configures the LIS2DW accelerometer', () => {
				const lis2dw = sections.get('lis2dw toolboard_t0');
				expect(lis2dw?.get('cs_pin')).toEqual('toolboard_t0:PB1');
				expect(lis2dw?.get('spi_software_miso_pin')).toEqual('toolboard_t0:PB2');
				expect(lis2dw?.get('spi_software_mosi_pin')).toEqual('toolboard_t0:PB11');
				expect(lis2dw?.get('spi_software_sclk_pin')).toEqual('toolboard_t0:PB10');
				expect([...sections.keys()].some((name) => name.startsWith('adxl345 toolboard'))).toBeFalsy();
			});
			test('ships a toolboard-config.cfg that Klipper can parse', async () => {
				const raw = (
					await readFile(
						path.join(process.env.RATOS_CONFIGURATION_PATH!, 'boards', toolboard, 'toolboard-config.cfg'),
						'utf8',
					)
				).replace(/\r/g, '');
				const aliases = raw
					.match(/^aliases:\n((?:[ \t]+.*\n|\n)+)/m)?.[1]
					.split('\n')
					.map((line) => line.replace(/#.*$/, '').trim())
					.join('\n');
				expect(aliases).toBeDefined();
				expect(parseAliases(aliases!)).toMatchObject(pins);
				expect(raw).toContain('[lis2dw toolboard]');
			});
		});
		describe('pinned generated output', async () => {
			// Every file generated from the defaults must stay byte-identical to the reviewed snapshot.
			// Only KLIPPER_CONFIG_PATH (embedded in [save_variables]) depends on the machine.
			const cases = parsedPrinters
				.filter((printer) =>
					['pfa-micron', 'voron-trident', 'voron-trident-awd'].includes(printer.id),
				)
				.flatMap((printer) =>
					Object.keys(printer.sizes).flatMap((size) =>
						(printer.zDrives ?? [undefined]).map((drive) => ({ printer, size, drive })),
					),
				);
			test('covers every size and z drive', () => {
				expect(
					cases.map(({ printer, size, drive }) => `${printer.id}-${size}-${drive?.id ?? 'default'}`).sort(),
				).toEqual([
					'pfa-micron-120-g2z',
					'pfa-micron-120-nema-17',
					'pfa-micron-180-g2z',
					'pfa-micron-180-nema-17',
					'voron-trident-250-default',
					'voron-trident-300-cube-default',
					'voron-trident-300-default',
					'voron-trident-350-default',
					'voron-trident-awd-250-default',
					'voron-trident-awd-300-cube-default',
					'voron-trident-awd-300-default',
					'voron-trident-awd-350-default',
				]);
			});
			const generate = async ({ printer, size, drive }: (typeof cases)[number]) => {
				// By key, as the configurator's printer selection saves it ("300-cube" isn't a number).
				const serialized = { ...serializedConfigFromDefaults(printer), size };
				if (drive) {
					serialized.rails = serialized.rails.map((rail) =>
						rail.axis.startsWith('z')
							? {
									...rail,
									stepper: drive.stepper,
									rotationDistance: drive.rotationDistance,
									gearRatio: drive.gearRatio,
									...(drive.microstepping ? { microstepping: drive.microstepping } : {}),
								}
							: rail,
					);
				}
				return getFilesToWrite(await deserializePrinterConfiguration(serialized));
			};
			const named = cases.map((c) => ({ ...c, name: `${c.printer.id} ${c.size} ${c.drive?.id ?? 'default'}` }));
			test.each(named)("$name renders the maker's motor directions and heater PIDs", async (c) => {
				const sections = await resolveKlipperSections(await generate(c), 'printer.cfg');
				const zSteppers = ['stepper_z', 'stepper_z1', 'stepper_z2', 'stepper_z3'].filter((s) => sections.has(s));
				const directions = expectedDirInverted[c.printer.id];
				expect(
					Object.keys(directions)
						.filter((s) => s.startsWith('stepper_z'))
						.sort(),
				).toEqual(zSteppers.sort());
				for (const [stepper, inverted] of Object.entries(directions)) {
					const dirPin = sections.get(stepper)?.get('dir_pin');
					expect(dirPin, `${stepper} dir_pin`).toBeDefined();
					expect(dirPin!.startsWith('!'), `${stepper} dir_pin ${dirPin}`).toBe(inverted);
				}
				for (const [heater, [kp, ki, kd]] of expectedPids[c.printer.id]) {
					const section = sections.get(heater);
					expect(section?.get('control'), `[${heater}] control`).toEqual('pid');
					expect([section?.get('pid_kp'), section?.get('pid_ki'), section?.get('pid_kd')], `[${heater}] PID`).toEqual([
						kp,
						ki,
						kd,
					]);
				}
			});
			test.each(named.filter((c) => c.size === '300-cube'))(
				"$name (the LDO kit's 300 Cube) uses LDO's Z travel, Z tilt positions and bed thermistor",
				async (c) => {
					const files = await generate(c);
					expect(files.find((f) => f.fileName === 'RatOS.cfg')?.content).toContain(
						`[include RatOS/printers/${c.printer.id}/300-cube.cfg]`,
					);
					const sections = await resolveKlipperSections(files, 'printer.cfg');
					expect(sections.get('stepper_x')?.get('position_max')).toEqual('300');
					expect(sections.get('stepper_z')?.get('position_max')).toEqual('280');
					const pairs = (key: string) =>
						sections
							.get('z_tilt')
							?.get(key)
							?.split('\n')
							.map((l) => l.trim())
							.filter(Boolean);
					expect(pairs('z_positions')).toEqual(['-50, 18', '150, 348', '350, 18']);
					expect(pairs('points')).toEqual(['30, 5', '150, 245', '270, 5']);
					expect(sections.get('heater_bed')?.get('sensor_type')).toEqual('ATC Semitec 104NT-4-R025H42G');
					expect(sections.get('heater_bed')?.get('max_power')).toEqual('0.6');
				},
			);
			test('the plain 300 keeps its own size file, 250 mm of Z', async () => {
				const sections = await resolveKlipperSections(
					await generate(named.find((c) => c.printer.id === 'voron-trident' && c.size === '300')!),
					'printer.cfg',
				);
				expect(sections.get('stepper_z')?.get('position_max')).toEqual('250');
			});
			test('settings saved for the removed LDO Trident printer load as the Trident 300 Cube', async () => {
				const trident = parsedPrinters.find((p) => p.id === 'voron-trident')!;
				const saved = { ...serializedConfigFromDefaults(trident), printer: 'ldo-voron-trident', size: { x: 300, y: 300, z: 280 } };
				const config = await deserializePrinterConfiguration(saved);
				expect(config.printer.id).toEqual('voron-trident');
				expect(config.size).toMatchObject({ x: 300, y: 300, z: 280 });
				const files = await getFilesToWrite(config);
				expect(files.find((f) => f.fileName === 'RatOS.cfg')?.content).toContain(
					'[include RatOS/printers/voron-trident/300-cube.cfg]',
				);
				const partial = await deserializePartialPrinterConfiguration(saved);
				expect(partial?.printer?.id).toEqual('voron-trident');
				expect(partial?.size).toMatchObject({ x: 300, y: 300, z: 280 });
				// The old printer's size key ("300") would be the Trident's plain 300 (250 mm Z).
				for (const size of [300, '300', null]) {
					const byKey = await deserializePrinterConfiguration({ ...saved, size });
					expect(byKey.size, `size ${size}`).toMatchObject({ x: 300, y: 300, z: 280 });
				}
				// The wizard restores its printer by id.
				const caller = printerRouter.createCaller({ boards: [] } as any);
				expect((await caller.printer('ldo-voron-trident'))?.id).toEqual('voron-trident');
			});
			test.each(named.filter((c) => c.printer.id === 'pfa-micron'))(
				"$name uses Printers for Ants' travel for its size, and the 120 moves the Klicky dock",
				async (c) => {
					const files = await generate(c);
					const ratos = files.find((f) => f.fileName === 'RatOS.cfg')!.content;
					expect(ratos).toContain(`[include RatOS/printers/pfa-micron/${c.size}.cfg]`);
					const sections = await resolveKlipperSections(files, 'printer.cfg');
					const [x, y] = c.size === '120' ? ['113', '130'] : ['173', '190'];
					expect(sections.get('stepper_x')?.get('position_max')).toEqual(x);
					expect(sections.get('stepper_y')?.get('position_max')).toEqual(y);
					expect(sections.get('stepper_z')?.get('position_max')).toEqual('165');
					const dock = sections.get('gcode_macro RatOS')?.get('variable_stowable_probe_position_dock');
					expect(dock?.replace(/\s/g, '')).toEqual(c.size === '120' ? '[24,130]' : '[24,190]');
					expect(ratos.includes('120-micron-klicky.cfg')).toBe(c.size === '120');
				},
			);
			test.each(named.filter((c) => c.printer.id === 'voron-trident-awd'))(
				'$name drives each belt with two motors and makes the front directions a required choice',
				async (c) => {
					const files = await generate(c);
					const sections = await resolveKlipperSections(files, 'printer.cfg');
					const trident = named.find((t) => t.printer.id === 'voron-trident' && t.size === c.size);
					expect(trident).toBeDefined();
					const tridentSections = await resolveKlipperSections(await generate(trident!), 'printer.cfg');
					// btt-octopus-11 aliases: x1 on driver 4, y1 on driver 3.
					for (const [front, rear, alias, stepPin] of [
						['stepper_x1', 'stepper_x', 'x1', 'PF9'],
						['stepper_y1', 'stepper_y', 'y1', 'PG4'],
					] as const) {
						// Klipper rejects the placeholder, so it cannot start until the direction is set on the printer.
						expect(sections.get(front)?.get('dir_pin'), `${front} dir_pin`).toEqual(`UNVERIFIED_${alias}_dir_pin`);
						expect(sections.get(front)?.get('step_pin'), `${front} step_pin`).toEqual(stepPin);
						for (const key of ['rotation_distance', 'microsteps', 'full_steps_per_rotation']) {
							expect(sections.get(front)?.get(key), `${front} ${key}`).toEqual(sections.get(rear)?.get(key));
						}
						expect(sections.get(`tmc2209 ${front}`)?.get('run_current'), `${front} run_current`).toEqual(
							sections.get(`tmc2209 ${rear}`)?.get('run_current'),
						);
					}
					for (const section of ['stepper_x', 'stepper_y', 'stepper_z', 'z_tilt', 'bed_mesh']) {
						expect(Object.fromEntries(sections.get(section) ?? []), section).toEqual(
							Object.fromEntries(tridentSections.get(section) ?? []),
						);
					}
					const steps = [...sections.entries()].filter(([, v]) => v.has('step_pin')).map(([, v]) => v.get('step_pin'));
					expect(new Set(steps).size, `step pins ${steps.join(' ')}`).toEqual(steps.length);
					const printerCfg = files.find((file) => file.fileName === 'printer.cfg')!.content;
					expect(printerCfg).toContain('LDO CNC AWD (EXPERIMENTAL, NOT TESTED ON HARDWARE): COMMISSIONING');
					// A retrofit that keeps an older printer.cfg still gets the placeholder from the regenerated RatOS.cfg.
					const ratosSections = await resolveKlipperSections(files, 'RatOS.cfg');
					expect(ratosSections.get('stepper_x1')?.get('dir_pin')).toEqual('UNVERIFIED_x1_dir_pin');
					expect(ratosSections.get('stepper_y1')?.get('dir_pin')).toEqual('UNVERIFIED_y1_dir_pin');
					// Klipper's startup guard compares the pins the directions were verified on with the generated ones.
					expect(ratosSections.get('gcode_macro _AWD_WIRING')?.get('variable_expected')).toEqual(
						'"btt-octopus-11 x=PF13/PF12 x1=PF9/PF10 y=PG0/PG1 y1=PG4/PC1"',
					);
					expect(ratosSections.get('delayed_gcode _AWD_STARTUP_GUARD')?.get('gcode')).toContain(
						'action_emergency_stop',
					);
					expect(sections.get('gcode_macro _AWD_DIRECTIONS_VERIFIED')?.get('variable_wiring')).toEqual('""');
					// Every G28 runs the interlock before moving until the guard unlocks it; printer.cfg keeps it on.
					for (const s of [ratosSections, sections]) {
						expect(s.get('ratos_homing')?.get('interlock')).toEqual('_AWD_HOMING_INTERLOCK');
						expect(s.get('gcode_macro _AWD_LOCK')?.get('variable_unlocked')).toEqual('False');
					}
					// The messages must survive Klipper's comment stripping intact.
					for (const macro of ['gcode_macro _AWD_HOMING_INTERLOCK', 'delayed_gcode _AWD_STARTUP_GUARD']) {
						expect(ratosSections.get(macro)?.get('gcode'), macro).toContain(`Steps: ${awdCommissioningUrl}")}`);
					}
				},
			);
			describe('AWD refuses configurations it cannot run safely', () => {
				const awd = parsedPrinters.find((p) => p.id === 'voron-trident-awd')!;
				const build = (edit: (s: SerializedPrinterConfiguration) => SerializedPrinterConfiguration) => async () =>
					getFilesToWrite(await deserializePrinterConfiguration(edit(serializedConfigFromDefaults(awd))));
				test('sensorless X homing', async () => {
					await expect(
						build((s) => ({ ...s, toolheads: s.toolheads.map((t) => ({ ...t, xEndstop: 'sensorless' })) }))(),
					).rejects.toThrow(/Sensorless/);
				});
				test('front and rear motors with different rotation distances', async () => {
					await expect(
						build((s) => ({
							...s,
							rails: s.rails.map((r) => (r.axis === 'x1' ? { ...r, rotationDistance: 32 } : r)),
						}))(),
					).rejects.toThrow(/stepper_x1 and stepper_x .*rotation distance/);
				});
			});
			test.each(named)('$name matches the snapshot', async (c) => {
				const { printer, size, drive } = c;
				const files = await generate(c);
				expect(files.map((file) => file.fileName).sort()).toEqual(['RatOS.cfg', 'printer.cfg', 'ratos-variables.cfg']);
				for (const file of files) {
					const content = file.content.replaceAll(process.env.KLIPPER_CONFIG_PATH!, '<KLIPPER_CONFIG_PATH>');
					await expect(content).toMatchFileSnapshot(
						`./__snapshots__/generated/${printer.id}-${size}-${drive?.id ?? 'default'}-${file.fileName}`,
					);
				}
			});
		});
		describe('z drive options', async () => {
			test('bed margins are never negative', () => {
				// RatOS macros compute the printable area as travel minus margin; a negative margin puts it past travel.
				for (const printer of parsedPrinters) {
					[...printer.bedMargin.x, ...printer.bedMargin.y].forEach((margin) =>
						expect(margin, printer.id).toBeGreaterThanOrEqual(0),
					);
				}
			});
			const withZDrives = parsedPrinters.filter((printer) => printer.zDrives != null);
			test('micron has z drive options', () => {
				expect(withZDrives.map((printer) => printer.id)).toContain('pfa-micron');
			});
			describe.each(withZDrives)('$id', async (printer) => {
				const zDefaults = printer.defaults.rails.filter((rail) => rail.axis.startsWith('z'));
				test('first z drive matches the default z rails', () => {
					const [first] = printer.zDrives!;
					zDefaults.forEach((rail) => {
						expect(rail.stepper).toEqual(first.stepper);
						expect(rail.rotationDistance).toEqual(first.rotationDistance);
						expect(rail.gearRatio).toEqual(first.gearRatio);
					});
				});
				describe.each(printer.zDrives!)('$id', async (drive) => {
					const serialized = serializedConfigFromDefaults(printer);
					serialized.rails = serialized.rails.map((rail) =>
						rail.axis.startsWith('z')
							? {
									...rail,
									stepper: drive.stepper,
									rotationDistance: drive.rotationDistance,
									gearRatio: drive.gearRatio,
									...(drive.microstepping ? { microstepping: drive.microstepping } : {}),
								}
							: rail,
					);
					const config = await deserializePrinterConfiguration(serialized);
					const generated = (await getFilesToWrite(config)).map((file) => file.content).join('\n');
					test('writes the drive into every z stepper', () => {
						const zRails = config.rails.filter((rail) => rail.axis.startsWith('z'));
						expect(zRails).toHaveLength(zDefaults.length);
						zRails.forEach((rail) => {
							expect(rail.stepper.id).toEqual(drive.stepper);
							expect(rail.rotationDistance).toEqual(drive.rotationDistance);
							expect(rail.gearRatio).toEqual(drive.gearRatio);
						});
						if (drive.gearRatio) {
							expect(generated.split('\n').filter((l) => l.trim() === `gear_ratio: ${drive.gearRatio}`)).toHaveLength(
								zDefaults.length,
							);
						}
					});
					test('renders microsteps from the generator, not a printer steppers.cfg', async () => {
						const files = await getFilesToWrite(config);
						expect(files.map((file) => file.content).join('\n')).not.toMatch(/\[include [^\]]*steppers\.cfg\]/);
						const sections = await resolveKlipperSections(files, 'printer.cfg');
						const zSteppers = ['stepper_z', 'stepper_z1', 'stepper_z2', 'stepper_z3'].slice(0, zDefaults.length);
						for (const stepper of ['stepper_x', 'stepper_y', ...zSteppers]) {
							const expected = stepper.startsWith('stepper_z') ? drive.microstepping ?? 64 : 64;
							expect(sections.get(stepper)?.get('microsteps'), `${stepper} microsteps`).toEqual(String(expected));
						}
					});
					test('keeps every probing and dock move inside travel with the default probe', async () => {
						const files = await getFilesToWrite(config);
						const sections = await resolveKlipperSections(files, 'printer.cfg');
						const num = (section: string, key: string, fallback?: number) => {
							const value = sections.get(section)?.get(key) ?? fallback?.toString();
							expect(value, `[${section}] ${key}`).toBeDefined();
							return Number(value);
						};
						const pair = (value: string | undefined, label: string) => {
							const parsed = (value ?? '')
								.replace(/[[\]]/g, '')
								.split(',')
								.map((v) => Number(v.trim()));
							expect(parsed, label).toHaveLength(2);
							parsed.forEach((v) => expect(Number.isFinite(v), label).toBe(true));
							return parsed as [number, number];
						};
						const travel = {
							x: [num('stepper_x', 'position_min', 0), num('stepper_x', 'position_max')],
							y: [num('stepper_y', 'position_min', 0), num('stepper_y', 'position_max')],
						};
						const printable = {
							x: [0, travel.x[1] - printer.bedMargin.x[1]],
							y: [0, travel.y[1] - printer.bedMargin.y[1]],
						};
						const offset = [num('probe', 'x_offset'), num('probe', 'y_offset')];
						if (printer.id === 'pfa-micron') {
							// The official Micron mesh and QGL points only fit the Micron-mount Klicky.
							expect(sections.get('gcode_macro RatOS')?.get('variable_z_probe')).toEqual('"stowable"');
							expect(offset).toEqual([0, 27.5]);
							// The official profile has no performance mode, so no hidden elevated currents either.
							expect(printer.speedLimits.performance).toBeUndefined();
							expect(printer.defaults.rails.filter((rail) => rail.performanceMode != null)).toEqual([]);
							// Official travel for the build size (PFA printer.cfg), not an individual printer's.
							const [x, y] = config.size.x === 113 ? [113, 130] : [173, 190];
							expect([num('stepper_x', 'position_max'), num('stepper_x', 'position_endstop')]).toEqual([x, x]);
							expect([num('stepper_y', 'position_max'), num('stepper_y', 'position_endstop')]).toEqual([y, y]);
							expect(sections.get('bed_mesh')?.get('probe_count')).toEqual('5,5');
							// Official probing speeds, not RatOS's macro travel speed.
							expect(sections.get('bed_mesh')?.get('speed')).toEqual('120');
							expect(sections.get('quad_gantry_level')?.get('speed')).toEqual('100');
						}
						const inside = (point: number[], area: { x: number[]; y: number[] }, label: string) => {
							expect(point[0], `${label} x`).toBeGreaterThanOrEqual(area.x[0]);
							expect(point[0], `${label} x`).toBeLessThanOrEqual(area.x[1]);
							expect(point[1], `${label} y`).toBeGreaterThanOrEqual(area.y[0]);
							expect(point[1], `${label} y`).toBeLessThanOrEqual(area.y[1]);
						};
						// bed_mesh bounds are probe coordinates; the nozzle sits at probe minus offset.
						const meshMin = pair(sections.get('bed_mesh')?.get('mesh_min'), 'mesh_min');
						const meshMax = pair(sections.get('bed_mesh')?.get('mesh_max'), 'mesh_max');
						const [countX, countY] = pair(sections.get('bed_mesh')?.get('probe_count'), 'probe_count');
						for (let i = 0; i < countX; i++) {
							for (let j = 0; j < countY; j++) {
								const probe = [
									meshMin[0] + ((meshMax[0] - meshMin[0]) * i) / (countX - 1),
									meshMin[1] + ((meshMax[1] - meshMin[1]) * j) / (countY - 1),
								];
								inside(probe, printable, `mesh probe ${probe}`);
								inside([probe[0] - offset[0], probe[1] - offset[1]], travel, `mesh nozzle ${probe}`);
							}
						}
						// quad_gantry_level points are nozzle coordinates; the probe must still land on the bed.
						const qglPoints = (sections.get('quad_gantry_level')?.get('points') ?? '')
							.split('\n')
							.map((line) => line.trim())
							.filter((line) => line !== '');
						expect(qglPoints).toHaveLength(4);
						qglPoints.forEach((line) => {
							const nozzle = pair(line, `qgl point ${line}`);
							inside(nozzle, travel, `qgl nozzle ${line}`);
							inside([nozzle[0] + offset[0], nozzle[1] + offset[1]], printable, `qgl probe ${line}`);
						});
						if (sections.get('gcode_macro RatOS')?.get('variable_z_probe')?.includes('stowable')) {
							for (const stage of ['preflight', 'side', 'dock', 'exit']) {
								const key = `variable_stowable_probe_position_${stage}`;
								inside(pair(sections.get('gcode_macro RatOS')?.get(key), key), travel, `dock ${stage}`);
							}
						}
					});
				});
			});
		});
	});
	describe('printer defaults', async () => {
		const printers = await getPrinters();
		describe.each(printers)('can generate a default config for $manufacturer $name', async (printer) => {
			const serialized = serializedConfigFromDefaults(printer);
			const config = await deserializePrinterConfiguration(serialized);
			test('defaults resolve to valid config', async () => {
				expect(config).not.toBeNull();
				expect(config?.printer?.id).toEqual(printer.id);
				expect(config?.toolheads).toBeDefined();
				expect(config?.toolheads?.length).toEqual(printer.defaults.toolheads.length);
				expect(config?.rails?.length).toEqual(printer.defaults.rails.length);
				for (const toolhead of config!.toolheads!) {
					expect(toolhead).toBeDefined();
					if (toolhead == null) {
						return;
					}
					const th = extractToolheadFromPrinterConfiguration(toolhead.axis!, config)?.serialize();
					expect(th).toBeDefined();
					const reserialized = serializePartialToolheadConfiguration(toolhead)!;
					expect(th).toEqual(reserialized);
					Object.keys(toolhead).forEach((key) => {
						if (key === 'axis') {
							return;
						}
						expect(th?.[key as keyof typeof toolhead]).toEqual(reserialized[key as keyof typeof reserialized]);
					});
				}
			});
			describe.each(await getFilesToWrite(config))('defaults generate valid content for $fileName', async (res) => {
				const splitRes = res.content.split('\n');
				const annotatedLines = splitRes.map((l: string, i: number) => `Line-${i + 1}`.padEnd(10, '-') + `|${l}`);
				test('not empty', () => {
					expect(splitRes.length).toBeGreaterThan(0);
				});
				test('no invalid stringification', () => {
					const noUndefined = splitRes.findIndex((l: string) => l.includes('undefined'));
					const noPromises = splitRes.findIndex((l: string) => l.includes('[object Promise]'));
					const noObjects = splitRes.findIndex((l: string) => l.includes('[object Object]'));
					try {
						expect(noUndefined, 'Expected no undefined values in config').to.eq(-1);
					} catch (e) {
						throw new Error(
							`Found stringified undefined ${noUndefined + 1}:\n${annotatedLines.slice(Math.max(noUndefined - 4, 0), Math.min(annotatedLines.length, noUndefined + 5)).join('\n')}`,
						);
					}
					try {
						expect(noPromises, 'Expected no promises in config').to.eq(-1);
					} catch (e) {
						throw new Error(
							`Found stringified promise ${noUndefined + 1}:\n${annotatedLines.slice(Math.max(noUndefined - 4, 0), Math.min(annotatedLines.length, noUndefined + 5)).join('\n')}`,
						);
					}
					try {
						expect(noObjects, 'Expected no objects in config').to.eq(-1);
					} catch (e) {
						throw new Error(
							`Found stringified object ${noUndefined + 1}:\n${annotatedLines.slice(Math.max(noUndefined - 4, 0), Math.min(annotatedLines.length, noUndefined + 5)).join('\n')}`,
						);
					}
				});
				test('contain valid includes', async () => {
					const includes = splitRes.filter((l) => l.includes('[include '));
					const invalidIncludes = includes.filter((l) => !l.includes('[include RatOS'));
					const env = serverSchema.parse(process.env);
					includes
						.filter((l) => l.includes('[include RatOS/'))
						.forEach((l) => {
							try {
								expect(
									existsSync(path.join(env.RATOS_CONFIGURATION_PATH, l.split('[include RatOS/')[1].replace(']', ''))),
								).toBeTruthy();
							} catch (e) {
								const index = splitRes.findIndex((line) => line === l);
								throw new Error(
									`Found non existing include ${l}:\n${annotatedLines
										.slice(Math.max(index - 4, 0), Math.min(index + 5, splitRes.length))
										.join('\n')}`,
								);
							}
						});
				});
				test.runIf(res.fileName === 'printer.cfg').concurrent('contains position_min/max/endstop for x/y', async () => {
					const xSections: number[] = [];
					const ySections: number[] = [];
					splitRes.forEach((l, i) => {
						l.startsWith('[stepper_x]') && xSections.push(i);
						l.startsWith('[stepper_y]') && ySections.push(i);
					});
					[xSections, ySections].forEach((sections, i) => {
						const sectionName = ['x', 'y', 'z'][i];
						let hasMin = false;
						let hasMax = false;
						let hasEndstop = false;
						sections.forEach((i) => {
							const nextSection = splitRes.slice(i + 1).findIndex((l) => l.trim().startsWith('['));
							hasMin = splitRes.slice(i, i + nextSection).find((l) => l.includes('position_min:')) != null || hasMin;
							hasMax = splitRes.slice(i, i + nextSection).find((l) => l.includes('position_max:')) != null || hasMax;
							hasEndstop =
								splitRes.slice(i, i + nextSection).find((l) => l.includes('position_endstop:')) != null || hasEndstop;
						});
						try {
							expect(hasMin, `[stepper_${sectionName}] is missing position_min`).toBeTruthy();
							expect(hasMax, `[stepper_${sectionName}] is missing position_max`).toBeTruthy();
							expect(hasEndstop, `[stepper_${sectionName}] is missing position_endstop`).toBeTruthy();
						} catch (e) {
							console.log(annotatedLines.join('\n'));
							throw e;
						}
					});
				});
				test.runIf(res.fileName === 'printer.cfg').concurrent('contains no RatOS managed parameters', async () => {
					const offendingLines: { line: number; param: string }[] = [];
					const offendingStrings = ['nozzle_diameter', 'variable_hotend_type', 'variable_has_cht_nozzle'];
					splitRes.forEach((l, i) => {
						offendingStrings.forEach((s) => {
							if (l.startsWith(s)) {
								offendingLines.push({ line: i, param: s });
							}
						});
					});
					for (const { line, param } of offendingLines) {
						try {
							expect(splitRes[line + 1].startsWith('\t') || splitRes[line + 1].startsWith('  ')).toBeTruthy();
						} catch (e) {
							throw new Error(
								`Illegal parameter "${param}" at line ${line + 1}:\n${annotatedLines.slice(Math.max(line - 4, 0), Math.min(line + 5, annotatedLines.length)).join('\n')}`,
							);
						}
					}
				});
				test.concurrent('properly indents gcode blocks', async () => {
					const gcodeBlocks: number[] = [];
					splitRes.forEach((l, i) => l.includes('gcode:') && gcodeBlocks.push(i));
					for (const block of gcodeBlocks) {
						try {
							expect(
								splitRes[block + 1].startsWith('\t') ||
									splitRes[block + 1].startsWith('#\t') ||
									splitRes[block + 1].startsWith('  ') ||
									splitRes[block + 1].startsWith('#  '),
							).toBeTruthy();
						} catch (e) {
							throw new Error(
								`Failed to indent gcode block at line ${block + 1}:\n${annotatedLines.slice(Math.max(block - 4, 0), Math.min(block + 5, annotatedLines.length)).join('\n')}`,
							);
						}
					}
				});
			});
			test('can be compared', () => {
				compareSettings(serialized);
			});
		});
		const fixtures = await Promise.all(
			glob.sync(path.join(__dirname, 'fixtures', '*.json')).map(async (fixture) => {
				return {
					fixture: await import(fixture),
					fixtureFile: path.basename(fixture),
				};
			}),
		);
		describe.each(fixtures)('can generate a config from fixtures/$fixtureFile', async (printer) => {
			const serialized = printer.fixture;
			const config = await deserializePrinterConfiguration(serialized);
			test('fixture resolves to valid config', async () => {
				expect(config).not.toBeNull();
				expect(config?.printer?.id).toBeDefined();
				expect(config?.toolheads).toBeDefined();
				expect(config?.toolheads?.length).toBeGreaterThan(0);
				expect(config?.rails?.length).toBeGreaterThan(0);
				for (const toolhead of config!.toolheads!) {
					expect(toolhead).toBeDefined();
					if (toolhead == null) {
						return;
					}
					const th = extractToolheadFromPrinterConfiguration(toolhead.axis!, config)?.serialize();
					expect(th).toBeDefined();
					const reserialized = serializePartialToolheadConfiguration(toolhead)!;
					expect(th).toEqual(reserialized);
					Object.keys(toolhead).forEach((key) => {
						if (key === 'axis') {
							return;
						}
						expect(th?.[key as keyof typeof toolhead]).toEqual(reserialized[key as keyof typeof reserialized]);
					});
				}
			});
			describe.each(await getFilesToWrite(config))('fixture generates valid content for $fileName', async (res) => {
				const splitRes = res.content.split('\n');
				const annotatedLines = splitRes.map((l: string, i: number) => `Line-${i + 1}`.padEnd(10, '-') + `|${l}`);
				test('not empty', () => {
					expect(splitRes.length).toBeGreaterThan(0);
				});
				test('no invalid stringification', () => {
					const noUndefined = splitRes.findIndex((l: string) => l.includes('undefined'));
					const noPromises = splitRes.findIndex((l: string) => l.includes('[object Promise]'));
					const noObjects = splitRes.findIndex((l: string) => l.includes('[object Object]'));
					try {
						expect(noUndefined, 'Expected no undefined values in config').to.eq(-1);
					} catch (e) {
						throw new Error(
							`Found stringified undefined ${noUndefined + 1}:\n${annotatedLines.slice(Math.max(noUndefined - 4, 0), Math.min(annotatedLines.length, noUndefined + 5)).join('\n')}`,
						);
					}
					try {
						expect(noPromises, 'Expected no promises in config').to.eq(-1);
					} catch (e) {
						throw new Error(
							`Found stringified promise ${noUndefined + 1}:\n${annotatedLines.slice(Math.max(noUndefined - 4, 0), Math.min(annotatedLines.length, noUndefined + 5)).join('\n')}`,
						);
					}
					try {
						expect(noObjects, 'Expected no objects in config').to.eq(-1);
					} catch (e) {
						throw new Error(
							`Found stringified object ${noUndefined + 1}:\n${annotatedLines.slice(Math.max(noUndefined - 4, 0), Math.min(annotatedLines.length, noUndefined + 5)).join('\n')}`,
						);
					}
				});
				test('contain valid includes', async () => {
					const includes = splitRes.filter((l) => l.includes('[include '));
					const invalidIncludes = includes.filter((l) => !l.includes('[include RatOS'));
					const env = serverSchema.parse(process.env);
					includes
						.filter((l) => l.includes('[include RatOS/'))
						.forEach((l) => {
							try {
								expect(
									existsSync(path.join(env.RATOS_CONFIGURATION_PATH, l.split('[include RatOS/')[1].replace(']', ''))),
								).toBeTruthy();
							} catch (e) {
								const index = splitRes.findIndex((line) => line === l);
								throw new Error(
									`Found non existing include ${l}:\n${annotatedLines
										.slice(Math.max(index - 4, 0), Math.min(index + 5, splitRes.length))
										.join('\n')}`,
								);
							}
						});
				});
				test.runIf(res.fileName === 'printer.cfg').concurrent('contains position_min/max/endstop for x/y', async () => {
					const xSections: number[] = [];
					const ySections: number[] = [];
					splitRes.forEach((l, i) => {
						l.startsWith('[stepper_x]') && xSections.push(i);
						l.startsWith('[stepper_y]') && ySections.push(i);
					});
					[xSections, ySections].forEach((sections, i) => {
						const sectionName = ['x', 'y', 'z'][i];
						let hasMin = false;
						let hasMax = false;
						let hasEndstop = false;
						sections.forEach((i) => {
							const nextSection = splitRes.slice(i + 1).findIndex((l) => l.trim().startsWith('['));
							hasMin = splitRes.slice(i, i + nextSection).find((l) => l.includes('position_min:')) != null || hasMin;
							hasMax = splitRes.slice(i, i + nextSection).find((l) => l.includes('position_max:')) != null || hasMax;
							hasEndstop =
								splitRes.slice(i, i + nextSection).find((l) => l.includes('position_endstop:')) != null || hasEndstop;
						});
						try {
							expect(hasMin, `[stepper_${sectionName}] is missing position_min`).toBeTruthy();
							expect(hasMax, `[stepper_${sectionName}] is missing position_max`).toBeTruthy();
							expect(hasEndstop, `[stepper_${sectionName}] is missing position_endstop`).toBeTruthy();
						} catch (e) {
							console.log(annotatedLines.join('\n'));
							throw e;
						}
					});
				});
				test.runIf(res.fileName === 'printer.cfg').concurrent('contains no RatOS managed parameters', async () => {
					const offendingLines: { line: number; param: string }[] = [];
					const offendingStrings = ['nozzle_diameter', 'variable_hotend_type', 'variable_has_cht_nozzle'];
					splitRes.forEach((l, i) => {
						offendingStrings.forEach((s) => {
							if (l.startsWith(s)) {
								offendingLines.push({ line: i, param: s });
							}
						});
					});
					try {
						expect(offendingLines.length).toBe(0);
					} catch (e) {
						let errorMsg = '';
						for (const { line, param } of offendingLines) {
							errorMsg += `Illegal parameter "${param}" at line ${line + 1}:\n${annotatedLines.slice(Math.max(line - 4, 0), Math.min(line + 5, annotatedLines.length)).join('\n')}`;
						}
						throw new Error(errorMsg);
					}
				});
				test.concurrent('properly indents gcode blocks', async () => {
					const gcodeBlocks: number[] = [];
					splitRes.forEach((l, i) => l.includes('gcode:') && gcodeBlocks.push(i));
					for (const block of gcodeBlocks) {
						try {
							expect(
								splitRes[block + 1].startsWith('\t') ||
									splitRes[block + 1].startsWith('#\t') ||
									splitRes[block + 1].startsWith('  ') ||
									splitRes[block + 1].startsWith('#  '),
							).toBeTruthy();
						} catch (e) {
							throw new Error(
								`Failed to indent gcode block at line ${block + 1}:\n${annotatedLines.slice(Math.max(block - 4, 0), Math.min(block + 5, annotatedLines.length)).join('\n')}`,
							);
						}
					}
				});
			});
			test('can be compared', () => {
				compareSettings(serialized);
			});
		});
	});
	describe('mcu', async () => {
		test.concurrent('can compile firmware for controlboard and toolheads', async () => {
			const config = await loadSerializedConfig(path.join(__dirname, 'fixtures', 'idex-config.json'));
			const cbFirmware = await compileFirmware(config.controlboard, undefined, true);
			if (!cbFirmware) {
				throw new Error('Failed to compile controlboard firmware');
			}
			expect(
				cbFirmware
					.split('\n')
					.filter((l) => l.includes(`CONFIG_USB_SERIAL_NUMBER="${getBoardChipId(config.controlboard)}"`)).length,
			).toEqual(1);
			for (const toolhead of config.toolheads) {
				if (toolhead.toolboard == null) {
					throw new Error('Toolhead from test config has no toolboard');
				}
				const th = new ToolheadHelper(toolhead);
				const chipId = getBoardChipId(toolhead.toolboard, th);
				const thFirmware = await compileFirmware(toolhead.toolboard, th, true);
				if (!thFirmware) {
					throw new Error('Failed to compile controlboard firmware');
				}
				expect(thFirmware.split('\n').filter((l) => l.includes(`CONFIG_USB_SERIAL_NUMBER="${chipId}"`)).length).toEqual(
					1,
				);
			}
		});
	});
	describe('ini utils', async () => {
		describe('replaceOrAddIniSections', async () => {
			test('appends sections when none exist', async () => {
				const { replaceOrAddIniSections } = await import('@/server/helpers/file-operations');
				const content = '';
				const out = replaceOrAddIniSections(content, [
					{ section: 'alpha', body: 'a: 1' },
					{ section: 'beta', body: 'b: 2' },
				]);
				expect(out).toContain('[alpha]');
				expect(out).toContain('[beta]');
				// alpha should appear before beta
				expect(out.indexOf('[alpha]') < out.indexOf('[beta]')).toBeTruthy();
			});
			test('replaces first occurrence and removes duplicates, preserving header text', async () => {
				const { replaceOrAddIniSections } = await import('@/server/helpers/file-operations');
				const content = '[foo]\nold: 1\n\n[foo]\nold: 2\n';
				const out = replaceOrAddIniSections(content, [{ section: 'foo', body: 'new: 9' }]);
				// header of first match preserved
				expect(out).toContain('[foo]');
				// only one foo section remains
				const matches = out.match(/\[foo\b/g) || [];
				expect(matches.length).toEqual(1);
				// body replaced
				expect(out).toContain('new: 9');
				// old bodies gone
				expect(out).not.toContain('old: 1');
				expect(out).not.toContain('old: 2');
			});
			test('normalizes section name whitespace for matching', async () => {
				const { replaceOrAddIniSections } = await import('@/server/helpers/file-operations');
				const content = '[doo  dah]\nold: 1\n\n[doo   dah ]\nold: 2\n';
				const out = replaceOrAddIniSections(content, [{ section: 'doo dah', body: 'new: 9' }]);
				// header of first match preserved
				expect(out).toContain('[doo  dah]');
				// only one doo dah section remains
				const matches = out.match(/\[doo\s+dah\b/g) || [];
				expect(matches.length).toEqual(1);
				// body replaced
				expect(out).toContain('new: 9');
				// old bodies gone
				expect(out).not.toContain('old: 1');
				expect(out).not.toContain('old: 2');
			});
			test('multiple updates: replace existing and append missing in order', async () => {
				const { replaceOrAddIniSections } = await import('@/server/helpers/file-operations');
				const content = '[a]\nval: 1\n\n[other]\nfoo: bar\n';
				const out = replaceOrAddIniSections(content, [
					{ section: 'a', body: 'val: replaced' },
					{ section: 'b', body: 'bval: appended' },
				]);
				// a should be replaced
				expect(out).toContain('[a]');
				expect(out).toContain('val: replaced');
				// b appended at EOF after existing sections
				expect(out.indexOf('[a]') < out.indexOf('[b]')).toBeTruthy();
			});
			test('preserves CRLF style when input contains CRLF', async () => {
				const { replaceOrAddIniSections } = await import('@/server/helpers/file-operations');
				const content = 'preline\r\n[sec]\r\nval:1\r\n';
				const out = replaceOrAddIniSections(content, [{ section: 'sec', body: 'val:2' }]);
				// should contain CRLF sequences
				expect(out.includes('\r\n')).toBeTruthy();
				// and the updated value
				expect(out).toContain('val:2');
			});
			test('preserves blank line between adjacent replaced sections', async () => {
				const { replaceOrAddIniSections } = await import('@/server/helpers/file-operations');
				const content = '[a]\nval: 1\n\n[other]\nfoo: bar\n';
				const out = replaceOrAddIniSections(content, [
					{
						section: 'a',
						body: 'val: replaced\n',
					},
					{
						section: 'other',
						body: 'foo: replaced\nbar: baz\n',
					},
				]);

				expect(out).toContain('val: replaced\n\n[other]');
			});
			test('preserves trailing comments after retained values (including surrounding whitespace) ', async () => {
				const { replaceOrAddIniSections } = await import('@/server/helpers/file-operations');
				const content = '[a]\nx: 1    # comment  \ny: 2   # blah\n\n[other]\nq: 123\n';
				const out = replaceOrAddIniSections(content, [
					{
						section: 'a',
						body: 'x: 42\n',
					},
				]);

				expect(out).toContain('x: 42    # comment  \n\n[other]');
			});
			test('multiple updates for same name: last update wins', async () => {
				const { replaceOrAddIniSections } = await import('@/server/helpers/file-operations');
				const content = '';
				const out = replaceOrAddIniSections(content, [
					{ section: 'dup', body: 'v: old' },
					{ section: 'dup', body: 'v: new' },
				]);
				// only new body should be present
				expect(out).toContain('v: new');
				expect(out).not.toContain('v: old');
			});
			test('retains existing comments on unreplaced sections', async () => {
				const { replaceOrAddIniSections } = await import('@/server/helpers/file-operations');
				const content = '# Start comment\n[section1]\nval: 1\n\n# Another comment\n[section2]\nval: 2\n';
				const out = replaceOrAddIniSections(content, [{ section: 'section1', body: 'v: new\n' }]);
				// new body should be present
				expect(out).toContain('v: new');
				// comment before section2 should be preserved
				expect(out).toContain('# Another comment\n[section2]');
			});
			test('retains trailing comments after replaced sections at end of content', async () => {
				const { replaceOrAddIniSections } = await import('@/server/helpers/file-operations');
				const content = '# Start comment\n[section1]\nval: 1\n\n# Another comment\n[section2]\nval: 2\n\n# End comment';
				const out = replaceOrAddIniSections(content, [{ section: 'section2', body: 'v: new\n' }]);
				// new body should be present
				expect(out).toContain('v: new');
				// comment after section2 should be preserved
				expect(out).toContain('v: new\n\n# End comment');
			});
			test('retains trailing comments after unreplaced sections at end of content', async () => {
				const { replaceOrAddIniSections } = await import('@/server/helpers/file-operations');
				const content = '# Start comment\n[section1]\nval: 1\n\n# Another comment\n[section2]\nval: 2\n\n# End comment';
				const out = replaceOrAddIniSections(content, [{ section: 'section1', body: 'v: new\n' }]);
				// new body should be present
				expect(out).toContain('v: new');
				// comment after section 2 should be preserved
				expect(out).toContain('val: 2\n\n# End comment');
			});
			test('idempotent: replacing section with identical content returns identical output', async () => {
				const { replaceOrAddIniSections } = await import('@/server/helpers/file-operations');
				const content = '[section1]\nval: 1\nkey: 2\n\n[section2]\nval: 3\n';
				const out = replaceOrAddIniSections(content, [{ section: 'section1', body: 'val: 1\nkey: 2\n\n' }]);
				expect(out).toEqual(content);
			});
			test('idempotent: replacing multiple sections with identical content returns identical output', async () => {
				const { replaceOrAddIniSections } = await import('@/server/helpers/file-operations');
				const content = '[section1]\nval: 1\n\n[section2]\nval: 2\nkey: 3\n\n[section3]\nval: 4\n';
				const out = replaceOrAddIniSections(content, [
					{ section: 'section1', body: 'val: 1\n\n' },
					{ section: 'section2', body: 'val: 2\nkey: 3\n\n' },
					{ section: 'section3', body: 'val: 4\n' },
				]);
				expect(out).toEqual(content);
			});
			test('idempotent: works with trailing whitespace and comments between sections', async () => {
				const { replaceOrAddIniSections } = await import('@/server/helpers/file-operations');
				const content = '[section1]\nval: 1\n\n# Comment\n[section2]\nval: 2\n';
				const out = replaceOrAddIniSections(content, [
					{ section: 'section1', body: 'val: 1\n\n# Comment\n' },
					{ section: 'section2', body: 'val: 2\n' },
				]);
				expect(out).toEqual(content);
			});
			test('idempotent: preserves prelude and EOF formatting', async () => {
				const { replaceOrAddIniSections } = await import('@/server/helpers/file-operations');
				const content = '# Header comment\n\n[section1]\nval: 1\n\n[section2]\nval: 2\n';
				const out = replaceOrAddIniSections(content, [
					{ section: 'section1', body: 'val: 1\n' },
					{ section: 'section2', body: 'val: 2\n' },
				]);
				expect(out).toEqual(content);
			});
			test('idempotent: works with CRLF line endings', async () => {
				const { replaceOrAddIniSections } = await import('@/server/helpers/file-operations');
				const content = '[section1]\r\nval: 1\r\n\r\n[section2]\r\nval: 2\r\n';
				const out = replaceOrAddIniSections(content, [
					{ section: 'section1', body: 'val: 1\n' },
					{ section: 'section2', body: 'val: 2\n' },
				]);
				expect(out).toEqual(content);
			});
			test('changing one section does not affect others', async () => {
				const { replaceOrAddIniSections } = await import('@/server/helpers/file-operations');
				const content = '[section1]\nval: 1\n\n[section2]\nval: 2\nkey: 3\n\n[section3]\nval: 4\n';
				const out = replaceOrAddIniSections(content, [{ section: 'section2', body: 'val: changed\n' }]);
				expect(out).toContain('[section1]\nval: 1\n\n');
				expect(out).toContain('[section2]\nval: changed\n');
				expect(out).toContain('[section3]\nval: 4\n');
			});
		});
	});
});
