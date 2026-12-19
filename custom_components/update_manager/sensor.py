"""One sensor per status the Updates tab itself groups by -- Ready to
update, Postponed, Discouraged, Skipped, Not installable -- replacing the
single UpdateManagerSummarySensor (direct user feedback, 2026-08-07: "State
1 zegt niks" -- a lone summary sensor's state was just a bare "ready" count
with everything else buried in attributes, not something you could point an
automation's numeric_state trigger at for, say, "notify me when something's
Discouraged"). update_status.categorize_updates does the actual grouping,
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

from .announcer import needs_manual_action
from .const import DOMAIN
from .coordinator import UpdateManagerCoordinator
from .device import device_info
from .install_manager import InstallManager, auto_install_rules_from_options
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
        """None for every status except blocked/not_installable (see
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
        self._entry = entry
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
        """Same "calm icon once the count is 0" treatment as blocked/
        not_installable above (see update_status.py's own icon_for_status
        docstring) -- a 0 here is exactly as reassuring as those two."""
        return icon_for_status("needs_manual_action", self._attr_native_value)

    def _refresh_from_coordinator(self) -> None:
        # self._entry.options read fresh here, not cached at __init__ time:
        # a settings save re-applies rules in place (see websocket_api.py's
        # own async_apply_options) without reloading this platform, but
        # does call coordinator.async_update_rules -> _fire_listeners(),
        # which is exactly what triggers this method to run again -- so a
        # freshly-read value here is all that's needed to stay in sync, no
        # separate listener of its own required.
        ready = categorize_updates(list(self._coordinator.cache.values())).get("ready", [])
        rules = auto_install_rules_from_options(self._entry.options)
        bucket = [
            u
            for u in ready
            # Already in motion (queued behind a sibling, or genuinely the
            # one being dispatched right now), same "is_queued or
            # is_in_flight" pair install_manager.py's own three-guard
            # pattern already checks before ever re-evaluating an entity.
            # A manually-dispatched (Update All) Zigbee queue entry has
            # auto_install_enabled=False (it was never eligible by the usual
            # rules, that's why it was dispatched manually in the first
            # place), so needs_manual_action below read it as still needing
            # a click the entire time it sat in the queue, confirmed live
            # 2026-11-08, when there was genuinely nothing left to do.
            # Direct indexing, not .get(): entity_id/status/version_size
            # are always set on every coordinator.cache entry (see that
            # module's own cache-shape comment), never actually missing --
            # .get()'s own Optional return type was the only reason mypy
            # flagged these three as possibly None.
            if not (self._rollout_manager.is_queued(u["entity_id"]) or self._rollout_manager.is_in_flight(u["entity_id"]))
            # needs_manual_action alone only reflects the *configured* rules
            # (size/whitelist/trusted-vote); it has no way to know a version
            # that was otherwise eligible got its one scheduled install
            # cancelled afterward (AI safety check, or a plain manual
            # cancel) -- either way nothing is actually going to install it
            # now, so it belongs in this bucket too.
            and (
                needs_manual_action(
                    status=u["status"],
                    version_size=u["version_size"],
                    auto_install_excluded=bool(u.get("auto_install_excluded")),
                    trusted_vote=u.get("trusted_vote"),
                    community_problematic_count=(u.get("community_verdict") or {}).get("problematic_count", 0),
                    rules=rules,
                    master_enabled=self._coordinator.master_enabled,
                    auto_install_whitelisted=bool(u.get("auto_install_whitelisted")),
                    native_auto_update=bool(u.get("native_auto_update")),
                )
                or self._install_manager.is_cancelled(u["entity_id"], u["latest_version"])
            )
        ]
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
        """Same "calm icon once the count is 0" treatment as blocked/
        not_installable/needs_manual_action above: a 0 here is exactly
        as reassuring as those."""
        return icon_for_status("failed_installs", self._attr_native_value)

    def _refresh(self) -> None:
        entities = self._install_manager.failed_entities()
        self._attr_native_value = len(entities)
        self._attr_extra_state_attributes = {"entities": entities}
