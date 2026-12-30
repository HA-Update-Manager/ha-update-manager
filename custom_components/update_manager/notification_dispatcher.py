"""Settings > Notifications' Activity and Phone halves (the Sidebar half
lives directly in install_manager.py/rollout_manager.py, next to the
persistent notifications it's gating -- see their own self._notify_settings).

Activity logging isn't configurable: it's a passive, historical record with
no interruption, unlike Sidebar's and Phone's own opt-in toggles. It happens
for every category except "manual" (nothing actually happens the moment an
update is merely recognized as needing manual action, see _diff_and_log) and
"installed" (HA's own core Logbook already logs the entity's own on->off
state change at that exact moment, see _on_installed). Activity can't reuse
that same "rebuild the one notification from the current, complete set"
approach for the categories it does apply to: an entry is a
one-off historical record, not something to replace/dismiss, so writing one
on every recompute for an entity that's been pending for an hour would
flood it with duplicates. This module instead remembers each category's own
entity_id set from the last time it looked, and only logs/sends the ones
that are new (or clears the ones that dropped out) since then -- the same
"diff from_state/to_state" idea notifications.yaml's own sensor-based
triggers already use, just done here instead of once per blueprint install.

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

Phone push is a native port of the Notifications blueprint's own five
notify_target branches (notifications.yaml) -- see notify_phone.py's own
docstring for the exact content and the two details deliberately not
ported. The blueprint itself isn't removed yet: support for it is planned
to end around February 2027, once this native path has had a real
transition period, so for a while both can be configured at once (the
panel's own Notifications dialog warns about the resulting duplicate
notifications if so, see update-manager-panel.js).
"""
from __future__ import annotations

import asyncio
import logging
from collections.abc import Callable
from datetime import datetime, timedelta
from urllib.parse import urlencode

from homeassistant.components.logbook import async_log_entry
from homeassistant.core import CoreState, Event, HomeAssistant, State, callback
from homeassistant.helpers import issue_registry as ir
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

# Settings > Notifications' Phone column, one toggle per category -- see
# const.py's own CONF_NOTIFY_*_PHONE comment.
_PHONE_TOGGLE_KEY = {
    "scheduled": CONF_NOTIFY_SCHEDULED_PHONE,
    "manual": CONF_NOTIFY_MANUAL_PHONE,
    "installed": CONF_NOTIFY_INSTALLED_PHONE,
    "failed": CONF_NOTIFY_FAILED_PHONE,
    "stuck": CONF_NOTIFY_STUCK_PHONE,
}

# Matches the blueprint's own UM_INSTALL_<entity_id> action id (notifications.
# yaml's own comment: the entity_id lives inside the action id itself, not a
# separate data field, since the Companion App only echoes other data fields
# back on Android, never on iOS).
_INSTALL_ACTION_PREFIX = "UM_INSTALL_"
_NOTIFICATION_ACTION_EVENT = "mobile_app_notification_action"

# Same 10-minute figure, same reasoning, as coordinator.py's own
# _RESTART_LAG_GRACE -- found live, 2026-12-27: self._primed below only
# ever covers a category's literal first post-restart call, but
# coordinator.py's own community-verdict/firmware-version enrichment is
# fetched live as background tasks during the startup scan (not awaited,
# see coordinator.py's own _async_cache_active), so an entity's
# trusted_vote/community_verdict can still be the pre-restart placeholder
# at that first call and only land moments later -- with no listener fire
# of its own when it does (patch_cached_community_verdict doesn't fire
# one). The next unrelated recompute (a live state_changed, the periodic
# recheck) is what actually surfaces it, and since that data feeds
# needs_manual_action_entity_ids's own decision, a handful of entities can
# look like they just became "new" to _diff_and_log purely because their
# enrichment finally caught up, not because anything about them is
# genuinely new. Every call within this window re-syncs self._seen
# silently instead of just the one literal first call.
_STARTUP_GRACE = timedelta(minutes=10)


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
        # category -> entity_ids logged/sent as of the last diff, so a still-
        # pending entity isn't re-logged/re-sent every time something else
        # about the same set recomputes. Not persisted across a restart --
        # the blueprint's own equivalent never needed this distinction in
        # the first place, since a state trigger's from/to only fires on a
        # genuine observed transition, never for "already in that state
        # when HA started". This module's own "catch up on whatever
        # changed while HA was down" design (unlike the blueprint) has no
        # such trigger to lean on instead, so without self._primed below,
        # a restart replayed both an Activity entry and a Phone push for
        # every already-known pending/failed/stuck/manual entity at once
        # (found live, 2026-12-27) -- not "harmless" in either place, just
        # noise repeating what was already reported before the restart.
        self._seen: dict[str, set[str]] = {"scheduled": set(), "manual": set(), "failed": set(), "stuck": set()}
        # Categories whose first _diff_and_log call (always the one
        # async_start fires immediately) has already happened -- that
        # first call only ever establishes the startup baseline silently
        # (see _diff_and_log), logging/sending nothing at all, since every
        # "new" id in it is really just "already there before HA
        # restarted", not something that changed just now.
        self._primed: set[str] = set()
        # Same "armed only for a genuine Home Assistant restart, not a
        # reload while HA was already running" check as coordinator.py's
        # own self._started_at -- found live, 2026-08-25 there, re-found
        # live here, 2026-12-27: left unconditional, a reload during active
        # development/testing re-armed _STARTUP_GRACE on every single
        # reload instead of only a real restart.
        self._started_at: datetime | None = dt_util.utcnow() if hass.state != CoreState.running else None
        self._unsubs: list[Callable[[], None]] = []

    def _within_startup_grace(self) -> bool:
        return self._started_at is not None and dt_util.utcnow() - self._started_at < _STARTUP_GRACE

    def async_start(self) -> None:
        self._unsubs = [
            self._install_manager.async_add_listener(self._on_install_manager_change),
            self._rollout_manager.async_add_stalled_listener(self._on_stalled_change),
            self._coordinator.async_add_listener(self._on_manual_action_change),
            self._rollout_manager.async_add_change_listener(self._on_manual_action_change),
            self._coordinator.async_add_install_listener(self._on_installed),
            self.hass.bus.async_listen(_NOTIFICATION_ACTION_EVENT, self._on_notification_action),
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
        language = self.hass.config.language
        messages = _LOGBOOK_MESSAGES.get(language, _LOGBOOK_MESSAGES["en"])
        message = messages[category].format(to_version=to_version)
        async_log_entry(self.hass, friendly_name(self.hass, entity_id), message, DOMAIN, entity_id)

    def _phone_enabled(self, category: str) -> bool:
        return bool(self._notify_settings.get(_PHONE_TOGGLE_KEY[category], True))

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
            # Which app this is from goes in the notification's own
            # secondary heading, not the title -- iOS calls that field
            # "subtitle", Android calls it "subject", direct user
            # feedback, 2026-12-27.
            "subtitle": PHONE_APP_NAME,
            "subject": PHONE_APP_NAME,
        }
        # Scheduled gets the same action as Manual -- direct user feedback,
        # 2026-12-27: a scheduled install is just as installable right now
        # as a manual one, the only difference is that nothing's actively
        # blocking it from happening automatically later. The handler below
        # (_on_notification_action) checks both categories' own toggles
        # before honoring a tap, since the action id itself only carries
        # entity_id, not which category's push it came from.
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
        # entry["to_version"] can genuinely be None (rollout_manager.py's
        # own stalled_entities(): a stalled entity_id that's since dropped
        # out of the coordinator cache has nothing to look it up from) --
        # falls back to "" rather than letting phone_message interpolate
        # the literal word "None" into a real notification.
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
        tag = phone_tag(entity_id)
        data = self._phone_data(category, entity_id, tag, kwargs.get("to_version", ""))
        self.hass.async_create_task(self._async_dispatch_send(title, message, data))

    @callback
    def _async_clear_phone(self, entity_id: str) -> None:
        # No _phone_enabled(category) guard here, unlike _async_send_phone
        # above: found by review, a stale push would otherwise sit on the
        # phone forever once its own category's toggle gets turned off
        # before the matching clear fires (e.g. an announced-but-not-yet-
        # installed update, Phone/scheduled turned off, then the install
        # finishes -- _on_installed's own clear call would silently no-op).
        # Only needs a target to clear it against, not that category still
        # being on.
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
        # A notify *entity* target never got the tag in the first place
        # (see _async_send_one's own comment), so there's nothing on it to
        # clear -- skipped here rather than sending a "clear_notification"
        # that can't actually identify what to clear.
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
                # notify.send_message's own schema (confirmed against
                # home-assistant/core's notify/services.py) only accepts
                # message/title -- no data field at all, so a notify
                # *entity* target gets a plain, undecorated push here: no
                # tag-based replace/clear, no Install-now action, no
                # color/icon. Only a legacy service target (below) carries
                # that, which is why _async_dispatch_clear above skips
                # entity targets entirely rather than sending a clear that
                # can never do anything on this path.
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
        new_ids = current.keys() - self._seen[category]
        dropped_ids = self._seen[category] - current.keys()
        # The very first call for this category is always the one
        # async_start fires immediately, establishing the startup baseline
        # -- every "new" id in it is really just "already pending/failed/
        # stuck/manual before HA restarted", not something that changed
        # just now, so it's silently seeded into self._seen below without
        # logging or sending anything at all (dropped_ids is empty here
        # too, self._seen[category] itself starts empty, so there's
        # nothing to clear yet either). Still within _STARTUP_GRACE below,
        # though, a *later* call can see the exact same "already there
        # before HA restarted" entities look "new" too, purely because
        # their community-verdict/trusted_vote enrichment only just caught
        # up in the background (see _STARTUP_GRACE's own comment) -- kept
        # silent the same way for the whole window, not just the one
        # literal first call.
        just_primed = category not in self._primed
        self._primed.add(category)
        if not just_primed and not self._within_startup_grace():
            for entity_id in new_ids:
                entry = current[entity_id]
                # "manual" gets no Activity entry, unlike the other four --
                # direct user feedback, 2026-12-27: Activity is a record of
                # things that happened (installed, failed, got stuck,
                # counted down to an install), but nothing actually happens
                # the moment an update is merely recognized as needing
                # manual action -- it's a standing condition, not an event,
                # and may never resolve into one at all if it's ignored.
                # Phone/Sidebar still cover it fully; only the passive log
                # entry is skipped.
                if category != "manual":
                    self._log(category, entity_id, entry["to_version"])
                self._send_phone_for_entry(category, entity_id, entry)
            for entity_id in dropped_ids:
                self._async_clear_phone(entity_id)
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
        # No Activity entry of our own here, unlike every other category --
        # direct user feedback, 2026-12-27: the entity's own state flips
        # from "on" (update available) to "off" (up to date) right at this
        # exact moment, and HA's core Logbook already logs that generic
        # state change for every domain it doesn't explicitly exclude
        # (confirmed by reading logbook/helpers.py and logbook/const.py:
        # "update" is in neither ALWAYS_CONTINUOUS_DOMAINS nor
        # CONDITIONALLY_CONTINUOUS_DOMAINS). Logging our own, more specific
        # entry on top of that native one would be a genuine duplicate for
        # the same entity at the same moment, not just a stylistic overlap.
        # Clears the scheduled-announcement Phone push above, if it was
        # ever sent -- unlike the blueprint's own installed branch, this
        # fires regardless of whether Phone/scheduled is still on right
        # now (see _async_clear_phone's own comment for why that guard
        # was deliberately dropped).
        self._async_clear_phone(entity_id)
        self._async_send_phone("installed", entity_id, from_version=old_version, to_version=new_version)

    @callback
    def _on_notification_action(self, event: Event) -> None:
        action = event.data.get("action", "")
        if not action.startswith(_INSTALL_ACTION_PREFIX):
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
        self.hass.async_create_task(self._async_install_from_notification(entity_id))

    async def _async_install_from_notification(self, entity_id: str) -> None:
        await self.hass.services.async_call("update", "install", {"entity_id": entity_id}, blocking=True)
        await self._async_dispatch_clear(phone_tag(entity_id))
