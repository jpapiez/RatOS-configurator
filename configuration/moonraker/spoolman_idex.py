# Charges the second spool in the copy and mirror mode of IDEX printers
#
# This file may be distributed under the terms of the GNU GPLv3 license.
#
# Moonraker's [spoolman] charges the active spool with what the active
# extruder feeds. In copy and mirror mode the other extruder feeds the same
# length, because RatOS links its motor to the active extruder. This component
# charges that length to the other toolhead's spool. It never changes the
# active spool; a macro has to do that on a tool change.
#
# moonraker.conf needs an empty [spoolman_idex] section next to [spoolman], and
# the macros T0 and T1 need a variable_spool_id.

from __future__ import annotations
from typing import TYPE_CHECKING, Any, Dict, Optional

if TYPE_CHECKING:
    from ..confighelper import ConfigHelper
    from .klippy_apis import KlippyAPI
    from .spoolman import SpoolManager

MACROS = {"extruder": "gcode_macro T0", "extruder1": "gcode_macro T1"}


class SpoolmanIdex:
    def __init__(self, config: ConfigHelper) -> None:
        self.server = config.get_server()
        if not config.has_section("spoolman"):
            raise config.error("[spoolman_idex] needs [spoolman]")
        self.spoolman: SpoolManager = self.server.load_component(
            config, "spoolman")
        self.klippy_apis: KlippyAPI = self.server.lookup_component(
            "klippy_apis")
        self.status: Dict[str, Dict[str, Any]] = {}
        self.highest_epos: float = 0.
        self.server.register_event_handler(
            "server:klippy_ready", self._handle_klippy_ready)

    async def _handle_klippy_ready(self) -> None:
        objects: Dict[str, Any] = {"toolhead": ["position", "extruder"]}
        for extruder, macro in MACROS.items():
            objects[extruder] = ["motion_queue"]
            objects[macro] = ["spool_id"]
        self.status = await self.klippy_apis.subscribe_objects(
            objects, self._handle_status_update)
        self.highest_epos = self.status["toolhead"]["position"][3]

    def _handle_status_update(
        self, status: Dict[str, Dict[str, Any]], _: float
    ) -> None:
        # The length was fed before this update, so look at the state before it
        extruder = self.status["toolhead"]["extruder"]
        spool_id = self._get_second_spool(extruder)
        for name, fields in status.items():
            if name in self.status:
                self.status[name].update(fields)
        toolhead = self.status["toolhead"]
        epos: float = toolhead["position"][3]
        # The same rules as in Moonraker's component
        if toolhead["extruder"] != extruder:
            self.highest_epos = epos
        elif epos > self.highest_epos:
            if spool_id is not None:
                self.spoolman._add_extrusion(
                    spool_id, epos - self.highest_epos)
            self.highest_epos = epos

    def _get_second_spool(self, active_extruder: str) -> Optional[int]:
        """The spool that is used too, but that Moonraker doesn't charge."""
        for extruder, macro in MACROS.items():
            queue = self.status.get(extruder, {}).get("motion_queue")
            if extruder != active_extruder and queue == active_extruder:
                break
        else:
            return None
        spool_id = self.status.get(macro, {}).get("spool_id")
        # Fluidd makes the spool of either toolhead the active one here
        if spool_id is not None and spool_id == self.spoolman.spool_id:
            active_macro = MACROS.get(active_extruder, "")
            spool_id = self.status.get(active_macro, {}).get("spool_id")
        return spool_id if isinstance(spool_id, int) else None


def load_component(config: ConfigHelper) -> SpoolmanIdex:
    return SpoolmanIdex(config)
