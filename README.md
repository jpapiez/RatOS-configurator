# RatOS Configurator

This is the repository for the [RatOS](os.ratrig.com) configurator - a 3d printer provisioning application for RatOS with config generation, board identification, provisioning and automatic flashing. 

## This branch: RatOS v2.1.x on mainline Klipper

`v2.1.x-mainline` is RatOS's `v2.1.x` source (`9a820c0`) with the
configurator patches from
[ratos-klipper-update](https://github.com/jpapiez/ratos-klipper-update)
(Obramko's port of RatOS to Klipper v0.14.0) applied as individual
commits, plus this fork's printer and toolboard profiles.

**Klipper it expects:** `jpapiez/klipper` (a fork of `Obramko/klipper`
with the same branch tip), branch `ratos-mainline/v2.1.x`,
commit `74a002d5ceceb0c1e813b3d1e648cb29c364d07b`. That is Klipper
`v0.14.0` (`c9559fa0`) with the six commits RatOS keeps on its own fork
and one fix of ratos-klipper-update's, built from its `klipper/patches`
(see its `klipper/PROVENANCE.md`). `configuration/moonraker.conf` pins it
and `configuration/scripts/klipper-fork-migration.sh` moves a Klipper
checkout over to it. Checkouts set up from `Obramko/klipper` are moved
to `jpapiez/klipper` on the next RatOS update. Migration changes the
`ratos-fork` remote, not `origin`, and leaves the checkout tracking
`ratos-fork/ratos-mainline/v2.1.x`. Moonraker v0.11 treats that as valid
and updates from it, but has no `primary_branch` option to make that
branch official, so a Moonraker recovery of Klipper follows `origin` and
the local `master` branch instead. On the usual install, where `origin`
is Klipper3d, both soft and hard recovery land on Klipper3d's `master`;
run the RatOS update afterwards and the migration puts it back on the
fork at the pinned commit. The configurator alone
does not make a printer run mainline Klipper, and the RatOS modules in
this branch do not load on RatOS's Klipper v0.12 fork.

**Published:** Moonraker updates the configurator from this fork's
`v2.1.x-mainline-deployment` branch, a built copy of this branch. It has
not yet been tested on a printer. No releases or images are made from
this branch.

**Moonraker and Mainsail:** `configuration/moonraker.conf` pins Moonraker
to v0.11.0 (`985c1d0bbeb90bc057d34a232c9dc3b05e0c6c8d`). The RatOS
update moves a Moonraker checkout's `origin` from `Arksine/moonraker` to
`jpapiez/moonraker`, which has the same commits. It only does so if the
fork's `master` can be fetched and contains the pinned commit; otherwise
it leaves `origin` alone. A remote set to anything else is also left
alone. Moonraker updates and recovery clones then come from the fork.
Running `git -C ~/moonraker remote set-url origin https://github.com/Arksine/moonraker.git`
goes back to Arksine only until the next RatOS update, which switches to
the fork again while it passes those checks.

Moonraker v0.11 has no `origin` option for Klipper or itself (it warns
that the option is unparsed), so it reports the forks as unofficial.
That is only an anomaly: updates still work. Both sections set
`report_anomalies: False` to hide it. That also hides the other
anomalies for those two repos, such as a pinned commit that does not
exist or a diverged checkout; they are still written to `moonraker.log`.
Until Moonraker itself is updated, the older Moonraker (v0.9.3) does not
know `report_anomalies` and warns that it is an unparsed option; the
warning is harmless and goes away with v0.11.

The pin only moves Moonraker forward: a checkout that is already newer
is not downgraded by an update. The new pin is read after the RatOS
update and a Moonraker restart, so update RatOS first, then Moonraker.
Before updating Moonraker, note its current commit with
`git -C ~/moonraker rev-parse HEAD`. If Moonraker v0.11 does not start,
roll back over SSH with `git -C ~/moonraker reset --keep <that commit>`
and `sudo systemctl restart moonraker`. `reset --keep` stays on the
`master` branch, so Moonraker can still update, and it refuses rather
than discard local changes. Do not update Moonraker again until the
cause is fixed; the next update moves it forward to the pin again.
Moonraker v0.11 declares Python 3.10 or newer for its package build, but
it started and passed its update checks from source on Python 3.9 (the
Python of older RatOS images) in a desktop test. It has not been run on
a printer yet.

Mainsail stays on `mainsail-crew/mainsail` (currently v2.20.0): Moonraker
updates web clients from release zips, and the zip's own metadata names
`mainsail-crew` as the owner, so pointing it at a fork has no effect.

Patches from ratos-klipper-update that are left out: the web-branches
(`feat/cli-fluidd-versions` with `feat/moonraker-login` and
`feat/configurator-api-login`). Its web patch for the Realtime Analysis
EI shapers is applied.
Without the login branches, the configurator talks to Moonraker without
logging in. Moonraker's `force_logins` is not supported: VAOC and the
Realtime Analysis lose their connection, and the board version check can
read a refused print-state request as a stopped printer.

**Trident users of earlier builds of this fork:** the Trident now follows
VoronDesign's config (X and Y inverted, Z not). Earlier builds had the
opposite defaults. A `printer.cfg` that already exists is kept, but if you
let the configurator overwrite it, check every motor's direction and the
endstops before homing.

**LDO Trident kit (Trident size "300 Cube"):** LDO's Rev. D kit in the
300 mm build, with 280 mm of Z travel: choose the Trident (or the AWD
Trident) and the "300 Cube" size for LDO's Z travel, Z tilt positions and
bed thermistor, with the Trident's default electronics and motors.
Settings saved for the former `ldo-voron-trident` printer load as this
size. LDO's kit uses a Leviathan and a Nitehawk-SB. RatOS has no Nitehawk-SB
definition, and its Nitehawk-36 has the accelerometer on a different pin.
If you choose the Leviathan with your hotend thermistor on a toolboard
(as in LDO's kit) and wired the bed as LDO does, add this to
`printer.cfg`, because RatOS reads the bed on PA1 and does not apply the
Leviathan's 2.2 kΩ thermistor pullup to the bed. Without a toolboard
RatOS puts the hotend thermistor on PA2, so this would clash. Check both
temperature readings at room temperature before heating anything:

```
[heater_bed]
sensor_pin: PA2
pullup_resistor: 2200
```

### Voron Trident with the LDO CNC AWD kit (`voron-trident-awd`)

[LDO's CNC AWD kit](https://github.com/VCProjects/LDO_AWD/tree/main/Voron-Trident)
adds a second motor to each CoreXY belt. This printer is the Trident
(250, 300, 350) with two more motors:

| Klipper section | Position | Same belt as | LDO AWD name |
|---|---|---|---|
| `stepper_x` | rear left | `stepper_x1` | A |
| `stepper_x1` | front right | `stepper_x` | A1 |
| `stepper_y` | rear right | `stepper_y1` | B |
| `stepper_y1` | front left | `stepper_y` | B1 |

VoronDesign's config calls the rear left motor B and the rear right one A;
the kit's README and Klipper's CoreXY notes use the opposite letters. The
table goes by position.

**Experimental, hardware risk.** A front motor turning the wrong way
fights its rear partner and can strip the belt, the pulley teeth or the
motor. Nobody has published a Klipper config for this kit, and the front
motors' direction depends on the wiring, so it is not guessed: both
`RatOS.cfg` and `printer.cfg` get the placeholder
`dir_pin: UNVERIFIED_x1_dir_pin` (and `y1`). Klipper refuses that pin name
and will not start until you set the direction in `printer.cfg`, even when
you convert an existing Trident and keep its old `printer.cfg`. Set it again
after any change to the motor wiring.

`RatOS.cfg` also locks homing. It sets `interlock: _AWD_HOMING_INTERLOCK`
in `[ratos_homing]`, and RatOS's `G28` runs that check before it moves
anything, Z hop included. The check refuses to home until a startup guard has
unlocked it. The guard runs in Klipper after `printer.cfg` overrides are
applied and unlocks homing only when:

- each front motor's `rotation_distance`, `microsteps`,
  `full_steps_per_rotation` and `gear_ratio` match its rear partner's, and
- the board and step/dir pins recorded in `printer.cfg`
  (`[gcode_macro _AWD_DIRECTIONS_VERIFIED] variable_wiring`, set during
  commissioning) match the ones the configurator generated.

A mismatch emergency-stops Klipper. With no record it only reports that
homing is locked. Moving a motor to another driver slot changes the generated
pins, so homing locks again until you recommission. The lock is separate from
the homing method settings, so a `printer.cfg` that sets `homing_x` doesn't
bypass it. Limits: commands that don't home (for example
`SET_KINEMATIC_POSITION`, `FORCE_MOVE` or `STEPPER_BUZZ`) aren't locked, and a
cable rewired on the same slot isn't detected.

The generated `printer.cfg` has the commissioning steps: loosen the front
pulleys, compare the first `STEPPER_BUZZ` stroke of each front motor with
its rear partner, couple the pulleys with LDO's belt tensioning steps,
check the front corners with the motors off, then one short move at a time
at low current with M112 ready (on any fight, power off and restart from
loosening the pulleys), record the verified wiring (which unlocks homing), walk
the homing path by hand, check the endstops, and home Y, then X, then all. The steps are below.

The configurator refuses an AWD config with sensorless X or Y homing (not
verified with two motors per belt) or with front and rear motors on a belt
that differ in motor, rotation distance, microsteps, full steps or gear
ratio.

The board needs eight drivers and `x1` and `y1` pin aliases. On the
default Octopus they are driver 4 (`x1`, shared with the Voron 2.4's
`z3`) and driver 3 (`y1`). The LDO Leviathan has seven drivers and can't
run this printer. Travel is the Trident's; the front motor mounts cost
the front corners some area (with a Stealthburner X 17.8 mm and Y 47.6
mm, per the kit's README), so keep prints out of them.

Not tested on hardware.

#### Commissioning the LDO CNC AWD kit

The generated `printer.cfg` has these steps too. `stepper_x1` is the front
right motor, on the belt of the rear left `stepper_x`; `stepper_y1` is the
front left motor, on the belt of the rear right `stepper_y`.

1. Power off. Loosen the grub screws of both front drive pulleys. Each pulley
   must spin freely on its shaft without turning the shaft, and stay in line
   with the belt.
2. Set a provisional `dir_pin: x1_dir_pin` in `[stepper_x1]` and
   `dir_pin: y1_dir_pin` in `[stepper_y1]` in `printer.cfg`. Save, power on.
3. Run `STEPPER_BUZZ STEPPER=stepper_x` and watch which way the loose front
   right pulley turns on the first stroke. Run
   `STEPPER_BUZZ STEPPER=stepper_x1` and watch which way the front right
   shaft turns on the first stroke. Watch both from the same side. They must
   match; if not, toggle the `!` on `[stepper_x1]` `dir_pin`, run
   `FIRMWARE_RESTART` and buzz both again. Repeat with `stepper_y` (front left
   pulley) and `stepper_y1` (front left shaft).
4. Power off. Couple the front pulleys with LDO's belt tensioning steps
   ([VCProjects/LDO_AWD](https://github.com/VCProjects/LDO_AWD/tree/main/Voron-Trident),
   "Belt Tensioning").
5. With the motors off (`M84`), push the toolhead by hand into both front
   corners and along the front. It must not touch the front motor mounts.
   Keep mesh, Z tilt, purge and park positions clear of those areas.
6. Push the toolhead to the middle, clear the bed and check that
   `QUERY_ENDSTOPS` shows all open. Then send one line at a time:
   `SET_TMC_CURRENT STEPPER=<name> CURRENT=0.3` for each of `stepper_x`,
   `stepper_x1`, `stepper_y` and `stepper_y1`; `DUMP_TMC` on `stepper_x1`
   and `stepper_y1` to check it took effect;
   `SET_KINEMATIC_POSITION X=<half X> Y=<half Y> Z=10`; `G91`; `G1 X5 F600`.
   The toolhead must glide. Grinding, buzzing, a belt jumping teeth or a
   stalled motor means two motors are fighting: send `M112`, power off and
   start again at step 1. If it glides, try `G1 X-5`, `G1 Y5` and `G1 Y-5` the
   same way, then `G90` and `FIRMWARE_RESTART`.
7. Copy `variable_expected` from `[gcode_macro _AWD_WIRING]` in `RatOS.cfg`
   into `variable_wiring` in `[gcode_macro _AWD_DIRECTIONS_VERIFIED]` in
   `printer.cfg` (add the section if it isn't there, with an empty `gcode:`
   line under the variable). Save and run `FIRMWARE_RESTART`. This unlocks
   homing.
8. The X and Y endstops are at the maximum (right and rear), and this printer
   homes Y first. `G28` homes Y to the rear and moves Y back to the middle,
   then homes X to the right along that line and back to the middle, then
   homes Z in the middle. With the motors off, put the toolhead in the middle
   and move it by hand the same way. Stop at the first thing it touches and
   fix it. Press each X and Y endstop by hand and check that `QUERY_ENDSTOPS`
   reports it triggered. While Z isn't homed, each `G28` lifts Z by the
   `z_hop` in `[ratos_homing]` (the bed moves down; 15 mm by default, 25 mm
   with Klicky or Euclid), and the three commands below can do that three
   times, so check the bed can move down at least three times `z_hop` plus a
   margin first (50 mm, or 80 mm with Klicky or Euclid). Then, with the
   toolhead in the middle and a hand on the power switch, run `G28 Y`, then
   `G28 X`, then a full `G28`, without `M84` in between (each axis homes and
   returns to the middle).


## Contributing

All non-hotfix pull requests (meaning additions, enhancements and features) should be submitted against the `development` branch.
Bug fixes should be submitted against the v2.x branch and subseqently merged into `development`.

## Local setup

### Requirements

This thing still need to be dockerized (PR's welcome), but will run on any linux based machine with the following prerequisites:

* Linux or WSL
* VSCode
* Node v20.x (i prefer managing this with [nvm](https://github.com/nvm-sh/nvm?tab=readme-ov-file#installing-and-updating))
* [PNPM](https://pnpm.io/installation)

Most bash scripts will assume user `pi` exists. Needs fixing, fortunately  you don't need them for most work.

### Installation

The `RatOS-configuration` has been incorporated into `RatOS-configurator` (the so-called "monorepo" update), so the `RatOS-configuration` repo is no longer used and should not be cloned. The correct development environment installation process for the monorepo setup is not fully documented yet.

Clone repositories
```bash
mkdir RatOS-dev && cd RatOS-dev
mkdir -p printer_data/ratos
mkdir -p printer_data/logs
mkdir -p printer_data/config
git clone git@github.com:Rat-OS/RatOS-configurator.git
# External dependencies
git clone git@github.com:klipper3d/klipper.git
git clone git@github.com:Arksine/moonraker.git
# Configuration repo ** SEE MONOREPO NOTE ABOVE **
ln -s /home/myuser/RatOS-dev/RatOS-configurator/configuration /home/myuser/RatOS-dev/printer_data/config/RatOS
#cd printer_data/config
#git clone git@github.com:Rat-OS/RatOS-configuration.git RatOS
#cd ../..
```

Install dependencies
```bash
cd RatOS-configurator/src
pnpm install
```

Copy environment constants and define paths in .env.local
```bash
cp .env .env.local
cd ..
# Start vscode
code .
```

Edit .env.local and modify the paths to match your setup ie:
```
RATOS_CONFIGURATION_PATH=/home/myuser/RatOS-dev/printer_data/config/RatOS
KLIPPER_CONFIG_PATH=/home/myuser/RatOS-dev/printer_data/config
RATOS_SCRIPT_DIR=/home/myuser/RatOS-dev/RatOS-configurator/src/scripts
KLIPPER_DIR=/home/myuser/RatOS-dev/klipper
KLIPPER_ENV=/home/myuser/RatOS-dev/klippy-env
MOONRAKER_DIR=/home/myuser/RatOS-dev/moonraker
LOG_FILE=/home/myuser/RatOS-dev/printer_data/logs/ratos-configurator.log
RATOS_DATA_DIR=/home/myuser/RatOS-dev/printer_data/ratos
NEXT_PUBLIC_KLIPPER_HOSTNAME=hostnameofrunningtestprinter.local
RECOIL_DUPLICATE_ATOM_KEY_CHECKING_ENABLED=false
```
NOTE: for modern monorepo setups, the following change to the above is at least partially functional:
```
RATOS_CONFIGURATION_PATH=/home/myuser/RatOS-dev/RatOS-configurator/configuration
```

It may also be necessary to create .env.test.local:
```bash
cd RatOS-configurator/src
cp .env.local .env.test.local
```

The `NEXT_PUBLIC_KLIPPER_HOSTNAME` variable is used by the frontend to connect to moonraker and klipper, those need to be real. The RatOS configurator will save configuration to the database on the moonraker instance running on that host.

You can try and run klipper and moonraker locally (i have not gone down this path yet).

### (Optional) link the RatOS cli binary (commands only work when dev server is running)
```bash
sudo ln -s "/home/myuser/RatOS-dev/RatOS-configurator/src/bin/ratos" "/usr/local/bin/ratos"
sudo chmod a+x "/usr/local/bin/ratos"
```
You should no be able to run the `ratos` cli command.

### Developing

in `RatOS-dev/RatOS-configurator/src` you can run

* `pnpm run dev` to run the development server
* `pnpm run test` to run the tests
* `pnpm run typecheck` to run typechecking
* `pnpm run lint` to run linting

### Testing Deployments with Deployment Branches

RatOS-Configurator currently uses deployment branches to release and publish
the compiled RatOS-configurator app. There is a utility script
at `./scripts/create-local-deployment.sh` that will automatically
create a local deployment branch derived from you current working branch
and directory.

The script can be run from any directory in the RatOS-configurator repo, and **it will create a new directory
in the RatOS-Configurator's parent directory**

*Note: This script is for development purposes only, and may not
produce the same final output in your deployment branch that would
be created in the official release/publish workflow*.

```console
cd /path/to/RatOS-configurator
./scripts/create-local-deployment.sh
```

This will:

- create a new worktree with a folder named `configurator-deployment-worktrees/<current-branch>-deployment`. The `configurator-deployment-worktrees` will be in the same parent directory as your `RatOS-configurator` repo.
- run install and build commands on the worktree
- remove uneeded files in the deployment branch
- rename folders to match deployment usage on ratos

#### Publishing the test Deployment branch

The `create-local-deployment` uses [`git worktree`](https://git-scm.com/docs/git-worktree) to create your
deployment branch in a separate working directory. This allows you
to keep both your current branch, and the deployment branch
checked out simultaneously.

To commit, cd into the worktree, and use `git push -u <remote> <branch>`.

## Help and support

Please use the unofficial Rat Rig discord for help and support. Only create an issue if you have found a bug and can describe how to reproduce it, feature requests and discussions should happen in the #ratos-development channel on discord.

<a href="http://discord.gg/ratrig" target="_blank" rel="noopener noreferrer" style="margin-left: 5px;"><img src="https://img.shields.io/discord/582187371529764864?color=%235865F2&amp;label=discord&amp;logo=discord&amp;logoColor=white&amp;style=flat" alt="discord"></a>
