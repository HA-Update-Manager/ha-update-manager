"""Paces firmware installs across Zigbee devices on the same network, one
device at a time, because parallel OTA traffic can destabilise the mesh. Any
two devices on the network are paced, not only identical models, since radio
load is a property of the whole network. See zigbee.py for how a device is
recognised as Zigbee and which network it belongs to.

The pacing follows rollout.py's pure queue logic (build_queue,
next_ready_device, mark_installed); this module is the Home Assistant
wiring: grouping real devices through the device registry, calling
`update.install` when a device's turn comes, and persisting the queue across
restarts. It works on its own entries list rather than a
`rollout.RolloutQueue`, because the wait is always zero and entries carry
extra bookkeeping (service_data, whether auto-install requested it).

Deliberately narrow: only Zigbee devices are paced, the next device starts
once the previous one has confirmably finished, and a queue only exists once
a second device from the same group is asked to install while one is in
flight. A single device always installs immediately."""
from __future__ import annotations

import asyncio
import logging
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Any, Literal

from homeassistant.components import persistent_notification
from homeassistant.components.backup import async_get_manager
# BackupManagerState is never re-exported from the package root (confirmed
# against both dev and master), only async_get_manager is.
from homeassistant.components.backup.manager import BackupManagerState
from homeassistant.components.update import UpdateEntityFeature
from homeassistant.core import Context, HomeAssistant, State, callback
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers import issue_registry as ir
from homeassistant.helpers.event import async_track_time_interval
from homeassistant.helpers.storage import Store
from homeassistant.util import dt as dt_util

from .announcer import AutoInstallContext
from .const import CONF_NOTIFY_STUCK_SIDEBAR, DEFAULT_NOTIFY_SETTINGS, DOMAIN, localized_strings
from .coordinator import UpdateManagerCoordinator, home_assistant_component_for_entity
from .entity_rename import relabel_key
from .install_tiers import FIRST_GATED_RANK, TIER_RANK, tier_for_entity
from .semver import failure_reason_for, min_ha_version_required
from .zigbee import device_for_entity, is_zigbee_entity, zigbee_network_id

_LOGGER = logging.getLogger(__name__)

STORAGE_VERSION = 1
STORAGE_KEY = f"{DOMAIN}_rollout_queues"

RequestResult = Literal["dispatch", "queued"]

_PANEL_UPDATES_URL = "/update-manager/updates"

_STALLED_NOTIFICATION_ID = f"{DOMAIN}_stalled_installs"

# Public, so repairs.py imports it instead of keeping its own copy.
STUCK_ISSUE_ID_PREFIX = "install_stuck_"


def stuck_issue_id(entity_id: str) -> str:
    return f"{STUCK_ISSUE_ID_PREFIX}{entity_id}"

# Picked by hass.config.language, like install_manager.py's
# _NOTIFICATION_STRINGS (the shared helper lives in const.py to avoid a
# circular import). Tells the user when an install never finished and the queue
# moved on (see _async_advance_past_stalled_front). Separate from
# install_manager.py's "Failed updates" notification, which is for a dispatch
# that raised; this is for an install that started and never completed, which
# is common and not necessarily a fault for a battery-powered Zigbee device.
#
# One notification_id for every stalled entity, rebuilt from self._stalled by
# _refresh_stalled_notification.
_STALLED_NOTIFICATION_STRINGS = {
    "en": {
        "title": "Updates that didn't finish",
        "body": (
            "{count} update{plural} didn't install successfully:\n\n{items}\n\n"
            "Try installing again from the [Update Manager page]({url})."
        ),
        # No mention of "the rest of the queue": every Zigbee dispatch, even a
        # lone one, creates a 1-entry queue internally (see
        # _async_request_past_tier_gate), so that would read oddly for a single
        # device.
        "item_zigbee": "* **{name}** (a battery-powered Zigbee device? It may need waking up first)",
        "item_neutral": "* **{name}**",
    },
    "nl": {
        "title": "Updates die niet zijn gelukt",
        "body": (
            "{count} update{plural} is niet gelukt:\n\n{items}\n\n"
            "Probeer opnieuw te installeren via de [Update Manager-pagina]({url})."
        ),
        "item_zigbee": "* **{name}** (een batterij-gevoed Zigbee-apparaat? Die moet misschien eerst wakker gemaakt worden)",
        "item_neutral": "* **{name}**",
    },
}

# An entity that's been unavailable this long no longer counts as "blocking"
# for the tier gate below. Deliberately short and deliberately never
# notified about (contrast with
# _STUCK_THRESHOLD below): genuinely offline is common and usually resolves
# itself (the update simply reappears once the device reconnects), not
# something worth interrupting anyone over.
_UNAVAILABLE_GRACE = timedelta(minutes=2)

# How long an entity may stay continuously in_progress before a Repair issue is
# raised, used only for entities that report no update_percentage. Without a
# progress signal, slow and stalled look the same, so this is a fixed duration;
# _STALL_WINDOW handles entities that report a percentage.
_STUCK_THRESHOLD = timedelta(hours=1)

# For an entity that reports update_percentage (ZHA and Zigbee2MQTT both do for
# an OTA): flagged once the percentage hasn't risen for this long, measured
# from progress_last_increase_at in self._in_flight. A percentage that keeps
# climbing never trips it.
_STALL_WINDOW = timedelta(minutes=15)

_RECHECK_INTERVAL = timedelta(seconds=30)

# How long a persisted self._recently_manual record can still match. Generous,
# because installs can take a while and Core's record must survive the restart
# it causes; not so long that a stalled install's record matches some much
# later install of the same to_version.
_MANUAL_RECORD_MAX_AGE = timedelta(hours=1)

# How long a freshly dispatched queue front gets before
# _async_recheck_queue_fronts may call it stalled. update.install returning
# doesn't mean in_progress is already true, and a tick seconds after dispatch
# otherwise advanced the queue and started the next device while the first was
# still installing.
_FRONT_GRACE = timedelta(seconds=60)

# How long recently_installing_entity_ids keeps reporting an entity as
# installing after in_progress was last seen true on the 30-second tick. A
# sleepy Zigbee device's in_progress is false between wake cycles, and a
# freshly loaded panel has no memory of its own, so it would show no spinner.
# Longer than _FRONT_GRACE, because it is only sampled every 30 seconds
# (_RECHECK_INTERVAL).
_RECENTLY_INSTALLING_GRACE = timedelta(minutes=2)

# How long _counts_as_blocking treats a just-decided "dispatch"
# (_InFlightInstall.dispatch_requested_at) as in_progress=True. update.install
# runs as a background task, so in_progress takes a moment to turn true, and a
# concurrent request could otherwise pass the tier gate alongside it. Only
# bridges that gap, so it is short.
_DISPATCH_GRACE = timedelta(seconds=5)

# How long Core's install waits for an already installing "safe"-tier entity
# before proceeding anyway (see _pending_safe_tier_entity). Core's install
# triggers a backup, and HA pauses every other install while a backup runs, so
# an app update dispatched alongside Core gets cut short. Capped, unlike the
# ZHA/Core mutex, because an in_progress flag can get stuck (seen with
# Marketplace) and Core shouldn't wait forever on it; the trade-off is that a
# genuinely slow safe-tier install can occasionally still be cut off.
_CORE_SAFE_TIER_WAIT_CAP = timedelta(minutes=3)

# How often async_wait_for_backup_clear re-checks Home Assistant's own
# backup lock while it's actively waiting. Cheap (a local state read, no
# network), so a short interval costs nothing and keeps the wait feeling
# responsive once the backup actually clears.
_LATE_BACKUP_WAIT_POLL = timedelta(seconds=2)


def _serialize_context(context: AutoInstallContext | None) -> dict[str, Any] | None:
    if context is None:
        return None
    return {
        "to_version": context.to_version,
        "reason": context.reason,
        "trusted_voter_usernames": context.trusted_voter_usernames,
        "announced_at": context.announced_at.isoformat() if context.announced_at is not None else None,
    }


def _deserialize_context(data: dict[str, Any] | None) -> AutoInstallContext | None:
    if data is None:
        return None
    return AutoInstallContext(
        to_version=data["to_version"],
        reason=data["reason"],
        trusted_voter_usernames=data.get("trusted_voter_usernames", []),
        announced_at=dt_util.parse_datetime(data["announced_at"]) if data.get("announced_at") else None,
    )


def _serialize_ha_context(context: Context | None) -> str | None:
    # Just user_id: id/parent_id are only meaningful for the original,
    # in-flight call this Context was created for, not something worth
    # reconstructing across a restart. A fresh Context with only user_id set
    # still attributes correctly (see _QueuedEntry.ha_context's own comment).
    return context.user_id if context is not None else None


def _deserialize_ha_context(user_id: str | None) -> Context | None:
    return Context(user_id=user_id) if user_id else None


def _serialize_entry(entry: "_QueuedEntry") -> dict[str, Any]:
    return {
        "entity_id": entry.entity_id,
        "to_version": entry.to_version,
        "service_data": entry.service_data,
        "is_auto": entry.is_auto,
        "context": _serialize_context(entry.context),
        "ha_context": _serialize_ha_context(entry.ha_context),
    }


def _deserialize_entry(data: dict[str, Any]) -> "_QueuedEntry":
    return _QueuedEntry(
        data["entity_id"],
        data["to_version"],
        data["service_data"],
        data["is_auto"],
        _deserialize_context(data.get("context")),
        _deserialize_ha_context(data.get("ha_context")),
    )


@dataclass
class _InFlightInstall:
    """Everything this module tracks about one entity's current or recent
    install attempt, in one place so every lifecycle end clears it all at
    once.

    - front_since: when the entity became its Zigbee queue's front (see
      _FRONT_GRACE).
    - started_at: when it was first seen continuously in_progress (see
      _STUCK_THRESHOLD); separate from front_since, because in_progress can
      turn true a moment after dispatch.
    - progress_high_water, progress_last_increase_at: the stall check (see
      _STALL_WINDOW), only for entities that report update_percentage.
    - last_true_at: the last tick that saw in_progress true (see
      _RECENTLY_INSTALLING_GRACE and recently_installing_entity_ids); never
      used by stall detection.
    - force_cleared: the manual "stop waiting" override (Repair fix flow or
      the dialog button).
    - dispatch_requested_at: when async_request_install last decided
      "dispatch", bridging the delay before in_progress turns true (see
      _DISPATCH_GRACE); cleared once the attribute catches up or the window
      expires."""

    front_since: datetime | None = None
    started_at: datetime | None = None
    progress_high_water: float | None = None
    progress_last_increase_at: datetime | None = None
    last_true_at: datetime | None = None
    force_cleared: bool = False
    dispatch_requested_at: datetime | None = None


class _QueuedEntry:
    __slots__ = ("entity_id", "to_version", "service_data", "is_auto", "context", "ha_context")

    def __init__(
        self,
        entity_id: str,
        to_version: str,
        service_data: dict[str, Any],
        is_auto: bool,
        context: AutoInstallContext | None = None,
        ha_context: Context | None = None,
    ) -> None:
        self.entity_id = entity_id
        self.to_version = to_version
        self.service_data = service_data
        # Only auto-install's own requests should end up marked as
        # "auto_installed" in install_log.py once this module is the one
        # that actually dispatches them later (see _async_dispatch):
        # a manually-triggered request (the dialog's Install button, or
        # Update All) that happens to get queued behind another device must
        # never be misattributed as automatic just because this module was
        # the one that eventually pressed the button for it.
        self.is_auto = is_auto
        # Only set when is_auto is True: the reason and timing
        # install_manager.py's _async_execute captured, so _async_dispatch can
        # attribute the install when this entry's turn comes, possibly much
        # later.
        self.context = context
        # The websocket caller's Context (with user_id), captured by
        # websocket_api.py's _handle_install and passed to _async_dispatch's
        # service call, so a manual install still reads as "manual" in History
        # however long it waited (see __init__.py's "manual" vs "external"
        # comment). None for is_auto entries or when nothing better is known.
        self.ha_context = ha_context


class RolloutManager:
    def __init__(
        self,
        hass: HomeAssistant,
        coordinator: UpdateManagerCoordinator,
        config_entry_id: str,
        notify_settings: dict[str, bool] | None = None,
    ) -> None:
        self.hass = hass
        self._coordinator = coordinator
        self._config_entry_id = config_entry_id
        self._store: Store[dict[str, Any]] = Store(hass, STORAGE_VERSION, STORAGE_KEY)
        # group_key -> ordered list of not-yet-confirmed-complete entries.
        # The first entry in each list is the one currently dispatched
        # (in flight); the rest are still waiting their turn. A group with
        # no entry here at all simply doesn't exist yet (see this module's
        # own docstring: reactive, not built proactively).
        self._queues: dict[str, list[_QueuedEntry]] = {}
        # entity_id -> the request held back only by the tier gate (see
        # _tier_blocking_entity). Not keyed by group_key, because the tier gate
        # waits for whatever is blocking at that moment, re-checked on every
        # retry. A request that then also needs network pacing moves into
        # self._queues once the tier gate clears (see
        # _async_dispatch_past_tier_gate).
        self._tier_blocked: dict[str, _QueuedEntry] = {}
        # entity_id currently inside async_wait_for_backup_clear's own wait
        # loop, a *second*, later backup-lock check, right before
        # install_manager.py's own async_dispatch_install actually calls
        # update.install, closing the race a same-instant batch (e.g.
        # "Update all") opens: every entity's own earlier tier-gate check
        # (_tier_blocking_entity, feeding self._tier_blocked above) can run
        # before any of them has actually started, so none of them yet see
        # the backup the first one is about to trigger. Deliberately not a
        # _QueuedEntry/self._tier_blocked entry, this runs well past this
        # module's own queueing/dedup bookkeeping (to_version/context
        # aren't even available this deep in the dispatch funnel), so a
        # plain, unpersisted set is simplest; not persisted across a
        # restart either, same reasoning as self._in_flight below (the
        # dispatch task doing the actual waiting is gone too, in that
        # case, nothing left to resume). Joined into tier_blocked_entity_ids/
        # tier_blocked_due_to_backup_entity_ids below so the panel shows
        # the exact same "Waiting for X to finish backing up" wording for
        # this later check, no separate panel wiring needed.
        self._late_backup_wait: set[str] = set()
        # entity_id -> _InFlightInstall (see that dataclass). Not persisted: an
        # in-flight attempt or a manual override belongs to the current run,
        # and a new instance sees what is in_progress by itself.
        self._in_flight: dict[str, _InFlightInstall] = {}
        # entity_id currently showing a "didn't finish" notification --
        # purely to rebuild _refresh_stalled_notification's own single
        # notification from the current, complete picture. Not persisted,
        # same reasoning as self._in_flight above: a stall is a fact about
        # the current runtime session, and _on_install_completed already
        # clears this the moment a later attempt (auto or manual) actually
        # succeeds, restart or not.
        self._stalled: set[str] = set()
        # Settings > Notifications toggles, passed in already derived from
        # entry.options (see install_manager.py's self._notify_settings).
        self._notify_settings: dict[str, bool] = notify_settings if notify_settings is not None else dict(DEFAULT_NOTIFY_SETTINGS)
        # Told about by __init__.py so a queue-dispatched auto-install still
        # gets correctly attributed in install_log.py, see
        # set_recently_executed_setter's own docstring.
        self._mark_recently_executed: Callable[[str, AutoInstallContext], None] | None = None
        # Like _mark_recently_executed: a queued entry's install can fail once
        # this module dispatches it. Two handlers, because a queued entry is
        # either auto-install's (install_manager.py's handle_install_failure,
        # with a backoff retry) or a manual click
        # (handle_manual_install_failure, without one). Callable[..., None],
        # because both also take an optional reason= keyword.
        self._handle_install_failure: Callable[..., None] | None = None
        self._handle_manual_install_failure: Callable[..., None] | None = None
        # Same wiring pattern as the two above, see set_postponed_handler's
        # own docstring: a queued install can also fail with "needs a newer
        # HA Core", same as the two non-queued paths (install_manager.py's
        # own auto-install path, websocket_api.py's manual one) already
        # handle. One handler, not two, unlike the failure handlers above:
        # install_manager.py's own async_mark_postponed already treats a
        # postponement the same regardless of which path discovered it, no
        # auto-vs-manual distinction needed here either.
        self._mark_postponed: Callable[[str, str, str], Awaitable[None]] | None = None
        # install_manager.py's own async_dispatch_install, which serializes
        # the actual update.install call against every other one this
        # module or install_manager.py's own _async_run_install dispatches
        # at the same time (see that method's own docstring for the shared
        # /tmp/hacs_backup-directory race it exists to prevent). Same
        # wiring pattern as the handlers above; falls back to a bare,
        # unserialized hass.services.async_call below whenever this is
        # still None (not expected in practice, __init__.py always wires it
        # before this module's own dispatch loop can run, but a queued
        # install shouldn't simply never happen if that assumption is ever
        # wrong).
        self._dispatch_install: Callable[[dict[str, Any], Context | None], Awaitable[None]] | None = None
        self._unsub_install_listener: Callable[[], None] | None = None
        self._unsub_periodic_recheck: Callable[[], None] | None = None
        # Fired by _async_save below, the one place every real mutation of
        # self._queues/self._tier_blocked already funnels through to persist
        # -- see async_add_change_listener's own docstring for why this
        # exists (staging_skip.py's own re-evaluation trigger).
        self._change_listeners: list[Callable[[], None]] = []
        # A separate list from self._change_listeners, whose contract is queue
        # and tier-blocked changes (staging_skip.py's trigger); this one is
        # fired from _refresh_stalled_notification for sensor.py's
        # UpdateManagerStuckInstallsSensor.
        self._stalled_listeners: list[Callable[[], None]] = []
        # A private copy rather than self._coordinator.master_enabled, because
        # install_manager.py and staging_skip.py already compare against the
        # shared flag, and a third one in websocket_api.py's gather could see
        # it already updated and skip its own reaction (see
        # async_set_master_enabled).
        self._master_enabled = True
        # entity_id -> (to_version, user_id, recorded_at): recorded when a
        # manual request is made (async_request_install, whether it dispatches
        # or waits), consumed once by was_manually_requested. HA only
        # attributes a call's Context to state writes within 5 seconds
        # (CONTEXT_RECENT_TIME_SECONDS) and installs take longer, so this is
        # our own record of who asked, read whenever the install completes.
        #
        # to_version is None for a record from note_external_install_request
        # (an install from HA's own dialog, seen through __init__.py's
        # EVENT_CALL_SERVICE listener), which doesn't know the version; None
        # matches any version. recorded_at (isoformat) exists because the dict
        # is persisted: a record whose completion never arrives would otherwise
        # stay forever. _MANUAL_RECORD_MAX_AGE limits it.
        self._recently_manual: dict[str, tuple[str | None, str | None, str]] = {}

    def _in_flight_entry(self, entity_id: str) -> _InFlightInstall:
        entry = self._in_flight.get(entity_id)
        if entry is None:
            entry = _InFlightInstall()
            self._in_flight[entity_id] = entry
        return entry

    def _prune_in_flight_if_empty(self, entity_id: str) -> None:
        if self._in_flight.get(entity_id) == _InFlightInstall():
            del self._in_flight[entity_id]

    def set_recently_executed_setter(self, setter: Callable[[str, AutoInstallContext], None]) -> None:
        """install_manager.py's own _recently_executed dict is what
        was_auto_installed()/__init__.py's _on_install use to tell "this
        completed install was auto-install's doing" apart from a manual
        click, when THIS module is the one that actually dispatches an
        auto-install-originated queued entry (not install_manager.py's own
        _async_execute directly, which already sets this for the first,
        immediately-dispatched entry in a group), it needs to set that same
        record itself, through this setter, rather than duplicating
        install_manager.py's own bookkeeping or importing it directly (which
        would create an import cycle, since install_manager.py is the one
        that calls into this module first)."""
        self._mark_recently_executed = setter

    def set_failure_handler(self, handler: Callable[..., None]) -> None:
        """install_manager.py's handle_install_failure does the cleanup and
        notification a failed install needs, so a queued auto-install entry
        dispatched by this module has a failure path too. The same setter
        pattern as set_recently_executed_setter, to avoid an import cycle.
        See set_manual_failure_handler for manual entries."""
        self._handle_install_failure = handler

    def set_manual_failure_handler(self, handler: Callable[..., None]) -> None:
        """The same as set_failure_handler, for a queued manual entry:
        install_manager.py's handle_manual_install_failure marks the failure
        without a backoff retry."""
        self._handle_manual_install_failure = handler

    def set_postponed_handler(self, handler: Callable[[str, str, str], Awaitable[None]]) -> None:
        """install_manager.py's own async_mark_postponed, same setter
        pattern and import-cycle reasoning as set_recently_executed_setter/
        set_failure_handler above. Consulted in the dispatch loop's own
        except-branch, before falling back to set_failure_handler/
        set_manual_failure_handler, same classify-first-then-act structure
        install_manager.py's own _async_run_install and websocket_api.py's
        _async_run_manual_install already use."""
        self._mark_postponed = handler

    def set_install_dispatcher(self, dispatcher: Callable[[dict[str, Any], Context | None], Awaitable[None]]) -> None:
        """install_manager.py's async_dispatch_install, with the same setter
        pattern, so queued installs from different networks or tiers
        dispatched at the same moment also respect the HACS shared-backup
        lock."""
        self._dispatch_install = dispatcher

    async def async_load(self) -> None:
        data = await self._store.async_load() or {}
        # "queues"/"tier_blocked" wrapper added alongside the tier gate --
        # a file saved before that existed has the queues dict as the whole
        # top-level payload, no wrapper at all. Read as that older shape
        # whenever neither new key is present, so an in-flight Zigbee queue
        # saved before this project's own update isn't silently dropped.
        if "queues" in data or "tier_blocked" in data:
            queues_data = data.get("queues", {})
            tier_blocked_data = data.get("tier_blocked", {})
        else:
            queues_data = data
            tier_blocked_data = {}
        self._queues = {
            group_key: [_deserialize_entry(e) for e in entries] for group_key, entries in queues_data.items()
        }
        self._tier_blocked = {entity_id: _deserialize_entry(e) for entity_id, e in tier_blocked_data.items()}
        # Persisted, so the record survives Core's own restart. A plain list,
        # because (to_version, user_id) are already JSON-safe.
        self._recently_manual = {
            entity_id: (record[0], record[1], record[2])
            for entity_id, record in data.get("recently_manual", {}).items()
        }

    async def _async_save(self) -> None:
        await self._store.async_save(
            {
                "queues": {
                    group_key: [_serialize_entry(e) for e in entries] for group_key, entries in self._queues.items()
                },
                "tier_blocked": {entity_id: _serialize_entry(e) for entity_id, e in self._tier_blocked.items()},
                "recently_manual": {
                    entity_id: list(record) for entity_id, record in self._recently_manual.items()
                },
            }
        )
        # Every change to self._queues or self._tier_blocked persists through
        # here, so this is the one place to notify listeners from.
        for listener in list(self._change_listeners):
            listener()

    def async_add_change_listener(self, listener: Callable[[], None]) -> Callable[[], None]:
        """Registers a callback fired whenever a queue or tier-blocked entry
        is added, advanced or removed. Leaving a queue doesn't change the
        staging status, so no coordinator recompute follows; staging_skip.py
        subscribes here to re-check is_queued() (see its
        _async_evaluate_one)."""
        self._change_listeners.append(listener)

        def _remove() -> None:
            self._change_listeners.remove(listener)

        return _remove

    def async_add_stalled_listener(self, listener: Callable[[], None]) -> Callable[[], None]:
        """Registers a callback fired whenever self._stalled changes (see
        _refresh_stalled_notification below), same async_add_listener
        shape install_manager.py's own pending/failed sets already use."""
        self._stalled_listeners.append(listener)

        def _remove() -> None:
            self._stalled_listeners.remove(listener)

        return _remove

    def stalled_entities(self) -> list[dict[str, Any]]:
        """Same reasoning as install_manager.py's own pending_entities/
        failed_entities, for sensor.py's own UpdateManagerStuckInstallsSensor.
        self._stalled only ever holds entity_id (see its own comment, no
        version tracked alongside it), so to_version is looked up fresh
        from the coordinator's cache rather than stored a second time."""
        return [
            {
                "entity_id": entity_id,
                "to_version": (self._coordinator.cache.get(entity_id) or {}).get("latest_version"),
            }
            for entity_id in sorted(self._stalled)
        ]

    def async_start(self) -> None:
        self._unsub_install_listener = self._coordinator.async_add_install_listener(self._on_install_completed)
        # Every persisted queue front is marked in-flight synchronously, before
        # anything else runs, because self._in_flight isn't persisted and
        # install_manager.py's first tick after a restart would otherwise
        # re-announce an entity still installing. _async_recover_after_restart
        # has awaits of its own, so only a synchronous mark closes this for
        # certain.
        for entries in self._queues.values():
            if entries:
                self._in_flight_entry(entries[0].entity_id).front_since = dt_util.utcnow()
        # Restart recovery: for every persisted queue, check whether its
        # front entry actually finished (or is still genuinely mid-install):
        # neither can just be assumed after a restart, since no task or
        # callback survives one. See _async_recover_after_restart's own
        # docstring.
        self.hass.async_create_task(self._async_recover_after_restart())
        # Drives everything that depends on time passing rather than an HA
        # event: the unavailable grace period and the stuck-issue thresholds
        # (see _async_periodic_recheck).
        self._unsub_periodic_recheck = async_track_time_interval(self.hass, self._async_periodic_recheck, _RECHECK_INTERVAL)

    @callback
    def async_stop(self) -> None:
        if self._unsub_install_listener is not None:
            self._unsub_install_listener()
            self._unsub_install_listener = None
        if self._unsub_periodic_recheck is not None:
            self._unsub_periodic_recheck()
            self._unsub_periodic_recheck = None

    def _group_key_for(self, entity_id: str) -> str | None:
        """None if this entity isn't a Zigbee device (or its device can't be
        resolved), so it is never paced. Just the network_id: any two
        devices on a network pace against each other."""
        device = device_for_entity(self.hass, entity_id)
        if device is None:
            return None
        return zigbee_network_id(self.hass, device)

    async def async_request_install(
        self,
        entity_id: str,
        to_version: str,
        service_data: dict[str, Any],
        *,
        is_auto: bool,
        context: AutoInstallContext | None = None,
        ha_context: Context | None = None,
    ) -> RequestResult:
        """The gate every dispatch path calls before `update.install`
        (install_manager.py's auto-install, websocket_api.py's Install and
        the panel's Update all). Two gates in order: the global tier gate
        first, then the per-network Zigbee gate (see _tier_blocking_entity);
        a ZHA firmware entity can be subject to both. Returns "dispatch" for
        almost every request, so this module stays invisible until there is
        something to pace. `context` only comes from install_manager.py's
        auto-install (is_auto=True). `ha_context` only comes from a manual
        dispatch (connection.context(msg)), so the real user reaches
        update.install, also for a later "queued" dispatch (see
        _QueuedEntry.ha_context)."""
        # Recorded whether this dispatches now or waits (see
        # self._recently_manual). Keyed by entity_id, because
        # was_manually_requested is looked up by the entity whose state
        # changed.
        is_manual_with_context = not is_auto and ha_context is not None
        if is_manual_with_context:
            # Provably true from is_manual_with_context's own definition
            # just above, just not something mypy's own flow analysis
            # follows through a derived bool variable.
            assert ha_context is not None
            self._recently_manual[entity_id] = (to_version, ha_context.user_id, dt_util.utcnow().isoformat())
        entry = _QueuedEntry(entity_id, to_version, service_data, is_auto, context, ha_context)
        blocking = self._tier_blocking_entity(entity_id)
        if blocking is not None:
            self._tier_blocked[entity_id] = entry
        # One save for both changes above.
        if is_manual_with_context or blocking is not None:
            await self._async_save()
        if blocking is not None:
            return "queued"
        # Marked provisionally and synchronously as soon as the tier gate
        # clears, before any await, so a concurrent request's tier check
        # already sees the claim (see _DISPATCH_GRACE). Undone below if the
        # Zigbee gate queues it instead.
        self._in_flight_entry(entity_id).dispatch_requested_at = dt_util.utcnow()
        result = await self._async_request_past_tier_gate(entry)
        if result != "dispatch":
            self._in_flight_entry(entity_id).dispatch_requested_at = None
        return result

    def _matching_manual_record(
        self, entity_id: str, to_version: str
    ) -> tuple[str | None, str | None, str] | None:
        """The shared lookup was_manually_requested and
        note_external_install_request's own reader both rely on: a record
        for entity_id whose own to_version either matches the one asked
        about, or is None (see self._recently_manual's own comment for why
        one can look like that), and that isn't older than
        _MANUAL_RECORD_MAX_AGE (now that this survives a restart, see that
        constant's own comment for why that matters), a call this module
        didn't itself dispatch never told it which version was actually
        being installed, so that kind of record matches any version asked
        about."""
        record = self._recently_manual.get(entity_id)
        if record is None or (record[0] is not None and record[0] != to_version):
            return None
        recorded_at = dt_util.parse_datetime(record[2])
        if recorded_at is not None and dt_util.utcnow() - recorded_at > _MANUAL_RECORD_MAX_AGE:
            return None
        return record

    def was_manually_requested(self, entity_id: str, to_version: str) -> tuple[bool, str | None, bool]:
        """Consumed once by __init__.py's install-listener callback, the
        manual-attribution counterpart to install_manager.py's own
        was_auto_installed. Returns (True, user_id, dispatched_via_panel)
        once a matching record for this exact (entity_id, to_version)
        install is found, or (False, None, False) otherwise. user_id can
        still be None on a real match: note_external_install_request below
        records a match whenever a real update.install call is observed,
        whether or not it carried an attributable user, and the caller
        needs to tell that apart from no match at all.

        dispatched_via_panel is True only for a record async_request_install
        itself created (a real to_version, this module's own dispatch),
        never for one note_external_install_request's own wildcard
        (to_version=None) entry created instead: that one matches *any*
        update.install call this module didn't dispatch itself (Home
        Assistant's own native more-info dialog among them, see that
        method's own docstring), so a caller that treated every match here
        as "our own panel dispatched this, so we know backup:True was
        requested" would be wrong for exactly that external case, found
        by code review, confirmed against note_external_install_request's
        own wildcard matching. install_log.py's own backup_used field is
        the one caller that actually needs this distinction.

        Only pops the record on an actual match, same reasoning as
        was_auto_installed's own docstring: a still-pending record for a
        different, later request must survive an unrelated version change
        on the same entity landing first."""
        record = self._matching_manual_record(entity_id, to_version)
        if record is None:
            return False, None, False
        del self._recently_manual[entity_id]
        # Fire-and-forget: this method is sync (called synchronously from
        # __init__.py's own install-listener, same reasoning as reading
        # coordinator.cache there), but the deletion above still needs to
        # reach disk, or a restart before the next save would resurrect
        # this exact already-consumed record from its last-saved copy.
        self.hass.async_create_task(self._async_save())
        return True, record[1], record[0] is not None

    def note_external_install_request(self, entity_id: str, user_id: str | None) -> None:
        """Called by __init__.py's EVENT_CALL_SERVICE listener for an
        update.install this module didn't dispatch (HA's own dialog, a
        script, an automation); see self._recently_manual. setdefault, so
        async_request_install's more specific record, set first, wins."""
        if entity_id not in self._recently_manual:
            self._recently_manual[entity_id] = (None, user_id, dt_util.utcnow().isoformat())
            self.hass.async_create_task(self._async_save())

    async def _async_request_past_tier_gate(self, entry: _QueuedEntry) -> RequestResult:
        """The Zigbee-network gate on its own, split out so
        _async_retry_tier_blocked can run the same check once the tier gate
        clears."""
        group_key = self._group_key_for(entry.entity_id)
        if group_key is None:
            return "dispatch"

        existing = self._queues.get(group_key)
        if existing:
            for index, existing_entry in enumerate(existing):
                if existing_entry.entity_id != entry.entity_id:
                    continue
                if index == 0:
                    # Already the front and in flight; a dispatched install
                    # can't be retargeted.
                    return "dispatch" if existing_entry.to_version == entry.to_version else "queued"
                if existing_entry.to_version != entry.to_version:
                    # Replaced with the fresh request, so a newer version
                    # requested while still queued is the one that installs,
                    # not the stale one.
                    existing[index] = _QueuedEntry(
                        entry.entity_id,
                        entry.to_version,
                        entry.service_data,
                        entry.is_auto,
                        entry.context,
                        entry.ha_context,
                    )
                    await self._async_save()
                # Already recorded for this exact version, whatever its
                # current position already decided stands, don't add a
                # second entry.
                return "queued"
            # Re-validate the front before trusting it as in flight:
            # _async_recover_after_restart runs as a background task, so a
            # request right after startup can reach a front that already
            # finished while HA was down. Only the front can have been
            # dispatched, so only it needs checking.
            front = existing[0]
            front_state = self.hass.states.get(front.entity_id)
            front_installed = front_state.attributes.get("installed_version") if front_state else None
            if front_installed == front.to_version:
                # _async_advance rather than a bare pop, so anything queued
                # behind the stale front is actually dispatched.
                await self._async_advance(group_key)
                existing = self._queues.get(group_key)
            if existing:
                existing.append(entry)
                await self._async_save()
                return "queued"

        # First time this exact group has been asked to install at all:
        # nothing to pace against yet, go immediately. The queue is created
        # now (as a 1-entry list) so a *second*, later request against the
        # same group, while this one is still in flight, has something
        # to wait behind (the branch above). rollout_groups_snapshot/
        # is_queued below both deliberately ignore single-entry queues, so
        # this doesn't show any UI on its own yet.
        self._queues[group_key] = [entry]
        self._in_flight_entry(entry.entity_id).front_since = dt_util.utcnow()
        await self._async_save()
        return "dispatch"

    def _counts_as_blocking(self, entity_id: str, state: State) -> bool:
        """Whether entity_id's own current state should count as "actively
        installing" for the tier gate: its own in_progress attribute, a
        just-decided dispatch still within _DISPATCH_GRACE (see that
        constant's own comment for why the real attribute alone isn't
        enough here), or, while genuinely unavailable, a short grace
        period in case that attribute is just stale (or missing outright).
        See _UNAVAILABLE_GRACE's own comment for why that one specific
        grace period exists, rather than either extreme (trusting stale
        in_progress forever, or discounting it the instant it goes
        unavailable). state.last_changed already records the exact instant
        the main state itself last transitioned (unlike in_progress, an
        attribute, not the main state), no need for this module to track
        "since when unavailable" by hand."""
        entry = self._in_flight.get(entity_id)
        if entry is not None and entry.force_cleared:
            return False
        if (
            entry is not None
            and entry.dispatch_requested_at is not None
            and dt_util.utcnow() - entry.dispatch_requested_at < _DISPATCH_GRACE
        ):
            return True
        if state.state == "unavailable":
            return dt_util.utcnow() - state.last_changed < _UNAVAILABLE_GRACE
        return bool(state.attributes.get("in_progress"))

    def _tier_blocking_entity(self, entity_id: str) -> str | None:
        """The entity_id of another update entity that counts as blocking
        (see _counts_as_blocking) at or above FIRST_GATED_RANK: every tier
        from "zha_firmware" up is mutually exclusive with every other (see
        install_tiers.py). None if entity_id's own tier is below
        FIRST_GATED_RANK ("safe" or "firmware", which restart nothing) or
        nothing qualifies.

        Compared against FIRST_GATED_RANK rather than my_rank, so a
        zha_firmware request also waits for a Core restart already in
        progress.

        Also returns Supervisor's entity_id for a Core or OS request while
        Supervisor still has an update pending (see
        _pending_supervisor_entity), because both require a current
        Supervisor (JobCondition.SUPERVISOR_UPDATED) and would fail.

        Also returns a "safe"-tier entity for a Core request while it is
        installing (see _pending_safe_tier_entity, capped), and, for any
        request, the entity behind a backup in progress (see
        _backup_in_progress_entity), because HA's backup lock pauses every
        install.

        Never cached: what is installing changes continuously."""
        return self._tier_blocking_entity_given_backup(entity_id, self._backup_in_progress_entity())

    def _tier_blocking_entity_given_backup(self, entity_id: str, backup_in_progress_entity: str | None) -> str | None:
        """The same as _tier_blocking_entity, for a caller
        (tier_blocked_entity_ids) that already knows the backup answer,
        which doesn't depend on entity_id."""
        # Checked before the FIRST_GATED_RANK cutoff below, deliberately --
        # "os" itself sits below that cutoff now (see install_tiers.py's
        # own entry for why), but still needs this specific check: the
        # cutoff below is about the tier-mutex mechanism only, this one is
        # a real, separate job-condition dependency that applies
        # regardless of which side of that cutoff entity_id's own tier
        # falls on.
        pending_supervisor = self._pending_supervisor_entity(entity_id)
        if pending_supervisor is not None:
            return pending_supervisor
        if backup_in_progress_entity is not None:
            return backup_in_progress_entity
        pending_safe_tier = self._pending_safe_tier_entity(entity_id)
        if pending_safe_tier is not None:
            return pending_safe_tier
        my_rank = TIER_RANK[tier_for_entity(self.hass, entity_id)]
        if my_rank < FIRST_GATED_RANK:
            return None
        for other_id in self.hass.states.async_entity_ids("update"):
            if other_id == entity_id:
                continue
            state = self.hass.states.get(other_id)
            if state is None or not self._counts_as_blocking(other_id, state):
                continue
            if TIER_RANK[tier_for_entity(self.hass, other_id)] >= FIRST_GATED_RANK:
                return other_id
        return None

    def _pending_supervisor_entity(self, entity_id: str) -> str | None:
        """Supervisor's update entity_id when entity_id is Core or OS and
        Supervisor still has an update (latest_version !=
        installed_version); otherwise None, including for Supervisor itself.
        Found through home_assistant_component_for_entity, because a
        unique_id can differ from the usual entity_id."""
        if home_assistant_component_for_entity(self.hass, entity_id) not in ("core", "os"):
            return None
        for other_id in self.hass.states.async_entity_ids("update"):
            if home_assistant_component_for_entity(self.hass, other_id) != "supervisor":
                continue
            state = self.hass.states.get(other_id)
            if state is None:
                return None
            latest = state.attributes.get("latest_version")
            installed = state.attributes.get("installed_version")
            return other_id if latest and latest != installed else None
        return None

    def _backup_in_progress_entity(self) -> str | None:
        """The Backup integration's "Backup Manager state" sensor entity_id
        whenever HA's BackupManager (homeassistant.components.backup,
        BackupManagerState) reports anything but idle. None when idle, or
        when the backup integration isn't set up (HomeAssistantError, fails
        open).

        HA pauses every install while a backup runs, whoever started it, and
        any install with UpdateEntityFeature.BACKUP can trigger one, so this
        applies to every request. No cap, unlike _pending_safe_tier_entity:
        it reflects the real backup state and clears as soon as HA reports
        idle.

        Prefers _entity_likely_causing_backup's guess, so the panel can name
        what it is waiting for like a queue does; falls back to the sensor
        when it can't be narrowed down."""
        try:
            manager = async_get_manager(self.hass)
        except HomeAssistantError:
            return None
        if manager.state == BackupManagerState.IDLE:
            return None
        attributed = self._entity_likely_causing_backup()
        if attributed is not None:
            return attributed
        registry = er.async_get(self.hass)
        for entry in registry.entities.values():
            if entry.platform == "backup" and entry.unique_id == "backup_manager_state":
                return entry.entity_id
        # Backup integration present without its sensor (a disabled entity or
        # an old Core): still a block, just without a friendly name (see the
        # panel's friendlyEntityName fallback).
        return "backup_manager_state"

    async def async_wait_for_backup_clear(self, entity_id: str) -> None:
        """Called from install_manager.py's async_dispatch_install right
        before update.install, the last moment to catch a backup that has
        only just started. In an "Update all" batch every install passed the
        earlier tier check before the first one's backup began, and the
        others were silently cut short by HA's backup pause.

        No cap, for the same reason as _backup_in_progress_entity. Returns
        immediately when no backup is running."""
        if self._backup_in_progress_entity() is None:
            return
        self._late_backup_wait.add(entity_id)
        try:
            while self._backup_in_progress_entity() is not None:
                await asyncio.sleep(_LATE_BACKUP_WAIT_POLL.total_seconds())
        finally:
            self._late_backup_wait.discard(entity_id)

    def _entity_likely_causing_backup(self) -> str | None:
        """The one update entity, if exactly one, that counts as blocking
        and supports UpdateEntityFeature.BACKUP: a good guess at what
        triggered the running backup. None when several qualify or none does
        (a manual or scheduled backup), rather than risk a wrong name."""
        candidates = [
            other_id
            for other_id in self.hass.states.async_entity_ids("update")
            if (state := self.hass.states.get(other_id)) is not None
            and self._counts_as_blocking(other_id, state)
            and state.attributes.get("supported_features", 0) & UpdateEntityFeature.BACKUP
        ]
        return candidates[0] if len(candidates) == 1 else None

    def _pending_safe_tier_entity(self, entity_id: str) -> str | None:
        """A "safe"-tier entity's entity_id when entity_id is Core and that
        entity counts as blocking and hasn't been installing longer than
        _CORE_SAFE_TIER_WAIT_CAP. None otherwise, including once the cap is
        reached, so Core is never held up forever by a stuck in_progress.

        The reverse direction of the other checks: Core waits for safe-tier
        installs, so all apps update first and Core's backup doesn't cut
        them short."""
        if home_assistant_component_for_entity(self.hass, entity_id) != "core":
            return None
        for other_id in self.hass.states.async_entity_ids("update"):
            if tier_for_entity(self.hass, other_id) != "safe":
                continue
            state = self.hass.states.get(other_id)
            if state is None or not self._counts_as_blocking(other_id, state):
                continue
            entry = self._in_flight.get(other_id)
            if (
                entry is not None
                and entry.started_at is not None
                and dt_util.utcnow() - entry.started_at >= _CORE_SAFE_TIER_WAIT_CAP
            ):
                continue
            return other_id
        return None

    async def _async_retry_tier_blocked(self) -> None:
        """Re-attempts every pending tier-blocked request after anything
        that could change the picture: an install completion, an unavailable
        entity passing _UNAVAILABLE_GRACE, or a manual "stop waiting". What
        clears the tier gate goes through the Zigbee check
        (_async_request_past_tier_gate) and is dispatched here, because no
        caller is waiting for it anymore.

        The blocking rank starts as one snapshot (_min_blocking_tier_rank)
        and is updated as this loop clears entries, lowest tier first.
        Otherwise two gated tiers waiting side by side could both be
        released in one pass after a lower tier finishes, before either is
        in_progress."""
        if not self._tier_blocked:
            return
        blocking_rank = self._min_blocking_tier_rank()
        # Resolved once per entity, because tier_for_entity does registry and
        # state lookups and this runs every 30 seconds while anything is
        # tier-blocked. Ranks don't change mid-pass.
        ranks = {entity_id: TIER_RANK[tier_for_entity(self.hass, entity_id)] for entity_id in self._tier_blocked}
        # Lowest tier first, so a lower-tier entry cleared in this pass is
        # already accounted for (see blocking_rank's update below) by the
        # time a higher-tier entry in the same pass is considered.
        ordered = sorted(ranks, key=lambda e: ranks[e])
        for entity_id in ordered:
            entry = self._tier_blocked.get(entity_id)
            if entry is None:
                continue
            my_rank = ranks[entity_id]
            # Re-checks the exact same thing async_request_install's own
            # fresh call already does for a brand-new request, found by
            # review while adding _pending_safe_tier_entity above: unlike
            # the generic tier mutex (TIER_RANK[...] >= FIRST_GATED_RANK),
            # neither that check nor _pending_supervisor_entity is visible
            # to blocking_rank's own in_progress-only scan below at all (a
            # pending-but-not-yet-dispatched Supervisor update, or a
            # "safe"-tier install past its own wait cap, is never
            # "in_progress" either way), so this loop could otherwise
            # release entity_id here even while one of those two still
            # genuinely applies. _tier_blocking_entity's own loop still
            # correctly sees anything this same pass already marked as
            # dispatching moments ago (via dispatch_requested_at's own
            # _DISPATCH_GRACE window, read the same way by
            # _counts_as_blocking either way), so this doesn't reopen the
            # cross-entry-in-the-same-pass race blocking_rank's own
            # tracking below exists for.
            if self._tier_blocking_entity(entity_id) is not None:
                continue
            if blocking_rank is not None and blocking_rank < my_rank:
                continue
            del self._tier_blocked[entity_id]
            # Once removed from self._tier_blocked, nothing protects the entry
            # until _async_request_past_tier_gate marks it, and the save below
            # awaits. So it is pre-marked, but only when no Zigbee queue exists
            # for it (self._group_key_for is a pure lookup), the case that is
            # guaranteed to "dispatch". Otherwise pre-marking could record the
            # wrong to_version's context.
            group_key = self._group_key_for(entity_id)
            # group_key is None for a non-Zigbee tier-blocked entity (Core/
            # Supervisor/OS/host firmware), that's already "no queue for
            # it", functionally identical to self._queues.get(group_key)
            # itself (a dict.get on a key that's genuinely never present
            # simply misses, same result), just made explicit here for
            # mypy's own benefit too.
            if not group_key or not self._queues.get(group_key):
                self._mark_entry_dispatching(entry)
                # The same cross-call race as in async_request_install (see
                # _DISPATCH_GRACE), under the same no-queue condition, so it is
                # marked before the save below.
                self._in_flight_entry(entity_id).dispatch_requested_at = dt_util.utcnow()
            # Saved right away instead of once after the loop, because Core's
            # or OS's update.install restarts HA and the process may end before
            # the loop finishes; a stale tier_blocked entry would then be
            # dispatched again after the restart (see _async_dispatch's guard).
            await self._async_save()
            if await self._async_request_past_tier_gate(entry) == "dispatch":
                await self._async_dispatch(entry)
            else:
                # The provisional mark turned out wrong (a same-network front
                # appeared in between), so it is undone, as in
                # async_request_install.
                self._in_flight_entry(entity_id).dispatch_requested_at = None
            # This entry is now itself either dispatched or freshly queued
            # behind a same-network front entry, either way it hasn't
            # finished, so it must keep blocking anything at a higher tier
            # still waiting in this same pass, exactly as if it had already
            # shown up as in_progress in the snapshot above.
            if blocking_rank is None or my_rank < blocking_rank:
                blocking_rank = my_rank

    def _min_blocking_tier_rank(self) -> int | None:
        """The lowest tier rank among update entities counting as blocking
        anywhere, or None. Tier-blocked entries are never in_progress, so no
        entity needs excluding from the scan.

        Only tiers at or above FIRST_GATED_RANK count, like
        _tier_blocking_entity, so a safe-tier install doesn't keep a Core or
        zha_firmware request blocked."""
        best: int | None = None
        for other_id in self.hass.states.async_entity_ids("update"):
            state = self.hass.states.get(other_id)
            if state is None or not self._counts_as_blocking(other_id, state):
                continue
            rank = TIER_RANK[tier_for_entity(self.hass, other_id)]
            if rank < FIRST_GATED_RANK:
                continue
            if best is None or rank < best:
                best = rank
        return best

    async def async_stop_waiting_for(self, entity_id: str) -> None:
        """Manual override from the Repair fix flow or the dialog button:
        entity_id stops blocking anything, whatever its real state. The
        install itself isn't touched; if it completes, _on_install_completed
        removes the override."""
        self._in_flight_entry(entity_id).force_cleared = True
        self._async_clear_stuck_issue(entity_id)
        await self._async_retry_tier_blocked()

    def async_rename_entity(self, old_entity_id: str, new_entity_id: str) -> None:
        """Moves every entity_id reference this module holds after a
        registry rename. self._queues is keyed by group_key, so its entries
        are rewritten in place (_QueuedEntry uses __slots__). The old
        entity's stuck issue is deleted with _async_clear_stuck_issue; the
        next stall check recreates it under the new id if needed.

        Synchronous, called from the registry listener's callback (see
        staging_skip.py, #28). The save itself runs as a background task."""
        # self._queues is keyed by group_key, so its entries are rewritten
        # rather than moved with relabel_key.
        changed = False
        for entries in self._queues.values():
            for entry in entries:
                if entry.entity_id == old_entity_id:
                    entry.entity_id = new_entity_id
                    changed = True

        blocked = relabel_key(self._tier_blocked, old_entity_id, new_entity_id)
        if blocked is not None:
            blocked.entity_id = new_entity_id
            changed = True

        if changed:
            self.hass.async_create_task(self._async_save())

        relabel_key(self._in_flight, old_entity_id, new_entity_id)
        relabel_key(self._recently_manual, old_entity_id, new_entity_id)
        # self._stalled is a set, so relabel_key doesn't apply either.
        if old_entity_id in self._stalled:
            self._stalled.discard(old_entity_id)
            self._stalled.add(new_entity_id)
        self._async_clear_stuck_issue(old_entity_id)

    async def async_cancel_queued(self, entity_id: str) -> bool:
        """The panel's Cancel button for a request waiting its turn, a
        Zigbee queue entry or a tier-blocked one. Checks self._tier_blocked
        first (a plain removal), then the Zigbee queues, where only entries
        behind the front can be removed; the front is already installing
        (see async_stop_waiting_for). The staging status was "ready" all
        along, so nothing else needs to change. Returns whether anything was
        removed."""
        if entity_id in self._tier_blocked:
            del self._tier_blocked[entity_id]
            await self._async_save()
            return True
        for entries in self._queues.values():
            for index, entry in enumerate(entries):
                if index == 0:
                    continue
                if entry.entity_id == entity_id:
                    del entries[index]
                    await self._async_save()
                    return True
        return False

    def update_notify_settings(self, settings: dict[str, bool]) -> None:
        """Like install_manager.py's update_notify_settings: applies the
        Stuck Sidebar toggle to self._stalled right away."""
        self._notify_settings = settings
        self._refresh_stalled_notification()

    async def async_set_master_enabled(self, enabled: bool) -> None:
        """While paused, nothing should look like an automatic action still
        in progress, so turning the switch off empties every queue and
        tier-blocked wait at once, manual ones included, like a Cancel for
        each (see async_cancel_queued). An in-flight queue front keeps
        running, because aborting a dispatched install is unsafe. Turning it
        back on doesn't requeue anything.

        A no-op when the value is unchanged, compared against
        self._master_enabled rather than the coordinator's flag (see that
        field's comment)."""
        if enabled == self._master_enabled:
            return
        self._master_enabled = enabled
        if not enabled:
            await self._async_clear_all_waiting()

    async def _async_clear_all_waiting(self) -> None:
        changed = bool(self._tier_blocked)
        self._tier_blocked = {}
        for group_key, entries in self._queues.items():
            if len(entries) > 1:
                self._queues[group_key] = entries[:1]
                changed = True
        if changed:
            await self._async_save()

    @callback
    def _on_install_completed(
        self, entity_id: str, old_version: str, new_version: str, new_state: State, retroactive: bool
    ) -> None:
        # retroactive isn't used here: this module only needs to know that an
        # install completed.
        self._in_flight.pop(entity_id, None)
        self._async_clear_stuck_issue(entity_id)
        # A later retry succeeded, so the entity is removed from the "didn't
        # finish" notification; a no-op when it isn't there.
        if entity_id in self._stalled:
            self._stalled.discard(entity_id)
            self._refresh_stalled_notification()
        self.hass.async_create_task(self._async_retry_tier_blocked())
        group_key = self._group_key_with_front(entity_id)
        if group_key is not None:
            entries = self._queues.get(group_key)
            if entries and entries[0].to_version == new_version:
                self.hass.async_create_task(self._async_advance(group_key))

    async def _async_advance(self, group_key: str, *, dispatch: bool = True) -> None:
        """The group's front entry finished (or gave up, see
        _async_advance_past_stalled_front): drop it and dispatch the next
        waiting one. `dispatch=False` is only for
        _async_pop_finished_fronts, which keeps popping consecutive finished
        fronts without dispatching each."""
        entries = self._queues.get(group_key)
        if not entries:
            return
        finished = entries.pop(0)
        self._in_flight.pop(finished.entity_id, None)
        if not entries:
            del self._queues[group_key]
            await self._async_save()
            return
        # Marked before the save, because once the finished entry is popped
        # is_queued() no longer protects the new front, and
        # install_manager.py's tick could run during the save's await and
        # announce it again.
        self._mark_entry_dispatching(entries[0])
        # info, not warning: one finished and the next one's turn came, the
        # queue working as designed.
        _LOGGER.info(
            "Update Manager: [rollout] %s advanced, dispatching next in %s: %s",
            finished.entity_id,
            group_key,
            entries[0].entity_id,
        )
        await self._async_save()
        if dispatch:
            await self._async_dispatch(entries[0])

    async def _async_pop_finished_fronts(self, group_key: str) -> _QueuedEntry | None:
        """Pops every consecutive front entry of this group that has
        confirmably finished (installed_version matches to_version) without
        dispatching in between, because a long restart or several
        completions between ticks can leave more than one. Returns the new
        unfinished front for the caller's own dispatch-or-skip decision, or
        None once the group is empty."""
        while True:
            entries = self._queues.get(group_key)
            if not entries:
                return None
            front = entries[0]
            state = self.hass.states.get(front.entity_id)
            installed = state.attributes.get("installed_version") if state else None
            if installed != front.to_version:
                return front
            await self._async_advance(group_key, dispatch=False)

    def _group_key_with_front(self, entity_id: str) -> str | None:
        for group_key, entries in self._queues.items():
            if entries and entries[0].entity_id == entity_id:
                return group_key
        return None

    async def _async_advance_past_stalled_front(self, entity_id: str, *, notify: bool = True) -> None:
        """entity_id was a queue front and stopped installing without a real
        completion (see _on_install_completed). Called after a dispatch
        raised (_async_dispatch) and when a recheck sees in_progress go
        false (_async_recheck_stuck_installs). Without this the queue would
        wait forever, because only a completion advances it.

        A sleepy Zigbee device's in_progress also turns false between wake
        cycles, and the two can't be told apart, so the queue advances
        either way rather than leaving every sibling waiting. The stalled
        entity just becomes a normal pending update again, and a later
        Update all or auto-install cycle can pick it up.

        installed_version is checked against the front's to_version first,
        as _async_recover_one does, so a real completion landing at the same
        moment isn't handled as a stall.

        `notify` is False only for _async_dispatch's except branch, which
        already reports the error through install_manager.py's
        handle_install_failure."""
        group_key = self._group_key_with_front(entity_id)
        if group_key is None:
            return
        entries = self._queues.get(group_key)
        front = entries[0] if entries else None
        if front is None:
            return
        # See _FRONT_GRACE's own comment: calling update.install doesn't
        # mean in_progress is true by the time it returns, so a fresh
        # dispatch needs a moment before "not in_progress right now" can be
        # trusted as evidence of a stall rather than just "hasn't started
        # reporting yet". Confirmed live: without this, a real device still
        # genuinely installing (just slowly) got advanced past within
        # seconds of being dispatched, leaving it running in the background
        # at the same time as the next device in the queue.
        in_flight = self._in_flight.get(entity_id)
        front_since = in_flight.front_since if in_flight else None
        if front_since is not None and dt_util.utcnow() - front_since < _FRONT_GRACE:
            return
        state = self.hass.states.get(entity_id)
        installed = state.attributes.get("installed_version") if state else None
        if installed == front.to_version:
            return
        if notify:
            self._async_notify_stalled(entity_id)
        await self._async_advance(group_key)

    def _async_notify_stalled(self, entity_id: str) -> None:
        """Adds entity_id to the "didn't finish" set and rebuilds the shared
        notification. Only Zigbee devices reach this (only they enter
        self._queues), so is_zigbee_entity in _refresh_stalled_notification
        is a defensive check."""
        self._stalled.add(entity_id)
        self._refresh_stalled_notification()

    @callback
    def _refresh_stalled_notification(self) -> None:
        """Rebuilds the single "didn't finish" notification from
        self._stalled's own complete, current contents, same
        one-notification-total reasoning as install_manager.py's own
        _refresh_pending_notification. Dismissed entirely once nothing is
        left stalled. Also fires _stalled_listeners, the same trigger
        sensor.py's own UpdateManagerStuckInstallsSensor refreshes from."""
        for listener in list(self._stalled_listeners):
            listener()
        if not self._stalled or not self._notify_settings.get(CONF_NOTIFY_STUCK_SIDEBAR, True):
            persistent_notification.async_dismiss(self.hass, _STALLED_NOTIFICATION_ID)
            return
        strings = localized_strings(self.hass, _STALLED_NOTIFICATION_STRINGS)
        items = "\n".join(
            strings["item_zigbee" if is_zigbee_entity(self.hass, entity_id) else "item_neutral"].format(
                name=(self.hass.states.get(entity_id).name if self.hass.states.get(entity_id) else entity_id)
            )
            for entity_id in self._stalled
        )
        persistent_notification.async_create(
            self.hass,
            strings["body"].format(
                count=len(self._stalled), plural="" if len(self._stalled) == 1 else "s", items=items, url=_PANEL_UPDATES_URL
            ),
            title=strings["title"],
            notification_id=_STALLED_NOTIFICATION_ID,
        )

    def _mark_entry_dispatching(self, entry: _QueuedEntry) -> None:
        """In-memory only, so it is safe to call before any `await` (see
        _async_advance), and calling it twice is harmless."""
        if entry.is_auto and self._mark_recently_executed is not None:
            # entry.context can be None for an is_auto entry persisted by an
            # older version, so it falls back to a plain "rules" context to
            # keep the install attributed as automatic.
            context = entry.context or AutoInstallContext(
                to_version=entry.to_version, reason="rules", trusted_voter_usernames=[], announced_at=None
            )
            self._mark_recently_executed(entry.entity_id, context)

    async def _async_dispatch(self, entry: _QueuedEntry) -> None:
        # Already installed some other way while it waited here: mostly Core's
        # or OS's own update.install restarting HA mid-dispatch, or an install
        # through HA's own dialog. update.install without a version would then
        # fail with "No update available" and report a successful install as
        # failed, so the redundant call is skipped quietly; coordinator.py's
        # install listener has already handled the completion.
        state = self.hass.states.get(entry.entity_id)
        if state is not None and state.attributes.get("installed_version") == entry.to_version:
            return
        self._in_flight_entry(entry.entity_id).front_since = dt_util.utcnow()
        # Already marked if this came through _async_advance or
        # _async_retry_tier_blocked; calling it again is harmless and still
        # needed for the restart-recovery path in async_start.
        self._mark_entry_dispatching(entry)
        try:
            if self._dispatch_install is not None:
                await self._dispatch_install(entry.service_data, entry.ha_context)
            else:
                await self.hass.services.async_call(
                    "update", "install", entry.service_data, blocking=True, context=entry.ha_context
                )
        except Exception as exception:
            # Without this guard a failed install left the entry at its queue's
            # front forever, blocking every sibling with no notification.
            #
            # Classified before handling, like install_manager.py's
            # _async_run_install and websocket_api.py's
            # _async_run_manual_install, so a too-old HA Core postpones the
            # update instead of retrying (and paying a backup/restore cycle)
            # forever.
            required_version = min_ha_version_required(exception)
            if required_version is not None and self._mark_postponed is not None:
                _LOGGER.debug(
                    "Update Manager postponed queued install for %s: needs Home Assistant %s or newer",
                    entry.entity_id,
                    required_version,
                )
                await self._mark_postponed(entry.entity_id, entry.to_version, required_version)
            else:
                # The same second classification as the other two paths:
                # Marketplace's one-time "accept the warning" gate.
                reason = failure_reason_for(exception)
                if reason is not None:
                    _LOGGER.debug("Update Manager's queued install for %s failed: %s", entry.entity_id, reason)
                else:
                    _LOGGER.exception("Update Manager's queued install failed for %s", entry.entity_id)
                failure_handler = (
                    self._handle_install_failure if entry.is_auto else self._handle_manual_install_failure
                )
                if failure_handler is not None:
                    failure_handler(entry.entity_id, entry.to_version, reason=reason)
            # Advances past it if it was a queue front; a no-op otherwise.
            # notify=False, because the branch above already reported a failure
            # or deliberately stayed quiet for a postponement.
            await self._async_advance_past_stalled_front(entry.entity_id, notify=False)

    @callback
    def _async_periodic_recheck(self, now: datetime) -> None:
        """Drives everything that needs time to pass rather than an event,
        such as an entity crossing _STUCK_THRESHOLD. (The _UNAVAILABLE_GRACE
        check needs no timer, because _counts_as_blocking reads last_changed
        live.) The stuck-install watchdog and the tier-gate retry are two
        independent steps sharing this timer."""
        self._async_recheck_stuck_installs(now)
        self.hass.async_create_task(self._async_retry_tier_blocked())
        self.hass.async_create_task(self._async_recheck_queue_fronts())

    async def _async_recheck_queue_fronts(self) -> None:
        """Validates every Zigbee queue front against real state on every
        tick, not only when a new request arrives for that group: a front
        that quietly finished or stopped being pending otherwise stayed
        "installing" forever with its siblings "Waiting for X". Anything
        genuinely in_progress is skipped, so a running install is never
        interrupted."""
        for group_key in list(self._queues):
            entries = self._queues.get(group_key)
            if not entries:
                continue
            front = entries[0]
            state = self.hass.states.get(front.entity_id)
            if state is not None and state.attributes.get("in_progress"):
                continue
            installed = state.attributes.get("installed_version") if state else None
            if installed == front.to_version:
                # Confirmed complete, so it is safe to advance immediately,
                # regardless of _FRONT_GRACE. Handled here because nothing else
                # is listening when no new request comes for this network.
                # _async_pop_finished_fronts handles several finished fronts in
                # a row. A new variable, because its type is Optional.
                new_front = await self._async_pop_finished_fronts(group_key)
                if new_front is None:
                    continue
                front = new_front
                # The new front may be genuinely installing, so check before
                # the stalled-front path below.
                state = self.hass.states.get(front.entity_id)
                if state is not None and state.attributes.get("in_progress"):
                    continue
            # Not confirmed complete: unavailable, no longer pending and
            # stalled are all handled by the same grace-respecting path as
            # _async_recheck_stuck_installs, so a brief MQTT reconnect after
            # dispatch doesn't advance the queue early.
            await self._async_advance_past_stalled_front(front.entity_id)

    def _async_recheck_stuck_installs(self, now: datetime) -> None:
        """Maintains each in-flight entity's started_at, progress_high_water
        and progress_last_increase_at, and raises or clears its Repair issue
        once _stuck_since_for crosses _STALL_WINDOW or _STUCK_THRESHOLD; the
        watchdog side of this module (see _async_periodic_recheck)."""
        for entity_id, entry in list(self._in_flight.items()):
            if entry.started_at is None:
                continue
            state = self.hass.states.get(entity_id)
            if state is None or not state.attributes.get("in_progress"):
                entry.started_at = None
                entry.progress_high_water = None
                entry.progress_last_increase_at = None
                self._prune_in_flight_if_empty(entity_id)
                self._async_clear_stuck_issue(entity_id)
                # in_progress went back to false, the common way an install
                # stalls, so the queue advances here too.
                self.hass.async_create_task(self._async_advance_past_stalled_front(entity_id))
        for entity_id in self.hass.states.async_entity_ids("update"):
            state = self.hass.states.get(entity_id)
            if state is not None and state.attributes.get("in_progress"):
                entry = self._in_flight_entry(entity_id)
                # Refreshed unconditionally, unlike started_at right below --
                # see _RECENTLY_INSTALLING_GRACE's own comment, this is a
                # separate, purely additive record of "still counts as
                # installing for display purposes", not part of the stall-
                # detection decision the rest of this method makes.
                entry.last_true_at = now
                if entry.started_at is None:
                    entry.started_at = now
                # The real attribute caught up, so the bridge is no longer
                # needed (see _DISPATCH_GRACE).
                entry.dispatch_requested_at = None
        for entity_id, entry in list(self._in_flight.items()):
            # Expired without the attribute catching up, so it is cleared here
            # to keep self._in_flight from growing.
            if entry.dispatch_requested_at is not None and now - entry.dispatch_requested_at >= _DISPATCH_GRACE:
                entry.dispatch_requested_at = None
                self._prune_in_flight_if_empty(entity_id)
            if entry.last_true_at is not None and now - entry.last_true_at >= _RECENTLY_INSTALLING_GRACE:
                entry.last_true_at = None
                self._prune_in_flight_if_empty(entity_id)
            if entry.started_at is None:
                continue
            state = self.hass.states.get(entity_id)
            percentage = state.attributes.get("update_percentage") if state else None
            if percentage is not None:
                if entry.progress_high_water is None or percentage > entry.progress_high_water:
                    entry.progress_high_water = percentage
                    entry.progress_last_increase_at = now
                    # A real increase shows it isn't stalled, so any raised
                    # Repair issue is cleared.
                    self._async_clear_stuck_issue(entity_id)
            since = self._stuck_since_for(entity_id)
            threshold = _STALL_WINDOW if entry.progress_last_increase_at is not None else _STUCK_THRESHOLD
            if since is not None and now - since >= threshold:
                self._async_maybe_raise_stuck_issue(entity_id, since)

    def recently_installing_entity_ids(self, now: datetime) -> list[str]:
        """Read by websocket_api.py, so the panel's "still installing" check
        has a source that survives a reload (see
        _RECENTLY_INSTALLING_GRACE)."""
        return [
            entity_id
            for entity_id, entry in self._in_flight.items()
            if entry.last_true_at is not None and now - entry.last_true_at < _RECENTLY_INSTALLING_GRACE
        ]

    def _stuck_since_for(self, entity_id: str) -> datetime | None:
        """The "stuck since" reference for _async_recheck_stuck_installs and
        stuck_since_snapshot: the last update_percentage increase when the
        entity reports one (see _STALL_WINDOW), otherwise when it was first
        seen continuously in_progress (see _STUCK_THRESHOLD)."""
        entry = self._in_flight.get(entity_id)
        if entry is None:
            return None
        if entry.progress_last_increase_at is not None:
            return entry.progress_last_increase_at
        return entry.started_at

    def _async_maybe_raise_stuck_issue(self, entity_id: str, since: datetime) -> None:
        """Raises a fixable Repair issue the first time entity_id crosses
        its threshold, checked against the issue registry itself. The text
        differs for a Zigbee end device, where the wake-up tip applies, and
        everything else; see repairs.py's ConfirmRepairFlow for what "Fix"
        does. `since` can be well under an hour, so the duration is shown in
        minutes."""
        if ir.async_get(self.hass).async_get_issue(DOMAIN, stuck_issue_id(entity_id)) is not None:
            return
        minutes = max(1, int((dt_util.utcnow() - since).total_seconds() // 60))
        # config_entry_id (HA 2026.11+) ties this issue to this integration's
        # own config entry, so it's deleted automatically if the entry
        # itself ever is, instead of potentially lingering for a removed
        # integration forever. See github_auth.py's own matching comment
        # (_async_create_link_expired_issue) for why no manifest.json gate
        # actually enforces this.
        ir.async_create_issue(
            self.hass,
            DOMAIN,
            stuck_issue_id(entity_id),
            is_fixable=True,
            severity=ir.IssueSeverity.WARNING,
            translation_key="install_stuck_zigbee" if is_zigbee_entity(self.hass, entity_id) else "install_stuck",
            translation_placeholders={"entity_id": entity_id, "minutes": str(minutes)},
            data={"entity_id": entity_id},
            config_entry_id=self._config_entry_id,
        )

    def _async_clear_stuck_issue(self, entity_id: str) -> None:
        ir.async_delete_issue(self.hass, DOMAIN, stuck_issue_id(entity_id))

    async def _async_recover_after_restart(self) -> None:
        """Different Zigbee groups (different networks, or different
        device models on the same network) are fully independent of each
        other, so recovered concurrently, not one at a time: a slow
        firmware flash for one group's re-dispatch shouldn't hold up
        checking/recovering every other unrelated group queued behind it.
        Tier-blocked entries (see _tier_blocked) were never actually
        dispatched at all, unlike the Zigbee groups above, so there's no
        "did it finish or get interrupted" question to answer for them --
        just re-check whether each is still genuinely blocked given the
        instance's real, current state, exactly like any other retry. Most
        of the time this is precisely a Core/OS-triggered restart that just
        cleared the very thing that was blocking them."""
        await asyncio.gather(*(self._async_recover_one(group_key) for group_key in list(self._queues)))
        await self._async_retry_tier_blocked()

    async def _async_recover_one(self, group_key: str) -> None:
        """After a restart nothing is known about the front entry, because
        the install listener may have fired while nothing listened. So the
        entity's real state is checked against what it was queued for.
        Several fronts can have finished during the downtime (see
        _async_pop_finished_fronts)."""
        front = await self._async_pop_finished_fronts(group_key)
        if front is None:
            return
        # The previous restart interrupted the in-flight install itself (or
        # nothing was dispatched for it at all after catching up past
        # already-finished entries above). Re-dispatch rather than leaving
        # the group stuck waiting forever for a completion that will never
        # come: calling update.install again is expected to be a safe no-op
        # in the (rarer) case it turns out the install did finish right at
        # the restart boundary, same "calling it again is harmless"
        # reasoning staging_skip.py already relies on for update.skip/
        # clear_skipped, though worth a real live check during testing, not
        # just assumed.
        await self._async_dispatch(front)

    def rollout_groups_snapshot(self) -> list[dict[str, Any]]:
        """Read by websocket_api.py's own _handle_updates to show the
        panel's queue card(s). Only ever returns groups with 2+ entries:
        a lone in-flight entry isn't a queue worth showing, see this
        module's own docstring (reactive, not proactive)."""
        groups = []
        for group_key, entries in self._queues.items():
            if len(entries) < 2:
                continue
            # group_key is now the network_id verbatim (see _group_key_for),
            # not a composite with manufacturer/model/to_version appended --
            # the network kind is still whatever prefix zigbee_network_id
            # itself chose, read back out here instead of re-hardcoding
            # "z2m:" as a second, independent literal that would silently
            # drift if zigbee.py's own prefix ever changed.
            network = group_key.split(":", 1)[0]
            groups.append(
                {
                    "key": group_key,
                    "network": network,
                    # The front entry's target version; entries no longer share
                    # one, because groups are per network.
                    "to_version": entries[0].to_version,
                    "entities": [
                        {"entity_id": e.entity_id, "status": "installing" if i == 0 else "queued"}
                        for i, e in enumerate(entries)
                    ],
                }
            )
        return groups

    def is_queued(self, entity_id: str) -> bool:
        """True only for an entity waiting its turn (not the front/in-flight
        entry) in a group that actually has more than one entry, used by
        staging_skip.py, same "don't hide the lone in-flight one" reasoning
        as rollout_groups_snapshot above."""
        for entries in self._queues.values():
            if len(entries) < 2:
                continue
            if any(e.entity_id == entity_id for e in entries[1:]):
                return True
        return False

    def is_in_flight(self, entity_id: str) -> bool:
        """True for an entity this module is currently dispatching or
        waiting on: a queue front or an immediate dispatch not yet resolved.
        self._in_flight is filled whatever entry.is_auto is, unlike
        install_manager.py's self._recently_executed, so a manual queue
        entry promoted to front doesn't get an auto-install announcement on
        top (see _async_evaluate_one)."""
        return entity_id in self._in_flight

    def tier_blocked_entity_ids(self) -> dict[str, str | None]:
        """Read by websocket_api.py's _handle_updates: entity_id -> the
        other entity_id blocking it (_tier_blocking_entity's first answer),
        so the panel can say "Waiting for X to finish" like the Zigbee queue
        badge. Only one is named even when several block. None when nothing
        blocks anymore at that instant; the panel then shows generic text.
        Joined with self._late_backup_wait (async_wait_for_backup_clear),
        shown with the same wording."""
        backup_in_progress_entity = self._backup_in_progress_entity()
        result = {
            entity_id: self._tier_blocking_entity_given_backup(entity_id, backup_in_progress_entity)
            for entity_id in self._tier_blocked
        }
        for entity_id in self._late_backup_wait:
            result.setdefault(entity_id, backup_in_progress_entity)
        return result

    def tier_blocked_due_to_backup_entity_ids(self) -> set[str]:
        """The tier_blocked_entity_ids keys blocked by HA's backup lock, so
        the panel can say "waiting for X to finish backing up" instead of
        the more general "waiting for X to finish". A re-check of the same
        _tier_blocking_entity logic, not a second source of truth.

        self._late_backup_wait's entries are always backup-related, so they
        are included too."""
        # _backup_in_progress_entity's answer doesn't depend on entity_id, so
        # it applies to all self._tier_blocked entries or none.
        backup_in_progress = self._backup_in_progress_entity() is not None
        return self._late_backup_wait | (set(self._tier_blocked) if backup_in_progress else set())

    def stuck_since_snapshot(self) -> dict[str, dict[str, Any]]:
        """Read by websocket_api.py's _handle_updates: entity_id ->
        {"since": ISO 8601, "is_zigbee": bool} for every entity with an
        active Repair issue (see _async_maybe_raise_stuck_issue). "since" is
        the same _stuck_since_for reference the issue's duration uses, and
        it moves forward while the percentage keeps rising. is_zigbee lets
        the dialog choose between the wake-up tip and neutral text without a
        second Zigbee detection in JS. Active issues are read from the issue
        registry itself."""
        registry = ir.async_get(self.hass)
        result: dict[str, dict[str, Any]] = {}
        for entity_id, entry in self._in_flight.items():
            if entry.started_at is None:
                continue
            if registry.async_get_issue(DOMAIN, stuck_issue_id(entity_id)) is None:
                continue
            since = self._stuck_since_for(entity_id)
            if since is None:
                continue
            result[entity_id] = {"since": since.isoformat(), "is_zigbee": is_zigbee_entity(self.hass, entity_id)}
        return result
