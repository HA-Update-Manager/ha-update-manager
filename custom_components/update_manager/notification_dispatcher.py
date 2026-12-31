"""Settings > Notifications' Activity and Phone halves. The Sidebar half
lives in install_manager.py and rollout_manager.py next to the notifications
it gates.

Activity logging isn't configurable: it is a passive record. It covers every
category except "manual" (nothing has happened yet) and "installed" (HA's
Logbook already records the state change). Because an entry is a one-off
record, this remembers each category's entity_id set and only logs or sends
the ones that are new, and clears the ones that dropped out.

Entries are written with logbook's async_log_entry() without a context,
because a describer can't skip unchanged entities and a service call's
context would show "Via Activity".

Phone push ports the Notifications blueprint's five notify_target branches
(see notify_phone.py). The blueprint stays supported until around February
2027; the panel warns about duplicates when both are set up."""
from __future__ import annotations

import asyncio
import logging
from collections.abc import Callable
from datetime import datetime, timedelta
from urllib.parse import urlencode

from homeassistant.components.logbook import async_log_entry
from homeassistant.core import CoreState, Event, HomeAssistant, State, callback
from homeassistant.helpers import issue_registry as ir
from homeassistant.helpers.start import async_at_started
from homeassistant.util import dt as dt_util

from .const import (
    CONF_NOTIFY_FAILED_PHONE,
    CONF_NOTIFY_INSTALLED_PHONE,
    CONF_NOTIFY_MANUAL_PHONE,
    CONF_NOTIFY_SCHEDULED_PHONE,
    CONF_NOTIFY_STUCK_PHONE,
    DEFAULT_NOTIFY_SETTINGS,
    DEFAULT_NOTIFY_TARGETS,
    DOMAIN,
    localized_strings,
)
from .coordinator import UpdateManagerCoordinator
from .install_manager import InstallManager, friendly_name
from .notify_phone import PHONE_APP_NAME, is_notify_entity, phone_color, phone_group, phone_message, phone_tag, phone_title
from .rollout_manager import RolloutManager

_LOGGER = logging.getLogger(__name__)

_LOGBOOK_MESSAGES = {
    "en": {
        "scheduled": "is scheduled to update to {to_version}",
        "failed": "failed to install {to_version}",
        "stuck": "got stuck installing {to_version}",
    },
    "nl": {
        "scheduled": "staat gepland om bij te werken naar {to_version}",
        "failed": "kon niet worden geïnstalleerd naar {to_version}",
        "stuck": "is vastgelopen tijdens het installeren van {to_version}",
    },
}

# Settings > Notifications' Phone column, one toggle per category.
_PHONE_TOGGLE_KEY = {
    "scheduled": CONF_NOTIFY_SCHEDULED_PHONE,
    "manual": CONF_NOTIFY_MANUAL_PHONE,
    "installed": CONF_NOTIFY_INSTALLED_PHONE,
    "failed": CONF_NOTIFY_FAILED_PHONE,
    "stuck": CONF_NOTIFY_STUCK_PHONE,
}

# The entity_id lives inside the action id, because the Companion App only
# echoes other data fields back on Android. A prefix of its own, not the
# blueprint's UM_INSTALL_, so a blueprint user's tap isn't installed twice.
_INSTALL_ACTION_PREFIX = "UM_PHONE_INSTALL_"
_NOTIFICATION_ACTION_EVENT = "mobile_app_notification_action"

# Like coordinator.py's _RESTART_LAG_GRACE: after a restart, community verdicts
# and firmware versions arrive in the background without a recompute of their
# own, so entities can look new on a later call. Calls in this window only
# update self._seen for the categories that enrichment can change; a failure
# or a stuck install in this window is a real event and is still reported.
_STARTUP_GRACE = timedelta(minutes=10)
_GRACE_CATEGORIES = frozenset({"scheduled", "manual"})


def _missing_target_issue_id(target: str) -> str:
    return f"notify_target_missing_{target}"


class NotificationDispatcher:
    def __init__(
        self,
        hass: HomeAssistant,
        coordinator: UpdateManagerCoordinator,
        install_manager: InstallManager,
        rollout_manager: RolloutManager,
        entry_id: str,
        notify_settings: dict[str, bool] | None = None,
        notify_targets: list[str] | None = None,
    ) -> None:
        self.hass = hass
        self._coordinator = coordinator
        self._install_manager = install_manager
        self._rollout_manager = rollout_manager
        # Ties a missing-target repair issue to this integration's one
        # config entry, same reasoning as rollout_manager.py's own stuck-
        # install issue.
        self._entry_id = entry_id
        # Same "passed in already-derived from entry.options at
        # construction time" reasoning as install_manager.py's own
        # self._notify_settings: defaulting to DEFAULT_NOTIFY_SETTINGS here
        # and relying on a settings save to sync it would leave every
        # Phone toggle silently reset after a plain restart, until the next
        # save.
        self._notify_settings: dict[str, bool] = notify_settings if notify_settings is not None else dict(DEFAULT_NOTIFY_SETTINGS)
        self._notify_targets: list[str] = list(notify_targets) if notify_targets is not None else list(DEFAULT_NOTIFY_TARGETS)
        # category -> {entity_id: to_version} logged or sent as of the last
        # diff, so an entity that stays pending isn't logged again, while a
        # newer target version is. Not persisted, so self._primed below keeps
        # a restart from replaying everything already reported.
        self._seen: dict[str, dict[str, str]] = {"scheduled": {}, "manual": {}, "failed": {}, "stuck": {}}
        # Categories whose first _diff_and_log call has run. That call only
        # records the baseline after startup, without logging or sending.
        self._primed: set[str] = set()
        # Only armed for a real Home Assistant restart, not a reload, like
        # coordinator.py's self._started_at.
        self._started_at: datetime | None = dt_util.utcnow() if hass.state != CoreState.running else None
        self._unsubs: list[Callable[[], None]] = []
        # Installs seen before Home Assistant has started (the coordinator's
        # first scan finds those that finished during a restart), held until
        # notify services are loaded. None once flushed.
        self._deferred_installs: list[tuple[str, str, str]] | None = []

    def async_listen_installs(self) -> None:
        """Registered before coordinator.async_start(), whose first scan
        fires install listeners for installs that finished while Home
        Assistant was down."""
        self._unsubs.append(self._coordinator.async_add_install_listener(self._on_installed))

    def _within_startup_grace(self) -> bool:
        return self._started_at is not None and dt_util.utcnow() - self._started_at < _STARTUP_GRACE

    def async_start(self) -> None:
        self._unsubs += [
            self._install_manager.async_add_listener(self._on_install_manager_change),
            self._rollout_manager.async_add_stalled_listener(self._on_stalled_change),
            self._coordinator.async_add_listener(self._on_manual_action_change),
            self._rollout_manager.async_add_change_listener(self._on_manual_action_change),
            self.hass.bus.async_listen(_NOTIFICATION_ACTION_EVENT, self._on_notification_action),
            async_at_started(self.hass, self._flush_deferred_installs),
        ]
        self._on_install_manager_change()
        self._on_stalled_change()
        self._on_manual_action_change()

    @callback
    def async_stop(self) -> None:
        for unsub in self._unsubs:
            unsub()
        self._unsubs = []

    def update_notify_settings(self, settings: dict[str, bool]) -> None:
        self._notify_settings = settings

    def update_notify_targets(self, targets: list[str]) -> None:
        self._notify_targets = list(targets)

    def _log(self, category: str, entity_id: str, to_version: str) -> None:
        message = localized_strings(self.hass, _LOGBOOK_MESSAGES)[category].format(to_version=to_version)
        async_log_entry(self.hass, friendly_name(self.hass, entity_id), message, DOMAIN, entity_id)

    def _phone_enabled(self, category: str) -> bool:
        return self._notify_settings[_PHONE_TOGGLE_KEY[category]]

    def _phone_url(self, category: str, entity_id: str, to_version: str = "") -> str:
        # "installed" links to History, which needs to know *which* install
        # to open (an entity can have several entries), so it also carries
        # the version that was just installed; the panel then opens the
        # newest History entry for that entity and version.
        if category == "installed":
            query = urlencode({"entity_id": entity_id, **({"to_version": to_version} if to_version else {})})
            return f"/update-manager/history?{query}"
        return f"/update-manager/updates?{urlencode({'entity_id': entity_id})}"

    def _phone_data(self, category: str, entity_id: str, tag: str, to_version: str = "") -> dict:
        url = self._phone_url(category, entity_id, to_version)
        data: dict = {
            "tag": tag,
            "group": phone_group(category),
            "channel": "Update Manager",
            "notification_icon": "mdi:update",
            "color": phone_color(category),
            "importance": "low",
            "push": {"interruption-level": "passive"},
            "url": url,
            "clickAction": url,
            # The app name goes in the subtitle (iOS) or subject (Android), not
            # the title.
            "subtitle": PHONE_APP_NAME,
            "subject": PHONE_APP_NAME,
        }
        # Scheduled gets the same Install action as Manual, since it can be
        # installed right away too. _on_notification_action checks both
        # toggles, because the action id only carries entity_id.
        if category in ("manual", "scheduled"):
            data["actions"] = [
                {"action": f"{_INSTALL_ACTION_PREFIX}{entity_id}", "title": "Install now", "authenticationRequired": True}
            ]
        return data

    def _format_execute_at(self, execute_at: str) -> str:
        parsed = dt_util.parse_datetime(execute_at)
        if parsed is None:
            return execute_at
        return dt_util.as_local(parsed).strftime("%d-%m-%Y %H:%M")

    def _send_phone_for_entry(self, category: str, entity_id: str, entry: dict) -> None:
        # entry["to_version"] can be None (rollout_manager.py's
        # stalled_entities(): a stalled entity_id that has dropped out of the
        # coordinator cache has nothing to look it up from), so it falls back
        # to "" instead of phone_message putting the word "None" into a
        # notification.
        to_version = entry["to_version"] or ""
        if category == "scheduled":
            self._async_send_phone(category, entity_id, to_version=to_version, when=self._format_execute_at(entry["execute_at"]))
        elif category == "failed":
            self._async_send_phone(category, entity_id, to_version=to_version, reason=entry.get("reason", ""))
        elif category == "manual":
            self._async_send_phone(category, entity_id, to_version=to_version, from_version=entry.get("installed_version", ""))
        else:
            self._async_send_phone(category, entity_id, to_version=to_version)

    @callback
    def _async_send_phone(self, category: str, entity_id: str, **kwargs: str) -> None:
        if not self._phone_enabled(category) or not self._notify_targets:
            return
        language = self.hass.config.language
        name = friendly_name(self.hass, entity_id)
        title = phone_title(category, language)
        message = phone_message(category, language, name=name, **kwargs)
        tag = phone_tag(entity_id, category)
        data = self._phone_data(category, entity_id, tag, kwargs.get("to_version", ""))
        self.hass.async_create_task(self._async_dispatch_send(title, message, data))

    @callback
    def _async_clear_phone(self, entity_id: str) -> None:
        # No category toggle check, so a push is still cleared after its toggle
        # was turned off. Only a target is needed.
        if not self._notify_targets:
            return
        tag = phone_tag(entity_id)
        self.hass.async_create_task(self._async_dispatch_clear(tag))

    async def _async_dispatch_send(self, title: str, message: str, data: dict) -> None:
        # Targets are independent of each other, so fired in parallel
        # instead of waiting on each one in turn (same reasoning as ha-
        # notify-dashboard's own _async_mirror_clear).
        await asyncio.gather(*(self._async_send_one(target, title, message, data) for target in self._notify_targets))

    async def _async_dispatch_clear(self, tag: str) -> None:
        # A notify entity target never got the tag, so there is nothing to
        # clear on it.
        legacy_targets = [target for target in self._notify_targets if not is_notify_entity(target)]
        await asyncio.gather(*(self._async_send_one(target, None, "clear_notification", {"tag": tag}) for target in legacy_targets))

    async def _async_send_one(self, target: str, title: str | None, message: str, data: dict | None) -> None:
        is_entity = is_notify_entity(target)
        exists = self.hass.states.get(target) is not None if is_entity else self.hass.services.has_service("notify", target)
        issue_id = _missing_target_issue_id(target)
        if not exists:
            # Same "a plain target call with no matching entity/service
            # just silently does nothing, so this is checked explicitly"
            # reasoning as ha-notify-dashboard's own _clear_one.
            ir.async_create_issue(
                self.hass,
                DOMAIN,
                issue_id,
                is_fixable=False,
                severity=ir.IssueSeverity.WARNING,
                translation_key="notify_target_missing",
                translation_placeholders={"target": target},
                config_entry_id=self._entry_id,
            )
            return
        ir.async_delete_issue(self.hass, DOMAIN, issue_id)
        payload: dict = {"message": message}
        if title is not None:
            payload["title"] = title
        try:
            if is_entity:
                # notify.send_message only accepts message and title, so an
                # entity target gets a plain push without tag, actions or
                # colour. Only a legacy service target gets the data.
                await self.hass.services.async_call(
                    "notify", "send_message", payload, target={"entity_id": target}, blocking=False
                )
            else:
                if data is not None:
                    payload["data"] = data
                await self.hass.services.async_call("notify", target, payload, blocking=False)
        except Exception:  # noqa: BLE001 - a Phone send/clear is never worth crashing a recompute over
            _LOGGER.warning("Could not send a Phone notification to %s", target)

    def _diff_and_log(self, category: str, entities: list[dict]) -> None:
        current = {e["entity_id"]: e for e in entities}
        seen = self._seen[category]
        # New entities, and entities whose target version changed (1.1
        # released before the 1.0 install ran): the per-entity tag makes the
        # newer push replace the older one.
        new_ids = [entity_id for entity_id, entry in current.items() if seen.get(entity_id, None) != (entry["to_version"] or "")]
        dropped_ids = seen.keys() - current.keys()
        # The first call per category only records the baseline, so nothing is
        # logged or sent and nothing needs clearing. Within _STARTUP_GRACE
        # later calls stay silent too for _GRACE_CATEGORIES, because late
        # enrichment can make known entities look new.
        just_primed = category not in self._primed
        self._primed.add(category)
        in_grace = category in _GRACE_CATEGORIES and self._within_startup_grace()
        if not just_primed and not in_grace:
            for entity_id in new_ids:
                entry = current[entity_id]
                # "manual" gets no Activity entry: needing manual action is a
                # standing condition, not an event. Phone and Sidebar still
                # cover it.
                if category != "manual":
                    self._log(category, entity_id, entry["to_version"])
                self._send_phone_for_entry(category, entity_id, entry)
            for entity_id in dropped_ids:
                self._async_clear_phone(entity_id)
        self._seen[category] = {entity_id: entry["to_version"] or "" for entity_id, entry in current.items()}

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
            {
                "entity_id": entity_id,
                "to_version": cache[entity_id]["latest_version"],
                "installed_version": cache[entity_id].get("installed_version", ""),
            }
            for entity_id in self._install_manager.needs_manual_action_entity_ids()
            if entity_id in cache
        ]
        self._diff_and_log("manual", entities)

    @callback
    def _on_installed(self, entity_id: str, old_version: str, new_version: str, new_state: State, retroactive: bool) -> None:
        if self._deferred_installs is not None:
            self._deferred_installs.append((entity_id, old_version, new_version))
            return
        self._send_installed(entity_id, old_version, new_version)

    @callback
    def _flush_deferred_installs(self, _hass: HomeAssistant | None = None) -> None:
        deferred, self._deferred_installs = self._deferred_installs or [], None
        for entity_id, old_version, new_version in deferred:
            self._send_installed(entity_id, old_version, new_version)

    @callback
    def _send_installed(self, entity_id: str, old_version: str, new_version: str) -> None:
        # No Activity entry: HA's Logbook already records the entity turning
        # from on to off. Clears the scheduled or manual Phone push even if
        # its toggle has since been turned off.
        self._async_clear_phone(entity_id)
        self._async_send_phone("installed", entity_id, from_version=old_version, to_version=new_version)

    @callback
    def _on_notification_action(self, event: Event) -> None:
        action = event.data.get("action", "")
        if not action.startswith(_INSTALL_ACTION_PREFIX) or not self._notify_targets:
            return
        # Same top-level condition gate as the blueprint's own "Handles the
        # Install button" branch: if the button's own category is off right
        # now, the press is ignored rather than installing anyway. A known,
        # pre-existing edge case ported as-is, not something introduced
        # here: pressing a button already sitting on a phone from before
        # the toggle was turned off does nothing, same as today. Checks
        # both categories that can carry this action (see _phone_data)
        # since the action id itself only carries entity_id, not which one
        # this particular button came from.
        if not (self._phone_enabled("manual") or self._phone_enabled("scheduled")):
            return
        entity_id = action[len(_INSTALL_ACTION_PREFIX) :]
        self.hass.async_create_task(self._async_install_from_notification(entity_id, event))

    async def _async_install_from_notification(self, entity_id: str, event: Event) -> None:
        # The panel's install path: backup, rollout queue and failure
        # handling. Deferred import, because websocket_api imports this
        # module through runtime_data. The tapping user's context makes
        # History record the install as "manual".
        from .websocket_api import async_start_manual_install

        try:
            await async_start_manual_install(self.hass, entity_id, event.context)
        except Exception:  # noqa: BLE001 - logged, nothing else to report it to
            _LOGGER.exception("Could not start the install for %s from a phone notification", entity_id)
