"""Turns announcer.py's decisions into behaviour: persists pending
auto-install announcements (Store, survives restarts), runs a periodic
check, calls `update.install` (with `backup=True` when supported) once an
announcement's wait ends uncancelled, and shows or clears a
`persistent_notification`. A hard install failure (handle_install_failure,
handle_manual_install_failure) reuses the same pending-announcement
mechanism for its backoff retry and the same notification to report it,
rather than a Repair issue, which had no fix to offer besides the retry."""
from __future__ import annotations

import asyncio
import logging
import re
from collections.abc import Callable
from contextlib import nullcontext
from datetime import datetime, timedelta
from typing import Any

from homeassistant.components import persistent_notification
from homeassistant.components.update import UpdateEntityFeature
from homeassistant.const import __version__ as HA_CORE_VERSION
from homeassistant.core import Context, HomeAssistant, callback
from homeassistant.helpers.event import async_track_time_interval
from homeassistant.helpers.storage import Store
from homeassistant.util import dt as dt_util

from .announcer import (
    AutoInstallContext,
    AutoInstallReason,
    AutoInstallRules,
    PendingAnnouncement,
    decide_action,
    effective_auto_install_state,
    needs_manual_action,
    size_auto_install_enabled,
    start_announcement,
)
from .ai_safety_check import async_run_ai_safety_check
from .const import (
    CONF_AI_SAFETY_CHECK_ENTITY_ID,
    CONF_ANNOUNCE_HOURS,
    CONF_LARGE_AUTO_INSTALL,
    CONF_MEDIUM_AUTO_INSTALL,
    CONF_NOTIFY_FAILED_SIDEBAR,
    CONF_NOTIFY_INSTALLED_SIDEBAR,
    CONF_NOTIFY_MANUAL_SIDEBAR,
    CONF_NOTIFY_SCHEDULED_SIDEBAR,
    CONF_SMALL_AUTO_INSTALL,
    DEFAULT_ANNOUNCE_HOURS,
    DEFAULT_NOTIFY_SETTINGS,
    DOMAIN,
    EVENT_ANNOUNCED,
    EVENT_INSTALL_FAILED,
    localized_strings,
)
from .coordinator import UpdateManagerCoordinator
from .device_identity import is_hacs_entity
from .entity_rename import relabel_key
from .github_auth import GitHubAuthManager
from .github_release_notes import parse_release_url
from .min_ha_version_fetch import async_fetch_min_ha_version
from .rollout_manager import RolloutManager
from .semver import failure_reason_for, ha_core_version_satisfies, min_ha_version_required
from .update_status import categorize_updates

_LOGGER = logging.getLogger(__name__)


def install_service_data(hass: HomeAssistant, entity_id: str) -> dict[str, Any]:
    """The update.install service_data for entity_id, requesting a backup
    exactly when its supported_features allows one. Shared by _async_execute
    and websocket_api.py's _handle_install."""
    state = hass.states.get(entity_id)
    supported_features = state.attributes.get("supported_features", 0) if state else 0
    service_data: dict[str, Any] = {"entity_id": entity_id}
    if supported_features & UpdateEntityFeature.BACKUP:
        service_data["backup"] = True
    return service_data

STORAGE_VERSION = 1
STORAGE_KEY = f"{DOMAIN}_pending_installs"

_CHECK_INTERVAL = timedelta(minutes=5)
_PENDING_NOTIFICATION_ID = f"{DOMAIN}_pending_installs"
_PANEL_UPDATES_URL = "/update-manager/updates"
# How far apart consecutive EVENT_ANNOUNCED fires within the same tick are
# spaced, see self._announce_fire_count's own comment for why. 1.5s
# keeps a default `mode: queued` automation (max 10) comfortably inside
# its own max-runs window for a realistic batch size, without making a
# genuinely large batch's own total announce window noticeably long.
_ANNOUNCE_FIRE_STAGGER_SECONDS = 1.5

# Picked by hass.config.language, like the panel's TRANSLATIONS.
#
# One notification_id for every scheduled install, so notifications are
# replaced instead of piling up. _refresh_pending_notification rebuilds it from
# all of self._pending whenever anything changes.
_NOTIFICATION_STRINGS = {
    "en": {
        "title": "Scheduled updates",
        "body": (
            "Update Manager wants to install {count} update{plural}:\n\n{items}\n\n"
            "If you don't want that, cancel any of them in [Update Manager]({url})."
        ),
        "item": "* **{name}** to version {to_version}, on {when}",
    },
    "nl": {
        "title": "Geplande updates",
        "body": (
            "Update Manager wil {count} update{plural} installeren:\n\n{items}\n\n"
            "Wil je dat niet, annuleer ze dan in [Update Manager]({url})."
        ),
        "item": "* **{name}** naar versie {to_version}, op {when}",
    },
}

# Escalating cooldown after a hard install failure (an exception from
# `update.install`, such as a download error), unlike rollout_manager.py's
# "stuck" case of an install that never finishes. Without it, a broken download
# was retried every 5 minutes, and each attempt on an installed HACS repository
# also runs a backup-restore cycle on disk. Capped at an hour, so a fix
# upstream is still noticed reasonably soon.
#
# The retry is an ordinary PendingAnnouncement in self._pending (see
# handle_install_failure), so everywhere it is shown it behaves like any other
# auto-install. self._failure_counts only tracks the number of consecutive
# failures to pick the backoff tier.
_FAILURE_BACKOFF_SCHEDULE = (timedelta(minutes=5), timedelta(minutes=15), timedelta(hours=1))

_FAILED_NOTIFICATION_ID = f"{DOMAIN}_failed_installs"

# Same language convention and single notification as _NOTIFICATION_STRINGS,
# rebuilt from self._failed by _refresh_failed_notification.
_FAILED_NOTIFICATION_STRINGS = {
    "en": {
        "title": "Failed updates",
        "body": (
            "Update Manager couldn't install {count} update{plural}:\n\n{items}\n\n"
            "Check the Home Assistant logs for details, or try installing manually in "
            "[Update Manager]({url})."
        ),
        "item": "* **{name}** to version {to_version}",
        "item_warning_not_accepted": (
            "* **{name}** to version {to_version}. Needs you to open Marketplace once "
            "and accept its first-run warning."
        ),
    },
    "nl": {
        "title": "Mislukte updates",
        "body": (
            "Update Manager kon {count} update{plural} niet installeren:\n\n{items}\n\n"
            "Bekijk de Home Assistant-logs voor details, of installeer handmatig in "
            "[Update Manager]({url})."
        ),
        "item": "* **{name}** naar versie {to_version}",
        "item_warning_not_accepted": (
            "* **{name}** naar versie {to_version}. Vereist dat je eenmalig Marketplace "
            "opent en de eerste-keer-waarschuwing accepteert."
        ),
    },
}

# The cap on self._recently_installed (see that attribute's comment).
_MAX_RECENTLY_INSTALLED = 20
_INSTALLED_NOTIFICATION_ID = f"{DOMAIN}_recently_installed"
_INSTALLED_NOTIFICATION_STRINGS = {
    "en": {
        "title": "Installed updates",
        "body": "Update Manager installed {count} update{plural}:\n\n{items}",
        "item": "* **{name}** to version {to_version}",
    },
    "nl": {
        "title": "Geïnstalleerde updates",
        "body": "Update Manager heeft {count} update{plural} geïnstalleerd:\n\n{items}",
        "item": "* **{name}** naar versie {to_version}",
    },
}

_MANUAL_ACTION_NOTIFICATION_ID = f"{DOMAIN}_needs_manual_action"
# Phrased without a verb that must agree with {count}, because "needs" would
# need a separate plural form.
_MANUAL_ACTION_NOTIFICATION_STRINGS = {
    "en": {
        "title": "Needs manual install",
        "body": "Not auto-installing ({count} update{plural}):\n\n{items}\n\nInstall in [Update Manager]({url}).",
        "item": "* **{name}** to version {to_version}",
    },
    "nl": {
        "title": "Handmatige installatie nodig",
        "body": (
            "Wordt niet automatisch geïnstalleerd ({count} update{plural}):\n\n{items}\n\n"
            "Installeer zelf in [Update Manager]({url})."
        ),
        "item": "* **{name}** naar versie {to_version}",
    },
}


def auto_install_rules_from_options(options: dict) -> AutoInstallRules:
    return AutoInstallRules(
        small_auto_install=bool(options.get(CONF_SMALL_AUTO_INSTALL, False)),
        medium_auto_install=bool(options.get(CONF_MEDIUM_AUTO_INSTALL, False)),
        large_auto_install=bool(options.get(CONF_LARGE_AUTO_INSTALL, False)),
        announce_wait=timedelta(hours=options.get(CONF_ANNOUNCE_HOURS, DEFAULT_ANNOUNCE_HOURS)),
        ai_safety_check_entity_id=options.get(CONF_AI_SAFETY_CHECK_ENTITY_ID) or None,
    )


def notify_settings_from_options(options: dict) -> dict[str, bool]:
    """The 10 Settings > Notifications toggles (const.py's
    DEFAULT_NOTIFY_SETTINGS), read with defaults like
    auto_install_rules_from_options; shared by InstallManager and
    RolloutManager."""
    return {key: bool(options.get(key, default)) for key, default in DEFAULT_NOTIFY_SETTINGS.items()}


def friendly_name(hass: HomeAssistant, entity_id: str) -> str:
    """Strips a trailing " Update" (HA's default update entity name), which
    reads redundantly before "to version X". Case-insensitive, like the
    panel's friendlyEntityName."""
    state = hass.states.get(entity_id)
    name = state.name if state else entity_id
    return re.sub(r"\s+update$", "", name, flags=re.IGNORECASE)


class InstallManager:
    def __init__(
        self,
        hass: HomeAssistant,
        coordinator: UpdateManagerCoordinator,
        rules: AutoInstallRules,
        rollout_manager: RolloutManager,
        github_auth_manager: GitHubAuthManager,
        notify_settings: dict[str, bool] | None = None,
    ) -> None:
        self.hass = hass
        self._coordinator = coordinator
        self._rules = rules
        # The Settings > Notifications toggles (const.py's
        # DEFAULT_NOTIFY_SETTINGS and CONF_NOTIFY_* keys), passed in already
        # derived from entry.options so a restart doesn't reset them to
        # defaults. update_notify_settings updates them on a save.
        self._notify_settings: dict[str, bool] = notify_settings if notify_settings is not None else dict(DEFAULT_NOTIFY_SETTINGS)
        self._github_auth_manager = github_auth_manager
        # Gates every auto-install dispatch below, a no-op for anything
        # that isn't part of an active multi-device Zigbee rollout (see
        # rollout_manager.py's own docstring), so this is invisible for the
        # overwhelming majority of updates.
        self._rollout_manager = rollout_manager
        self._store: Store[dict[str, Any]] = Store(hass, STORAGE_VERSION, STORAGE_KEY)
        self._pending: dict[str, PendingAnnouncement] = {}
        # entity_id -> (to_version, reason) the install was cancelled for --
        # stays quiet for that exact target, a newer version is free to
        # announce. reason is None for a plain, manual cancel (the websocket
        # handler/cancel_scheduled_install service, neither of which passes
        # one), or the AI safety check's own short explanation when that's
        # what cancelled it (async_cancel's own reason parameter).
        self._cancelled: dict[str, tuple[str, str | None]] = {}
        # entity_id -> (to_version, status, reason, reason_code, notable) for
        # the AI safety check's non-cancelling outcomes ("passed" or "failed",
        # see ai_safety_check.py's AiSafetyCheckResult); the cancelling outcome
        # is in self._cancelled. Persisted, so a restart doesn't re-run the AI
        # task for every update already checked.
        self._ai_check_results: dict[str, tuple[str, str, str | None, str | None, bool]] = {}
        # entity_id -> (to_version, message) for set_custom_message's own
        # "bring your own check" free-text slot (services.py), shown in the
        # detail dialog's own timeline. Same shape/pruning/persistence as
        # self._cancelled/self._ai_check_results above (see those two for
        # why): one slot per entity_id, not per ever-seen version, so it's
        # always about whatever's currently pending, never a stale one left
        # over once a newer version supersedes it.
        self._custom_messages: dict[str, tuple[str, str]] = {}
        # Set during a tick by _async_announce, _async_remove and the
        # stale-cancellation prune, so _async_tick can save once at the end.
        self._dirty = False
        self._unsub_timer = None
        self._unsub_coordinator_listener: Callable[[], None] | None = None
        # "Needs manual install" is a derived view
        # (needs_manual_action_entity_ids), so its Sidebar notification
        # subscribes directly to the coordinator and to rollout_manager's queue
        # changes, like UpdateManagerNeedsManualActionSensor.
        self._unsub_manual_action_coordinator_listener: Callable[[], None] | None = None
        self._unsub_manual_action_rollout_listener: Callable[[], None] | None = None
        # Fired whenever self._pending/self._failed change, i.e. right
        # alongside _refresh_pending_notification/_refresh_failed_notification
        # (see pending_entities/failed_entities below for the two sensors
        # that read this), same async_add_listener/_fire_listeners shape
        # coordinator.py's own already uses, for consistency.
        self._listeners: list[Callable[[], None]] = []
        # entity_id -> the AutoInstallContext _async_execute dispatched
        # update.install for, so __init__.py's install listener can tell
        # install_log.py whether the install was ours and why. Not persisted:
        # only meaningful until the entity's state catches up.
        self._recently_executed: dict[str, AutoInstallContext] = {}
        # entity_id -> (to_version, announced_at) of the last real announce,
        # kept even after self._pending[entity_id] itself gets cleared --
        # decide_action's own RE_ANNOUNCE_COOLDOWN guard against a flapping
        # entity re-triggering "announce" (and a fresh EVENT_ANNOUNCED) every
        # time eligibility briefly recovers. Not persisted, same "meaningful
        # only for a live process" reasoning as self._recently_executed above.
        self._recently_announced: dict[str, tuple[str, datetime]] = {}
        # entity_id -> (from_version, to_version) for the "Installed" Sidebar
        # notification, rebuilt as one notification like self._pending and
        # self._failed. Not persisted, because it is only informational. Capped
        # at _MAX_RECENTLY_INSTALLED, oldest first, because nothing removes
        # entries on its own; a later install of the same entity moves it to
        # the end.
        self._recently_installed: dict[str, tuple[str, str]] = {}
        # How many EVENT_ANNOUNCED fires this tick has staggered, reset per
        # _async_tick and incremented by _async_announce. A `mode: queued`
        # automation (the default in our notifications blueprint) drops runs
        # beyond its max of 10, so fires are spaced out (see
        # _ANNOUNCE_FIRE_STAGGER_SECONDS). No lock needed: no await between
        # read and write.
        self._announce_fire_count = 0
        # entity_id -> (to_version, reason tag or None) of installs that just
        # failed, to rebuild the single failed notification. Not persisted: a
        # failure from a previous run isn't worth resurfacing. The reason (such
        # as "warning_not_accepted") picks a specific notification item.
        self._failed: dict[str, tuple[str, str | None]] = {}
        # entity_id -> (to_version, consecutive failure count) for picking the
        # _FAILURE_BACKOFF_SCHEDULE tier. Not persisted; the retry time itself
        # is a persisted PendingAnnouncement in self._pending (see
        # handle_install_failure), so only the count resets on a restart.
        self._failure_counts: dict[str, tuple[str, int]] = {}
        # entity_id -> (to_version, required HA Core version) for an install
        # blocked by min_ha_version_required. A separate bucket, because
        # retrying on the usual backoff would cost a backup-restore cycle every
        # time for something that can't succeed until Core is updated;
        # _async_evaluate_one checks this cheaply instead.
        #
        # Persisted, because _async_execute clears self._pending before
        # dispatching, so after a restart nothing would remain and the update
        # would restart its whole wait.
        self._postponed: dict[str, tuple[str, str]] = {}
        # (owner, repo, tag) -> the "homeassistant" key min_ha_version_fetch.py
        # found (or None when absent). A published hacs.json never changes, so
        # answers are cached for good. Not persisted: a restart only costs one
        # more fetch.
        self._min_ha_version_cache: dict[tuple[str, str, str], str | None] = {}
        # Serializes _async_tick passes, as staging_skip.py's lock does:
        # _on_recompute starts a tick on every recompute, and two overlapping
        # ticks could both see no pending entry and both announce.
        self._lock = asyncio.Lock()
        # Serializes update.install dispatches for HACS and Marketplace-backed
        # entities, because HACS's backup step clears one shared
        # /tmp/hacs_backup directory and parallel installs fail with OSError:
        # Directory not empty (see async_dispatch_install). Separate from
        # self._lock, which only serializes ticks. _async_run_install still
        # runs as its own task, so only the service call waits.
        # RolloutManager's Zigbee dispatches are paced by their own mechanism.
        self._install_lock = asyncio.Lock()

    async def async_load(self) -> None:
        data = await self._store.async_load() or {}
        self._pending = {
            entity_id: PendingAnnouncement(
                entity_id=entity_id,
                to_version=entry["to_version"],
                announced_at=dt_util.parse_datetime(entry["announced_at"]),
                execute_at=dt_util.parse_datetime(entry["execute_at"]),
            )
            for entity_id, entry in data.get("pending", {}).items()
        }
        # Backward-compatible: an older install wrote a bare to_version
        # string per entity_id, before a reason was ever recorded alongside
        # it. Read as (value, None) same as a reason-less cancel always was.
        self._cancelled = {
            entity_id: (entry, None) if isinstance(entry, str) else (entry["to_version"], entry.get("reason"))
            for entity_id, entry in data.get("cancelled", {}).items()
        }
        self._postponed = {
            entity_id: (entry["to_version"], entry["required_version"])
            for entity_id, entry in data.get("postponed", {}).items()
        }
        self._ai_check_results = {
            entity_id: (
                entry["to_version"],
                entry["status"],
                entry["reason"],
                entry["reason_code"],
                entry["notable"],
            )
            for entity_id, entry in data.get("ai_check_results", {}).items()
        }
        self._custom_messages = {
            entity_id: (entry["to_version"], entry["message"])
            for entity_id, entry in data.get("custom_messages", {}).items()
        }

    async def _async_save(self) -> None:
        await self._store.async_save(
            {
                "pending": {
                    entity_id: {
                        "to_version": p.to_version,
                        "announced_at": p.announced_at.isoformat(),
                        "execute_at": p.execute_at.isoformat(),
                    }
                    for entity_id, p in self._pending.items()
                },
                "cancelled": {
                    entity_id: {"to_version": to_version, "reason": reason}
                    for entity_id, (to_version, reason) in self._cancelled.items()
                },
                "postponed": {
                    entity_id: {"to_version": to_version, "required_version": required_version}
                    for entity_id, (to_version, required_version) in self._postponed.items()
                },
                "ai_check_results": {
                    entity_id: {
                        "to_version": to_version,
                        "status": status,
                        "reason": reason,
                        "reason_code": reason_code,
                        "notable": notable,
                    }
                    for entity_id, (to_version, status, reason, reason_code, notable) in self._ai_check_results.items()
                },
                "custom_messages": {
                    entity_id: {"to_version": to_version, "message": message}
                    for entity_id, (to_version, message) in self._custom_messages.items()
                },
            }
        )

    def pending_for(self, entity_id: str) -> PendingAnnouncement | None:
        return self._pending.get(entity_id)

    def postponed_for(self, entity_id: str) -> str | None:
        """The minimum HA Core version entity_id's own pending auto-install
        is still waiting for, or None if it isn't postponed for that
        reason at all. Read by websocket_api.py's own _handle_updates,
        see update-manager-panel.js's own "Postponed" badge/section."""
        postponed = self._postponed.get(entity_id)
        return postponed[1] if postponed is not None else None

    def _prune_if_stale(
        self, table: dict[str, tuple[Any, ...]], entity_id: str, current_to_version: str | None
    ) -> tuple[Any, ...] | None:
        """Removes entity_id's entry from table (self._cancelled,
        self._ai_check_results or self._custom_messages, all with to_version
        at [0]) when it is for another version than current_to_version, and
        returns the surviving entry or None.

        current_to_version is None when the coordinator has no cache entry
        yet, for example right after a restart. That means "not reported
        yet", not "another version", so nothing is pruned then."""
        entry = table.get(entity_id)
        if entry is not None and current_to_version is not None and entry[0] != current_to_version:
            del table[entity_id]
            self._dirty = True
            return None
        return entry

    @staticmethod
    def _entry_for_version(table: dict[str, tuple[Any, ...]], entity_id: str, to_version: str) -> tuple[Any, ...] | None:
        """The cached entry for entity_id in table (self._cancelled or
        self._ai_check_results, both keyed [0] by to_version), or None if
        there isn't one or it's for a version that's since moved on --
        shared lookup+match logic for is_cancelled/cancelled_reason/
        ai_check_result below, which otherwise each hand-copied it."""
        entry = table.get(entity_id)
        return entry if entry is not None and entry[0] == to_version else None

    def is_cancelled(self, entity_id: str, to_version: str) -> bool:
        """Whether async_cancel was called for this entity and version, read
        by _handle_updates so the panel can show a cancelled "waiting"
        update as cancelled instead of projecting an auto-install again."""
        return self._entry_for_version(self._cancelled, entity_id, to_version) is not None

    def cancelled_reason(self, entity_id: str, to_version: str) -> str | None:
        """The AI safety check's own short reason this exact cancellation
        happened for, or None for a plain, reason-less manual cancel --
        read by the coordinator alongside is_cancelled above, for the
        panel's own "Cancelled: <reason>" timeline step."""
        cancelled = self._entry_for_version(self._cancelled, entity_id, to_version)
        return cancelled[1] if cancelled is not None else None

    def ai_check_result(self, entity_id: str, to_version: str) -> tuple[str, str | None, str | None, bool] | None:
        """The AI safety check's own non-cancelling outcome ("passed"/
        "failed") for this exact entity/version, or None if it never ran
        (no ai_task configured, or to_version has since moved on). Mirrors
        is_cancelled/cancelled_reason above, read by the coordinator the
        same way. The third item is reason_code (see ai_safety_check.py's
        own AiSafetyCheckReasonCode), None for a "passed" result or a
        "failed" one with no standard, UI-displayable shape. The fourth is
        notable (see AiSafetyCheckResult's own comment): whether reason is
        actually worth showing a person, not just logging."""
        result = self._entry_for_version(self._ai_check_results, entity_id, to_version)
        return (result[1], result[2], result[3], result[4]) if result is not None else None

    def custom_message(self, entity_id: str, to_version: str) -> str | None:
        """set_custom_message's own free-text slot for this exact entity/
        version, or None if none was ever set (or it's since moved on to a
        newer to_version). Mirrors is_cancelled/cancelled_reason/
        ai_check_result above, read by services.py's own get_details."""
        entry = self._entry_for_version(self._custom_messages, entity_id, to_version)
        return entry[1] if entry is not None else None

    async def async_set_custom_message(self, entity_id: str, to_version: str, message: str) -> None:
        """to_version comes from the caller (services.py's
        set_custom_message, always the current latest_version; see
        const.py's ATTR_TO_VERSION), like async_cancel. The last call wins,
        and an empty message removes the entry."""
        if message:
            self._custom_messages[entity_id] = (to_version, message)
        else:
            self._custom_messages.pop(entity_id, None)
        self._dirty = True
        await self._async_save()

    @property
    def all_pending(self) -> list[PendingAnnouncement]:
        return list(self._pending.values())

    def async_start(self) -> None:
        self._unsub_timer = async_track_time_interval(self.hass, self._async_tick, _CHECK_INTERVAL)
        # Also re-evaluated on every coordinator recompute, not only on the
        # 5-minute timer, like staging_skip.py's _on_recompute, so a user skip
        # in HA's UI clears a stale pending install right away.
        self._unsub_coordinator_listener = self._coordinator.async_add_listener(self._on_recompute)
        self._unsub_manual_action_coordinator_listener = self._coordinator.async_add_listener(
            self._refresh_manual_action_notification
        )
        self._unsub_manual_action_rollout_listener = self._rollout_manager.async_add_change_listener(
            self._refresh_manual_action_notification
        )
        self._refresh_manual_action_notification()
        # self._recently_installed is empty after a restart, so this dismisses
        # a leftover "Installed updates" notification.
        self._refresh_installed_notification()
        # One immediate tick, so a reload re-evaluates pending and postponed
        # state right away instead of within 5 minutes.
        self.hass.async_create_task(self._async_tick(dt_util.utcnow()))

    def update_rules(self, rules: AutoInstallRules) -> None:
        """Applies newly saved auto-install rules in place (see
        coordinator.py's async_update_rules); the next tick picks them up."""
        self._rules = rules

    def update_notify_settings(self, settings: dict[str, bool]) -> None:
        """The same for the Settings > Notifications dialog: the Sidebar
        toggles apply to their notifications right away."""
        self._notify_settings = settings
        self._refresh_pending_notification()
        self._refresh_failed_notification()
        self._refresh_installed_notification()
        self._refresh_manual_action_notification()

    async def async_set_master_enabled(self, enabled: bool) -> None:
        """Applied immediately: pausing cancels any running countdown and
        dismisses its notification at once.

        A no-op when the value is unchanged, because a save calls this
        directly and again through update_listener; a second tick right
        after an install was dispatched could otherwise announce a version
        already being installed.

        The flag lives on the coordinator (see coordinator.py's
        set_master_enabled)."""
        if enabled == self._coordinator.master_enabled:
            return
        self._coordinator.set_master_enabled(enabled)
        await self._async_tick(dt_util.utcnow())

    async def async_force_reevaluate(self) -> None:
        """Also called by the panel's manual refresh
        (refresh_community_verdicts), so the button re-checks pending and
        postponed state immediately."""
        await self._async_tick(dt_util.utcnow())

    def async_retry_missing_ai_checks(self) -> None:
        """Called by coordinator.py's periodic recheck every 15 minutes,
        narrower than async_retry_missing_or_failed_ai_checks. It retries
        entities that were never checked, plus failures whose reason_code is
        None, which are always raw provider errors (a 503, a timeout) that
        usually pass. A known reason_code is a stable fact about the release
        and is left for the manual refresh."""
        self._async_retry_ai_checks(include_previously_failed=False)

    def async_retry_missing_or_failed_ai_checks(self) -> None:
        """Called by the panel's manual refresh button
        (refresh_community_verdicts). It covers two gaps with the same
        sequential retry:
        - Every failure is retried regardless of reason_code, unlike the
          periodic recheck.
        - An entity already pending before an ai_task entity was configured
          never got a first attempt, because the check only runs at
          announcement time (see _fire_announced)."""
        self._async_retry_ai_checks(include_previously_failed=True)

    async def async_retry_ai_check(self, entity_id: str, to_version: str) -> None:
        """The panel's "Try again" action next to a failed AI safety check.
        Always retries, whatever the reason_code, because the user asked for
        this entity. to_version must still match the live
        PendingAnnouncement; otherwise it is a no-op.

        Awaited until done, unlike the batch retries, because the progress
        button (see _openAiCheckReasonModal) re-reads the result afterwards."""
        ai_task_entity_id = self._rules.ai_safety_check_entity_id
        if not ai_task_entity_id:
            return
        pending = self._pending.get(entity_id)
        if pending is None or pending.to_version != to_version:
            return
        from_version = self._current_from_version(entity_id)
        if from_version is None:
            return
        await self._async_handle_ai_safety_check(entity_id, from_version, to_version, ai_task_entity_id)

    def _current_from_version(self, entity_id: str) -> str | None:
        """entity_id's installed version from the coordinator cache, or
        None; shared by both loops in _async_retry_ai_checks."""
        cached = self._coordinator.cache.get(entity_id)
        return cached.get("installed_version") if cached else None

    def _async_retry_ai_checks(self, *, include_previously_failed: bool) -> None:
        """Re-runs the check for the same pending to_version.

        One background task for all of them, processed one at a time (see
        _async_retry_ai_checks_sequential), so the ai_task provider isn't
        hit all at once while it is overloaded. This method returns
        immediately."""
        ai_task_entity_id = self._rules.ai_safety_check_entity_id
        if not ai_task_entity_id:
            return
        candidates: list[tuple[str, str, str]] = []
        retried_entity_ids: set[str] = set()
        for entity_id, (to_version, status, _reason, reason_code, _notable) in list(self._ai_check_results.items()):
            if status != "failed":
                continue
            # include_previously_failed (the manual refresh) retries every
            # failure; the periodic recheck only retries one whose reason_code
            # is None (see async_retry_missing_ai_checks).
            if not include_previously_failed and reason_code is not None:
                continue
            from_version = self._current_from_version(entity_id)
            if from_version is None:
                continue
            candidates.append((entity_id, from_version, to_version))
            retried_entity_ids.add(entity_id)
        # Whitelisted/instant entities never reach self._pending at all
        # (decide_action sends those straight to "execute", see
        # announcer.py's own docstring), so iterating this dict already
        # excludes exactly the entities this feature deliberately never
        # checks in the first place (announce_hours=0/instant means no
        # cancel-window for anyone, the AI included), with no extra
        # filtering needed.
        for entity_id, pending in self._pending.items():
            if entity_id in retried_entity_ids:
                continue
            existing = self._ai_check_results.get(entity_id)
            if existing is not None and existing[0] == pending.to_version:
                continue  # already has a real, current-version result
            from_version = self._current_from_version(entity_id)
            if from_version is None:
                continue
            candidates.append((entity_id, from_version, pending.to_version))
        if candidates:
            self.hass.async_create_task(self._async_retry_ai_checks_sequential(candidates, ai_task_entity_id))

    async def _async_retry_ai_checks_sequential(
        self, candidates: list[tuple[str, str, str]], ai_task_entity_id: str
    ) -> None:
        for entity_id, from_version, to_version in candidates:
            await self._async_handle_ai_safety_check(entity_id, from_version, to_version, ai_task_entity_id)

    def async_add_listener(self, listener: Callable[[], None]) -> Callable[[], None]:
        """Registers a callback fired whenever self._pending/self._failed
        change (see _fire_listeners below), for sensor.py's own
        UpdateManagerPendingInstallsSensor/UpdateManagerFailedInstallsSensor.
        Same shape as coordinator.py's own async_add_listener."""
        self._listeners.append(listener)

        def _remove() -> None:
            self._listeners.remove(listener)

        return _remove

    def _fire_listeners(self) -> None:
        for listener in self._listeners:
            listener()

    def needs_manual_action_entity_ids(self) -> set[str]:
        """The "ready, but won't auto-install" set that sensor.py's
        UpdateManagerNeedsManualActionSensor shows. It lives here because
        this class has every input and pending_entities and
        _refresh_pending_notification need it too: a manual-only entity
        belongs under "Needs manual install", not "Scheduled"."""
        ready = categorize_updates(list(self._coordinator.cache.values())).get("ready", [])
        return {
            u["entity_id"]
            for u in ready
            if not (self._rollout_manager.is_queued(u["entity_id"]) or self._rollout_manager.is_in_flight(u["entity_id"]))
            and (
                needs_manual_action(
                    status=u["status"],
                    version_size=u["version_size"],
                    auto_install_excluded=bool(u.get("auto_install_excluded")),
                    trusted_vote=u.get("trusted_vote"),
                    community_problematic_count=(u.get("community_verdict") or {}).get("problematic_count", 0),
                    rules=self._rules,
                    master_enabled=self._coordinator.master_enabled,
                    auto_install_whitelisted=bool(u.get("auto_install_whitelisted")),
                    native_auto_update=bool(u.get("native_auto_update")),
                )
                or self.is_cancelled(u["entity_id"], u["latest_version"])
            )
        }

    def pending_entities(self) -> list[dict[str, Any]]:
        """The current self._pending contents, minus
        needs_manual_action_entity_ids above (a manual-only entity has its
        own "Needs manual install" toggle/sensor instead, see that
        method's own comment), in the same shape sensor.py's own
        UpdateManagerPendingInstallsSensor exposes as its `entities`
        attribute, as plain dicts rather than PendingAnnouncement
        NamedTuples, so that attribute stays JSON-serializable the same way
        UpdateManagerNeedsManualActionSensor's own `entities` already is.
        Sorted by execute_at, same order _refresh_pending_notification's
        own notification already reads in."""
        manual = self.needs_manual_action_entity_ids()
        return [
            {"entity_id": p.entity_id, "to_version": p.to_version, "execute_at": p.execute_at.isoformat()}
            for p in sorted(self._pending.values(), key=lambda p: p.execute_at)
            if p.entity_id not in manual
        ]

    def failed_entities(self) -> list[dict[str, Any]]:
        """Same reasoning as pending_entities above, for self._failed."""
        return [
            {"entity_id": entity_id, "to_version": to_version, "reason": reason}
            for entity_id, (to_version, reason) in self._failed.items()
        ]

    @callback
    def _on_recompute(self) -> None:
        self.hass.async_create_task(self._async_tick(dt_util.utcnow()))

    @callback
    def async_stop(self) -> None:
        if self._unsub_timer is not None:
            self._unsub_timer()
            self._unsub_timer = None
        if self._unsub_coordinator_listener is not None:
            self._unsub_coordinator_listener()
            self._unsub_coordinator_listener = None
        if self._unsub_manual_action_coordinator_listener is not None:
            self._unsub_manual_action_coordinator_listener()
            self._unsub_manual_action_coordinator_listener = None
        if self._unsub_manual_action_rollout_listener is not None:
            self._unsub_manual_action_rollout_listener()
            self._unsub_manual_action_rollout_listener = None

    async def async_cancel(self, entity_id: str, to_version: str, *, reason: str | None = None) -> None:
        """Cancels auto-install for this target version, also before a real
        announcement exists (a projected one, see the panel's
        projectedAutoInstallTime). decide_action checks cancelled_to_version
        on every tick, so the announcement then never starts. `to_version`
        comes from the caller. `reason` stays None for a manual cancel; only
        the AI safety check passes one."""
        self._cancelled[entity_id] = (to_version, reason)
        await self._async_remove(entity_id)
        await self._async_save()

    def async_rename_entity(self, old_entity_id: str, new_entity_id: str) -> None:
        """Moves this entity's pending, cancelled and in-flight auto-install
        state to its new entity_id after a registry rename.
        PendingAnnouncement and AutoInstallContext are NamedTuples, hence
        _replace().

        Synchronous, called from the registry listener's callback (see
        staging_skip.py, #28). The save itself runs as a background task."""
        # Popped directly rather than through relabel_key, because the nested
        # entity_id needs _replace() anyway.
        pending = self._pending.pop(old_entity_id, None)
        if pending is not None:
            self._pending[new_entity_id] = pending._replace(entity_id=new_entity_id)
        cancelled_moved = relabel_key(self._cancelled, old_entity_id, new_entity_id) is not None
        # self._postponed is persisted too, so it is part of the save
        # condition.
        postponed_moved = relabel_key(self._postponed, old_entity_id, new_entity_id) is not None
        # self._ai_check_results is persisted too, same as the three
        # above (see its own comment): joins this same save condition for
        # the identical reason postponed_moved was added to it.
        ai_check_results_moved = relabel_key(self._ai_check_results, old_entity_id, new_entity_id) is not None
        # self._custom_messages is persisted too, same as the three above
        # (see its own comment): joins this same save condition for the
        # identical reason postponed_moved/ai_check_results_moved were.
        custom_messages_moved = relabel_key(self._custom_messages, old_entity_id, new_entity_id) is not None
        if pending is not None or cancelled_moved or postponed_moved or ai_check_results_moved or custom_messages_moved:
            self.hass.async_create_task(self._async_save())
        # AutoInstallContext has no entity_id field, so it just moves.
        relabel_key(self._recently_executed, old_entity_id, new_entity_id)
        if relabel_key(self._failed, old_entity_id, new_entity_id) is not None:
            self._refresh_failed_notification()
        relabel_key(self._failure_counts, old_entity_id, new_entity_id)

    async def _async_tick(self, now: datetime) -> None:
        # Every tracked entity, plus any with a leftover announcement that has
        # left the cache; those default to "not ready" so decide_action cleans
        # them up.
        #
        # Concurrent, because this tick also runs on every recompute and a
        # settings save awaits it.
        #
        # One save at the end, because Store.async_save writes the whole file
        # each time.
        #
        # The pass is serialized against other ticks by self._lock; within a
        # tick, the gather stays parallel.
        async with self._lock:
            # self._postponed, self._cancelled, self._ai_check_results and
            # self._custom_messages are included too, so an entity that left
            # the cache still reaches _async_evaluate_one's pruning and its
            # entries don't leak.
            entity_ids = (
                set(self._coordinator.cache)
                | set(self._pending)
                | set(self._postponed)
                | set(self._cancelled)
                | set(self._ai_check_results)
                | set(self._custom_messages)
            )
            self._dirty = False
            # Reset once per tick, under the same lock, see
            # self._announce_fire_count's own comment.
            self._announce_fire_count = 0
            await asyncio.gather(*(self._async_evaluate_one(entity_id, now) for entity_id in entity_ids))
            if self._dirty:
                await self._async_save()

    async def _async_min_ha_version(self, owner: str, repo: str, tag: str) -> str | None:
        """self._min_ha_version_cache's own read-through: a cache hit never
        touches the network, a miss fetches once (min_ha_version_fetch.py)
        and only remembers a *confirmed* answer (see that module's own
        docstring for what that means): a transient failure costs nothing
        more than trying again on the next tick, never a wrongly-permanent
        "no requirement found"."""
        key = (owner, repo, tag)
        if key in self._min_ha_version_cache:
            return self._min_ha_version_cache[key]
        access_token = await self._github_auth_manager.async_get_valid_access_token()
        confirmed, version = await async_fetch_min_ha_version(self.hass, owner, repo, tag, access_token)
        if confirmed:
            self._min_ha_version_cache[key] = version
        return version

    async def _async_evaluate_one(self, entity_id: str, now: datetime) -> None:
        # A previous "Update failed" notification is dismissed once the entity
        # is installing again, however the retry started (for example from HA's
        # own dialog). Checked before the early returns below.
        state = self.hass.states.get(entity_id)
        if state is not None and state.attributes.get("in_progress"):
            self._clear_failure_state(entity_id)

        if entity_id in self._recently_executed:
            # An install is still in flight for this entity (dispatched by
            # _async_execute, not yet resolved either way: cleared by
            # was_auto_installed on success or _async_run_install's own
            # except-branch on failure). Found by review: without this
            # guard, a slow install (e.g. a firmware flash) still running
            # at the next tick (the 5-minute timer, or any earlier
            # coordinator recompute) looked exactly like a fresh "ready"
            # update with nothing pending (this class's own _pending record
            # for it was already cleared, right at the start of
            # _async_execute, before dispatching), and got a second, fully
            # redundant announce+execute cycle stacked on top of the first
            # one still running.
            return

        if self._rollout_manager.is_queued(entity_id):
            # A queued Zigbee rollout entry isn't in self._recently_executed
            # until RolloutManager dispatches it, so without this guard every
            # tick would re-announce it.
            return

        if self._rollout_manager.is_in_flight(entity_id):
            # A manually dispatched queue entry (Update all) has is_auto=False
            # and isn't in self._recently_executed either; is_in_flight() keeps
            # it from getting an auto-install announcement on top (see
            # rollout_manager.py).
            return

        cached = self._coordinator.cache.get(entity_id)
        current_to_version = cached["latest_version"] if cached else None

        postponed = self._postponed.get(entity_id)
        if postponed is not None:
            postponed_to_version, required_version = postponed
            if postponed_to_version != current_to_version:
                # A newer version appeared since the postponed one, no
                # reason to assume it has the same requirement, let it be
                # evaluated fresh below instead of carrying the old one's
                # postponed state over to it.
                del self._postponed[entity_id]
                self._dirty = True
            elif not ha_core_version_satisfies(HA_CORE_VERSION, required_version):
                # Self-healing: a postponed entity shouldn't have a
                # self._pending entry. async_mark_postponed clears it, but an
                # older leftover would otherwise never be cleared while
                # postponed.
                if entity_id in self._pending:
                    del self._pending[entity_id]
                    self._dirty = True
                    self._refresh_pending_notification()
                return
            else:
                # Core now meets the requirement: drop the postponed marker and
                # continue with a normal evaluation. available_since is reset
                # to now, so the wait starts once the update can actually be
                # installed (see coordinator.py's async_reset_available_since).
                del self._postponed[entity_id]
                self._dirty = True
                await self._coordinator.async_reset_available_since(entity_id, postponed_to_version)

        # Proactive counterpart to the check above: the release's hacs.json is
        # fetched from GitHub (and cached, see self._min_ha_version_cache)
        # before any staging wait, so the wait doesn't run while the update
        # can't be installed yet. Without a requirement found, the normal flow
        # continues.
        if cached and current_to_version:
            owner_repo_tag = parse_release_url(cached.get("release_url"))
            if owner_repo_tag is not None:
                # Not reusing required_version from the reactive branch
                # above: that one's a known-str tuple field, this one's a
                # fresh, possibly-unresolved lookup, different shapes for
                # mypy, not just a naming collision.
                proactive_required_version = await self._async_min_ha_version(*owner_repo_tag)
                if proactive_required_version is not None and not ha_core_version_satisfies(
                    HA_CORE_VERSION, proactive_required_version
                ):
                    self._postponed[entity_id] = (current_to_version, proactive_required_version)
                    self._dirty = True
                    if entity_id in self._pending:
                        del self._pending[entity_id]
                        self._refresh_pending_notification()
                    return

        # A cancellation, AI-check result or custom message for an older target
        # version no longer applies, so it is pruned from storage.
        cancelled_entry = self._prune_if_stale(self._cancelled, entity_id, current_to_version)
        cancelled_to_version = cancelled_entry[0] if cancelled_entry is not None else None
        self._prune_if_stale(self._ai_check_results, entity_id, current_to_version)
        self._prune_if_stale(self._custom_messages, entity_id, current_to_version)

        # cached["auto_install_excluded"] (coordinator.py's
        # _is_excluded_from_auto_install) covers Core, Supervisor and HAOS too,
        # as default members of excluded_entities. The master switch is passed
        # separately to decide_action, because pausing freezes a countdown
        # instead of removing it.
        #
        # A trusted voter's verdict for this version can override is_ready and
        # the size toggle, and any problematic vote blocks eligibility unless a
        # trusted "healthy" override applies (see
        # effective_auto_install_state).
        if cached:
            size_enabled = size_auto_install_enabled(cached["version_size"], self._rules)
            is_ready, rules_enabled, reason = effective_auto_install_state(
                status=cached["status"],
                size_enabled=size_enabled,
                auto_install_excluded=cached["auto_install_excluded"],
                trusted_vote=cached.get("trusted_vote"),
                community_problematic_count=(cached.get("community_verdict") or {}).get("problematic_count", 0),
                auto_install_whitelisted=cached.get("auto_install_whitelisted", False),
                native_auto_update=cached.get("native_auto_update", False),
            )
            trusted_voter_usernames = cached.get("trusted_voters_matched", []) if reason == "trusted_voter" else []
            # The countdown's anchor: coordinator.py's ready_since, computed
            # from available_since and this size's wait. Only valid when the
            # status is really "ready"; is_ready can also be True while
            # "waiting" because of a trusted "healthy" vote, and then
            # ready_since is None and the fallback below anchors on when it was
            # first noticed.
            ready_since = (
                dt_util.parse_datetime(cached["ready_since"])
                if cached.get("status") == "ready" and cached.get("ready_since")
                else None
            )
        else:
            is_ready, rules_enabled, reason, trusted_voter_usernames = False, False, None, []
            ready_since = None

        # Keeps an existing countdown's execute_at in line with the current
        # announce_wait, so a changed setting applies to running countdowns.
        #
        # Only execute_at is recomputed from the existing announced_at.
        # Re-deriving announced_at from ready_since could quietly extend a
        # countdown first announced through a trusted vote while still
        # "waiting".
        #
        # Frozen while paused, like decide_action. Never touches a failure
        # retry (self._failure_counts), whose execute_at is set by
        # handle_install_failure.
        existing = self._pending.get(entity_id)
        if self._coordinator.master_enabled and existing is not None and existing.to_version == current_to_version:
            failure = self._failure_counts.get(entity_id)
            is_failure_backoff = failure is not None and failure[0] == current_to_version and failure[1] > 0
            if not is_failure_backoff:
                fresh_execute_at = existing.announced_at + self._rules.announce_wait
                if fresh_execute_at != existing.execute_at:
                    self._pending[entity_id] = existing._replace(execute_at=fresh_execute_at)
                    self._dirty = True
                    self._refresh_pending_notification()

        action = decide_action(
            is_ready=is_ready,
            auto_install_enabled=rules_enabled,
            master_enabled=self._coordinator.master_enabled,
            installable=bool(cached and cached["installable"]),
            existing=self._pending.get(entity_id),
            cancelled_to_version=cancelled_to_version,
            current_to_version=current_to_version,
            now=now,
            announce_wait=self._rules.announce_wait,
            # The reason is only "whitelist" when effective_auto_install_state
            # forced it, so this stays in line with what decided eligibility.
            instant=reason == "whitelist",
            last_announced=self._recently_announced.get(entity_id),
        )

        # current_to_version is guaranteed non-None in both branches below:
        # decide_action only ever returns "announce"/"execute" once
        # is_ready was True, and is_ready only comes back True when cached
        # was truthy above (the else branch hardcodes it False), which is
        # exactly the one case current_to_version is a real string instead
        # of None.
        if action == "announce":
            assert current_to_version is not None
            await self._async_announce(entity_id, current_to_version, now, ready_since or now)
        elif action == "execute":
            assert current_to_version is not None
            # reason is never None here, because decide_action only returns
            # "execute" when auto_install_enabled was True; the fallback is
            # defensive.
            await self._async_execute(entity_id, current_to_version, reason or "rules", trusted_voter_usernames)
        elif action == "remove":
            await self._async_remove(entity_id)

    async def _async_announce(self, entity_id: str, to_version: str, now: datetime, anchor: datetime) -> None:
        """Records the announcement (state + event), then rebuilds the one
        "Scheduled updates" notification from self._pending's own complete,
        current contents (see _refresh_pending_notification). `cached
        ["version_size"]` is read by the caller (for the size-based
        auto-install rules check, unrelated to this), not here:
        decide_action only ever returns "announce" when is_ready was True,
        which (see _async_evaluate_one's own is_ready branch) only happens
        when `cached` is truthy, so it's always available there without a
        None guard.

        `now` and `anchor` are deliberately two different values, not the
        same one passed twice: `now` is real wall-clock time, used only for
        self._recently_announced's own re-announce-cooldown bookkeeping
        ("when did we last actually fire this"); `anchor` is what the
        countdown itself is built from (ready_since when a real one
        exists, see _async_evaluate_one's own call site), passed straight
        through to start_announcement."""
        announcement = start_announcement(entity_id, to_version, anchor, self._rules.announce_wait)
        self._pending[entity_id] = announcement
        self._recently_announced[entity_id] = (to_version, now)
        self._dirty = True
        self._refresh_pending_notification()

        # See const.py's EVENT_ANNOUNCED for the event design. from_version and
        # release_url come from the coordinator cache, like install_log.py.
        # release_url is already corrected for Core, so an automation can fetch
        # the notes itself (or through get_release_notes) and decide to cancel
        # with cancel_scheduled_install before the install runs.
        cached = self._coordinator.cache.get(entity_id)
        event_data = {
            "entity_id": entity_id,
            "from_version": cached.get("installed_version") if cached else None,
            "to_version": to_version,
            "release_url": cached.get("release_url") if cached else None,
            "execute_at": announcement.execute_at.isoformat(),
        }
        # Staggered (see self._announce_fire_count); only the event is delayed.
        # Run as a background task, because this runs inside _async_tick's
        # gather under self._lock and a sleep would hold the lock for the whole
        # batch.
        stagger_delay = self._announce_fire_count * _ANNOUNCE_FIRE_STAGGER_SECONDS
        self._announce_fire_count += 1
        if stagger_delay:
            self.hass.async_create_task(self._async_fire_announced_after_delay(stagger_delay, event_data))
        else:
            self._fire_announced(event_data)

    async def _async_fire_announced_after_delay(self, delay: float, event_data: dict[str, Any]) -> None:
        """The staggered half of _async_announce's own EVENT_ANNOUNCED fire,
        split into its own detached task so the delay never blocks
        _async_tick's own lock (see _async_announce's own comment)."""
        await asyncio.sleep(delay)
        self._fire_announced(event_data)

    def _fire_announced(self, event_data: dict[str, Any]) -> None:
        """Fires EVENT_ANNOUNCED itself, then, if an ai_task entity is
        configured, schedules the AI safety check for the exact same
        announcement, same window a person gets to cancel by hand
        (self._rules.announce_wait), on the theory the AI needs exactly
        that same window and no more. Scheduled as its own detached task,
        never awaited here: an ai_task call can take several seconds, and
        this runs from the same places _async_announce itself already
        can't block (see that method's own lock comment)."""
        self.hass.bus.async_fire(EVENT_ANNOUNCED, event_data)
        ai_task_entity_id = self._rules.ai_safety_check_entity_id
        if ai_task_entity_id and event_data["from_version"] is not None:
            self.hass.async_create_task(
                self._async_handle_ai_safety_check(
                    event_data["entity_id"], event_data["from_version"], event_data["to_version"], ai_task_entity_id
                )
            )

    async def _async_handle_ai_safety_check(
        self, entity_id: str, from_version: str, to_version: str, ai_task_entity_id: str
    ) -> None:
        """Runs the AI safety check and reacts to its verdict, scheduled
        by _fire_announced, never awaited inline there. A "blocked" verdict
        cancels the install exactly like a manual cancel does (same
        async_cancel), just with a reason attached; "passed"/"failed" are
        purely informational, kept only for the timeline's own "Passed the
        AI safety check"/"AI safety check failed" step (see
        self._ai_check_results's own comment).

        No deadline of its own tied to the announcement countdown, by
        design (same fail-open treatment a human who never got around to
        clicking Cancel in time already gets, nothing AI-specific here).
        But a "blocked" verdict that only comes back after to_version has
        already stopped being this entity's own live pending target (the
        countdown already elapsed and the install ran before the AI
        finished, or a newer update superseded it in the meantime) is
        skipped below instead of still calling async_cancel, found by code
        review: that call has no notion of "too late" on its own, so it
        would otherwise still record (and briefly show) a "Cancelled by AI
        safety check" result for a version that's already installed, before
        _async_evaluate_one's own next-tick pruning (self._cancelled's own
        comment) quietly removed it again."""
        result = await async_run_ai_safety_check(
            self.hass,
            entity_id=entity_id,
            update_name=friendly_name(self.hass, entity_id),
            from_version=from_version,
            to_version=to_version,
            ai_task_entity_id=ai_task_entity_id,
        )
        if result.status != "blocked":
            self._ai_check_results[entity_id] = (
                to_version,
                result.status,
                result.reason,
                result.reason_code,
                result.notable,
            )
            # Own save, not folded into _async_tick's own end-of-tick one:
            # this runs from a detached background task _fire_announced
            # creates, outside that tick's own lock/save cycle entirely.
            await self._async_save()
            return
        cached = self._coordinator.cache.get(entity_id)
        if cached is None or cached["latest_version"] != to_version:
            return
        await self.async_cancel(entity_id, to_version, reason=result.reason)

    @callback
    def _refresh_pending_notification(self) -> None:
        """Rebuilds the single "Scheduled updates" notification from all of
        self._pending, sorted by execute_at, and dismisses it when nothing
        is pending. Also fires _listeners for sensor.py's
        UpdateManagerPendingInstallsSensor. Excludes
        needs_manual_action_entity_ids, because those never count down."""
        self._fire_listeners()
        manual = self.needs_manual_action_entity_ids()
        pending = sorted((p for p in self._pending.values() if p.entity_id not in manual), key=lambda p: p.execute_at)
        # The Sidebar toggle only gates the notification; the sensor keeps
        # showing the real picture.
        if not pending or not self._notify_settings.get(CONF_NOTIFY_SCHEDULED_SIDEBAR, True):
            persistent_notification.async_dismiss(self.hass, _PENDING_NOTIFICATION_ID)
            return
        strings = localized_strings(self.hass, _NOTIFICATION_STRINGS)
        items = "\n".join(
            strings["item"].format(
                name=friendly_name(self.hass, p.entity_id),
                to_version=p.to_version,
                when=dt_util.as_local(p.execute_at).strftime("%d-%m-%Y %H:%M"),
            )
            for p in pending
        )
        persistent_notification.async_create(
            self.hass,
            strings["body"].format(
                count=len(pending), plural="" if len(pending) == 1 else "s", items=items, url=_PANEL_UPDATES_URL
            ),
            title=strings["title"],
            notification_id=_PENDING_NOTIFICATION_ID,
        )

    async def _async_execute(
        self, entity_id: str, to_version: str, reason: AutoInstallReason, trusted_voter_usernames: list[str]
    ) -> None:
        # announced_at is read before _async_remove clears it, because
        # install_log.py records it as "Announced".
        pending = self._pending.get(entity_id)
        announced_at = pending.announced_at if pending is not None else None

        # The decision is final before the install is dispatched: once the wait
        # has ended, a cancel that arrives during dispatch is too late, instead
        # of racing for self._pending.
        await self._async_remove(entity_id)

        service_data = install_service_data(self.hass, entity_id)

        # A no-op ("dispatch") outside an active Zigbee rollout (see
        # rollout_manager.py). "queued" means a sibling device is installing
        # now; RolloutManager installs this one when it's its turn and then
        # calls mark_recently_executed.
        #
        # Wrapped in try/except, because this runs in _async_tick's gather
        # without return_exceptions and an error would abort the tick before
        # the save. self._pending is already cleared, so the entity is simply
        # evaluated again next tick.
        context = AutoInstallContext(
            to_version=to_version,
            reason=reason,
            trusted_voter_usernames=trusted_voter_usernames,
            announced_at=announced_at,
        )
        try:
            result = await self._rollout_manager.async_request_install(
                entity_id, to_version, service_data, is_auto=True, context=context
            )
        except Exception:
            _LOGGER.exception("Update Manager couldn't check the rollout queue for %s", entity_id)
            return
        if result == "queued":
            return

        # Recorded before dispatching, because coordinator.py's install
        # listener can see the new installed_version before update.install
        # returns.
        self._recently_executed[entity_id] = context
        # Its own task, not awaited inline: an install can take a while
        # (e.g. firmware download/flash), and one slow/failing entity
        # shouldn't hold up evaluating every other entity in the same tick.
        # blocking=True here (unlike the old blocking=False) so a genuine
        # install failure actually raises inside this task and gets logged
        # with our own context, instead of only ever surfacing as HA's
        # generic unhandled-task-exception log with no mention of
        # Update Manager at all.
        self.hass.async_create_task(self._async_run_install(entity_id, to_version, service_data))

    def mark_recently_executed(self, entity_id: str, context: AutoInstallContext) -> None:
        """Called by rollout_manager.py (via the setter it's given in
        __init__.py) when it dispatches a queued, auto-install-originated
        entry itself, once that entity's own turn in a Zigbee rollout
        finally comes: _async_execute above already does this directly
        for the immediately-dispatched (not queued at all) case; this
        covers the "was deferred, RolloutManager pressed the button later"
        case, so was_auto_installed() still attributes it correctly (and
        with the same reason/announced_at captured back when this was
        first requested, not whatever might apply *now*) either way."""
        self._recently_executed[entity_id] = context

    def was_auto_installed(self, entity_id: str, to_version: str) -> AutoInstallContext | None:
        """Consumed once by __init__.py's install listener: non-None only
        when this install was the one _async_execute dispatched.

        The record is only popped on a match, so a different version change
        on the same entity doesn't discard a still valid record.

        Also clears the entity's failed and retrying state, whatever the
        match, because it completed an install."""
        self._clear_failure_state(entity_id)
        context = self._recently_executed.get(entity_id)
        if context is None or context.to_version != to_version:
            return None
        del self._recently_executed[entity_id]
        return context

    async def async_dispatch_install(self, service_data: dict[str, Any], context: Context | None = None) -> None:
        """The actual update.install call. HACS and Marketplace-backed
        entities are serialized through self._install_lock (for the shared
        /tmp/hacs_backup directory); everything else dispatches freely, so
        the tier gate's parallel "safe" tier keeps working. Public, so
        websocket_api.py's manual install uses the same lock.

        Every install path passes through here, which is why the
        firmware-version submission for the version being left is captured
        right before the call (see coordinator.py's
        snapshot_firmware_version_submission_candidate), and why
        rollout_manager.py's async_wait_for_backup_clear is awaited here: in
        an "Update all" batch every entity's tier check passed before any
        install had started a backup."""
        # nullcontext supports `async with` since Python 3.10, so the call is
        # written once and only the lock varies.
        entity_id = service_data.get("entity_id")
        if isinstance(entity_id, str):
            firmware_snapshot = self._coordinator.snapshot_firmware_version_submission_candidate(entity_id)
            if firmware_snapshot is not None:
                self.hass.async_create_task(
                    self._coordinator.async_submit_firmware_version_submission_candidate(entity_id, firmware_snapshot)
                )
            # One more backup-lock check, right here, right before the
            # call that actually matters. See
            # rollout_manager.py's own async_wait_for_backup_clear for why
            # the earlier tier-gate check alone isn't enough for a same-
            # instant batch like "Update all".
            await self._rollout_manager.async_wait_for_backup_clear(entity_id)
        lock = self._install_lock if isinstance(entity_id, str) and is_hacs_entity(self.hass, entity_id) else nullcontext()
        async with lock:
            await self.hass.services.async_call("update", "install", service_data, blocking=True, context=context)

    async def _async_run_install(self, entity_id: str, to_version: str, service_data: dict[str, Any]) -> None:
        try:
            await self.async_dispatch_install(service_data)
        except Exception as exception:
            required_version = min_ha_version_required(exception)
            if required_version is not None:
                # Deliberately quieter than the generic failure's own
                # _LOGGER.exception below: this is a known, recoverable
                # condition (see self._postponed's own comment), not
                # something actually wrong, and it'll keep rediscovering
                # the exact same thing on every tick until the user's own
                # HA Core version changes.
                _LOGGER.debug(
                    "Update Manager postponed %s: needs Home Assistant %s or newer",
                    entity_id,
                    required_version,
                )
                self._postponed[entity_id] = (to_version, required_version)
                self._dirty = True
                # Removes the entity from self._recently_executed, which
                # otherwise made _async_evaluate_one treat it as installing
                # forever, even after Core met the requirement.
                self._release_recently_executed(entity_id, to_version)
                return
            reason = failure_reason_for(exception)
            if reason is not None:
                # Same "known, recoverable, not actually wrong" reasoning as
                # the min_ha_version_required branch above, for the other
                # labeled failure this project recognizes (Marketplace's own
                # one-time "accept the warning" gate, see
                # _MARKETPLACE_WARNING_NOT_ACCEPTED_KEY's own comment):
                # nothing here needs a developer's traceback, a plain fact
                # does the whole job.
                _LOGGER.debug("Update Manager's auto-install for %s failed: %s", entity_id, reason)
            else:
                _LOGGER.exception("Update Manager's auto-install failed for %s", entity_id)
            self.handle_install_failure(entity_id, to_version, reason=reason)

    def handle_install_failure(self, entity_id: str, to_version: str, *, reason: str | None = None) -> None:
        """Shared by _async_run_install's except branch and
        rollout_manager.py (through the setter from __init__.py), because
        RolloutManager dispatches queued installs itself. Auto-install only:
        handle_manual_install_failure marks the same failure without
        scheduling a retry for a one-off click.

        `reason` (such as "warning_not_accepted", see failure_reason_for)
        only changes the notification text; there's nothing cheap to check
        first, so it uses the normal backoff."""
        if not self._mark_failed(entity_id, to_version, reason=reason):
            return

        # Escalating backoff (see _FAILURE_BACKOFF_SCHEDULE): a new run of
        # failures for this to_version starts at 1, because a version change or
        # a success clears the count through _clear_failure_state.
        previous = self._failure_counts.get(entity_id)
        consecutive = previous[1] + 1 if previous is not None and previous[0] == to_version else 1
        self._failure_counts[entity_id] = (to_version, consecutive)
        delay = _FAILURE_BACKOFF_SCHEDULE[min(consecutive, len(_FAILURE_BACKOFF_SCHEDULE)) - 1]
        now = dt_util.utcnow()

        # The retry is an ordinary PendingAnnouncement, so the rest of the
        # system treats it like any scheduled auto-install. announced_at is
        # now, when this retry cycle started, because the original is already
        # cleared.
        self._pending[entity_id] = PendingAnnouncement(
            entity_id=entity_id, to_version=to_version, announced_at=now, execute_at=now + delay
        )
        self._dirty = True
        self._refresh_pending_notification()

    async def async_mark_postponed(self, entity_id: str, to_version: str, required_version: str) -> None:
        """Called by websocket_api.py's _async_run_manual_install when a
        manual install needs a newer HA Core, so that fact is shared with
        auto-install. Saved immediately, like async_cancel.

        Also clears an existing self._pending announcement, because a manual
        click can happen while one is still active, which would show "will
        auto-install" next to "Postponed"."""
        self._postponed[entity_id] = (to_version, required_version)
        if entity_id in self._pending:
            del self._pending[entity_id]
            self._refresh_pending_notification()
        await self._async_save()

    def handle_manual_install_failure(self, entity_id: str, to_version: str, *, reason: str | None = None) -> None:
        """websocket_api.py's _handle_install dispatches update.install in
        the background, so a failure there is caught here and gets the same
        "Failed updates" notification, without handle_install_failure's
        backoff."""
        self._mark_failed(entity_id, to_version, reason=reason)

    def _release_recently_executed(self, entity_id: str, to_version: str) -> None:
        """Clears self._recently_executed for entity_id once an auto-install
        attempt has resolved without installed_version actually changing
        (a real failure, or a postponement). was_auto_installed is the
        only *other* place that clears it, and it's never called if
        installed_version never actually changes, so this stays recorded
        forever otherwise. Also, since _async_evaluate_one treats any
        entity_id still in self._recently_executed as "install in flight",
        leaving this in place would permanently freeze the entity out of
        ever being re-announced, even once self._postponed resolves or a
        later attempt would otherwise succeed. A no-op for a queued entry
        (or a manual install) that was never auto-install's own doing in
        the first place (never set in self._recently_executed to begin
        with), or for a stale record left by some other, unrelated
        dispatch for a different to_version."""
        context = self._recently_executed.get(entity_id)
        if context is not None and context.to_version == to_version:
            del self._recently_executed[entity_id]

    def _mark_failed(
        self, entity_id: str, to_version: str, *, reason: str | None = None
    ) -> bool:
        """Shared by handle_install_failure and
        handle_manual_install_failure: records the failure in the "Failed
        updates" notification and fires EVENT_INSTALL_FAILED.

        Never reached for a too-old HA Core postponement, which is treated
        as a known, recoverable condition everywhere, so no failure event
        fires for it.

        Returns False and does nothing when the entity is already on the
        version this failure is about, a general safety net against a
        "couldn't install" notification after an install that did succeed.

        `reason` (only "warning_not_accepted" now) only changes this
        entity's notification text."""
        self._release_recently_executed(entity_id, to_version)

        state = self.hass.states.get(entity_id)
        if state is not None and state.attributes.get("installed_version") == to_version:
            self._clear_failure_state(entity_id)
            return False

        self._failed[entity_id] = (to_version, reason)
        self._refresh_failed_notification()
        # See const.py's own EVENT_ANNOUNCED docstring for the events
        # design overall.
        self.hass.bus.async_fire(EVENT_INSTALL_FAILED, {"entity_id": entity_id, "to_version": to_version})
        return True

    async def _async_remove(self, entity_id: str) -> None:
        # Also called at the start of every _async_execute. Fully delegated to
        # _clear_failure_state, because a failure retry is itself a
        # PendingAnnouncement in self._pending.
        self._clear_failure_state(entity_id)

    @callback
    def _clear_failure_state(self, entity_id: str) -> None:
        """Fully resets entity_id's failed/retrying state: any pending
        announcement (a normal countdown, or a failure-driven retry --
        indistinguishable here on purpose, see handle_install_failure),
        the shared "Failed updates" notification entry, and the
        consecutive-failure count driving the backoff schedule. Every call
        site here means "this entity's failed/pending state no longer
        applies" (a genuinely fresh attempt starting, a success, or this
        entity no longer being our concern at all), which is exactly when
        any of these would otherwise linger."""
        if entity_id in self._pending:
            del self._pending[entity_id]
            self._dirty = True
            self._refresh_pending_notification()
        if self._failed.pop(entity_id, None) is not None:
            self._refresh_failed_notification()
        self._failure_counts.pop(entity_id, None)
        if self._postponed.pop(entity_id, None) is not None:
            self._dirty = True

    @callback
    def _refresh_failed_notification(self) -> None:
        """Rebuilds the single "Failed updates" notification from
        self._failed's own complete, current contents, same
        one-notification-total reasoning as _refresh_pending_notification.
        Dismissed entirely once nothing is left failed. An entity with a
        recognized reason tag (see _mark_failed) gets a specific item
        template (e.g. "item_warning_not_accepted") instead of the generic
        one, same strings dict, just a different key, falling back to
        "item" for anything unrecognized or unset. Also fires _listeners,
        the same trigger sensor.py's own UpdateManagerFailedInstallsSensor
        refreshes from."""
        self._fire_listeners()
        if not self._failed or not self._notify_settings.get(CONF_NOTIFY_FAILED_SIDEBAR, True):
            persistent_notification.async_dismiss(self.hass, _FAILED_NOTIFICATION_ID)
            return
        strings = localized_strings(self.hass, _FAILED_NOTIFICATION_STRINGS)
        items = "\n".join(
            strings.get(f"item_{reason}", strings["item"]).format(
                name=friendly_name(self.hass, entity_id), to_version=to_version
            )
            for entity_id, (to_version, reason) in self._failed.items()
        )
        persistent_notification.async_create(
            self.hass,
            strings["body"].format(
                count=len(self._failed), plural="" if len(self._failed) == 1 else "s", items=items, url=_PANEL_UPDATES_URL
            ),
            title=strings["title"],
            notification_id=_FAILED_NOTIFICATION_ID,
        )

    def record_installed(self, entity_id: str, from_version: str, to_version: str) -> None:
        """Called from __init__.py's install listener when an install is
        confirmed done: adds entity_id to self._recently_installed (moving
        an older entry to the end) and rebuilds the "Installed updates"
        notification, capped at _MAX_RECENTLY_INSTALLED."""
        self._recently_installed.pop(entity_id, None)
        self._recently_installed[entity_id] = (from_version, to_version)
        while len(self._recently_installed) > _MAX_RECENTLY_INSTALLED:
            self._recently_installed.pop(next(iter(self._recently_installed)))
        self._refresh_installed_notification()

    @callback
    def _refresh_installed_notification(self) -> None:
        """Rebuilds the single notification for self._recently_installed.
        Nothing empties it while running, so it is only dismissed when the
        toggle is off or after a restart (async_start calls this then)."""
        if not self._recently_installed or not self._notify_settings.get(CONF_NOTIFY_INSTALLED_SIDEBAR, False):
            persistent_notification.async_dismiss(self.hass, _INSTALLED_NOTIFICATION_ID)
            return
        strings = localized_strings(self.hass, _INSTALLED_NOTIFICATION_STRINGS)
        items = "\n".join(
            strings["item"].format(name=friendly_name(self.hass, entity_id), to_version=to_version)
            for entity_id, (_, to_version) in self._recently_installed.items()
        )
        persistent_notification.async_create(
            self.hass,
            strings["body"].format(
                count=len(self._recently_installed),
                plural="" if len(self._recently_installed) == 1 else "s",
                items=items,
            ),
            title=strings["title"],
            notification_id=_INSTALLED_NOTIFICATION_ID,
        )

    @callback
    def _refresh_manual_action_notification(self) -> None:
        """Rebuilds the single notification for
        needs_manual_action_entity_ids, a derived view with its own
        coordinator and rollout_manager subscriptions (see async_start)."""
        manual_ids = self.needs_manual_action_entity_ids()
        if not manual_ids or not self._notify_settings.get(CONF_NOTIFY_MANUAL_SIDEBAR, False):
            persistent_notification.async_dismiss(self.hass, _MANUAL_ACTION_NOTIFICATION_ID)
            return
        strings = localized_strings(self.hass, _MANUAL_ACTION_NOTIFICATION_STRINGS)
        entries = [
            (entity_id, cached["latest_version"])
            for entity_id in sorted(manual_ids)
            if (cached := self._coordinator.cache.get(entity_id)) is not None
        ]
        # manual_ids can briefly be ahead of the coordinator cache, so an empty
        # list skips the refresh instead of showing a notification without
        # items.
        if not entries:
            persistent_notification.async_dismiss(self.hass, _MANUAL_ACTION_NOTIFICATION_ID)
            return
        items = "\n".join(
            strings["item"].format(name=friendly_name(self.hass, entity_id), to_version=to_version)
            for entity_id, to_version in entries
        )
        persistent_notification.async_create(
            self.hass,
            strings["body"].format(
                count=len(entries), plural="" if len(entries) == 1 else "s", items=items, url=_PANEL_UPDATES_URL
            ),
            title=strings["title"],
            notification_id=_MANUAL_ACTION_NOTIFICATION_ID,
        )
