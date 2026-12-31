"""Which disruption tier an update entity belongs to, for
rollout_manager.py's tier gate, so that "Update all" doesn't restart Core
while something else is still installing. The tiers follow HA Core's and
Supervisor's own update code:

- "safe": everything else, never held back. Core's own install briefly waits
  for one that is already running, because the backup Core takes before
  updating can cut it short.

- "firmware": device_class "firmware" outside ZHA. These flash from their
  own process (an add-on or the device itself), so a Core restart doesn't
  touch them.

- "os": the install only writes the inactive partition; the reboot is a
  separate user action, so there is nothing to gate.

- "host_firmware": Raspberry Pi and Yellow firmware (translation key
  "rpi_firmware"). Like "os", it is written through Supervisor and takes
  effect on the next reboot.

- "supervisor": restarts only its own container. Core and OS updates need it
  to be current first; rollout_manager.py's _pending_supervisor_entity
  enforces that separately.

- "zha_firmware": firmware on a ZHA network. ZHA runs inside Core's process,
  so a Core restart would cut an OTA transfer off. Zigbee2MQTT stays in
  "firmware".

- "core": restarts Core's whole process. Only "core" and "zha_firmware"
  share a resource, so they are the only gated tiers (FIRST_GATED_RANK)."""
from __future__ import annotations

from homeassistant.core import HomeAssistant
from homeassistant.helpers import entity_registry as er

from .coordinator import home_assistant_component_for_entity
from .zigbee import is_zha_entity

TIER_ORDER = ("safe", "firmware", "os", "host_firmware", "supervisor", "zha_firmware", "core")
TIER_RANK = {tier: rank for rank, tier in enumerate(TIER_ORDER)}

# "zha_firmware" and "core" are the only two tiers left in the gated
# group, the only pair confirmed to genuinely share a resource (Core's
# own process). See each tier's own entry above for the full reasoning
# behind every other tier, including "os"/"host_firmware"/"supervisor",
# landing below this cutoff instead, exempt from ever being held back by
# rollout_manager.py's tier gate, however much other work is running.
# "os"/"core" still wait on Supervisor specifically when it has a real
# update pending, and any two Zigbee devices on the same network still
# pace one at a time, but both of those are separate mechanisms
# (_pending_supervisor_entity, the Zigbee-network queue), not this one.
FIRST_GATED_RANK = TIER_RANK["zha_firmware"]


def tier_for_entity(hass: HomeAssistant, entity_id: str) -> str:
    """Server side only, so the gate reaches the same answer with any client
    or none (auto-install). Core, Supervisor and OS detection comes from
    coordinator.py, whose names match these tiers."""
    entry = er.async_get(hass).async_get(entity_id)
    component = home_assistant_component_for_entity(hass, entity_id, entry=entry)
    if component is not None:
        return component
    if entry is not None and entry.translation_key == "rpi_firmware":
        return "host_firmware"
    state = hass.states.get(entity_id)
    if state is not None and state.attributes.get("device_class") == "firmware":
        return "zha_firmware" if is_zha_entity(hass, entity_id) else "firmware"
    return "safe"
