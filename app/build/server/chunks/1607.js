"use strict";exports.id=1607,exports.ids=[1607],exports.modules={71607:(e,s,i)=>{i.r(s),i.d(s,{sensorlessXTemplate:()=>sensorlessXTemplate,sensorlessYTemplate:()=>sensorlessYTemplate});var r=i(65692);let sensorlessXTemplate=(e,s,i)=>`
# Sensorless homing.
#
# Tune the sensorless_x_current variable and the SGTHRS/SGT value in this file untill you get reliable homing.
# Beware of false instant triggering which can make it look like the homing procedure is skipping an axis, when in fact it's not.
# This is especially true for the Y axis on CoreXY machines.
#
# Read the klipper documentation for more info: https://www.klipper3d.org/TMC_Drivers.html#sensorless-homing
#
# Note: if your board has diag jumpers, you would need to insert them for the specific drivers you want to use for sensorless homing on.
# Note: Sensorless homing does NOT work if you drivers have a missing DIAG pins.    
# Check https://www.klipper3d.org/TMC_Drivers.html#sensorless-homing for tuning instructions.

[${s.getAxisDriverSectionName(r.po.x)}]
${s.getAxisDriverDiagConfig(r.po.x)}
${i?"# Printer has a pretuned sensorless homing config, uncomment the next line to override it":""}
${i?"#":""}${s.getAxisDriverStallGuardThreshold(r.po.x,.5)}

[${s.getAxisStepperName(r.po.x)}]
endstop_pin: ${s.getAxisVirtualEndstop(r.po.x)}
homing_retract_dist: 0

[gcode_macro RatOS]
variable_homing_x: "sensorless"
${i?"# Printer has a pretuned sensorless homing config, uncomment the next line to override it":""}
${i?"#":""}variable_sensorless_x_current: ${s.getAxisDriverHomingCurrent(r.po.x,.35)}
`,sensorlessYTemplate=(e,s,i)=>`
# Sensorless homing.
#
# Tune the current variable and the SGTHRS value in the included file(s) untill you get reliable homing.
# Beware of false instant triggering which can make it look like the homing procedure is skipping an axis, when in fact it's not.
# This is especially true for the Y axis on CoreXY machines.
#
# Read the klipper documentation for more info: https://www.klipper3d.org/TMC_Drivers.html#sensorless-homing
#
# Note: if your board has diag jumpers, you would need to insert them for the specific drivers you want to use for sensorless homing on.
# Note: Sensorless homing does NOT work if you drivers have a missing DIAG pins.
# Check https://www.klipper3d.org/TMC_Drivers.html#sensorless-homing for tuning instructions.

[${s.getAxisDriverSectionName(r.po.y)}]
${s.getAxisDriverDiagConfig(r.po.y)}
${i?"# Printer has a pretuned sensorless homing config, uncomment the next line to override it":""}
${i?"#":""}${s.getAxisDriverStallGuardThreshold(r.po.y,.5)}

[stepper_y]
endstop_pin: ${s.getAxisVirtualEndstop(r.po.y)}
homing_retract_dist: 0

[gcode_macro RatOS]
variable_homing_y: "sensorless"
${i?"# Printer has a pretuned sensorless homing config, uncomment the next line to override it":""}
${i?"#":""}variable_sensorless_y_current: ${s.getAxisDriverHomingCurrent(r.po.y,.51)}
`}};