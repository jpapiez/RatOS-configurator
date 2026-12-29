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

/** The board and pins the X/Y motors are generated for; a remap changes it and voids the verified directions. */
export const awdWiring = (config: PrinterConfiguration, helper: KlipperConfigHelper) =>
	[
		config.controlboard.id,
		...[PrinterAxis.x, PrinterAxis.x1, PrinterAxis.y, PrinterAxis.y1].map(
			(axis) => `${axis}=${helper.getRailPinValue(axis, '_step_pin')}/${helper.getRailPinValue(axis, '_dir_pin')}`,
		),
	].join(' ');

// No '#' anchor: Klipper cuts config lines at the first '#', even inside a G-code string.
export const awdCommissioningUrl =
	"https://github.com/jpapiez/RatOS-configurator/blob/v2.1.x-mainline/README.md, section 'Commissioning the LDO CNC AWD kit'";

/**
 * Checked by Klipper at startup, after printer.cfg overrides are applied, which the wizard cannot see. Homing starts
 * locked: ratos_homing runs the interlock before any move of a G28, its Z hop included. Only a passing guard unlocks
 * it, so a guard that has not run yet, was never recorded or failed leaves homing locked.
 */
const startupGuard = (config: PrinterConfiguration, helper: KlipperConfigHelper) => `
#############################################################################################################
### LDO CNC AWD STARTUP GUARD
#############################################################################################################
[gcode_macro _AWD_WIRING]
# The board and step/dir pins this file was generated for.
variable_expected: "${awdWiring(config, helper)}"
gcode:
	# Only holds the variable above.

[gcode_macro _AWD_DIRECTIONS_VERIFIED]
# Set in printer.cfg when commissioning is done. Empty means commissioning is not finished.
variable_wiring: ""
gcode:
	# Only holds the variable above.

# Homing stays locked until the startup guard below passes: every G28 runs the interlock before it moves.
[ratos_homing]
interlock: _AWD_HOMING_INTERLOCK

[gcode_macro _AWD_LOCK]
variable_unlocked: False
gcode:
	# Only holds the variable above. Set by the startup guard; do not set it yourself.

[gcode_macro _AWD_HOMING_INTERLOCK]
gcode:
	{% if not printer["gcode_macro _AWD_LOCK"].unlocked %}
		{action_raise_error("RatOS AWD: homing is locked until the front motor directions are commissioned and recorded, and the startup guard has passed. Steps: ${awdCommissioningUrl}")}
	{% endif %}

# Runs as early as possible on purpose and needs nothing from RATOS_INIT, so it does not wait for it.
[delayed_gcode _AWD_STARTUP_GUARD]
initial_duration: 0.1
gcode:
	{% set settings = printer.configfile.settings %}
	{% set problems = [] %}
	{% for front, rear in [("stepper_x1", "stepper_x"), ("stepper_y1", "stepper_y")] %}
		{% for key in ["rotation_distance", "microsteps", "full_steps_per_rotation", "gear_ratio"] %}
			{% if settings[front].get(key)|string != settings[rear].get(key)|string %}
				{% set _ = problems.append("[%s] and [%s] drive the same belt but have a different %s (%s vs %s)." % (front, rear, key, settings[front].get(key), settings[rear].get(key))) %}
			{% endif %}
		{% endfor %}
	{% endfor %}
	{% set expected = printer["gcode_macro _AWD_WIRING"].expected %}
	{% set verified = printer["gcode_macro _AWD_DIRECTIONS_VERIFIED"].wiring %}
	{% if verified != "" and verified != expected %}
		{% set _ = problems.append("The front motor directions were verified for '%s', but the motors are now on '%s'. In printer.cfg set variable_wiring to an empty string in [gcode_macro _AWD_DIRECTIONS_VERIFIED] and redo the commissioning steps: ${awdCommissioningUrl}" % (verified, expected)) %}
	{% endif %}
	{% if problems|length > 0 %}
		{action_emergency_stop("RatOS AWD: " ~ problems|join(" "))}
	{% elif verified == "" %}
		{action_respond_info("RatOS AWD: commissioning is not finished, so homing is locked. Steps: ${awdCommissioningUrl}")}
	{% else %}
		SET_GCODE_VARIABLE MACRO=_AWD_LOCK VARIABLE=unlocked VALUE=True
	{% endif %}
`;

export const template = async (config: PrinterConfiguration, helper: KlipperConfigHelper) => {
	validateAwdConfig(config);
	return (await tridentTemplate(config, helper)) + startupGuard(config, helper);
};

const commissioning = (config: PrinterConfiguration, helper: KlipperConfigHelper) => `
#############################################################################################################
### LDO CNC AWD (EXPERIMENTAL, NOT TESTED ON HARDWARE): COMMISSIONING. READ THIS BEFORE THE FIRST MOVE.
### Two motors drive each belt. A front motor turning the wrong way fights its rear partner and can strip the
### belt, the pulley teeth or the motor. Their directions depend on your wiring, so they are not guessed:
### RatOS.cfg and the sections below use a placeholder pin, and Klipper will not start until you set dir_pin
### in [stepper_x1] and [stepper_y1] here. Do this again after any change to the motor wiring. If the
### configurator moves a motor to other pins, the startup guard in RatOS.cfg stops Klipper until you do.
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
###    fighting: send M112 at once, power off and start again at step 1 (loosen the front pulleys first).
###    Low current and M112 limit the damage; they do not prevent it. If it glides, try G1 X-5, G1 Y5 and
###    G1 Y-5 the same way, then G90 and FIRMWARE_RESTART.
### 7) Homing is locked until the directions are recorded. Set variable_wiring below to the board and pins
###    you verified, save and FIRMWARE_RESTART:
###      ${awdWiring(config, helper)}
###    (the same value as variable_expected in [gcode_macro _AWD_WIRING] in RatOS.cfg). The startup guard unlocks
###    homing only while this matches the generated pins.
### 8) Homing path. The X and Y endstops are at the maximum (right and rear), and this printer homes Y first.
###    G28 homes Y to the rear and moves Y back to the middle, then homes X to the right along that line and moves
###    X back to the middle, then homes Z in the middle. With the motors off (M84), put the toolhead in the middle
###    and move it by hand the same way: rear to the Y endstop, back to the middle, right to the X endstop, back
###    to the middle. Stop at the first thing it touches and fix it. Press each X and Y endstop by hand and check
###    QUERY_ENDSTOPS reports it triggered. While Z is not homed, each G28 lifts Z by the z_hop in [ratos_homing]
###    (the bed moves down; 15 mm by default, 25 mm with Klicky or Euclid), and the three commands below can do that
###    three times: check the bed can move down at least three times z_hop plus a margin (50 mm, or 80 mm) first.
###    Then, with the toolhead in the middle and a hand on the power switch, run G28 Y, then G28 X, then a full
###    G28, without M84 in between (each axis homes and returns to the middle).
#############################################################################################################
[gcode_macro _AWD_DIRECTIONS_VERIFIED]
variable_wiring: ""
gcode:
	# Only holds the variable above.
`;

export const initialPrinterCfg = (config: PrinterConfiguration, helper: KlipperConfigHelper) =>
	makeInitialPrinterCfg({
		notes: commissioning(config, helper),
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
