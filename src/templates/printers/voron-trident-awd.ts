import { KlipperConfigHelper } from '@/server/helpers/klipper-config';
import { PrinterConfiguration } from '@/zods/printer-configuration';
import { makeInitialPrinterCfg } from '@/templates/printers/voron-trident';

export { template } from '@/templates/printers/voron-trident';

const commissioning = (config: PrinterConfiguration) => `
#############################################################################################################
### LDO CNC AWD: COMMISSIONING. READ THIS BEFORE THE FIRST MOVE.
### Two motors drive each belt. A front motor turning the wrong way fights its rear partner and can strip the
### belt, the pulley teeth or the motor. The front motors' directions are not known in advance, so they are not
### guessed: Klipper will not start until you set dir_pin in [stepper_x1] and [stepper_y1] below.
###   stepper_x1 = front right motor, on the belt of the rear left stepper_x (the kit's A1 and A)
###   stepper_y1 = front left motor, on the belt of the rear right stepper_y (the kit's B1 and B)
### 1) Power off. Loosen the grub screws of both front drive pulleys, so the front motors turn without the belts.
### 2) Set a provisional dir_pin: x1_dir_pin in [stepper_x1], y1_dir_pin in [stepper_y1]. Save and restart.
### 3) Buzz one motor at a time:
###      STEPPER_BUZZ STEPPER=stepper_x    -> the belt moves; note which way the loose front right pulley turns
###      STEPPER_BUZZ STEPPER=stepper_x1   -> the front right shaft must turn the same way; if not, toggle the !
###      STEPPER_BUZZ STEPPER=stepper_y    -> note which way the loose front left pulley turns
###      STEPPER_BUZZ STEPPER=stepper_y1   -> the front left shaft must turn the same way; if not, toggle the !
###    Restart after every change and buzz again until all four agree.
### 4) Tighten the front pulley grub screws as in the kit's belt tensioning steps (motors enabled, so the four
###    motors sit on a full step), not on the flat of a D-cut shaft.
### 5) Short move at low current. Clear the bed, push the toolhead to the middle by hand, then run:
###      SET_TMC_CURRENT STEPPER=stepper_x CURRENT=0.3     (and the same for stepper_x1, stepper_y, stepper_y1)
###      SET_KINEMATIC_POSITION X=${config.size.x / 2} Y=${config.size.y / 2} Z=10
###      G91
###      G1 X10 F600
###      G1 X-10 F600
###      G1 Y10 F600
###      G1 Y-10 F600
###      G90
###    The toolhead must glide. Grinding, buzzing, a belt jumping teeth or a stalled motor means two motors are
###    fighting: send M112 at once and go back to step 3.
###    Then FIRMWARE_RESTART to restore the currents and forget the made-up position.
### 6) Home and check the endstops as usual. With a Stealthburner, keep out of the front corners
###    (about X 17.8 mm and Y 47.6 mm per the kit's README).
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
