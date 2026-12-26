"""Settings > Notifications' Activity half (the Sidebar half lives directly
in install_manager.py/rollout_manager.py, next to the persistent
notifications it's gating -- see their own self._notify_settings). Activity
logging isn't configurable: it's a passive, historical record with no
interruption, so it always happens for every category, unlike Sidebar's
opt-in persistent notifications. Activity can't reuse that same "rebuild
the one notification from the current, complete set" approach: an entry is
a one-off historical record, not something to replace/dismiss, so writing
one on every recompute for an entity that's been pending for an hour would
flood it with duplicates. This module instead remembers each category's own
entity_id set from the last time it looked, and only logs the ones that are
new since then -- the same "diff from_state/to_state" idea
notifications.yaml's own sensor-based triggers already use, just done here
instead of once per blueprint install.

Calls the same underlying mechanism as the `logbook.log` service (the
action the GitHub Discussion that started this feature was already
hand-writing into an automation, discussions/36), via logbook's own
async_log_entry() rather than registering an event describer
(homeassistant.components.logbook.async_describe_event): a describer only
controls how an entry is *worded*, every firing of a described event still
logs unconditionally, so it couldn't express "only new entities" on its own.

Calling async_log_entry() directly, with no context, instead of going
through the logbook.log service: a service call's own context would chain
every entry to that service call, showing "Via Activity" instead of
nothing (confirmed by reading logbook's own context-attribution code;
there's no way to make it say "Via Update Manager" instead, since that
needs a real causing call_service event we don't have).
"""
from __future__ import annotations

from collections.abc import Callable

from homeassistant.components.logbook import async_log_entry
from homeassistant.core import HomeAssistant, State, callback

from .const import DOMAIN
from .coordinator import UpdateManagerCoordinator
from .install_manager import InstallManager, friendly_name
from .rollout_manager import RolloutManager

_LOGBOOK_MESSAGES = {
    "en": {
        "scheduled": "is scheduled to update to {to_version}",
        "manual": "needs a manual install to {to_version}",
        "installed": "was installed, to {to_version}",
        "failed": "failed to install {to_version}",
        "stuck": "got stuck installing {to_version}",
    },
    "nl": {
        "scheduled": "staat gepland om bij te werken naar {to_version}",
        "manual": "heeft een handmatige installatie nodig naar {to_version}",
        "installed": "is geïnstalleerd, naar {to_version}",
        "failed": "kon niet worden geïnstalleerd naar {to_version}",
        "stuck": "is vastgelopen tijdens het installeren van {to_version}",
    },
}


class NotificationDispatcher:
    def __init__(
        self,
        hass: HomeAssistant,
        coordinator: UpdateManagerCoordinator,
        install_manager: InstallManager,
        rollout_manager: RolloutManager,
    ) -> None:
        self.hass = hass
        self._coordinator = coordinator
        self._install_manager = install_manager
        self._rollout_manager = rollout_manager
        # category -> entity_ids logged as of the last diff, so a still-
        # pending entity isn't re-logged every time something else about
        # the same set recomputes. Not persisted: a restart re-discovering
        # everything currently pending/failed/stuck as "new" and logging it
        # once more is a one-time, harmless duplicate, not an ongoing one.
        self._seen: dict[str, set[str]] = {"scheduled": set(), "manual": set(), "failed": set(), "stuck": set()}
        self._unsubs: list[Callable[[], None]] = []

    def async_start(self) -> None:
        self._unsubs = [
            self._install_manager.async_add_listener(self._on_install_manager_change),
            self._rollout_manager.async_add_stalled_listener(self._on_stalled_change),
            self._coordinator.async_add_listener(self._on_manual_action_change),
            self._rollout_manager.async_add_change_listener(self._on_manual_action_change),
            self._coordinator.async_add_install_listener(self._on_installed),
        ]
        self._on_install_manager_change()
        self._on_stalled_change()
        self._on_manual_action_change()

    @callback
    def async_stop(self) -> None:
        for unsub in self._unsubs:
            unsub()
        self._unsubs = []

    def _log(self, category: str, entity_id: str, to_version: str) -> None:
        language = self.hass.config.language
        messages = _LOGBOOK_MESSAGES.get(language, _LOGBOOK_MESSAGES["en"])
        message = messages[category].format(to_version=to_version)
        async_log_entry(self.hass, friendly_name(self.hass, entity_id), message, DOMAIN, entity_id)

    def _diff_and_log(self, category: str, entities: list[dict]) -> None:
        current = {e["entity_id"]: e["to_version"] for e in entities}
        new_ids = current.keys() - self._seen[category]
        for entity_id in new_ids:
            self._log(category, entity_id, current[entity_id])
        self._seen[category] = set(current)

    @callback
    def _on_install_manager_change(self) -> None:
        self._diff_and_log("scheduled", self._install_manager.pending_entities())
        self._diff_and_log("failed", self._install_manager.failed_entities())

    @callback
    def _on_stalled_change(self) -> None:
        self._diff_and_log("stuck", self._rollout_manager.stalled_entities())

    @callback
    def _on_manual_action_change(self) -> None:
        cache = self._coordinator.cache
        entities = [
            {"entity_id": entity_id, "to_version": cache[entity_id]["latest_version"]}
            for entity_id in self._install_manager.needs_manual_action_entity_ids()
            if entity_id in cache
        ]
        self._diff_and_log("manual", entities)

    @callback
    def _on_installed(self, entity_id: str, old_version: str, new_version: str, new_state: State, retroactive: bool) -> None:
        # A genuine one-off event, not an ongoing set -- no diffing needed,
        # every call here is itself already "new".
        self._log("installed", entity_id, new_version)
