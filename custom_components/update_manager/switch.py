"""The master pause switch (CONF_ENABLED) as a switch entity, so it can be
used on dashboards and in automations. It reads and writes the same option
as the panel, through async_apply_options, so both stay in sync."""
from __future__ import annotations

from typing import Any

from homeassistant.components.switch import SwitchEntity
from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers.entity_platform import AddEntitiesCallback

from .const import CONF_ENABLED, DOMAIN
from .coordinator import UpdateManagerCoordinator
from .device import device_info
from .runtime_data import UpdateManagerConfigEntry
from .websocket_api import async_apply_options

PARALLEL_UPDATES = 0


async def async_setup_entry(
    hass: HomeAssistant,
    config_entry: UpdateManagerConfigEntry,
    async_add_entities: AddEntitiesCallback,
) -> None:
    async_add_entities(
        [UpdateManagerEnabledSwitch(hass, config_entry, config_entry.runtime_data.coordinator)]
    )


class UpdateManagerEnabledSwitch(SwitchEntity):
    _attr_should_poll = False
    # unique_id stays f"{DOMAIN}_enabled" so history and customizations
    # survive; __init__.py's _migrate_enabled_switch_entity_id renames the old
    # entity_id.
    _attr_unique_id = f"{DOMAIN}_enabled"
    # The device's unnamed main entity, so its name is just "Update Manager".
    # translation_key is kept for the state icon; a set _attr_name (even None)
    # wins over the translated name.
    _attr_has_entity_name = True
    _attr_name = None
    _attr_translation_key = "enabled"
    # No entity_category: this is the device's main control, not a secondary
    # setting.

    def __init__(self, hass: HomeAssistant, entry: UpdateManagerConfigEntry, coordinator: UpdateManagerCoordinator) -> None:
        self.hass = hass
        self._entry = entry
        self._coordinator = coordinator
        self._attr_device_info = device_info(entry)

    async def async_added_to_hass(self) -> None:
        await super().async_added_to_hass()
        self.async_on_remove(self._coordinator.async_add_listener(self._handle_coordinator_update))

    @callback
    def _handle_coordinator_update(self) -> None:
        if self.hass.is_running:
            self.async_write_ha_state()

    @property
    def is_on(self) -> bool:
        return self._coordinator.master_enabled

    async def async_turn_on(self, **kwargs: Any) -> None:
        await self._async_set(True)

    async def async_turn_off(self, **kwargs: Any) -> None:
        await self._async_set(False)

    async def _async_set(self, enabled: bool) -> None:
        # Same config-entry option the panel's own Settings tab saves
        # (const.py's CONF_ENABLED), so the panel's toggle and this entity
        # never drift: whichever one changes it, the other reads the exact
        # same coordinator.master_enabled/stored option. Persisted first,
        # not just applied in memory, so it survives a restart the same
        # way the panel's own save does.
        options = {**self._entry.options, CONF_ENABLED: enabled}
        self.hass.config_entries.async_update_entry(self._entry, options=options)
        # Applied directly here, awaited, not just left to the config
        # entry's own update_listener (fired as an unawaited background
        # task): same reasoning as websocket_api.py's own
        # _handle_save_settings, this call should reflect the real,
        # already-applied state by the time it returns, not a stale one.
        # Also what fires this entity's own state update, via the
        # coordinator listener registered in async_added_to_hass, no
        # separate self.async_write_ha_state() call needed here.
        await async_apply_options(self.hass, options)
