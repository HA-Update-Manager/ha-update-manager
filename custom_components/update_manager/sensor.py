"""One sensor per status the Updates tab groups by (Ready to update,
Postponed, Skipped, Not installable), each with its count as state, so
automations can trigger on them. update_status.categorize_updates does the
grouping, mirroring the panel's groupUpdates().

One entity per status rather than per update entity, with the per-update
breakdown in attributes. The sensors only read from the shared coordinator."""
from __future__ import annotations

from typing import Any

from homeassistant.components.sensor import SensorEntity
from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers.entity_platform import AddEntitiesCallback

from .const import DOMAIN
from .coordinator import UpdateManagerCoordinator
from .device import device_info
from .install_manager import InstallManager
from .rollout_manager import RolloutManager
from .runtime_data import UpdateManagerConfigEntry
from .update_status import STATUSES, categorize_updates, icon_for_status

PARALLEL_UPDATES = 0


async def async_setup_entry(
    hass: HomeAssistant,
    config_entry: UpdateManagerConfigEntry,
    async_add_entities: AddEntitiesCallback,
) -> None:
    coordinator = config_entry.runtime_data.coordinator
    install_manager = config_entry.runtime_data.install_manager
    rollout_manager = config_entry.runtime_data.rollout_manager
    async_add_entities(
        [UpdateManagerStatusSensor(config_entry, coordinator, status) for status in STATUSES]
        + [
            UpdateManagerNeedsManualActionSensor(config_entry, coordinator, rollout_manager, install_manager),
            UpdateManagerPendingInstallsSensor(config_entry, install_manager),
            UpdateManagerFailedInstallsSensor(config_entry, install_manager),
            UpdateManagerStuckInstallsSensor(config_entry, rollout_manager),
        ]
    )


class UpdateManagerStatusSensor(SensorEntity):
    _attr_should_poll = False
    _attr_native_unit_of_measurement = "updates"
    # has_entity_name with translation_key, so the device page shows "Ready to
    # update" and elsewhere "Update Manager Ready to update".
    _attr_has_entity_name = True

    def __init__(self, entry: UpdateManagerConfigEntry, coordinator: UpdateManagerCoordinator, status: str) -> None:
        self._entry = entry
        self._coordinator = coordinator
        self._status = status
        self._attr_unique_id = f"{DOMAIN}_{status}"
        self._attr_translation_key = status
        self._attr_device_info = device_info(entry)
        self._refresh_from_coordinator()

    async def async_added_to_hass(self) -> None:
        await super().async_added_to_hass()
        self.async_on_remove(self._coordinator.async_add_listener(self._handle_coordinator_update))

    @callback
    def _handle_coordinator_update(self) -> None:
        self._refresh_from_coordinator()
        if self.hass.is_running:
            self.async_write_ha_state()

    @property
    def icon(self) -> str | None:
        """None except for not_installable (see
        update_status.icon_for_status), which falls back to icons.json's
        default."""
        return icon_for_status(self._status, self._attr_native_value)

    def _refresh_from_coordinator(self) -> None:
        bucket = categorize_updates(list(self._coordinator.cache.values())).get(self._status, [])
        self._attr_native_value = len(bucket)
        self._attr_extra_state_attributes = {
            "entities": [
                {
                    "entity_id": u.get("entity_id"),
                    "installed_version": u.get("installed_version"),
                    "latest_version": u.get("latest_version"),
                }
                for u in bucket
            ]
        }


# Its own class rather than another status: it counts the ready updates that
# auto-install won't handle, which needs the auto-install rules and the master
# switch.
class UpdateManagerNeedsManualActionSensor(SensorEntity):
    _attr_should_poll = False
    _attr_native_unit_of_measurement = "updates"
    _attr_has_entity_name = True
    _attr_translation_key = "needs_manual_action"

    def __init__(
        self,
        entry: UpdateManagerConfigEntry,
        coordinator: UpdateManagerCoordinator,
        rollout_manager: RolloutManager,
        install_manager: InstallManager,
    ) -> None:
        self._coordinator = coordinator
        self._rollout_manager = rollout_manager
        self._install_manager = install_manager
        self._attr_unique_id = f"{DOMAIN}_needs_manual_action"
        self._attr_device_info = device_info(entry)
        self._refresh_from_coordinator()

    async def async_added_to_hass(self) -> None:
        await super().async_added_to_hass()
        self.async_on_remove(self._coordinator.async_add_listener(self._handle_coordinator_update))
        # A queued/in-flight entity's own status/auto_install_enabled never
        # changes just because it entered or left the queue, so the
        # coordinator's own listener above never re-fires for that alone --
        # this needs its own, direct subscription to notice it.
        self.async_on_remove(self._rollout_manager.async_add_change_listener(self._handle_coordinator_update))

    @callback
    def _handle_coordinator_update(self) -> None:
        self._refresh_from_coordinator()
        if self.hass.is_running:
            self.async_write_ha_state()

    @property
    def icon(self) -> str | None:
        """Same calm icon at 0 as not_installable."""
        return icon_for_status("needs_manual_action", self._attr_native_value)

    def _refresh_from_coordinator(self) -> None:
        # The set comes from install_manager.py's
        # needs_manual_action_entity_ids, which also keeps manual-only updates
        # out of "Scheduled". This sensor is a thin view over it.
        manual_ids = self._install_manager.needs_manual_action_entity_ids()
        bucket = [u for u in self._coordinator.cache.values() if u["entity_id"] in manual_ids]
        self._attr_native_value = len(bucket)
        self._attr_extra_state_attributes = {
            "entities": [
                {
                    "entity_id": u.get("entity_id"),
                    "installed_version": u.get("installed_version"),
                    "latest_version": u.get("latest_version"),
                }
                for u in bucket
            ]
        }


# Mirrors install_manager.py's own "Scheduled updates" persistent
# notification (self._pending), same reasoning as
# UpdateManagerNeedsManualActionSensor above: a notification is easy to
# miss or dismiss, this is the same picture as a real, automatable entity.
# Reads install_manager directly, not the coordinator: self._pending is
# install_manager's own state, not derived from the coordinator's cache at
# all.
class UpdateManagerPendingInstallsSensor(SensorEntity):
    _attr_should_poll = False
    _attr_native_unit_of_measurement = "updates"
    _attr_has_entity_name = True
    _attr_translation_key = "pending_installs"

    def __init__(self, entry: UpdateManagerConfigEntry, install_manager: InstallManager) -> None:
        self._install_manager = install_manager
        self._attr_unique_id = f"{DOMAIN}_pending_installs"
        self._attr_device_info = device_info(entry)
        self._refresh()

    async def async_added_to_hass(self) -> None:
        await super().async_added_to_hass()
        self.async_on_remove(self._install_manager.async_add_listener(self._handle_update))

    @callback
    def _handle_update(self) -> None:
        self._refresh()
        if self.hass.is_running:
            self.async_write_ha_state()

    def _refresh(self) -> None:
        entities = self._install_manager.pending_entities()
        self._attr_native_value = len(entities)
        self._attr_extra_state_attributes = {"entities": entities}


# Same reasoning as UpdateManagerPendingInstallsSensor above, for
# install_manager.py's own "Failed updates" notification (self._failed).
class UpdateManagerFailedInstallsSensor(SensorEntity):
    _attr_should_poll = False
    _attr_native_unit_of_measurement = "updates"
    _attr_has_entity_name = True
    _attr_translation_key = "failed_installs"

    def __init__(self, entry: UpdateManagerConfigEntry, install_manager: InstallManager) -> None:
        self._install_manager = install_manager
        self._attr_unique_id = f"{DOMAIN}_failed_installs"
        self._attr_device_info = device_info(entry)
        self._refresh()

    async def async_added_to_hass(self) -> None:
        await super().async_added_to_hass()
        self.async_on_remove(self._install_manager.async_add_listener(self._handle_update))

    @callback
    def _handle_update(self) -> None:
        self._refresh()
        if self.hass.is_running:
            self.async_write_ha_state()

    @property
    def icon(self) -> str | None:
        """Same "calm icon once the count is 0" treatment as
        not_installable/needs_manual_action above: a 0 here is exactly
        as reassuring as those."""
        return icon_for_status("failed_installs", self._attr_native_value)

    def _refresh(self) -> None:
        entities = self._install_manager.failed_entities()
        self._attr_native_value = len(entities)
        self._attr_extra_state_attributes = {"entities": entities}


# Like UpdateManagerFailedInstallsSensor, for rollout_manager.py's stuck
# installs (self._stalled), so "Stuck" has a sensor like the other notification
# categories.
class UpdateManagerStuckInstallsSensor(SensorEntity):
    _attr_should_poll = False
    _attr_native_unit_of_measurement = "updates"
    _attr_has_entity_name = True
    _attr_translation_key = "stuck_installs"

    def __init__(self, entry: UpdateManagerConfigEntry, rollout_manager: RolloutManager) -> None:
        self._rollout_manager = rollout_manager
        self._attr_unique_id = f"{DOMAIN}_stuck_installs"
        self._attr_device_info = device_info(entry)
        self._refresh()

    async def async_added_to_hass(self) -> None:
        await super().async_added_to_hass()
        self.async_on_remove(self._rollout_manager.async_add_stalled_listener(self._handle_update))

    @callback
    def _handle_update(self) -> None:
        self._refresh()
        if self.hass.is_running:
            self.async_write_ha_state()

    @property
    def icon(self) -> str | None:
        """Same "calm icon once the count is 0" treatment as
        failed_installs above."""
        return icon_for_status("stuck_installs", self._attr_native_value)

    def _refresh(self) -> None:
        entities = self._rollout_manager.stalled_entities()
        self._attr_native_value = len(entities)
        self._attr_extra_state_attributes = {"entities": entities}
