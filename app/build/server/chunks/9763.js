"use strict";exports.id=9763,exports.ids=[9763],exports.modules={14397:(e,t,o)=>{o.r(t),o.d(t,{awdCommissioningUrl:()=>a,awdWiring:()=>awdWiring,initialPrinterCfg:()=>initialPrinterCfg,template:()=>template,validateAwdConfig:()=>validateAwdConfig});var i=o(65692),r=o(88841);let n=[[i.po.x1,i.po.x],[i.po.y1,i.po.y]],validateAwdConfig=e=>{let t=[];for(let o of e.toolheads)("sensorless"===o.xEndstop.id||"sensorless"===o.yEndstop.id)&&t.push("Sensorless X/Y homing has not been verified with two motors on each belt. Use physical X and Y endstops.");for(let[o,i]of n){let r=e.rails.find(e=>e.axis===o),n=e.rails.find(e=>e.axis===i);if(null==r||null==n){t.push(`The AWD Trident needs both stepper_${i} and stepper_${o}.`);continue}let s=[["motor",r.stepper.id,n.stepper.id],["rotation distance",r.rotationDistance,n.rotationDistance],["microsteps",r.microstepping,n.microstepping],["full steps per rotation",r.stepper.fullStepsPerRotation,n.stepper.fullStepsPerRotation],["gear ratio",r.gearRatio??null,n.gearRatio??null]];for(let[e,r,n]of s)r!==n&&t.push(`stepper_${o} and stepper_${i} drive the same belt and must have the same ${e} (${r} vs ${n}).`)}if(t.length>0)throw Error(`Voron Trident AWD: ${[...new Set(t)].join(" ")}`)},s=(0,r.makeTemplate)({unverifiedDirections:[i.po.x1,i.po.y1]}),awdWiring=(e,t)=>[e.controlboard.id,...[i.po.x,i.po.x1,i.po.y,i.po.y1].map(e=>`${e}=${t.getRailPinValue(e,"_step_pin")}/${t.getRailPinValue(e,"_dir_pin")}`)].join(" "),a="https://github.com/jpapiez/RatOS-configurator/blob/v2.1.x-mainline/README.md, section 'Commissioning the LDO CNC AWD kit'",startupGuard=(e,t)=>`
#############################################################################################################
### LDO CNC AWD STARTUP GUARD
#############################################################################################################
[gcode_macro _AWD_WIRING]
# The board and step/dir pins this file was generated for.
variable_expected: "${awdWiring(e,t)}"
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
		{action_raise_error("RatOS AWD: homing is locked until the front motor directions are commissioned and recorded, and the startup guard has passed. Steps: ${a}")}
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
		{% set _ = problems.append("The front motor directions were verified for '%s', but the motors are now on '%s'. In printer.cfg set variable_wiring to an empty string in [gcode_macro _AWD_DIRECTIONS_VERIFIED] and redo the commissioning steps: ${a}" % (verified, expected)) %}
	{% endif %}
	{% if problems|length > 0 %}
		{action_emergency_stop("RatOS AWD: " ~ problems|join(" "))}
	{% elif verified == "" %}
		{action_respond_info("RatOS AWD: commissioning is not finished, so homing is locked. Steps: ${a}")}
	{% else %}
		SET_GCODE_VARIABLE MACRO=_AWD_LOCK VARIABLE=unlocked VALUE=True
	{% endif %}
`,template=async(e,t)=>(validateAwdConfig(e),await s(e,t)+startupGuard(e,t)),commissioning=(e,t)=>`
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
###      SET_KINEMATIC_POSITION X=${e.size.x/2} Y=${e.size.y/2} Z=10
###      G91
###      G1 X5 F600
###    The toolhead must glide. Grinding, buzzing, a belt jumping teeth or a stalled motor means two motors are
###    fighting: send M112 at once, power off and start again at step 1 (loosen the front pulleys first).
###    Low current and M112 limit the damage; they do not prevent it. If it glides, try G1 X-5, G1 Y5 and
###    G1 Y-5 the same way, then G90 and FIRMWARE_RESTART.
### 7) Homing is locked until the directions are recorded. Set variable_wiring below to the board and pins
###    you verified, save and FIRMWARE_RESTART:
###      ${awdWiring(e,t)}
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
`,initialPrinterCfg=(e,t)=>(0,r.makeInitialPrinterCfg)({notes:commissioning(e,t),steppers:{x1:{directionInverted:!1,directionUnverified:!0,rotationComment:"must match stepper_x"},y1:{directionInverted:!1,directionUnverified:!0,rotationComment:"must match stepper_y"}}})(e,t)}};