import { KlipperConfigHelper } from '@/server/helpers/klipper-config';
import { PrinterConfiguration } from '@/zods/printer-configuration';
import { PrinterAxis } from '@/zods/motion';
import { makeInitialPrinterCfg, makeTemplate } from '@/templates/printers/voron-trident';

const frontMotors: [front: PrinterAxis, rear: PrinterAxis][] = [
	[PrinterAxis.x1, PrinterAxis.x],
	[PrinterAxis.y1, PrinterAxis.y],
];

/**
 * Refuses configurations that would let the two motors on a belt disagree, or that rely on behavior nobody has
 * checked on an AWD Trident.
 */
export const validateAwdConfig = (config: PrinterConfiguration) => {
	const problems: string[] = [];
	for (const th of config.toolheads) {
		if (th.xEndstop.id === 'sensorless' || th.yEndstop.id === 'sensorless') {
			problems.push(
				'Sensorless X/Y homing has not been verified with two motors on each belt. Use physical X and Y endstops.',
			);
		}
	}
	for (const [front, rear] of frontMotors) {
		const f = config.rails.find((r) => r.axis === front);
		const r = config.rails.find((r) => r.axis === rear);
		if (f == null || r == null) {
			problems.push(`The AWD Trident needs both stepper_${rear} and stepper_${front}.`);
			continue;
		}
		const checks: [string, unknown, unknown][] = [
			['motor', f.stepper.id, r.stepper.id],
			['rotation distance', f.rotationDistance, r.rotationDistance],
			['microsteps', f.microstepping, r.microstepping],
			['full steps per rotation', f.stepper.fullStepsPerRotation, r.stepper.fullStepsPerRotation],
			['gear ratio', f.gearRatio ?? null, r.gearRatio ?? null],
		];
		for (const [what, a, b] of checks) {
			if (a !== b) {
				problems.push(
					`stepper_${front} and stepper_${rear} drive the same belt and must have the same ${what} (${a} vs ${b}).`,
				);
			}
		}
	}
	if (problems.length > 0) {
		throw new Error(`Voron Trident AWD: ${[...new Set(problems)].join(' ')}`);
	}
};

const tridentTemplate = makeTemplate({ unverifiedDirections: [PrinterAxis.x1, PrinterAxis.y1] });

export const template = async (config: PrinterConfiguration, helper: KlipperConfigHelper) => {
	validateAwdConfig(config);
	return tridentTemplate(config, helper);
};

const commissioning = (config: PrinterConfiguration) => `
#############################################################################################################
### LDO CNC AWD (EXPERIMENTAL, NOT TESTED ON HARDWARE): COMMISSIONING. READ THIS BEFORE THE FIRST MOVE.
### Two motors drive each belt. A front motor turning the wrong way fights its rear partner and can strip the
### belt, the pulley teeth or the motor. Their directions depend on your wiring, so they are not guessed:
### RatOS.cfg and the sections below use a placeholder pin, and Klipper will not start until you set dir_pin
### in [stepper_x1] and [stepper_y1] here. Do this again after any change to the motor wiring or driver slots.
###   stepper_x1 = front right motor, on the belt of the rear left stepper_x (the kit's A1 and A)
###   stepper_y1 = front left motor, on the belt of the rear right stepper_y (the kit's B1 and B)
### Direction test, with the front motors not coupled to the belts:
### 1) Power off. Loosen the grub screws of both front drive pulleys. Turn each pulley by hand: it must spin
###    freely on its shaft without the shaft turning, and stay in line with the belt.
### 2) Set a provisional dir_pin: x1_dir_pin in [stepper_x1], y1_dir_pin in [stepper_y1]. Save, power on.
### 3) STEPPER_BUZZ moves a motor forward, then back, ten times. Watch only the FIRST stroke, from the same side
###    (for example from above) for both motors of a pair:
###      STEPPER_BUZZ STEPPER=stepper_x    -> which way the loose front right pulley turns on its first stroke
###      STEPPER_BUZZ STEPPER=stepper_x1   -> which way the front right shaft turns on its first stroke
###    They must match; if not, toggle the ! in [stepper_x1], FIRMWARE_RESTART and buzz both again.
###    Repeat with stepper_y (front left pulley) and stepper_y1 (front left shaft).
### 4) Power off. Couple the front pulleys only with LDO's own belt tensioning steps (VCProjects/LDO_AWD,
###    README, "Belt Tensioning"), not from memory.
### First coupled move:
### 5) Check the front corners: with the motors off (M84), push the toolhead by hand into both front corners
###    and along the front; it must not touch the front motor mounts (with a Stealthburner the kit's README gives
###    about X 17.8 mm and Y 47.6 mm of loss at the front corners). Mesh, Z tilt, purge and park positions must
###    stay clear of those areas; move them in this file if they are not.
### 6) Push the toolhead to the middle, clear the bed, run QUERY_ENDSTOPS (all open), then one line at a time:
###      SET_TMC_CURRENT STEPPER=stepper_x CURRENT=0.3   (same for stepper_x1, stepper_y, stepper_y1)
###      DUMP_TMC STEPPER=stepper_x1                     (check the current took effect; same for stepper_y1)
###      SET_KINEMATIC_POSITION X=${config.size.x / 2} Y=${config.size.y / 2} Z=10
###      G91
###      G1 X5 F600
###    The toolhead must glide. Grinding, buzzing, a belt jumping teeth or a stalled motor means two motors are
###    fighting: send M112 at once and go back to step 2. Low current and M112 limit the damage; they do not
###    prevent it. If it glides, try G1 X-5, G1 Y5 and G1 Y-5 the same way, then G90 and FIRMWARE_RESTART.
### 7) Before the first G28, press each X and Y endstop by hand and check it with QUERY_ENDSTOPS. Keep a hand on
###    the power switch for the first homing.
#############################################################################################################
`;

export const initialPrinterCfg = (config: PrinterConfiguration, helper: KlipperConfigHelper) =>
	makeInitialPrinterCfg({
		notes: commissioning(config),
		steppers: {
			x1: {
				directionInverted: false,
				directionUnverified: true,
				rotationComment: 'must match stepper_x',
			},
			y1: {
				directionInverted: false,
				directionUnverified: true,
				rotationComment: 'must match stepper_y',
			},
		},
	})(config, helper);
