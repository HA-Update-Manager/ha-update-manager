"""Paces firmware installs across Zigbee devices sharing the same network,
one device at a time, not all at once (real radio traffic that can
destabilize the mesh otherwise) -- any two Zigbee devices on that network,
not just identical ones sharing a model, since the radio bandwidth/mesh
load this guards against is a whole-network fact, not something that
differs by device model or by ZHA vs Zigbee2MQTT. Broadened 2026-08-09
after the original narrower "same model" scoping (2026-07-22) left two
genuinely different Zigbee devices (a sensor and a switch, both via
Zigbee2MQTT) installing fully independently of each other -- not the
intended behavior. See zigbee.py for how a device is
recognized as Zigbee at all and which network it belongs to.

The pacing itself is rollout.py's own pure, already-tested queue logic
(build_queue/next_ready_device/mark_installed); this module is exactly the
"homeassistant-side wiring" that module's own docstring says isn't built
yet: grouping real devices via the device registry, triggering the real
`update.install` call once a device's turn comes, and persisting the queue
across restarts. In practice this reimplements rollout.py's own FIFO/
wait-between-installs decision directly on the entries list below rather
than constructing a `rollout.RolloutQueue` object each time, since the wait
here is always zero (see this module's own docstring further down) and the
entries already need their own richer per-request bookkeeping (service_data,
whether the request was auto-install's doing) that RolloutEntry doesn't carry.

Deliberately narrow in scope (2026-07-22 design discussion): only Zigbee
devices are paced at all, the wait between devices is not a fixed duration,
strictly "the previous one is confirmed complete, now the next one may
go", and a queue only exists reactively, once a second device from the
same group has actually been asked to install while one is already in
flight. A lone device, or the first device asked to install from a group,
always installs immediately; nothing here changes for the overwhelmingly
common non-Zigbee case.
"""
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

# Public (no leading underscore): repairs.py imports this directly instead
# of keeping its own independently-defined copy -- found by code review,
# 2026-08-10, the two used to drift apart on purpose only in comments
# ("see _async_maybe_raise_stuck_issue"), not in code.
STUCK_ISSUE_ID_PREFIX = "install_stuck_"


def stuck_issue_id(entity_id: str) -> str:
    return f"{STUCK_ISSUE_ID_PREFIX}{entity_id}"

# hass.config.language-driven, same convention install_manager.py's own
# _NOTIFICATION_STRINGS/localized_strings already uses (that shared helper
# now lives in const.py, importable by both without a circular import --
# install_manager.py itself imports RolloutManager from this module).
# An install that never finished, silently advanced past to let the rest of
# the queue continue (see _async_advance_past_stalled_front), used to have
# nothing telling the user that happened at all -- found live, testing an
# actual Zigbee2MQTT device that sat at 0% for a couple of minutes before
# giving up. Deliberately a distinct notification from install_manager.py's
# own "Failed updates" one (_FAILED_NOTIFICATION_STRINGS): that's for a
# dispatch call that raised outright (a real error), this is for an install
# that started normally and simply never completed -- a different, much
# more common situation, not obviously a fault, especially for a
# battery-powered Zigbee end device.
#
# One notification_id total for every currently stalled entity, not one
# each -- same one-notification-total reasoning as install_manager.py's own
# _NOTIFICATION_STRINGS, direct user feedback, 2026-09-12. Rebuilt from
# self._stalled's own current contents by _refresh_stalled_notification.
_STALLED_NOTIFICATION_STRINGS = {
    "en": {
        "title": "Updates that didn't finish",
        "body": (
            "{count} update{plural} didn't install successfully:\n\n{items}\n\n"
            "Try installing again from the [Update Manager page]({url})."
        ),
        # No mention of "the rest of the queue" here at all -- found live:
        # every Zigbee dispatch, even a lone one with no siblings, creates a
        # 1-entry bookkeeping "queue" internally (see
        # _async_request_past_tier_gate's own comment), so that framing read
        # as nonsense for the common case of a single device stalling on its
        # own, with nothing ever actually queued behind it. What matters to
        # the user is simply that this one didn't install and what to do
        # about it, not this module's own internal queue bookkeeping.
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

# How long an entity can stay genuinely, continuously in_progress (present,
# not unavailable) before this module raises a Repair issue about it --
# only actually used for an entity that reports no update_percentage at all
# (see _STALL_WINDOW below for one that does): with no progress signal at
# all, there's no way to tell "genuinely still working, just slow" apart
# from "stalled", so this stays a flat duration rather than the faster,
# evidence-based check below. Originally 3 hours for every entity regardless
# of whether it reports progress -- lowered to 1 hour for this
# no-progress-signal fallback specifically, once
# _STALL_WINDOW took over the percentage-reporting case (the actual
# motivating scenario, a Zigbee2MQTT sleepy end device, does report
# percentage) with something faster and better-evidenced than a blind
# duration.
_STUCK_THRESHOLD = timedelta(hours=1)

# For an entity that DOES report update_percentage (both ZHA and
# Zigbee2MQTT report this for a real Zigbee OTA): flagged the moment it
# hasn't gone up for this long, regardless of total elapsed time -- a real
# percentage that's stopped climbing is stronger, faster evidence of a
# genuine stall than any fixed duration could be. Compared against when
# percentage was last seen to increase (each entity's own
# progress_last_increase_at in self._in_flight), not install start -- an
# entity whose percentage climbs steadily for hours never trips this at
# all, only one that's gone quiet does.
_STALL_WINDOW = timedelta(minutes=15)

_RECHECK_INTERVAL = timedelta(seconds=30)

# How long a self._recently_manual record stays eligible to match, now that
# it's persisted (2026-11-10) and so no longer automatically wiped by the
# next restart. Generous on purpose: a real install (a HACS download, a
# firmware flash) can take a while, and Home Assistant Core's own update
# specifically needs this to survive the restart it causes to finish. Not
# so long that a stalled/never-completed install's own stale record risks
# matching some much later, unrelated install that happens to land on the
# same to_version.
_MANUAL_RECORD_MAX_AGE = timedelta(hours=1)

# How long a freshly-dispatched queue front gets before _async_recheck_
# queue_fronts is allowed to conclude it's stalled at all -- found live,
# 2026-08-10, after two Zigbee updates ended up installing at the same
# time: calling update.install doesn't mean in_progress is true by the
# time it returns (same "blocking=True doesn't
# guarantee attribute propagation" gap found earlier this session for
# update.clear_skipped) -- a periodic tick landing in that narrow window,
# seconds after dispatch, saw in_progress still false and wrongly concluded
# the front had already stalled and reverted, advancing the queue and
# dispatching the next device while the "stalled" one was genuinely, if
# slowly, still installing in the background. Confirmed live: a real device
# reporting 7%/12%/22% over the next hour got this exact false "didn't
# install successfully" notification 3 seconds after being dispatched.
_FRONT_GRACE = timedelta(seconds=60)

# How long recently_installing_entity_ids (below) keeps reporting an entity
# as installing after the last time in_progress was actually observed true
# on the 30-second periodic tick, even while it currently reads false --
# found live, 2026-08-10: the panel's own "is this entity installing" check
# has no memory of its own that survives a page reload/panel re-entry (a
# fresh browser-side instance starts with nothing), so a render landing
# exactly when a sleepy Zigbee end device's own in_progress happened to be
# false between wake cycles showed no spinner at all -- consistently
# reproducible right after leaving and re-entering the panel, or refreshing
# it, unlike a render from an *already-running* panel instance (which does
# have its own short-term memory of the same thing, added alongside this).
# This module's own tracking doesn't reset just because the browser tab
# did, so it's a source of truth that survives exactly that gap. Longer
# than _FRONT_GRACE above since this is only sampled once every 30 seconds
# (_RECHECK_INTERVAL), not continuously -- needs to comfortably span
# several ticks, not just bridge one continuous check.
_RECENTLY_INSTALLING_GRACE = timedelta(minutes=2)

# How long _counts_as_blocking trusts a just-decided "dispatch" verdict
# (_InFlightInstall.dispatch_requested_at) as equivalent to a real
# in_progress=True, before falling back to the real attribute alone.
# update.install itself always runs as its own detached background task
# (never awaited by the handler that decided to dispatch it, see
# websocket_api.py's own _handle_install/_async_run_manual_install), so
# in_progress can take a genuine moment to actually turn true after that
# decision -- the tier gate's own cross-entity mutex check otherwise has
# a real window where a second, concurrently-evaluated request sees
# "nothing in_progress yet" and wrongly proceeds alongside the first.
# Only ever needs to bridge that one scheduling gap, not a real install's
# own duration, so this stays short and deliberately separate from
# _FRONT_GRACE/_RECENTLY_INSTALLING_GRACE above, which both cover
# unrelated, much longer-lived concerns.
_DISPATCH_GRACE = timedelta(seconds=5)

# How long Home Assistant Core's own install waits for an already-installing
# "safe"-tier entity (ordinary integration/add-on/card updates, Marketplace
# included) before giving up on waiting and proceeding anyway (see
# _pending_safe_tier_entity below). Originally Marketplace-only: that
# install's own download/extract runs inside Core's own process, so a Core
# restart landing on it mid-air is the same real risk as a ZHA Zigbee OTA
# transfer, just usually over in seconds rather than minutes. Broadened to
# every "safe"-tier entity, direct user feedback, 2026-11-24: confirmed
# live, Home Assistant's own update flow pauses every other install
# system-wide while a backup is in progress ("Home Assistant is creating a
# backup, so updates are paused until it finishes"), and Core's own install
# is exactly what triggers that backup -- so an ordinary app update
# dispatched right alongside Core, not sharing Core's process at all, still
# gets cut short by HA's own backup lock, a real, observed failure this
# tier system didn't cover before. Deliberately capped, unlike the ZHA/Core
# mutex (which waits however long it takes): a stuck in_progress (a real,
# confirmed Marketplace bug, see CHANGELOG.md's 2026-08 "installing spinner
# forever" entry, not ruled out for every other integration either) has no
# timeout of its own, only a much later Repair issue a human still has to
# act on. Blocking Core's own update on that indefinitely would be worse
# than the rare case this cap trades away: occasionally letting a
# genuinely slow (not stuck) "safe"-tier install get cut off by Core's
# restart (or HA's own backup pause) after all.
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
    """Everything this module tracks about one entity's own currently (or
    recently) attempted install, consolidated from 4 previously-independent
    dicts/set (self._front_since/_install_started/_progress_last_increase/
    _force_cleared) that each grew as their own separate patch this session
    -- found by code review, 2026-08-10: every lifecycle end (a genuine
    completion, a queue advance past a stalled/finished front) had to
    remember to pop/discard from all 4 individually by hand, four separate
    chances to forget one.

    front_since: when this entity became a Zigbee queue's own front entry
    (see _FRONT_GRACE's own comment). started_at: when it was first
    observed continuously in_progress (see _STUCK_THRESHOLD's own
    comment) -- distinct from front_since, since in_progress can take a
    moment to actually turn true after dispatch. progress_high_water/
    progress_last_increase_at: the evidence-based stall check (see
    _STALL_WINDOW's own comment), only ever populated for an entity that
    reports update_percentage at all. last_true_at: the last periodic tick
    that actually observed in_progress true, regardless of whether
    started_at itself is currently set (see _RECENTLY_INSTALLING_GRACE's
    own comment and recently_installing_entity_ids below) -- a separate,
    purely additive record, never consulted by the stall-detection logic
    above. force_cleared: the manual "stop waiting" override (Repair issue
    fix-flow, or the panel's own dialog button). dispatch_requested_at:
    when async_request_install last decided "dispatch" for this entity,
    bridging the real in_progress attribute's own brief delay in actually
    turning true (see _DISPATCH_GRACE's own comment). A separate,
    short-lived signal _counts_as_blocking also consults, cleared once
    the real attribute catches up or the grace window itself expires."""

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
        # Only ever set (and meaningful) when is_auto is True -- the exact
        # reason/timing install_manager.py's own _async_execute already
        # captured when this was first requested, carried along so
        # _async_dispatch can attribute it correctly whenever this entry's
        # own turn in the queue actually comes, possibly much later.
        self.context = context
        # The real websocket caller's own Context (user_id set), captured at
        # request time by websocket_api.py's own _handle_install. Found
        # live, 2026-08-23: History showed a genuinely user-clicked Update
        # All as "External" install method, because the actual update.install
        # service call this module (or websocket_api.py's own immediate-
        # dispatch fallback) makes on the caller's behalf never carried the
        # caller's own Context, only ever a fresh, contextless one HA
        # creates by default, indistinguishable from a real external
        # update's own empty user_id (see __init__.py's own "manual" vs
        # "external" comment). Threaded all the way to _async_dispatch's own
        # service call below so a manual install still reads as manual
        # however long it ends up waiting behind the tier/network gate
        # before its own turn actually comes. None for an is_auto=True
        # entry (nothing to attribute to a user, since the earlier "auto"
        # check already wins), or when nothing better is known.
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
        # entity_id -> the request currently held back purely by the tier
        # gate (see _tier_blocking_entity's own docstring) -- unlike
        # self._queues above, this is never keyed by a shared group_key:
        # the tier gate isn't "wait behind this one specific other request",
        # it's "wait until *whatever* is currently blocking, at this exact
        # moment, stops blocking", re-evaluated live on every retry rather
        # than tied to one specific entry. A tier-blocked request that then
        # also turns out to need Zigbee-network pacing moves into self._queues
        # instead once the tier gate actually clears (see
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
        # entity_id -> _InFlightInstall, this module's own consolidated
        # per-entity bookkeeping for a currently (or recently) attempted
        # install -- see that dataclass's own docstring. Deliberately not
        # persisted (an in-flight attempt, or a manual override, is a
        # fact about the current runtime session, not something worth
        # remembering across a restart): a fresh instance simply
        # rediscovers "genuinely in_progress right now" itself, and an
        # abandoned "stop waiting" override with no persisted record
        # behind it is the same "one-off I've decided" behavior this
        # already had before consolidating.
        self._in_flight: dict[str, _InFlightInstall] = {}
        # entity_id currently showing a "didn't finish" notification --
        # purely to rebuild _refresh_stalled_notification's own single
        # notification from the current, complete picture. Not persisted,
        # same reasoning as self._in_flight above: a stall is a fact about
        # the current runtime session, and _on_install_completed already
        # clears this the moment a later attempt (auto or manual) actually
        # succeeds, restart or not.
        self._stalled: set[str] = set()
        # Settings > Notifications dialog -- same "passed in already-
        # derived from entry.options at construction time" reasoning as
        # install_manager.py's own self._notify_settings, see that
        # attribute's own comment for why this can't just default to
        # DEFAULT_NOTIFY_SETTINGS and wait for async_apply_options.
        self._notify_settings: dict[str, bool] = notify_settings if notify_settings is not None else dict(DEFAULT_NOTIFY_SETTINGS)
        # Told about by __init__.py so a queue-dispatched auto-install still
        # gets correctly attributed in install_log.py, see
        # set_recently_executed_setter's own docstring.
        self._mark_recently_executed: Callable[[str, AutoInstallContext], None] | None = None
        # Same reasoning/wiring as _mark_recently_executed above, see
        # set_failure_handler's own docstring: a queued entry's install can
        # fail too, once this module is the one dispatching it. Two
        # separate handlers, not one: a queued entry can be either
        # auto-install's own doing or a manual click that simply had to
        # wait its turn (see entry.is_auto), and the two need different
        # treatment on failure -- install_manager.py's own
        # handle_install_failure schedules a backoff retry, its
        # handle_manual_install_failure deliberately doesn't (a one-off
        # manual click shouldn't silently turn into an ongoing automatic
        # retry loop).
        # Callable[..., None], not Callable[[str, str], None]: both also
        # take an optional reason= keyword (install_manager.py's own
        # handle_install_failure/handle_manual_install_failure), which the
        # dispatch below now passes alongside entity_id/to_version.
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
        # Its own list, not folded into self._change_listeners above: that
        # one's documented contract is specifically queue/tier-blocked
        # changes (staging_skip.py's own re-evaluation trigger), and
        # self._stalled is neither -- fired from _refresh_stalled_
        # notification instead, for sensor.py's own
        # UpdateManagerStuckInstallsSensor.
        self._stalled_listeners: list[Callable[[], None]] = []
        # A private copy, not a read of self._coordinator.master_enabled
        # directly -- see async_set_master_enabled's own docstring for why:
        # install_manager.py's and staging_skip.py's own versions of this
        # same guard both compare against that one shared coordinator
        # value, which is fine when only one of them writes it per save,
        # but a third reader/writer racing the same shared flag through
        # websocket_api.py's own asyncio.gather (see async_apply_options)
        # risks one of them seeing it already updated by another before
        # its own guard runs, silently skipping its own reaction. Its own
        # copy sidesteps that instead of adding a third party to the race.
        self._master_enabled = True
        # entity_id -> (to_version, user_id): recorded the instant a manual
        # request is made (async_request_install, whether it dispatches
        # immediately or waits behind a gate), consumed once by
        # was_manually_requested below. Mirrors install_manager.py's own
        # _recently_executed/was_auto_installed pattern for auto installs,
        # for the same underlying reason: Home Assistant only attributes a
        # service call's own Context to an entity's state for up to 5
        # seconds after that call started (homeassistant/helpers/entity.py's
        # own CONTEXT_RECENT_TIME_SECONDS), and a real install (a HACS
        # download, a firmware flash) almost always outlives that, so
        # new_state.context.user_id alone reads empty for genuinely manual
        # installs that just took a while. This dict is this module's own,
        # not time-limited, record of who actually asked, read at whatever
        # instant the real completion happens, however long that took.
        #
        # to_version is None for a record from note_external_install_request
        # below rather than from a real async_request_install call: an
        # install started from Home Assistant's own native more-info dialog
        # (not this project's own panel) calls update.install directly, with
        # no rollout_manager.py involvement to record a to_version at all. A
        # None to_version matches whatever version was_manually_requested is
        # actually asked about below, since __init__.py's own global
        # EVENT_CALL_SERVICE listener that populates it has no way to know
        # which version was being installed at request time, only who
        # requested it.
        # Third element: when this was recorded (isoformat), added
        # alongside persistence below (2026-11-10). Without this, a
        # record whose matching completion is never actually observed
        # (an install that silently stalls, say) would now sit here
        # forever across every future restart instead of being wiped by
        # the next one, risking a wrong match against some much later,
        # unrelated install that happens to land on the same to_version.
        # _MANUAL_RECORD_MAX_AGE below bounds that.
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
        """install_manager.py's own handle_install_failure does the exact
        cleanup/notification a failed install already needs (see
        _async_run_install's own except-branch): found by review, a queued
        entry's install (dispatched by this module, not install_manager.py's
        own _async_execute) had no failure path at all before this. Same
        setter pattern, same import-cycle reasoning, as
        set_recently_executed_setter above. For an auto-install entry
        (entry.is_auto) -- see set_manual_failure_handler for the other
        half."""
        self._handle_install_failure = handler

    def set_manual_failure_handler(self, handler: Callable[..., None]) -> None:
        """Same as set_failure_handler above, for a queued entry that was a
        manual click (not entry.is_auto) rather than auto-install's own
        doing -- install_manager.py's own handle_manual_install_failure,
        which marks the same failure without scheduling a backoff retry of
        its own."""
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
        """install_manager.py's own async_dispatch_install, same setter
        pattern and import-cycle reasoning as the handlers above. Found
        live, 2026-11-04: this module's own dispatch loop called hass.
        services.async_call directly, same as websocket_api.py's manual-
        install path did before it got this exact same fix, so a batch of
        several queued installs from different Zigbee networks (or
        different tiers) dispatched at the same moment could still hit the
        same HACS shared-backup-directory race the lock exists for."""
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
        # Added 2026-11-10, found by direct user feedback: previously
        # in-memory-only, same restart-wipe gap install_manager.py's own
        # _recently_executed still has (that one's left as-is: install_
        # manager.py dispatches and completes an auto-install itself, with
        # no restart-causing entity of its own to worry about the way
        # Home Assistant Core's own update does). A plain list here, not
        # _serialize_entry/_deserialize_entry: (to_version, user_id) is
        # already two plain JSON-safe values, nothing version-aware to
        # migrate the way a queued _QueuedEntry needs.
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
        # Every real change to self._queues/self._tier_blocked calls this
        # method to persist it -- the one shared place to notify from,
        # rather than a separate call at each of the several methods that
        # mutate either dict (async_cancel_queued, async_stop_waiting_for,
        # _async_advance, _async_advance_past_stalled_front,
        # _async_retry_tier_blocked, async_request_install itself), where
        # missing just one would silently reintroduce the same gap this
        # exists to close.
        for listener in list(self._change_listeners):
            listener()

    def async_add_change_listener(self, listener: Callable[[], None]) -> Callable[[], None]:
        """Registers a callback fired whenever a queue or tier-blocked entry
        is added, advanced, or removed -- direct user feedback, 2026-08-12:
        leaving a Zigbee queue (Cancel in the dialog) could leave that
        entity showing skipped in Home Assistant's own native update count
        well after Update Manager's own panel already showed it back as
        Ready, for however long it took some *unrelated* coordinator
        recompute to happen to fire next. staging_skip.py's own
        _async_evaluate_one already checks this module's live is_queued()
        state (see that method's own comment), so its logic was always
        correct -- it just had no trigger of its own for this module's
        changes, only for the coordinator's, and this entity's own staging
        status never actually changes by leaving a queue (see
        rollout_manager.py's own docstring: the tier/network gate is a
        second, independent gate layered on an already-"ready" status), so
        no coordinator recompute reliably followed a plain queue exit
        either. staging_skip.py subscribes here the same way it already
        subscribes to the coordinator's own listener."""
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
        # Every persisted queue's own front marked in-flight *synchronously*,
        # right here, before anything else runs at all -- found live,
        # 2026-11-08: self._in_flight is never persisted (see its own
        # comment, unlike self._queues), so right after a restart it starts
        # empty regardless of what was genuinely installing before.
        # install_manager.py's own async_start() (called just before this
        # one, see __init__.py) already schedules its own first evaluation
        # tick the same way _async_recover_after_restart below is scheduled
        # -- an independent task, not awaited -- and reliably wins that
        # race, since it's scheduled first. An entity genuinely still the
        # front of its own queue had nothing protecting it at that point
        # (is_queued() never did, and not being auto-install's own doing
        # never populated install_manager.py's own self._recently_executed
        # either) and got a fresh, spurious re-announce the instant HA
        # restarted. Scheduling _async_recover_after_restart first instead
        # wouldn't reliably close this: it still has real `await`s of its
        # own before actually re-marking anything, the same kind of gap this
        # project's own recent rollout_manager.py fixes already closed
        # elsewhere -- only something synchronous, before either task gets
        # a chance to run at all, closes it for certain.
        for entries in self._queues.values():
            if entries:
                self._in_flight_entry(entries[0].entity_id).front_since = dt_util.utcnow()
        # Restart recovery: for every persisted queue, check whether its
        # front entry actually finished (or is still genuinely mid-install):
        # neither can just be assumed after a restart, since no task or
        # callback survives one. See _async_recover_after_restart's own
        # docstring.
        self.hass.async_create_task(self._async_recover_after_restart())
        # Drives everything that depends on wall-clock time passing rather
        # than any single HA event firing -- the unavailable-for-2-minutes
        # grace period and the hours-long stuck-issue threshold, neither of
        # which anything else would otherwise ever re-check on its own. See
        # _async_periodic_recheck's own docstring.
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
        """None if this entity isn't a Zigbee device at all (or its device
        can't be resolved), meaning it's never paced, the overwhelmingly
        common case. The network_id alone, not also manufacturer/model/
        to_version -- any two Zigbee
        devices on the same network should pace against each other, not
        just identical ones (see this module's own docstring for why:
        radio bandwidth/mesh load is a whole-network fact)."""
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
        """The one shared gate every dispatch path (install_manager.py's own
        auto-install, websocket_api.py's single-entity Install, and the
        panel's Update All, looped per entity) calls before actually
        touching `update.install` itself. Two independent gates, checked in
        order, either one enough to hold a request back -- see
        _tier_blocking_entity's own docstring for why the tier gate goes
        first (coarse/global) and the existing Zigbee-network gate second
        (fine-grained/per-network): a ZHA device's own firmware update entity
        is a real example of something genuinely subject to both at once
        (device_class "firmware" for the tier gate, its own Zigbee network
        for the network gate). Returns "dispatch" (caller proceeds exactly as
        it already does today) for the overwhelming majority of requests,
        which clear both gates immediately -- this module stays fully
        invisible until there's actually something to pace against.
        `context` only ever comes from install_manager.py's own auto-install
        path (is_auto=True); a manual dispatch has no reason/timing to
        attribute at all. `ha_context` is the opposite: only ever set for a
        manual dispatch (websocket_api.py's own connection.context(msg)), so
        that a "dispatch" verdict's own caller, and any later _async_dispatch
        for a "queued" one, can both pass the real calling user through to
        the actual update.install call, see _QueuedEntry.ha_context's own
        comment for why this matters."""
        # Recorded regardless of whether this dispatches immediately or
        # ends up queued/tier-blocked for a while -- see
        # self._recently_manual's own comment in __init__ for why this
        # exists at all. entity_id, not group_key: was_manually_requested
        # below is looked up by the entity whose own state actually
        # changed, the same way was_auto_installed already is.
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
        # Both mutations above are known by this point -- one save covers
        # either or both, instead of the store's own full serialize-and-
        # write twice in immediate succession whenever a manual request is
        # also tier-blocked (found by /simplify review).
        if is_manual_with_context or blocking is not None:
            await self._async_save()
        if blocking is not None:
            return "queued"
        # Marked here, provisionally, synchronously, right after the tier
        # gate itself clears -- not after the await self._async_save()
        # just above (manual requests only) or after
        # _async_request_past_tier_gate below (which can itself await),
        # either of which would reopen the exact same cross-call race
        # _DISPATCH_GRACE exists to close: a concurrently-evaluated second
        # request's own synchronous tier-check could otherwise run in the
        # gap before this entity_id's own claim is visible at all.
        # Corrected back out below if the Zigbee-network gate actually
        # queues this entity instead of dispatching it (not blocking,
        # just not running yet either).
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
        """Called by __init__.py's own global EVENT_CALL_SERVICE listener
        for an update.install call this module had no part in dispatching
        (Home Assistant's own native more-info dialog, a script, an
        automation) -- see self._recently_manual's own comment for why this
        exists alongside async_request_install's more specific recording.
        setdefault, not a plain assignment: async_request_install's own
        record (when this module *did* dispatch it) already carries the
        real to_version and is set first, since it runs before the
        resulting update.install call this same event is announcing, so it
        must win, not be overwritten by this less specific one for the
        exact same request."""
        if entity_id not in self._recently_manual:
            self._recently_manual[entity_id] = (None, user_id, dt_util.utcnow().isoformat())
            self.hass.async_create_task(self._async_save())

    async def _async_request_past_tier_gate(self, entry: _QueuedEntry) -> RequestResult:
        """The Zigbee-network gate on its own, unchanged in substance from
        this module's own original, tier-gate-less version -- split out so
        _async_retry_tier_blocked below can re-run exactly this same check
        once the tier gate itself clears for an entry, without duplicating
        it."""
        group_key = self._group_key_for(entry.entity_id)
        if group_key is None:
            return "dispatch"

        existing = self._queues.get(group_key)
        if existing:
            for index, existing_entry in enumerate(existing):
                if existing_entry.entity_id != entry.entity_id:
                    continue
                if index == 0:
                    # Already the front, genuinely in flight -- can't
                    # retarget an install that's already been dispatched,
                    # whatever this new request's own to_version is.
                    return "dispatch" if existing_entry.to_version == entry.to_version else "queued"
                if existing_entry.to_version != entry.to_version:
                    # Found by code review, 2026-08-10: this used to match
                    # by entity_id alone, so a later request for a
                    # genuinely newer version (arriving while still queued
                    # behind someone else) silently kept the stale
                    # to_version already recorded here -- once this
                    # entry's own turn finally came, the OLD version got
                    # installed, not the one actually requested. Replace
                    # it with the fresh request instead of keeping the
                    # stale one.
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
            # Re-validate the front entry before trusting it as genuinely
            # still in flight -- found live, 2026-08-10: a brand new install
            # request for an unrelated (if same-network) device showed
            # "Waiting for X", where X was an update already installed.
            # _async_recover_after_restart is
            # what normally cleans up a front entry that finished while HA
            # was down, but it's fired as its own background task, not
            # awaited before async_start returns -- a request landing in
            # that same narrow startup window can reach here before
            # recovery has gotten to this exact group yet. Only the front
            # can ever be genuinely "in flight" (the rest are still
            # waiting their own actual turn, never dispatched, so they
            # can't have silently completed), so only it needs checking.
            front = existing[0]
            front_state = self.hass.states.get(front.entity_id)
            front_installed = front_state.attributes.get("installed_version") if front_state else None
            if front_installed == front.to_version:
                # _async_advance, not a bare pop -- if anything else was
                # already genuinely queued behind this stale front, it
                # needs to actually be dispatched now, not just silently
                # promoted to "front" with nothing ever having told it to
                # install.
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
        """The entity_id of some *other* update entity, currently counting
        as blocking (see _counts_as_blocking), itself at or above
        FIRST_GATED_RANK -- every tier from "zha_firmware" up is mutually
        exclusive with every other one, each waiting its turn regardless of
        which of the two ranks higher (see install_tiers.py's own module
        docstring for the full tier list and the real, confirmed reasoning
        behind each one) -- or None if entity_id's own tier is below
        FIRST_GATED_RANK ("safe" or "firmware", neither of which restarts
        anything and so is never worth holding back, direct user feedback
        2026-08-24) or if nothing currently qualifies.

        Compares against FIRST_GATED_RANK, not my_rank -- found by
        /code-review, 2026-11-14: comparing against my_rank only blocked a
        request behind something of a *strictly lower* rank, so a new
        zha_firmware request (rank 2) was never blocked by an already
        in-progress Core restart (rank 5, 5 < 2 is false) -- the exact
        Core-restart-cuts-a-ZHA-OTA-off-mid-air race this tier split exists
        to prevent, just triggered from the other temporal direction.

        Also returns Supervisor's own entity_id for a Core or OS request
        whenever Supervisor itself still has a real, uninstalled update
        pending (see _pending_supervisor_entity's own docstring) -- not
        just "not currently in progress", _counts_as_blocking only ever
        tracks genuinely in-flight installs, but a Supervisor update that
        hasn't even started yet is just as real a reason Core/OS can't
        succeed: both hard-require Supervisor already being current
        (confirmed against supervisor's own real source,
        JobCondition.SUPERVISOR_UPDATED on both), so dispatching either
        one anyway would just fail outright, direct user feedback,
        2026-11-14: better to wait it out, the same way this gate already
        waits out anything else, than to let a predictable failure happen
        when we already know it's coming.

        Also returns a "safe"-tier entity's own entity_id for a Core
        request specifically, whenever that entity is still actively
        installing (see _pending_safe_tier_entity's own docstring for why
        this runs the other direction from every other check here, Core
        waiting on a "safe"-tier entity rather than the reverse, and why
        it's capped rather than open-ended) -- and, for *any* request
        regardless of tier, whenever Home Assistant's own Backup Manager
        itself reports a backup actually in progress right now, regardless
        of who triggered it (see _backup_in_progress_entity below: that
        native lock pauses every install system-wide, not only Core's own,
        so a second "safe"-tier app's own concurrent dispatch waits on it
        too, not just Core).

        A live check, deliberately never cached: re-run on every request
        and every periodic recheck (see _async_periodic_recheck), since
        "what's installing right now" changes continuously and this must
        always reflect the current instant, not a stale snapshot."""
        return self._tier_blocking_entity_given_backup(entity_id, self._backup_in_progress_entity())

    def _tier_blocking_entity_given_backup(self, entity_id: str, backup_in_progress_entity: str | None) -> str | None:
        """Same as _tier_blocking_entity above, for a caller (see
        tier_blocked_entity_ids below) that's about to ask the same
        backup-in-progress question for several entities in a row and
        already knows the answer (self._backup_in_progress_entity() is
        itself entity_id-independent, found by /simplify, 2026-12-01: it
        was being recomputed, full scan and all, once per entity for no
        reason)."""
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
        """Supervisor's own update entity_id, only when entity_id is Core
        or OS *and* Supervisor itself still has a real update sitting
        there uninstalled (latest_version != installed_version) -- None
        for anything else, including Supervisor's own entity_id itself
        (nothing is its own prerequisite) and the ordinary case where
        Supervisor is already current. Scanned by home_assistant_
        component_for_entity rather than a hardcoded entity_id: that
        helper's own docstring explains why (a real instance's unique_id
        can drift from the conventional entity_id, this stays correct
        either way)."""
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
        """The Backup integration's own "Backup Manager state" sensor
        entity_id, for *any* request, whenever Home Assistant's own Backup
        Manager (homeassistant.components.backup, confirmed against its
        real source: BackupManager.state, a BackupManagerState enum with
        IDLE/CREATE_BACKUP/RECEIVE_BACKUP/RESTORE_BACKUP/BLOCKED members)
        reports anything other than idle right now. None once it's idle
        again, or if the backup integration somehow isn't set up at all
        (HomeAssistantError -- fails open, nothing to wait for by
        definition).

        Confirmed live, 2026-11-24, direct user feedback: Home Assistant's
        own update flow pauses every other install system-wide while a
        backup is in progress, regardless of who triggered it ("Home
        Assistant is creating a backup, so updates are paused until it
        finishes") or which tier it's dispatching into. Originally Core-
        only (a backup Core's own install triggers), broadened the same
        day, direct user feedback: a "safe"-tier app's own install can
        trigger the identical backup (install_manager.py's own `backup`
        service-data flag, whenever UpdateEntityFeature.BACKUP is
        supported, not gated on tier at all), which would just as
        genuinely pause a *second*, unrelated "safe"-tier app's own
        concurrent dispatch -- not only Core's. Deliberately no cap here,
        unlike _pending_safe_tier_entity below: this reflects the real
        backup state directly instead of approximating it from another
        entity's own in_progress flag, so there's nothing to guess at a
        fixed duration for -- it clears the instant Home Assistant itself
        reports idle again, however long that genuinely takes (a real
        backup's own duration varies widely with recorder database size,
        add-on data, and more).

        Prefers _entity_likely_causing_backup's own guess (named the same
        way a real queue already names whatever it's waiting behind, not
        just "a backup") whenever that's confident enough, direct user
        feedback, 2026-11-24: "Backup van wat? Vertellen we dat wel gewoon?
        net zoals in een queue" -- only falls back to the Backup Manager
        sensor itself, a real block with no specific entity to blame, once
        that guess can't be narrowed down."""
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
        # Backup integration present but its own sensor platform somehow
        # isn't (a disabled entity, or a very old Core version) -- still a
        # real block, just with no friendly entity to name (see
        # friendlyEntityName's own raw-id fallback in the panel).
        return "backup_manager_state"

    async def async_wait_for_backup_clear(self, entity_id: str) -> None:
        """Called from install_manager.py's own async_dispatch_install,
        right before the actual update.install call, the last possible
        moment left to catch a backup that's only just started, after
        entity_id's own earlier tier-gate check (_tier_blocking_entity)
        already cleared it. Direct user feedback, 2026-11-25: a real
        "Update all" batch of 3 apps fired every one of them at once
        (update-manager-panel.js's own Promise.allSettled), so all three
        passed that earlier check before any of them had actually reached
        Home Assistant Core yet, none of them could have seen the
        backup the first one's own install was about to trigger. The
        other two went "Installing" briefly, then silently back to ready,
        cut short by HA's own backup pause with nothing of this module's
        own to catch or explain it.

        No cap, same reasoning _backup_in_progress_entity's own docstring
        already gives for why that check itself isn't capped either
        (unlike _pending_safe_tier_entity's own _CORE_SAFE_TIER_WAIT_CAP):
        this reflects Home Assistant's own real, authoritative backup
        state directly, not an approximation that could get stuck the way
        a buggy in_progress attribute could. It clears the instant
        Home Assistant itself reports idle again, however long that
        genuinely takes.

        A no-op, immediately, for the overwhelming majority of dispatches
        (no backup in progress at all); this module stays invisible
        until there's actually something to wait for, same spirit as
        async_request_install's own docstring."""
        if self._backup_in_progress_entity() is None:
            return
        self._late_backup_wait.add(entity_id)
        try:
            while self._backup_in_progress_entity() is not None:
                await asyncio.sleep(_LATE_BACKUP_WAIT_POLL.total_seconds())
        finally:
            self._late_backup_wait.discard(entity_id)

    def _entity_likely_causing_backup(self) -> str | None:
        """The one update entity, if exactly one, that's both currently
        counting as blocking (see _counts_as_blocking) and supports
        UpdateEntityFeature.BACKUP -- a good-enough, no-new-bookkeeping-
        needed guess at which install actually triggered the backup
        _backup_in_progress_entity just confirmed is happening. None
        whenever this can't be narrowed to exactly one confident
        candidate: several such entities installing at once (genuinely
        ambiguous, not worth guessing which), or none at all (the real
        trigger wasn't any entity this project could ever see installing
        -- a user-pressed manual backup, or a schedule, which this
        deliberately doesn't try to name instead of risking a wrong
        guess)."""
        candidates = [
            other_id
            for other_id in self.hass.states.async_entity_ids("update")
            if (state := self.hass.states.get(other_id)) is not None
            and self._counts_as_blocking(other_id, state)
            and state.attributes.get("supported_features", 0) & UpdateEntityFeature.BACKUP
        ]
        return candidates[0] if len(candidates) == 1 else None

    def _pending_safe_tier_entity(self, entity_id: str) -> str | None:
        """A "safe"-tier entity's own entity_id, only when entity_id is
        Core itself and that entity currently counts as blocking (see
        _counts_as_blocking) and hasn't been installing longer than
        _CORE_SAFE_TIER_WAIT_CAP yet (see that constant's own comment for
        why Core's own wait is capped here, unlike every other wait this
        gate enforces). None for anything else, including once the cap is
        reached: this is the one case where "still blocking" stops meaning
        "still wait" after a point, so Core's own update can never be held
        up indefinitely by some other entity's own stuck-forever
        in_progress bug.

        Runs the opposite direction from the ZHA/Core mutex and
        _pending_supervisor_entity above: those make a lower-priority
        entity wait for Core/Supervisor, this makes Core itself wait for a
        "safe"-tier entity -- originally Marketplace-only (its own
        download/extract genuinely shares Core's process), broadened to
        every "safe"-tier entity once Home Assistant's own backup-pauses-
        everything behavior (triggered by Core's own update) turned out to
        cut an *unrelated* app's install short too, direct user feedback,
        2026-11-24: "ik zou het logischer vinden dat eerst alle apps worden
        geüpdatet... en daarna pas core"."""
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
        """Re-attempts every still-pending tier-blocked request, called
        after anything that could plausibly have changed the picture: a
        real install completion, an unavailable entity crossing
        _UNAVAILABLE_GRACE, or a manual "stop waiting" override. Whatever
        clears the tier gate goes through the exact same Zigbee-network check
        every other request does (_async_request_past_tier_gate), and gets
        actually dispatched here if that also says go, since there's no
        external caller left to do that part for a request that's already
        been sitting queued, unlike the normal synchronous
        async_request_install flow.

        "What's currently blocking" starts as one snapshot for the whole
        batch (_min_blocking_tier_rank) but is then updated as this loop
        itself clears entries, lowest tier first. Found live, 2026-08-22:
        a Core update and several ESPHome (firmware-tier) updates, all
        requested in the same "Update all" click, correctly sat side by
        side in self._tier_blocked together while an earlier, lower
        ("safe") tier batch was still installing. The instant that safe
        batch finished, nothing was left actually in_progress yet, since the
        firmware-tier entries hadn't been dispatched either, they were still
        sitting in self._tier_blocked too, so a single snapshot taken at
        the top of this method saw the tier gate as fully clear and
        released Core and the firmware entries in the very same pass,
        exactly the simultaneous-restart-during-firmware-flash scenario
        the tier gate exists to prevent. A later change the same day
        (install_tiers.py's own FIRST_GATED_RANK) exempted "safe" and
        "firmware" from this gate entirely, so this exact example can no
        longer reproduce (neither tier can ever enter self._tier_blocked
        any more), but the same race is still possible among the tiers
        still gated (host firmware, Supervisor, Core, OS): two of those
        could just as easily sit side by side in self._tier_blocked while a
        lower tier finishes. Re-deriving the effective blocking rank after
        each entry this loop itself clears, rather than only after
        something external changes, closes that gap for them too: an entry
        cleared earlier in this same pass keeps blocking a higher one later
        in it, whether or not its own in_progress attribute has actually
        flipped true yet."""
        if not self._tier_blocked:
            return
        blocking_rank = self._min_blocking_tier_rank()
        # Resolved once per entity, not once for the sort key and again
        # inside the loop below (found by code review, 2026-08-24: this
        # method already runs on every 30-second periodic recheck while
        # anything is tier-blocked, tier_for_entity itself doing real
        # entity-registry/state lookups). Rank can't change mid-iteration,
        # so this dict stays valid for the whole pass.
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
            # Same race as _async_advance's own (see that method's own
            # comment): once removed from self._tier_blocked, nothing
            # protects this entry again until _async_request_past_tier_gate
            # below marks it -- and the await self._async_save() right here
            # is a real gap before that even runs. Only pre-marked for the
            # common case this can actually predict safely, synchronously,
            # before any of that: no Zigbee-network queue at all for it yet
            # (self._group_key_for is a pure, no-I/O lookup -- same call
            # _async_request_past_tier_gate itself makes right after this),
            # which is exactly the condition under which that method is
            # guaranteed to resolve to "dispatch" a few lines down. Left
            # alone otherwise (already front of an existing network queue
            # with a stale/mismatched to_version, a genuinely rare edge
            # case -- see that method's own 2026-08-10 comment): pre-
            # marking there risks recording the wrong to_version's context
            # against this entity_id, which was_auto_installed's own
            # to_version check would then quietly refuse to match once the
            # *real* in-flight install actually completes.
            group_key = self._group_key_for(entity_id)
            # group_key is None for a non-Zigbee tier-blocked entity (Core/
            # Supervisor/OS/host firmware), that's already "no queue for
            # it", functionally identical to self._queues.get(group_key)
            # itself (a dict.get on a key that's genuinely never present
            # simply misses, same result), just made explicit here for
            # mypy's own benefit too.
            if not group_key or not self._queues.get(group_key):
                self._mark_entry_dispatching(entry)
                # Same cross-call race as async_request_install's own
                # (see _DISPATCH_GRACE's own comment), and the exact same
                # condition _mark_entry_dispatching's own call just above
                # already relies on: no Zigbee-network queue in the way,
                # so _async_request_past_tier_gate a few lines down is
                # guaranteed to resolve to "dispatch" too. Marked here,
                # before the await self._async_save() right below, not
                # after it or after that call -- either would reopen the
                # same gap a concurrently-evaluated request could run in.
                self._in_flight_entry(entity_id).dispatch_requested_at = dt_util.utcnow()
            # Persisted right away, not batched until this whole loop ends
            # (as it used to be, found by code review 2026-08-10, to avoid
            # one Store write per entry when several clear in the same
            # tick) -- Core/OS's own update.install restarts Home Assistant
            # itself, so the awaited dispatch below can end the process
            # before ever returning, and a save deferred until after the
            # loop would then never run at all. Confirmed live, 2026-09-30:
            # Core cleared here and installed successfully, but the on-disk
            # tier_blocked still listed it (the batched save never got its
            # turn), so the next restart's own _async_recover_after_restart
            # read that stale entry and tried to dispatch Core again, now
            # with nothing left to install -- see _async_dispatch's own
            # guard for what that produced. Still one write per cleared
            # entry in the rarer multi-entry-clearing case, but correctness
            # for the entries that can end the process outright matters
            # more than that batching ever saved.
            await self._async_save()
            if await self._async_request_past_tier_gate(entry) == "dispatch":
                await self._async_dispatch(entry)
            else:
                # The provisional mark above turned out to be wrong (a
                # same-network front entry appeared between the check
                # above and here) -- corrected back out, same as
                # async_request_install's own equivalent correction.
                self._in_flight_entry(entity_id).dispatch_requested_at = None
            # This entry is now itself either dispatched or freshly queued
            # behind a same-network front entry, either way it hasn't
            # finished, so it must keep blocking anything at a higher tier
            # still waiting in this same pass, exactly as if it had already
            # shown up as in_progress in the snapshot above.
            if blocking_rank is None or my_rank < blocking_rank:
                blocking_rank = my_rank

    def _min_blocking_tier_rank(self) -> int | None:
        """The lowest tier rank among every update entity currently
        counting as blocking (see _counts_as_blocking) anywhere on the
        instance, or None if nothing is. Tier-blocked entries are
        themselves never in_progress (they haven't been dispatched yet, by
        definition of being in self._tier_blocked at all), so unlike
        _tier_blocking_entity's own single, ad hoc check (used only by
        async_request_install for a brand new request, never in a batch),
        this never needs to exclude any one specific entity_id from the
        scan.

        Only counts a tier at or above FIRST_GATED_RANK, same cutoff
        _tier_blocking_entity itself enforces (found by /code-review,
        2026-12-02: an ordinary "safe"-tier install in progress anywhere
        on the instance was otherwise reported as the lowest blocking rank,
        keeping a Core or zha_firmware request queued in self._tier_blocked
        indefinitely even once the authoritative, FIRST_GATED_RANK-aware
        _tier_blocking_entity check already agreed it was no longer
        blocked)."""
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
        """Manual override -- the Repair issue's own fix-flow, or the
        panel's own dialog button, both call this. Stops treating entity_id
        as blocking anything else, regardless of its own real state; does
        *not* touch the install itself, which may well still genuinely be
        running -- if it later actually completes, _on_install_completed's
        own cleanup removes the override the same way it cleans up
        everything else, so this never permanently mismarks an entity."""
        self._in_flight_entry(entity_id).force_cleared = True
        self._async_clear_stuck_issue(entity_id)
        await self._async_retry_tier_blocked()

    def async_rename_entity(self, old_entity_id: str, new_entity_id: str) -> None:
        """Relabels every entity_id reference this module holds after a
        live HA entity registry rename -- see __init__.py's own
        EVENT_ENTITY_REGISTRY_UPDATED listener. self._queues is keyed by
        group_key, not entity_id, so its entries are scanned and rewritten
        in place (_QueuedEntry uses __slots__, directly settable) rather
        than moved via a dict-key pop. The old entity's stuck-repair issue
        (if any) is deleted outright, not relabeled -- _async_clear_stuck_issue
        is the existing helper for that, and the next stall-check simply
        recreates a fresh one under the new entity_id if still warranted.

        Deliberately synchronous, called directly from that listener's own
        @callback instead of scheduled as a separate task -- see
        staging_skip.py's own async_rename_entity docstring (issue #28,
        2026-12-20) for the exact window this closes. The actual save is
        still deferred below, as a background task rather than awaited --
        no correctness need to block the registry listener itself on it."""
        # self._queues is keyed by group_key, not entity_id, so its own
        # entries need a scan-and-rewrite rather than relabel_key's plain
        # dict-key move -- an inherent difference in shape, not one this
        # helper can absorb.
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
        # self._stalled is a plain set, not a dict -- relabel_key's own
        # pop/reinsert shape doesn't apply, same "different shape, not
        # something this helper can absorb" reasoning as self._queues above.
        if old_entity_id in self._stalled:
            self._stalled.discard(old_entity_id)
            self._stalled.add(new_entity_id)
        self._async_clear_stuck_issue(old_entity_id)

    async def async_cancel_queued(self, entity_id: str) -> bool:
        """The panel's own Cancel button for a request that's genuinely
        waiting its turn, not yet dispatched -- whichever of the two ways
        that can currently happen: a Zigbee rollout queue entry, or a
        tier-blocked one (held back purely by the disruption-order gate,
        e.g. firmware waiting for an active Core install to finish).
        Lets someone leave that wait and go back to a normal, standalone
        ready update instead of waiting their turn out. Checks
        self._tier_blocked first (a plain removal, no other bookkeeping --
        nothing else needs to change for it to become a normal ready
        update again, exactly like _async_retry_tier_blocked's own removal
        when the block clears on its own), then falls through to the
        Zigbee queues. Within a Zigbee queue, only ever removes entityId
        from wherever it sits behind the front of its own group -- the
        front itself is already actively installing, a different
        operation entirely (not exposed here, see async_stop_waiting_for
        for that one). Either way, the entity's own staging status was
        already "ready" the whole time it sat waiting (see coordinator.py's
        own status computation, entirely independent of this module), so
        nothing else needs to change here for it to show as a normal,
        standalone ready update again -- rollout_groups_snapshot/is_queued
        both already stop counting a group with fewer than 2 entries as an
        active queue at all. Returns whether anything was actually found
        and removed, so a caller can tell a genuine cancel apart from a
        no-op (e.g. this entity's own turn, or its own tier block, had
        already cleared by the time the click landed)."""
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
        """Same reasoning as install_manager.py's own update_notify_settings
        -- re-applies the Stuck Sidebar toggle against self._stalled's
        current contents right away, not just on the next thing that
        happens to add/remove from it."""
        self._notify_settings = settings
        self._refresh_stalled_notification()

    async def async_set_master_enabled(self, enabled: bool) -> None:
        """Direct user feedback, 2026-08-12: while the master pause switch
        is off, anything still shown "waiting for" its own turn in a queue
        read as a real automatic action still quietly in progress, despite
        "no automatic installs" being exactly what pausing is supposed to
        mean. Turning off now empties every queue/tier-blocked wait
        immediately, the same "gewoon wachtrij legen" a plain Cancel would
        already do one at a time (see async_cancel_queued's own docstring
        for why that's safe: each entity's own staging status was already
        "ready" the whole time it sat waiting, nothing else needs to change
        for it to show as a normal ready update again) -- not narrowed to
        auto-install's own requests specifically, a manually-queued one
        gets cleared too, direct user feedback confirming that's wanted
        here rather than the finer-grained split first proposed. Whatever
        is already the genuinely in-flight front of a Zigbee queue is left
        running regardless: aborting a real, already-dispatched install
        because a UI toggle flipped would be unsafe, not a pause. Turning
        back on doesn't requeue anything either -- same as a plain Cancel,
        this is a one-way "never mind waiting", not a suspend/resume.

        No-ops when the value hasn't actually changed, same reasoning
        install_manager.py's/staging_skip.py's own async_set_master_enabled
        both already give -- except compared against this module's own
        self._master_enabled, not self._coordinator.master_enabled (see
        that field's own comment for why: a third reader/writer racing the
        same shared coordinator flag through websocket_api.py's own
        asyncio.gather risks seeing it already updated by one of the other
        two before this method's own guard runs)."""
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
        # retroactive unused here -- this module only cares that an install
        # completed at all (to advance/clean up queue state), not whether
        # it was detected live or caught up after the fact (see
        # coordinator.py's own InstallListener/_fire_install_listeners for
        # why that distinction exists at all, __init__.py's own _on_install
        # is the one listener that actually needs it).
        self._in_flight.pop(entity_id, None)
        self._async_clear_stuck_issue(entity_id)
        # A later retry (a manual click, or another auto-install cycle
        # picking the now-standalone entity back up) just genuinely
        # succeeded -- clears this entity out of the "didn't finish"
        # notification if _async_notify_stalled raised it for an earlier
        # attempt, same "harmless no-op if nothing's raised" reasoning as
        # the Repair issue's own clear above.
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
        """The front entry of this group just finished (or, per
        _async_advance_past_stalled_front below, gave up on its own without
        ever actually finishing), drop it, and if anything's still waiting
        behind it, dispatch that one now. `dispatch=False` is only for
        _async_pop_finished_fronts's own loop below, which needs to keep
        popping consecutively already-finished fronts without dispatching
        each one in turn -- it would otherwise call update.install on an
        entry about to be popped again right after, a real, if normally
        harmless, redundant call."""
        entries = self._queues.get(group_key)
        if not entries:
            return
        finished = entries.pop(0)
        self._in_flight.pop(finished.entity_id, None)
        if not entries:
            del self._queues[group_key]
            await self._async_save()
            return
        # Marked *before* the save below, not left to _async_dispatch's own
        # call to this -- found live, 2026-11-08: popping the finished
        # entry here already makes is_queued() stop protecting the new
        # front entry (it's no longer "waiting behind someone" per that
        # function's own definition), and install_manager.py's own
        # _recently_executed guard is the only other thing that protects
        # it. await self._async_save() right below is a real yield point
        # (Store I/O), long enough for install_manager.py's own coordinator-
        # triggered tick to run in between and find this entity in neither
        # self._pending (already cleared when its own announce_wait first
        # elapsed) nor is_queued() nor _recently_executed -- indistinguishable
        # from a brand-new, never-announced update, so it got a fresh
        # announce (and EVENT_ANNOUNCED) every single time a sibling ahead
        # of it in the queue finished installing.
        self._mark_entry_dispatching(entries[0])
        # info, not warning -- direct user feedback, 2026-08-12: this is the
        # queue working exactly as designed (one finished, the next one's
        # own turn came), not something that needs attention. Warning made
        # Home Assistant's own Logs page flag routine, successful pacing as
        # if it were a problem.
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
        """Pops every front entry of this group that's already, confirmably
        finished (installed_version already matches to_version) in a row,
        without dispatching anything in between -- a long HA restart, or
        several Zigbee devices completing between one periodic recheck and
        the next, can each leave more than one front like this at once, not
        just the very first one. Found live, 2026-11-08: both
        _async_recover_one and _async_recheck_queue_fronts used to check and
        pop only once, so only the first already-finished entry in a row
        ever actually caught up -- anything behind the *second* one stayed
        showing a stale "Waiting for X" for an X that had already finished,
        for as many more restart-recovery passes or 30-second recheck ticks
        as there were already-finished entries still ahead of it. Returns
        the group's new, not-confirmably-finished front for the caller's own
        existing dispatch-or-skip decision (_async_recover_one always
        re-dispatches it, _async_recheck_queue_fronts re-checks in_progress
        first), or None once the whole group emptied out this way."""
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
        """entity_id was the front of a Zigbee rollout queue and just
        stopped counting as actively installing, without this module ever
        seeing a real completion for it (see _on_install_completed's own
        version-change requirement) -- called both right after a dispatch
        call itself failed outright (_async_dispatch's own except-branch)
        and once a periodic recheck notices in_progress went back to false
        on its own (_async_recheck_stuck_installs). Without this, the
        group's queue waits forever: the only other thing that ever
        advances it is a genuine completion, which neither a failed
        dispatch nor a stalled install ever produces.

        Real-world case: a Zigbee2MQTT sleepy end device's own in_progress
        toggles false between wake cycles just as readily as a genuine
        failure would, and there's no way to tell the two apart from here.
        Explicit, informed tradeoff: advance immediately either way, rather
        than waiting for a long grace period
        or a genuine completion -- the alternative left every other device
        in the same group waiting behind an indefinitely stalled front with
        nothing to show for it. A stalled front entity itself is simply
        dropped from the queue here, not retried automatically: it reverts
        to a normal, standalone pending update (still genuinely available,
        HA's own installed_version never changed), the same as if it had
        never been queued at all -- a later Update All click or auto-install
        cycle can pick it up again like any other pending update.

        Re-checks installed_version against the front entry's own to_version
        first, same defensive check _async_recover_one already uses for the
        analogous restart-recovery case: this method's own three callers
        (_async_dispatch's except-branch, _async_recheck_stuck_installs,
        _async_recheck_queue_fronts) all run on entirely separate scheduling
        from _on_install_completed
        (the real, coordinator-driven completion path), so a genuine
        completion landing at almost the same moment this fires must not
        be double-handled as a stall instead.

        `notify` is False only for _async_dispatch's own except-branch
        caller, which already raises its own, differently-worded
        persistent_notification for that specific case (install_manager.py's
        own handle_install_failure, shared via set_failure_handler) -- a
        dispatch call raising outright is a genuine error, not the same
        situation as an install that started normally and simply never
        finished, which is what _async_notify_stalled below is actually
        about (and where a real Zigbee end-device's own wake-up tip
        belongs)."""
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
        """Adds entity_id to the current "didn't finish" picture and
        rebuilds the one shared notification from it. Every entity that
        ever reaches here is a genuine Zigbee device by construction
        (_group_key_with_front only ever matches something that entered
        self._queues in the first place, which only happens for a real
        Zigbee network_id, see _group_key_for), so is_zigbee_entity in
        _refresh_stalled_notification below is a defensive check, not
        expected to ever actually be False -- same "check it anyway"
        precedent _async_maybe_raise_stuck_issue already sets for its own,
        near-identical choice of wording."""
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
        """Pure in-memory bookkeeping (self._mark_recently_executed is
        never persisted), so this is always safe to call as early as
        possible, before any `await` -- see _async_advance's own comment
        for why that matters. Idempotent: callable more than once for the
        same entry with no harmful effect, just reassigning the same dict
        entry."""
        if entry.is_auto and self._mark_recently_executed is not None:
            # entry.context is only ever None for an is_auto=True entry
            # that was queued (and persisted) before this session's
            # trusted-voter feature added the field at all -- found by
            # review: an unconditional `and entry.context is not None` here
            # would silently skip mark_recently_executed for exactly that
            # entry, misattributing a genuinely automatic install as manual
            # once its turn in the queue finally comes after upgrading.
            # Falling back to a plain "rules" context (no trusted-voter
            # detail, since none was ever recorded for it) keeps the
            # is_auto=True marker meaningful either way.
            context = entry.context or AutoInstallContext(
                to_version=entry.to_version, reason="rules", trusted_voter_usernames=[], announced_at=None
            )
            self._mark_recently_executed(entry.entity_id, context)

    async def _async_dispatch(self, entry: _QueuedEntry) -> None:
        # Already installed by some other route while this request sat
        # waiting its turn here. Confirmed live, 2026-09-30: the main way
        # this actually happens is Core/OS's own update.install restarting
        # Home Assistant mid-dispatch, which used to leave a stale entry in
        # the on-disk tier_blocked behind (see _async_retry_tier_blocked's
        # own comment on saving per-entry, now fixed) -- the next restart's
        # _async_recover_after_restart then read that stale entry and tried
        # to dispatch an entity that had, by definition, just successfully
        # installed to become that stale entry in the first place. Also a
        # real, if rarer, possibility for any entity clicked through Home
        # Assistant's own native more-info dialog while queued here,
        # entirely outside this queue/tier-gate's own awareness (a known,
        # so-far-parked gap, see TODO-CLAUDE.md). Either way, dispatching
        # anyway calls update.install with no explicit version on an entity
        # that already has nothing left to install, which Home Assistant
        # rejects outright ("No update available"), misreporting a real,
        # already-successful install as a failure of this queue's own.
        # coordinator.py's own install-listener already picked up that
        # real completion when it happened (regardless of who triggered
        # it) and advanced past this entry via _on_install_completed below
        # -- if this method still got called for it anyway (a race between
        # that and this same retry), there's nothing left to do here but
        # skip the now-redundant call silently, not report a failure for
        # an install that already succeeded.
        state = self.hass.states.get(entry.entity_id)
        if state is not None and state.attributes.get("installed_version") == entry.to_version:
            return
        self._in_flight_entry(entry.entity_id).front_since = dt_util.utcnow()
        # Already marked by _async_advance/_async_retry_tier_blocked's own
        # earlier call to this same method if this entry got here through
        # either of those (see _async_advance's own comment for why it
        # can't wait until here) -- calling it again is a harmless no-op in
        # that case, just reassigning the same dict entry. Still needed
        # here outright for async_start's own restart-recovery path, the
        # one remaining caller that never marks ahead of this.
        self._mark_entry_dispatching(entry)
        try:
            if self._dispatch_install is not None:
                await self._dispatch_install(entry.service_data, entry.ha_context)
            else:
                await self.hass.services.async_call(
                    "update", "install", entry.service_data, blocking=True, context=entry.ha_context
                )
        except Exception as exception:
            # Found by review: previously unguarded, a real install failure
            # here left the entry stuck at the front of its queue forever
            # (the only thing that ever advances a queue is the install-
            # completion event, which a failed install never fires), with
            # every sibling device queued behind it blocked too and no
            # failure notification anywhere, unlike a plain, non-queued
            # auto-install's own path.
            #
            # Classified before logging/handling, same as install_manager.py's
            # own _async_run_install and websocket_api.py's
            # _async_run_manual_install: found by code review, 2026-11-03,
            # this queued path was the one place that still didn't check
            # for a too-old-HA-Core failure at all, so it retried forever
            # on the generic backoff schedule instead of being postponed
            # until HA Core itself updates, repeating this entry's real
            # install cost (e.g. a Marketplace backup/restore cycle) every
            # single retry.
            required_version = min_ha_version_required(exception)
            if required_version is not None and self._mark_postponed is not None:
                _LOGGER.debug(
                    "Update Manager postponed queued install for %s: needs Home Assistant %s or newer",
                    entry.entity_id,
                    required_version,
                )
                await self._mark_postponed(entry.entity_id, entry.to_version, required_version)
            else:
                # Same second classification the other two install paths
                # already apply (Marketplace's own one-time "accept the
                # warning" gate) -- found missing from this one, direct
                # user report, 2026-12-26: the exact gap min_ha_version_
                # required's own docstring above already describes finding
                # and fixing once for that *other* classification, just not
                # yet for this one.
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
            # Advances past it immediately if it was a Zigbee queue's own
            # front entry -- a no-op for anything else (never entered
            # self._queues at all). notify=False: the branch above already
            # raised its own notification (a failure) or deliberately
            # didn't need to (a quiet postponement, same as the two
            # non-queued paths). See _async_advance_past_stalled_front's
            # own docstring for the reasoning behind this.
            await self._async_advance_past_stalled_front(entry.entity_id, notify=False)

    @callback
    def _async_periodic_recheck(self, now: datetime) -> None:
        """Drives everything that needs wall-clock time to pass rather than
        any single HA event to react to -- nothing else would otherwise
        ever notice an in-progress entity quietly crossing
        _STUCK_THRESHOLD, since that's not a state *change* on its own.
        (The unavailable-for-_UNAVAILABLE_GRACE side of the tier gate needs
        no timer of its own: _counts_as_blocking reads state.last_changed
        directly, live, whenever it's asked.) The stuck-install watchdog
        below and the tier gate's own retry are two independent concerns
        that both happen to need a wall-clock tick, not one intertwined
        mechanism -- kept as two named steps sharing this one timer."""
        self._async_recheck_stuck_installs(now)
        self.hass.async_create_task(self._async_retry_tier_blocked())
        self.hass.async_create_task(self._async_recheck_queue_fronts())

    async def _async_recheck_queue_fronts(self) -> None:
        """Validates every Zigbee queue's own front entry against real HA
        state on every tick, not just reactively when a fresh install
        request happens to land against that exact group (see
        _async_request_past_tier_gate's own defensive check, and
        _async_advance_past_stalled_front, both narrower: only triggered
        by *something happening* against that specific group). Found
        live, 2026-08-10: a queue's front entity
        that quietly finished (or even stopped having a pending update at
        all) with nothing ever asking to install that same network again
        just sat there forever -- still shown as "installing", with
        whatever was queued behind it stuck showing "Waiting for X to
        finish" for an X that wasn't doing anything, wasn't even pending
        anymore. Skips anything currently genuinely in_progress -- this
        must never interrupt (or repeatedly re-dispatch) a real, ongoing
        install, only clean up one that's already, genuinely done or
        gone."""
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
                # Genuinely completed -- a confirmed fact, always safe to
                # advance immediately regardless of _FRONT_GRACE. Handled
                # explicitly here (not through _on_install_completed's own
                # listener) specifically for the case this function's own
                # docstring describes: nothing else ever asked to install
                # this network again, so nothing else was listening either.
                # _async_pop_finished_fronts, not a single _async_advance:
                # more than one front in a row can have quietly finished
                # between recheck ticks, see that method's own docstring.
                # A new, separate variable here, not reassigning front
                # itself: this one's genuinely Optional
                # (_async_pop_finished_fronts' own return type, re-narrowed
                # by the is-None check right below), a different shape
                # than front's own plain, always-present type above.
                new_front = await self._async_pop_finished_fronts(group_key)
                if new_front is None:
                    continue
                front = new_front
                # The new front may already be a normal, currently-
                # installing one (not another stale leftover) -- re-check
                # before falling through to the stalled-front path below,
                # same in_progress skip as the one at the top of this loop.
                state = self.hass.states.get(front.entity_id)
                if state is not None and state.attributes.get("in_progress"):
                    continue
            # Not confirmed complete -- unavailable, no longer pending, or
            # genuinely stalled while still pending are all handled the
            # same way from here, via the same grace-respecting,
            # notifying path _async_recheck_stuck_installs already uses.
            # Found by code review, 2026-08-10: this used to advance
            # immediately whenever the entity was merely unavailable or
            # briefly not reporting "on" (`not still_pending`), bypassing
            # _FRONT_GRACE entirely -- a Zigbee device going briefly
            # unavailable seconds after dispatch (a real, common MQTT
            # reconnect blip) hit that branch directly and got advanced
            # past immediately, reopening the exact double-dispatch race
            # _FRONT_GRACE exists to close.
            await self._async_advance_past_stalled_front(front.entity_id)

    def _async_recheck_stuck_installs(self, now: datetime) -> None:
        """Maintains each in-flight entity's started_at (when it was first
        observed continuously in_progress) and progress_high_water/
        progress_last_increase_at (highest update_percentage seen and when
        it last went up, only for an entity that reports one at all), and
        raises/clears this entity's Repair issue once _stuck_since_for
        crosses whichever of _STALL_WINDOW/_STUCK_THRESHOLD applies -- the
        watchdog side of this module, unrelated to which tier is currently
        blocking what (see _async_periodic_recheck's own docstring)."""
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
                # Found live, 2026-08-09, watching a real device sit at 0%
                # for about two minutes then stop, with the sibling queued
                # behind it never advancing either: this call was
                # missing entirely -- _async_advance_past_stalled_front's
                # own docstring already claimed this was one of its two
                # callers, but only _async_dispatch's except-branch (a
                # dispatch call itself raising synchronously) was actually
                # wired up. This, the far more common case -- in_progress
                # genuinely going back to false some time later, exactly
                # what just happened -- never advanced the queue at all.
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
                # The real attribute has caught up, this bridge is no
                # longer needed -- see _DISPATCH_GRACE's own comment.
                entry.dispatch_requested_at = None
        for entity_id, entry in list(self._in_flight.items()):
            # Expired without the real attribute ever catching up (a
            # dispatch that failed outright, or simply hasn't been
            # observed yet by this same tick) -- _counts_as_blocking's
            # own grace-window check already stops trusting this the
            # instant it's this old anyway, cleared here too so a stale
            # entry doesn't linger in self._in_flight forever.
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
                    # A real increase is direct evidence this wasn't (or is
                    # no longer) actually stalled -- self-heals any Repair
                    # issue already raised while in_progress itself never
                    # went false (the only other place that clears one).
                    # Harmless no-op if nothing's currently raised.
                    self._async_clear_stuck_issue(entity_id)
            since = self._stuck_since_for(entity_id)
            threshold = _STALL_WINDOW if entry.progress_last_increase_at is not None else _STUCK_THRESHOLD
            if since is not None and now - since >= threshold:
                self._async_maybe_raise_stuck_issue(entity_id, since)

    def recently_installing_entity_ids(self, now: datetime) -> list[str]:
        """Read by websocket_api.py so the panel's own "is this entity
        still installing" decision has a source of truth that survives a
        page reload/panel re-entry -- see _RECENTLY_INSTALLING_GRACE's own
        comment for why the panel's own, necessarily-empty-on-a-fresh-load
        client-side memory isn't enough on its own."""
        return [
            entity_id
            for entity_id, entry in self._in_flight.items()
            if entry.last_true_at is not None and now - entry.last_true_at < _RECENTLY_INSTALLING_GRACE
        ]

    def _stuck_since_for(self, entity_id: str) -> datetime | None:
        """The "since when has this looked stuck" reference both
        _async_recheck_stuck_installs and stuck_since_snapshot need: the
        last time update_percentage was seen to increase, for an entity
        that reports one at all (see _STALL_WINDOW's own comment -- a real
        stall is evidenced directly, not inferred from a blind duration),
        else when it was first observed continuously in_progress (see
        _STUCK_THRESHOLD's own comment, the no-progress-signal fallback)."""
        entry = self._in_flight.get(entity_id)
        if entry is None:
            return None
        if entry.progress_last_increase_at is not None:
            return entry.progress_last_increase_at
        return entry.started_at

    def _async_maybe_raise_stuck_issue(self, entity_id: str, since: datetime) -> None:
        """Raises a fixable Repair issue the first time entity_id crosses
        whichever threshold applies to it (a no-op on every later recheck
        while it's still raised -- checked directly against the issue
        registry itself rather than a second, hand-kept "did I already
        raise this" set that could drift from what's actually registered)
        -- proactively surfacing a stuck install is the whole point of an
        integration whose job is helping with updates in the first place.
        Text differs for a genuine
        Zigbee end-device (the battery-powered-devices-often-need-waking-up
        tip actually applies there) versus everything else (host firmware,
        Supervisor, an ordinary WiFi device...), where that same tip would
        just be a wrong guess -- see repairs.py's own ConfirmRepairFlow for
        what "Fix" actually does (async_stop_waiting_for, never touches the
        install itself). `since` may now be well under an hour (a real
        percentage stall, see _STALL_WINDOW), so the shown duration is
        always in minutes, not the old, coarser "hours" -- direct user
        feedback, 2026-08-09: keep the notification copy honest for both
        the fast, evidence-based path and the slow, duration-only one."""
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
        """Neither "the front entry is still genuinely mid-install" nor
        "it already finished" can be assumed after a restart, no task or
        callback survives one, and the install-listener event that would
        normally tell us either already fired while nothing was listening,
        or never got the chance to. Check the entity's real, current state
        against what it was queued for instead of guessing. More than one
        front in a row can have actually finished during the same downtime
        (several Zigbee devices completing while HA was down, or a restart
        that itself took a while) -- see _async_pop_finished_fronts's own
        docstring for why a single check here isn't enough to catch that."""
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
                    # The front entry's own target version -- entries no
                    # longer share one (see _group_key_for's own comment,
                    # 2026-08-09: paced by network alone now, not also by
                    # model/version), so this is informational about
                    # what's currently installing, not the whole group's.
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
        """True for an entity this module itself is currently the one
        dispatching (or waiting out a grace period/recheck for) -- the
        front of a Zigbee rollout queue, or a standalone immediate dispatch
        that hasn't resolved yet either way. self._in_flight is populated
        the same way regardless of entry.is_auto (see
        _async_request_past_tier_gate's and _async_dispatch's own
        front_since assignment), unlike install_manager.py's own
        self._recently_executed, which only ever covers an auto-install
        dispatch -- see this method's own call site in install_manager.py's
        _async_evaluate_one for why a manually-dispatched (Update All)
        queue entry needs this broader check too, not just that
        narrower one. Direct user feedback, 2026-11-08: a manually-
        dispatched Zigbee queue's own next entry, promoted to front the
        moment its predecessor finished, had nothing at all protecting it
        once is_queued() above stopped counting it as queued -- is_auto was
        False, so install_manager.py's own _recently_executed guard never
        applied either, and it got a fresh, spurious auto-install announce
        cycle layered on top of the manual install already running for
        it."""
        return entity_id in self._in_flight

    def tier_blocked_entity_ids(self) -> dict[str, str | None]:
        """Read by websocket_api.py's own _handle_updates, alongside
        rollout_groups_snapshot above -- entity_id -> the specific other
        entity_id currently blocking it (_tier_blocking_entity's own
        single, first-found answer), so the panel's own "Installing"
        section can name it the same "Waiting for X to finish" way the
        Zigbee rollout queue's own badge already does, direct user
        feedback, 2026-11-13, overriding this method's own earlier
        "always generic" choice. _tier_blocking_entity can only ever
        return one entity_id even when more than one genuinely blocks at
        once (e.g. every "safe" update in the same batch) -- naming that
        one is still more useful than a wholly generic message, same "one
        name, not an exhaustive list" spirit the Zigbee queue's own badge
        already settles for. None (rather than the key being absent) for
        the rare case nothing currently blocks it anymore by the exact
        instant this snapshot is taken -- the panel falls back to the old
        generic text only for that case. Joined with self._late_backup_wait
        (async_wait_for_backup_clear's own, later check) the same way
        tier_blocked_due_to_backup_entity_ids below is: the panel shows
        the exact same wording for either, it has no reason to tell them
        apart."""
        backup_in_progress_entity = self._backup_in_progress_entity()
        result = {
            entity_id: self._tier_blocking_entity_given_backup(entity_id, backup_in_progress_entity)
            for entity_id in self._tier_blocked
        }
        for entity_id in self._late_backup_wait:
            result.setdefault(entity_id, backup_in_progress_entity)
        return result

    def tier_blocked_due_to_backup_entity_ids(self) -> set[str]:
        """Subset of tier_blocked_entity_ids' own keys whose blocking
        reason is specifically Home Assistant's own backup lock
        (_backup_in_progress_entity returning non-None for it), not just
        "some other entity happens to still be mid-install" -- read by
        websocket_api.py's own _handle_updates so the panel can say
        "waiting for X to finish backing up" specifically, direct user
        feedback, 2026-11-24 ("alleen de backup hoeft klaar te zijn, niet
        de update"), rather than its more general "waiting for X to
        finish" (which reads as X's whole install, not just its own
        backup step). A plain re-check, not a second source of truth: the
        same call tier_blocked_entity_ids' own per-entity
        _tier_blocking_entity already makes internally, just inspected
        here to tell the two reasons apart after the fact, since that
        method's own return value alone can't.

        self._late_backup_wait's own entries are always backup-caused by
        construction (async_wait_for_backup_clear never adds one for any
        other reason), included here too so the panel's "waiting for
        backup" wording covers that later check the same way it already
        covers the earlier one."""
        # _backup_in_progress_entity's own answer doesn't depend on which
        # entity_id is asking (found by /simplify, 2026-12-01), so it's
        # either the reason for every self._tier_blocked entry or for none
        # of them, never a genuine per-entity subset.
        backup_in_progress = self._backup_in_progress_entity() is not None
        return self._late_backup_wait | (set(self._tier_blocked) if backup_in_progress else set())

    def stuck_since_snapshot(self) -> dict[str, dict[str, Any]]:
        """Read by websocket_api.py's own _handle_updates -- entity_id ->
        {"since": ISO 8601, "is_zigbee": bool}, for every entity with an
        active Repair issue right now (see _async_maybe_raise_stuck_issue).
        "since" is the exact same _stuck_since_for reference the Repair
        issue's own duration was computed from (a real, live-updating
        duration instead of a vague "a while") -- for an entity whose
        percentage is genuinely still climbing after the issue was raised
        on an earlier stall, this naturally keeps moving forward with each
        new increase, same live picture the Repair issue's own re-check
        (_async_clear_stuck_issue, via the in_progress-false branch above)
        would eventually reflect too. The panel's own dialog needs
        "is_zigbee" itself to choose between the battery-wake-up tip and
        the neutral "kan nog gewoon goedkomen" text (see
        _async_maybe_raise_stuck_issue's own translation_key choice) --
        deliberately resolved here, not duplicated as a second, independent
        Zigbee-detection implementation in JS, which could silently drift
        from zigbee.py's own real rules over time. "Active Repair issue" is
        read straight from the issue registry itself (same source
        _async_maybe_raise_stuck_issue/_async_clear_stuck_issue write to),
        not a second, hand-kept set that could drift from it."""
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
