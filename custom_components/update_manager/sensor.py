"""One sensor per status the Updates tab itself groups by -- Ready to
update, Postponed, Skipped, Not installable -- replacing the
single UpdateManagerSummarySensor (direct user feedback, 2026-08-07: "State
1 zegt niks" -- a lone summary sensor's state was just a bare "ready" count
with everything else buried in attributes, not something you could point an
automation's numeric_state trigger at for, say, "notify me when something's
Skipped"). update_status.categorize_updates does the actual grouping,
mirroring the panel JS's own groupUpdates() exactly (see that module's own
docstring for the shared precedence rule).

Still one entity per *status*, not one per `update.*` entity -- a large
instance can easily have 100+ update entities, which would otherwise mean
100+ near-useless extra entities for what's fundamentally 5 overviews (see
the original summary sensor's own reasoning, carried over unchanged). State
is each bucket's own count; the per-update breakdown (entity_id, version
jump) lives in that one sensor's own attributes.

Reads from the shared UpdateManagerCoordinator (coordinator.py) rather than
computing anything itself -- these are a cheap, read-only view on top of
that shared computation, not its source.
"""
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
    # has_entity_name + translation_key -- quality-scale has-entity-name/
    # entity-translations. Combined with device_info below, each entity's
    # own friendly name (e.g. "Ready to update", from translations/en.json)
    # reads as "Update Manager Ready to update" wherever HA shows the full
    # device+entity name, and just "Ready to update" on the device's own
    # page -- no hand-written "Update Manager " prefix needed here.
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
        """None for every status except not_installable (see
        update_status.py's own icon_for_status docstring) -- returning None
        here falls straight back to icons.json's own translated default,
        exactly the icon this entity would show without this property
        existing at all."""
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


# Its own class, not a sixth entry folded into STATUSES/categorize_updates
# above: "ready" there answers "what's ready", this answers a genuinely
# different question -- "of what's ready, how much is actually mine to deal
# with" -- needing inputs (auto-install rules, the master pause switch)
# categorize_updates has no reason to know about. Direct user feedback,
# 2026-08-15: "Ready to update" mixes in everything auto-install is about
# to handle on its own, undercutting its value as "how much do I actually
# need to do myself right now."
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
        """Same "calm icon once the count is 0" treatment as
        not_installable above (see update_status.py's own icon_for_status
        docstring) -- a 0 here is exactly as reassuring as that one."""
        return icon_for_status("needs_manual_action", self._attr_native_value)

    def _refresh_from_coordinator(self) -> None:
        # install_manager.py's own needs_manual_action_entity_ids: moved
        # there, 2026-12-26, since pending_entities/_refresh_pending_
        # notification need this exact same set too (to keep a manual-only
        # entity out of "Scheduled"), and InstallManager already holds
        # every input that computation needs. This sensor is now just a
        # thin, JSON-friendly view over it, same as
        # UpdateManagerPendingInstallsSensor/UpdateManagerFailedInstallsSensor
        # already are over install_manager's own other sets.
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


# Same reasoning as UpdateManagerFailedInstallsSensor above, for
# rollout_manager.py's own "didn't finish"/Stuck notification (self._stalled)
# -- added alongside the Notifications settings feature (2026-12-26) so
# "Stuck" has the same sensor-backed, automatable picture Scheduled/Failed/
# Needs manual install already had, rather than being the one category with
# no sensor mirror at all. Reads rollout_manager directly, same as
# UpdateManagerPendingInstallsSensor/UpdateManagerFailedInstallsSensor read
# install_manager: self._stalled is rollout_manager's own state, not derived
# from the coordinator's cache.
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
