"""Owns the one shared computation of how each pending update should be
staged right now, read by the summary sensor (a debug view) and the panel's
websocket API, so neither duplicates the refresh logic or its recorder
lookups.

Also the one place that notices when an update completes (installed_version
changed), whoever triggered it, and tells the registered install listeners
(see install_log.py)."""
from __future__ import annotations

import asyncio
import logging
from collections.abc import Awaitable, Callable
from datetime import datetime, timedelta
from typing import Any, NamedTuple, cast

from homeassistant.components.update import UpdateEntityFeature
from homeassistant.core import CoreState, Event, HomeAssistant, State, callback
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.event import EventStateChangedData, async_track_point_in_time, async_track_time_interval
from homeassistant.helpers.storage import Store
from homeassistant.util import dt as dt_util

from .announcer import community_blocks_auto_install
from .community_verdict import CommunityVerdictManager
from .const import (
    CONF_EXCLUDED_ENTITIES,
    CONF_LARGE_WAIT_DAYS,
    CONF_MEDIUM_WAIT_DAYS,
    CONF_SMALL_WAIT_DAYS,
    CONF_TRUSTED_VOTERS,
    CONF_WHITELISTED_ENTITIES,
    DEFAULT_WAIT_DAYS,
    DOMAIN,
    WEEKDAY_READY_OPTION_KEYS,
)
from .community_votes_api import async_fetch_authoritative_json
from .device_identity import resolve_zigbee_manufacturer_model_for_entity
from .entity_rename import relabel_key
from .addon_upstream_repos import addon_upstream_repo, normalize_addon_version
from .firmware_version_discovery import real_versions_for_entity, same_value_for_different_raw
from .firmware_version_registry import FirmwareVersionManager
from .firmware_version_submit import async_has_pending_submission, async_submit_firmware_version
from .github_auth import GitHubAuthManager
from .github_release_notes import parse_release_url
from .postponement_schedule import DayRule, EMPTY_SCHEDULE, PostponementSchedule, next_allowed_ready
from .zigbee import slugify_zigbee_model
from .zigbee_ota_release_notes import parse_zigbee_ota_version
from .semver import Size, classify_version_size, is_new_pending_episode, size_rank, strip_version_prefix
from .staging import StagingRules, StagingResult, evaluate_staging, wait_deadline_for_size
from .vendor_fallback_urls import release_url_for_entity

_LOGGER = logging.getLogger(__name__)

_AVAILABLE_SINCE_STORAGE_VERSION = 1
_AVAILABLE_SINCE_STORAGE_KEY = f"{DOMAIN}_available_since"

_LAST_INSTALLED_STORAGE_VERSION = 1
_LAST_INSTALLED_STORAGE_KEY = f"{DOMAIN}_last_installed_version"

_FORCE_READY_STORAGE_VERSION = 1
_FORCE_READY_STORAGE_KEY = f"{DOMAIN}_force_ready"

_VERSION_FIRST_SEEN_STORAGE_VERSION = 1
_VERSION_FIRST_SEEN_STORAGE_KEY = f"{DOMAIN}_version_first_seen"

# One-shot wait after an install before checking whether the device's
# sw_version caught up, because Zigbee2MQTT only reports the new firmware's
# version after re-interviewing the device. Not a retry loop: missing the
# window just means this one goes unlearned.
_FIRMWARE_SUBMISSION_INTERVIEW_GRACE = timedelta(seconds=30)

# How far back "recently installed" reaches for the firmware-version submission
# retry, used by the manual refresh (websocket_api.py imports it) and
# _async_periodic_recheck. Matches History's "This week" section, so a refresh
# doesn't submit devices installed weeks ago.
FIRMWARE_SUBMISSION_RECENT_INSTALL_WINDOW = timedelta(days=7)

# Some Zigbee2MQTT update entities briefly report this literal string as
# installed_version after a restart, before the real version syncs over MQTT.
# Excluded on both the write and the comparison side of the restart-recovery
# baseline.
_PLACEHOLDER_INSTALLED_VERSION = "-1"

# Same lookback window previous-state-tracker's config_flow.py already uses
# for its own best-effort recorder history lookup.
_HISTORY_LOOKBACK = timedelta(days=30)

# How long a pending entity can be unavailable before _async_refresh_one evicts
# it from self.cache, the same 2 minutes as rollout_manager.py's
# _UNAVAILABLE_GRACE. A brief blip mid-install otherwise dropped it from the
# panel's Installing section, and the panel can't rediscover an entity it
# already knew.
_CACHE_UNAVAILABLE_GRACE = timedelta(minutes=2)

# How long after this coordinator's own async_start a contradiction against
# self._last_installed_version's own persisted, pre-restart baseline is
# trusted less than that baseline itself. See _within_startup_grace's own
# docstring for the full reasoning and its two call sites.
_RESTART_LAG_GRACE = timedelta(minutes=10)

# Home Assistant Core/Supervisor/OS's own update entities, identified by
# their unique_id (verified against homeassistant/components/hassio/
# entity.py's HassioCoreEntity/HassioSupervisorEntity/HassioOSEntity --
# f"home_assistant_{core,supervisor,os}_{ATTR_VERSION_LATEST}", and
# ATTR_VERSION_LATEST = "version_latest" per hassio/const.py). Matched by
# unique_id rather than by platform == "hassio": that platform also
# provides regular add-ons' update entities, which are a different,
# per-entity configurable category, not this one. Also which
# specific one (core/supervisor/os), for callers that need to tell them
# apart, not just identify all three (see home_assistant_component_for_entity
# below, shared with install_tiers.py's own tier_for_entity).
_HOME_ASSISTANT_COMPONENT_BY_UNIQUE_ID = {
    "home_assistant_core_version_latest": "core",
    "home_assistant_supervisor_version_latest": "supervisor",
    "home_assistant_os_version_latest": "os",
}

# A registry entry's unique_id stays whatever it was when created, even after
# hassio's code changed, so some instances don't match
# _HOME_ASSISTANT_COMPONENT_BY_UNIQUE_ID. These conventional entity_ids are the
# fallback; nobody renames these three in practice.
_HOME_ASSISTANT_COMPONENT_BY_ENTITY_ID = {
    "update.home_assistant_core_update": "core",
    "update.home_assistant_supervisor_update": "supervisor",
    "update.home_assistant_operating_system_update": "os",
}


def home_assistant_component_for_entity(
    hass: HomeAssistant, entity_id: str, *, entry: er.RegistryEntry | None = None
) -> str | None:
    """"core", "supervisor" or "os" if entity_id is one of HA's three own
    update entities (unique_id first, entity_id as fallback, see
    _HOME_ASSISTANT_COMPONENT_BY_ENTITY_ID), else None. Shared with
    install_tiers.py's tier_for_entity.

    entry: pass an already fetched registry entry to avoid a second lookup;
    fetched here when omitted."""
    if entry is None:
        entry = er.async_get(hass).async_get(entity_id)
    if entry is not None and entry.unique_id in _HOME_ASSISTANT_COMPONENT_BY_UNIQUE_ID:
        return _HOME_ASSISTANT_COMPONENT_BY_UNIQUE_ID[entry.unique_id]
    return _HOME_ASSISTANT_COMPONENT_BY_ENTITY_ID.get(entity_id)


def _is_excluded_from_auto_install(entity_id: str, excluded_entities: frozenset[str]) -> bool:
    """What the user picked in settings; Core, Supervisor and OS are default
    members (see __init__.py's _migrate_default_excluded_entities). Still
    shown normally; install_manager.py just never auto-installs them."""
    return entity_id in excluded_entities


# The only attributes whose change doesn't justify a recompute, because both
# flicker during an install. See _meaningful_state_attributes for why this is
# an exclusion list.
_STATE_CHANGE_NOISE_ATTRIBUTES = frozenset({"in_progress", "update_percentage"})


def _meaningful_state_attributes(state: State) -> dict:
    """state.attributes without _STATE_CHANGE_NOISE_ATTRIBUTES, used by
    _handle_state_changed to decide whether an event is worth a recompute.
    An exclusion list, because an inclusion list silently misses every
    attribute nobody added (as happened with "installable" and
    "native_auto_update"), while new cached fields are covered automatically
    this way."""
    return {k: v for k, v in state.attributes.items() if k not in _STATE_CHANGE_NOISE_ATTRIBUTES}


def has_native_auto_update(state: State) -> bool:
    """True when Home Assistant's own per-entity "Auto update" toggle is on
    for this entity (state.attributes["auto_update"]), not anything Update
    Manager itself set. Home Assistant then installs this update on its own
    schedule regardless of staging/community/auto-install rules here, and
    its own update.skip service refuses to run on it (see staging_skip.py's
    own auto_update check). install_manager.py treats this the same as
    auto_install_excluded, and the panel badges it, for that same reason."""
    return bool(state.attributes.get("auto_update"))


def _is_whitelisted_for_auto_install(entity_id: str, whitelisted_entities: frozenset[str]) -> bool:
    """The opposite standing override (see CONF_WHITELISTED_ENTITIES). An
    entity can't be in both lists (async_apply_options rejects that), so
    there's no precedence to resolve."""
    return entity_id in whitelisted_entities


# The shape for any status without a countdown, staging.py's "ready" or our own
# "skipped" (see status_now), as one shared literal.
_NO_TIMING_FIELDS = {"remaining_seconds": None, "ready_at": None}


def _cache_timing_fields(result: StagingResult, now: datetime) -> dict:
    """remaining_seconds and ready_at from the same StagingResult and `now`,
    shared by _derive_status_fields and _cache_skipped so the two can't
    drift apart. ready_at is an absolute instant; remaining_seconds is kept
    for the panel's sort order.

    Storing these and trusting them later is the mistake to avoid (see
    _derive_status_fields); status_now calls this fresh when needed."""
    if result.remaining is None:
        return dict(_NO_TIMING_FIELDS)
    return {
        "remaining_seconds": round(result.remaining.total_seconds()),
        "ready_at": (now + result.remaining).isoformat(),
    }


def _min_ready_at(version_since: datetime, rules: StagingRules) -> datetime:
    """The earliest instant a never-seen pending version may count as ready,
    however long its episode's frozen anchor has been waiting, so a patch
    arriving after the anchor's wait has passed doesn't become ready
    instantly (#17)."""
    return version_since + rules.small_wait


def _version_size_real(installed_version_real: str | None, latest_version_real: str | None) -> Size | None:
    """classify_version_size on the real firmware strings instead of raw OTA
    integers when both are known; shared by _async_cache_active and
    _async_refresh_firmware_version_display."""
    if installed_version_real and latest_version_real:
        return classify_version_size(installed_version_real, latest_version_real)
    return None


def excluded_entities_from_options(options: dict) -> frozenset[str]:
    return frozenset(options.get(CONF_EXCLUDED_ENTITIES, []))


def whitelisted_entities_from_options(options: dict) -> frozenset[str]:
    return frozenset(options.get(CONF_WHITELISTED_ENTITIES, []))


def trusted_voters_from_options(options: dict) -> list[str]:
    return list(options.get(CONF_TRUSTED_VOTERS, []))


def _migrate_entity_id_keys_to_unique_id(hass: HomeAssistant, data: dict[str, Any]) -> dict[str, Any]:
    """One-time upgrade for data persisted with entity_id keys instead of
    unique_id keys (see UpdateManagerCoordinator._stable_key). Only re-keys
    entries whose key still starts with "update.", so it is safe on every
    load. Records for entities that no longer exist are dropped."""
    registry = er.async_get(hass)
    migrated: dict[str, Any] = {}
    for key, value in data.items():
        if key.startswith("update."):
            entry = registry.async_get(key)
            if entry is None or not entry.unique_id:
                continue
            migrated[entry.unique_id] = value
        else:
            migrated[key] = value
    return migrated

# Brief pause between recorder lookups during the startup scan, because a large
# instance can have 100+ update entities and startup is busy already.
_STARTUP_QUERY_STAGGER = 0.05

# state_changed only fires when an entity's state or versions change, so a wait
# period can end without any event, and an update would stay "waiting" forever.
# This timer recomputes from cached facts only (no recorder), and 15 minutes is
# far below the coarsest wait (whole days).
_RECHECK_INTERVAL = timedelta(minutes=15)

# The same two force-refreshes as the panel's manual refresh button (community
# votes, firmware-version tables), on their own slower cadence (see
# _async_hourly_refresh).
_HOURLY_REFRESH_INTERVAL = timedelta(hours=1)

InstallListener = Callable[[str, str, str, State, bool], None]


def rules_from_options(options: dict) -> StagingRules:
    """Builds StagingRules from the stored settings, falling back to
    const.py's DEFAULT_WAIT_DAYS (1/3/7 days), not staging.py's
    DEFAULT_RULES (0/7/14), which is only the standalone fallback for
    evaluate_staging."""

    def _wait(days_key: str) -> timedelta:
        return timedelta(days=options.get(days_key, DEFAULT_WAIT_DAYS[days_key]))

    return StagingRules(
        small_wait=_wait(CONF_SMALL_WAIT_DAYS),
        medium_wait=_wait(CONF_MEDIUM_WAIT_DAYS),
        large_wait=_wait(CONF_LARGE_WAIT_DAYS),
    )


def schedule_from_options(options: dict) -> PostponementSchedule:
    """Builds a PostponementSchedule from the stored settings.
    WEEKDAY_READY_OPTION_KEYS is already in Monday to Sunday order, so this
    is a straight zip. Missing keys mean disabled, so no migration is needed
    (see const.py)."""

    def _day(enabled_key: str, time_key: str) -> DayRule:
        raw_time = options.get(time_key) or None
        return DayRule(
            enabled=bool(options.get(enabled_key, False)),
            time=dt_util.parse_time(raw_time) if raw_time else None,
        )

    # WEEKDAY_READY_OPTION_KEYS is a real, fixed 7-entry constant
    # (Monday..Sunday, see its own comment in const.py), just not declared
    # as a fixed-length tuple type there. The cast preserves
    # PostponementSchedule.days' own stronger, self-documenting length-7
    # type instead of weakening it to match.
    days = tuple(_day(enabled_key, time_key) for enabled_key, time_key in WEEKDAY_READY_OPTION_KEYS)
    return PostponementSchedule(days=cast("tuple[DayRule, DayRule, DayRule, DayRule, DayRule, DayRule, DayRule]", days))


async def _async_available_since(hass: HomeAssistant, entity_id: str, current_latest_version: str) -> datetime:
    """Best effort: when did `latest_version` first take its current value?
    Falls back to "now" (the wait starts from scratch) when the recorder
    can't answer, for example when it isn't loaded, the entity isn't
    recorded, or there's no history yet."""
    now = dt_util.utcnow()
    try:
        from homeassistant.components.recorder import get_instance, history, is_entity_recorded

        if not is_entity_recorded(hass, entity_id):
            return now

        start = now - _HISTORY_LOOKBACK
        result = await get_instance(hass).async_add_executor_job(
            history.get_significant_states,
            hass,
            start,
            now,
            [entity_id],
            None,  # filters
            # True (include_start_time_state) adds the last real state before
            # `start`, if one exists, so a value already true before the window
            # gets its real timestamp. Without it, "the transition predates the
            # window" and "this is all the history there is" looked the same,
            # and the result was `start` itself (now - 30 days) even for an
            # add-on released 13 days ago (#25). Without an earlier row, the
            # earliest real state seen is the honest answer.
            True,  # include_start_time_state
            False,  # significant_changes_only: every value seen, not just significant ones
            False,  # minimal_response
            False,  # no_attributes: latest_version is needed
        )
        states = result.get(entity_id, [])

        available_since = now
        for state in reversed(states):
            if state.attributes.get("latest_version") == current_latest_version:
                # last_updated, not last_changed: we want when the
                # latest_version attribute took its value, and last_changed
                # only moves when the state string changes.
                available_since = state.last_updated
            else:
                break
        return available_since
    except Exception:
        _LOGGER.debug("Couldn't look up update history for %s", entity_id, exc_info=True)
        return now


def _addon_display_versions(hass: HomeAssistant, entity_id: str, current: str, latest: str) -> tuple[str, str]:
    """(installed_version_display, latest_version_display): for a known
    add-on (addon_upstream_repos.py) the Docker tag versions without their
    base-image suffix, otherwise current and latest unchanged. Always a real
    pair, never None.

    A replacement for display, not an extra string next to the raw one like
    installed_version_real for firmware, because the add-on suffix is noise.
    The raw strings are never changed, so staging, size classification and
    sorting keep using them."""
    known_repo = addon_upstream_repo(hass, entity_id)
    if known_repo is None:
        return current, latest
    return normalize_addon_version(current) or current, normalize_addon_version(latest) or latest


class AvailableSince(NamedTuple):
    """_async_get_available_since's result: `anchor` is the wait-period
    start used for staging (it can predate the current pending version when
    a patch kept the original anchor, #17); `version_since` is when this
    exact version was first seen, for display. They are equal when only one
    version has been pending since the last install."""

    anchor: datetime
    version_since: datetime


class UpdateManagerCoordinator:
    def __init__(
        self,
        hass: HomeAssistant,
        rules: StagingRules,
        excluded_entities: frozenset[str] = frozenset(),
        community_verdict_manager: CommunityVerdictManager | None = None,
        schedule: PostponementSchedule = EMPTY_SCHEDULE,
        whitelisted_entities: frozenset[str] = frozenset(),
        firmware_version_manager: FirmwareVersionManager | None = None,
        github_auth_manager: GitHubAuthManager | None = None,
        recent_install_entity_ids_provider: Callable[[], set[str]] | None = None,
    ) -> None:
        self.hass = hass
        self.rules = rules
        self.excluded_entities = excluded_entities
        self.whitelisted_entities = whitelisted_entities
        self.schedule = schedule
        # Cached alongside self.schedule (see async_update_rules), so
        # _apply_schedule_gate doesn't scan 7 days and convert time zones for
        # every entity when the schedule is unused, which is the default.
        self._schedule_active = any(day.enabled for day in schedule.days)
        # None-able (unlike every other manager reference this coordinator
        # holds) so this class still works standalone without it, e.g. in a
        # future test, see community_verdict.py's own docstring for what
        # this is for, purely read-only, no effect on staging status itself.
        self._community_verdict_manager = community_verdict_manager
        # None-able like _community_verdict_manager. github_auth_manager is
        # only read here, for a token for firmware-version submissions;
        # __init__.py owns it.
        self._firmware_version_manager = firmware_version_manager
        self._github_auth_manager = github_auth_manager
        # __init__.py's own closure over install_log.py's own
        # entity_ids_installed_since, a plain callable, not a direct
        # InstallLog reference, so this module never needs to know that
        # type exists at all. Read by _async_periodic_recheck's own
        # firmware-submission retry below; None-able the same way every
        # other optional manager reference here is, for a future test.
        self._recent_install_entity_ids_provider = recent_install_entity_ids_provider
        # Only wireable once install_manager exists, same reverse-direction
        # reasoning as rollout_manager.py's own set_recently_executed_setter
        # (avoids an import cycle): set via set_retry_failed_ai_checks below,
        # from __init__.py, right after InstallManager is constructed.
        self._retry_failed_ai_checks: Callable[[], None] | None = None
        # install_log.py's async_backfill_real_versions, wired in from
        # __init__.py through set_backfill_real_versions and run by
        # _async_periodic_recheck, so this cheap in-memory sweep doesn't only
        # happen on a manual refresh.
        self._backfill_real_versions: Callable[[FirmwareVersionManager], Awaitable[None]] | None = None
        # The same for install_log.py's async_backfill_addon_display, so an
        # older History entry doesn't keep showing a raw Docker tag version
        # ("v0.150.0-noble-full") until a manual refresh. Registry-only, so it
        # always runs.
        self._backfill_addon_display: Callable[[], Awaitable[None]] | None = None
        # Serializes every firmware-version submission this instance ever
        # attempts (see async_check_firmware_version_submission's own
        # comment for the cross-key, same-remote-file race this closes) --
        # submissions are rare, so full serialization costs nothing.
        self._firmware_submission_lock = asyncio.Lock()
        # Set through set_integration_version once __init__.py has read
        # manifest.json, because it isn't known at construction time.
        self._integration_version: str | None = None
        # entity_id -> {"entity_id", "version_size", "status", "remaining_seconds", "ready_at", "ready_since", "installable"}
        self.cache: dict[str, dict] = {}
        # entity_id -> {"version", "since", "max_size"}: the record of when an
        # update of this size or smaller first became available since the last
        # real install (see _async_get_available_since). Persisted, unlike
        # self.cache, so a restart, a brief unavailability or a reload doesn't
        # reset the wait.
        #
        # max_size is the anchor's limit (#17): as long as a new version's size
        # doesn't exceed it, the same "since" applies, however often the target
        # changes. Only a bigger jump resets "since" and max_size. A missing
        # max_size (an older record, or async_reset_available_since's
        # re-anchor) means trust the anchor and start tracking from the next
        # size checked.
        self._available_since: dict[str, dict[str, str]] = {}
        self._available_since_store: Store[dict[str, dict[str, str]]] = Store(
            hass, _AVAILABLE_SINCE_STORAGE_VERSION, _AVAILABLE_SINCE_STORAGE_KEY
        )
        # One lock per stable key, created on first use and kept, because two
        # close state_changed events for the same entity each start a task and
        # _async_get_available_since's read-await-write could let the slower
        # one overwrite the newer value. Per key, so different entities don't
        # wait for each other.
        self._available_since_locks: dict[str, asyncio.Lock] = {}
        # entity_id -> its installed_version as last seen, persisted so a
        # restart can compare the live value against it (see
        # _check_and_advance_installed_baseline). Installing Core requires a
        # restart, so that transition happens across it, and
        # _handle_state_changed never sees an old_state for a process's first
        # state report.
        self._last_installed_version: dict[str, str] = {}
        self._last_installed_store: Store[dict[str, str]] = Store(
            hass, _LAST_INSTALLED_STORAGE_VERSION, _LAST_INSTALLED_STORAGE_KEY
        )
        # entity_id -> {version_string: iso_timestamp}: the permanent moment
        # each version was first seen as this entity's latest_version. Only
        # _version_first_seen_at reads and writes it, never the
        # installed_version baseline, which would lock in a guess instead of a
        # recorder lookup. Unlike self._available_since and
        # self._last_installed_version, a recorded version never changes, so
        # "since when is version X available" is a plain lookup that no
        # out-of-order report after a restart can corrupt. It exists because a
        # false "an install just happened" belief during the startup grace
        # window could wipe self._available_since (#27); since-when-available
        # should never depend on install detection.
        self._version_first_seen: dict[str, dict[str, str]] = {}
        self._version_first_seen_store: Store[dict[str, dict[str, str]]] = Store(
            hass, _VERSION_FIRST_SEEN_STORAGE_VERSION, _VERSION_FIRST_SEEN_STORAGE_KEY
        )
        # Set once, at the top of async_start; see _within_startup_grace's
        # own docstring for what this gates. In-memory only, deliberately
        # never persisted: it means "since this specific process started",
        # which is by definition a fresh fact every time this coordinator is
        # constructed, nothing a restart could ever need to remember.
        self._started_at: datetime | None = None
        # entity_id -> {"version", "at"}: the latest_version the panel's "Ready
        # now" button forced ready, overriding the wait for that jump. "at" is
        # the click time, the only source for that jump's "ready since" (see
        # _resolve_ready_since); records from before it existed have none (see
        # async_start's migration), which _resolve_ready_since treats as
        # unknown. It stops applying once latest_version moves on, because it
        # is only consulted while it still matches.
        self._force_ready: dict[str, dict[str, str]] = {}
        self._force_ready_store: Store[dict[str, Any]] = Store(
            hass, _FORCE_READY_STORAGE_VERSION, _FORCE_READY_STORAGE_KEY
        )
        # (owner, repo, tag) -> GitHub's own real "prerelease" flag, gained
        # for free whenever websocket_api.py's own
        # async_fetch_github_release_notes already fetches a repo's full
        # releases list for an unrelated reason (release notes), never a
        # fetch of its own; see remember_release_prerelease. Session-lived
        # only, no Store: losing this on restart costs nothing, it only
        # ever sharpens classify_version_size's own otherwise-numeric-only
        # size classification (semver.py's own known_prerelease parameter)
        # whenever this happens to already be in hand.
        self._known_prereleases: dict[tuple[str, str, str], bool] = {}
        self._listeners: list[Callable[[], None]] = []
        self._install_listeners: list[InstallListener] = []
        self._unsub_state_changed: Callable[[], None] | None = None
        self._unsub_recheck: Callable[[], None] | None = None
        # _HOURLY_REFRESH_INTERVAL's own timer handle, see
        # _async_hourly_refresh's own docstring.
        self._unsub_hourly_refresh: Callable[[], None] | None = None
        # A one-off wake-up on top of the _RECHECK_INTERVAL safety net (see
        # _schedule_next_wakeup).
        self._unsub_next_wakeup: Callable[[], None] | None = None
        # The master pause switch (CONF_ENABLED), the one shared flag
        # install_manager.py and staging_skip.py read
        # (self._coordinator.master_enabled), so two hand-synced copies can't
        # disagree.
        self.master_enabled: bool = True
        # Wired up by __init__.py once StagingSkipManager exists (it depends on
        # this coordinator), so _async_refresh_one can tell our own
        # hide-postponed skip from a user skip without importing that module.
        # Defaults to "never ours" so the coordinator works standalone.
        self._is_own_skip: Callable[[str, str], bool] = lambda entity_id, version: False
        # The same wiring for install_manager.py's self._postponed, so
        # _derive_status_fields reports "waiting" for a postponed entity and
        # every consumer of cached["status"] (sensor counts, hide_postponed,
        # the panel) agrees. Defaults to "never postponed".
        self._is_postponed: Callable[[str], bool] = lambda entity_id: False

    def set_master_enabled(self, enabled: bool) -> None:
        self.master_enabled = enabled

    def set_integration_version(self, version: str) -> None:
        """Read by the firmware-version submission body ("Reported by Update
        Manager version"); a setter because the version isn't known at
        construction (see __init__.py)."""
        self._integration_version = version

    def async_add_listener(self, listener: Callable[[], None]) -> Callable[[], None]:
        """Registers a callback fired after any recompute. Returns an unsub."""
        self._listeners.append(listener)

        def _remove() -> None:
            self._listeners.remove(listener)

        return _remove

    def async_add_install_listener(self, listener: InstallListener) -> Callable[[], None]:
        """Registers a callback fired whenever an update entity's
        installed_version actually changes (an install completed, by
        whatever means)."""
        self._install_listeners.append(listener)

        def _remove() -> None:
            self._install_listeners.remove(listener)

        return _remove

    def set_own_skip_checker(self, checker: Callable[[str, str], bool]) -> None:
        self._is_own_skip = checker

    def set_postponed_checker(self, checker: Callable[[str], bool]) -> None:
        self._is_postponed = checker

    async def async_start(self) -> None:
        # Gathered, because these Store reads are independent.
        available_since, last_installed_version, force_ready, version_first_seen = await asyncio.gather(
            self._available_since_store.async_load(),
            self._last_installed_store.async_load(),
            self._force_ready_store.async_load(),
            self._version_first_seen_store.async_load(),
        )
        self._available_since = _migrate_entity_id_keys_to_unique_id(self.hass, available_since or {})
        self._last_installed_version = _migrate_entity_id_keys_to_unique_id(self.hass, last_installed_version or {})
        self._version_first_seen = _migrate_entity_id_keys_to_unique_id(self.hass, version_first_seen or {})
        # Only armed for a real HA restart, not an integration reload on a
        # running instance (hass.state is already CoreState.running then), so a
        # reload doesn't reopen the window and swallow an install that
        # completes during it (see _check_and_advance_installed_baseline).
        self._started_at = dt_util.utcnow() if self.hass.state != CoreState.running else None
        # Older records on disk are a bare version string; migrated in place,
        # with "at" left absent rather than guessed.
        self._force_ready = _migrate_entity_id_keys_to_unique_id(
            self.hass,
            {
                entity_id: ({"version": record} if isinstance(record, str) else record)
                for entity_id, record in (force_ready or {}).items()
            },
        )

        # Subscribe before the initial scan: it can take seconds on a large
        # instance, and an entity whose first state appears during the scan
        # would otherwise be missed for good. At worst it is refreshed twice.
        self._unsub_state_changed = self.hass.bus.async_listen("state_changed", self._handle_state_changed)
        self._unsub_recheck = async_track_time_interval(self.hass, self._async_periodic_recheck, _RECHECK_INTERVAL)
        self._unsub_hourly_refresh = async_track_time_interval(
            self.hass, self._async_hourly_refresh, _HOURLY_REFRESH_INTERVAL
        )

        for entity_id in self.hass.states.async_entity_ids("update"):
            state = self.hass.states.get(entity_id)
            baseline_already_checked = False
            if state is not None:
                baseline_already_checked = self._check_and_advance_installed_baseline(
                    entity_id, state, retroactive=True
                )
            await self._async_refresh_one(
                entity_id, baseline_already_checked=baseline_already_checked, retroactive=True
            )
            await asyncio.sleep(_STARTUP_QUERY_STAGGER)

        # _async_refresh_one doesn't call _fire_listeners itself, so this
        # starts _schedule_next_wakeup's wake-up right after startup instead of
        # at the first recheck or event.
        self._fire_listeners()

    def _stable_key(self, entity_id: str) -> str:
        """The key self._available_since, self._last_installed_version and
        self._force_ready use: the entity's unique_id when the registry has
        one, otherwise entity_id. unique_id survives a rename, so these need
        no relabelling, which could lose a race against the entity's own
        refresh under its new id. self.cache stays keyed by entity_id: it is
        rewritten on every refresh anyway and read by entity_id from many
        files."""
        entry = er.async_get(self.hass).async_get(entity_id)
        return entry.unique_id if entry is not None and entry.unique_id else entity_id

    @callback
    def _check_and_advance_installed_baseline(self, entity_id: str, state: State, *, retroactive: bool) -> bool:
        """Compares `state`'s installed_version with the persisted baseline
        (self._last_installed_version), fires the install listeners if they
        differ, then advances the baseline, in that order. Three callers:
        async_start's startup sweep (installs that finished while HA was
        down), _async_refresh_one (live events and on-demand refreshes) and
        _async_periodic_recheck (a safety net for anything missed).

        Falsy values and _PLACEHOLDER_INSTALLED_VERSION are excluded from
        both sides of the comparison and never written as the baseline, so a
        placeholder (Zigbee2MQTT's "-1", an empty ESPHome value) never looks
        like a real "from" version.

        `retroactive` is required. It is False only for _async_refresh_one,
        which runs right after something happened, so the state's context is
        trustworthy. The startup sweep and periodic recheck read whatever
        the state is now, with no reliable link to when the transition
        happened, so __init__.py's _on_install doesn't trust context.user_id
        then and records "external". After a restart the cache has no entry
        yet, so available_since is None: an honest unknown.

        Returns whether the transition was evaluated rather than suppressed
        by the startup grace window, so async_start knows whether
        _async_refresh_one's follow-up call is still needed; otherwise a
        Core update installed through a restart was never logged.

        Core, Supervisor and OS are exempt from the grace window (see that
        condition)."""
        new_installed = state.attributes.get("installed_version")
        if not new_installed or new_installed == _PLACEHOLDER_INSTALLED_VERSION:
            return True
        key = self._stable_key(entity_id)
        # new_installed is not stamped into self._version_first_seen here: this
        # check can run long after the real install, and stamping "now" would
        # lock in a guess where _version_first_seen_at could do a real recorder
        # lookup. Normally the version was already recorded while it was
        # pending.
        old_installed = self._last_installed_version.get(key)
        if old_installed and old_installed != _PLACEHOLDER_INSTALLED_VERSION and old_installed != new_installed:
            if (
                retroactive
                and self._within_startup_grace()
                and home_assistant_component_for_entity(self.hass, entity_id) is None
            ):
                # Contradicts a baseline persisted before this run: so soon
                # after starting, trust the persisted baseline (see
                # _within_startup_grace and _RESTART_LAG_GRACE); log nothing
                # and keep the baseline. After the window, contradictions are
                # trusted again.
                #
                # Only for a retroactive read, never a live state_changed
                # event, which is a real observation.
                #
                # Core, Supervisor and OS are exempt: they read
                # installed_version synchronously at setup, so there is nothing
                # to guard against, and once installed they leave self.cache,
                # so the periodic recheck could never catch a suppressed
                # transition again. _on_install handles them without any
                # misattribution risk.
                return False
            self._fire_install_listeners(entity_id, old_installed, new_installed, state, retroactive)
            # A confirmed install just happened, so the #17 accumulator
            # (self._available_since, see _async_get_available_since) must not
            # survive it; otherwise the next new version inherited the old
            # near-spent anchor and became ready almost immediately.
            #
            # Still gated on `not self._within_startup_grace()` (#27): during
            # the grace window this belief can be wrong, and
            # since-when-available must not be wiped on a possibly wrong
            # belief. The listeners above still fire. self._version_first_seen
            # keeps the per-version record, so a false positive costs nothing.
            if not self._within_startup_grace() and self._available_since.pop(key, None) is not None:
                self._available_since_store.async_delay_save(lambda: self._available_since, 1.0)
        if old_installed != new_installed:
            self._last_installed_version[key] = new_installed
            self._last_installed_store.async_delay_save(lambda: self._last_installed_version, 1.0)
        return True

    def _within_startup_grace(self) -> bool:
        """True for a short window after async_start. Some integrations
        (such as HACS) need a moment after a restart to report their real
        state, briefly contradicting self._last_installed_version, so both
        call sites trust the persisted record a little longer. Tied to
        process start, not the last confirmation, so a second real install
        minutes later isn't suppressed.

        _check_and_advance_installed_baseline only uses this for retroactive
        reads, never live events. _async_refresh_one uses it for both,
        because its condition is narrow (latest_version must match a
        confirmed installed version) and it only delays a display briefly.

        Known limitation: a fixed window, so a very slow restart can still
        end it before the rescan catches up."""
        return self._started_at is not None and dt_util.utcnow() - self._started_at < _RESTART_LAG_GRACE

    def _fire_install_listeners(
        self, entity_id: str, old_installed: str, new_installed: str, state: State, retroactive: bool
    ) -> None:
        """The one place install listeners are called, shared by
        _handle_state_changed and _check_and_advance_installed_baseline."""
        for listener in list(self._install_listeners):
            listener(entity_id, old_installed, new_installed, state, retroactive)

    def _fire_listeners(self) -> None:
        """The one place plain listeners are called, and where
        _schedule_next_wakeup is refreshed, because every caller just
        finished a recompute that may have moved the next deadline."""
        for listener in list(self._listeners):
            listener()
        self._schedule_next_wakeup()

    def _schedule_next_wakeup(self) -> None:
        """A one-off wake-up at the earliest ready_at among "waiting"
        entities, on top of the _RECHECK_INTERVAL safety net.

        Not for display (status_now is always fresh), but so the consumers
        of self.cache's stored status (install_manager.py, staging_skip.py,
        sensor.py, through self._listeners) act right when an update is due
        instead of up to _RECHECK_INTERVAL late.

        Cancelled and recomputed on every call, the simplest way to always
        follow the soonest deadline."""
        if self._unsub_next_wakeup is not None:
            self._unsub_next_wakeup()
            self._unsub_next_wakeup = None

        ready_ats = [
            parsed
            for cached in self.cache.values()
            if cached["status"] == "waiting" and cached.get("ready_at")
            and (parsed := dt_util.parse_datetime(cached["ready_at"])) is not None
        ]
        if not ready_ats:
            return
        self._unsub_next_wakeup = async_track_point_in_time(
            self.hass, self._async_scheduled_recompute, min(ready_ats)
        )

    @callback
    def _async_scheduled_recompute(self, now: datetime) -> None:
        self._unsub_next_wakeup = None
        self._recompute_all(now)
        self._fire_listeners()

    @callback
    def async_stop(self) -> None:
        if self._unsub_state_changed is not None:
            self._unsub_state_changed()
            self._unsub_state_changed = None
        if self._unsub_recheck is not None:
            self._unsub_recheck()
            self._unsub_recheck = None
        if self._unsub_hourly_refresh is not None:
            self._unsub_hourly_refresh()
            self._unsub_hourly_refresh = None
        if self._unsub_next_wakeup is not None:
            self._unsub_next_wakeup()
            self._unsub_next_wakeup = None

    def _recompute_all(self, now: datetime) -> None:
        """Recomputes status, remaining_seconds and auto_install_excluded
        from cached facts; shared by async_update_rules (new rules) and
        _async_periodic_recheck (time passing).

        Entries cached as "skipped" are left alone: that reflects HA's
        skipped_version, not staging, and only a real _async_refresh_one
        should move an entry in or out of it. The exception is when
        is_own_skip now recognises the skip as ours, which heals
        staging_skip.py's narrow race where the state change arrived before
        its record was written."""
        # Catches an entity that _CACHE_UNAVAILABLE_GRACE left alone on its one
        # state_changed event but that never recovered or fired another event;
        # this pass is the safety net. One hass.states.get per entity, because
        # this is a hot path.
        states = {entity_id: self.hass.states.get(entity_id) for entity_id in self.cache}
        stale = [
            entity_id
            for entity_id, state in states.items()
            if state is not None
            and state.state == "unavailable"
            and now - state.last_changed >= _CACHE_UNAVAILABLE_GRACE
        ]
        for entity_id in stale:
            del self.cache[entity_id]

        for entity_id, cached in self.cache.items():
            if cached["status"] == "skipped":
                if not self._is_own_skip(entity_id, cached["latest_version"]):
                    continue
            previous_status = cached.get("status")
            cached.update(self._derive_status_fields(entity_id, cached, now))
            cached["auto_install_excluded"] = _is_excluded_from_auto_install(
                entity_id, self.excluded_entities
            )
            cached["auto_install_whitelisted"] = _is_whitelisted_for_auto_install(
                entity_id, self.whitelisted_entities
            )
            state = states[entity_id]
            if state is not None:
                cached["native_auto_update"] = has_native_auto_update(state)
            if previous_status != "ready" and cached.get("status") == "ready":
                self._refresh_on_newly_ready(entity_id, cached)

    def _refresh_on_newly_ready(self, entity_id: str, cached: dict) -> None:
        """Fires when an entity first becomes "ready" purely through time
        passing (a real state_changed already refreshes it). That is when an
        auto-install decision may follow, so community votes and the
        firmware-version table are refreshed for this one entity, as
        background tasks because _recompute_all is synchronous."""
        if self._community_verdict_manager is not None:
            self.hass.async_create_task(
                self._async_refresh_community_verdict(
                    entity_id,
                    cached.get("release_url"),
                    cached["latest_version"],
                    cached["installed_version"],
                    force=True,
                )
            )
        if self._firmware_version_manager is not None:
            self.hass.async_create_task(
                self._async_refresh_firmware_version_display(
                    entity_id, cached["installed_version"], cached["latest_version"], force=True
                )
            )

    async def async_prune_removed_entities(self) -> None:
        """An entity whose integration or app was removed used to rely on
        one live event to leave self.cache; if that was missed, it stayed
        "Postponed" forever (#20). Shared by _async_periodic_recheck and the
        manual refresh (refresh_community_verdicts), reusing
        _async_refresh_one's None-state cleanup."""
        for entity_id in list(self.cache):
            if self.hass.states.get(entity_id) is None:
                await self._async_refresh_one(entity_id)

    async def _async_periodic_recheck(self, now: datetime) -> None:
        # Safety net: re-derives the restart-recovery baseline from live state
        # for every tracked entity, catching dropped events or new placeholder
        # quirks. Cheap (state read and compare, no recorder) and staggered
        # like the startup sweep.
        await self.async_prune_removed_entities()
        for entity_id in list(self.cache):
            state = self.hass.states.get(entity_id)
            if state is not None:
                self._check_and_advance_installed_baseline(entity_id, state, retroactive=True)
            await asyncio.sleep(_STARTUP_QUERY_STAGGER)
        self._recompute_all(now)
        self._fire_listeners()
        # Retries firmware-version submissions for recent installs (see
        # FIRMWARE_SUBMISSION_RECENT_INSTALL_WINDOW), because the listener's
        # one-shot grace window can miss a device that hasn't re-interviewed
        # yet. Not awaited, so a slow GitHub round trip doesn't hold up this
        # recheck.
        if self._recent_install_entity_ids_provider is not None:
            self.hass.async_create_task(self._async_retry_recent_firmware_submissions())
        # An entity whose AI safety check never ran is retried too (see
        # install_manager.py's async_retry_missing_ai_checks for why only this
        # case runs on a timer). That method schedules its own tasks and
        # returns immediately.
        if self._retry_failed_ai_checks is not None:
            self._retry_failed_ai_checks()
        # Backfills real firmware versions for logged History entries once the
        # shared table knows them; an in-memory peek, cheap enough to always
        # run.
        if self._backfill_real_versions is not None and self._firmware_version_manager is not None:
            await self._backfill_real_versions(self._firmware_version_manager)
        if self._backfill_addon_display is not None:
            await self._backfill_addon_display()

    def set_retry_failed_ai_checks(self, callback: Callable[[], None]) -> None:
        """See self._retry_failed_ai_checks's own comment for why this is a
        post-construction setter rather than a constructor argument."""
        self._retry_failed_ai_checks = callback

    def set_backfill_real_versions(self, callback: Callable[[FirmwareVersionManager], Awaitable[None]]) -> None:
        """See self._backfill_real_versions's own comment for why this is a
        post-construction setter rather than a constructor argument."""
        self._backfill_real_versions = callback

    def set_backfill_addon_display(self, callback: Callable[[], Awaitable[None]]) -> None:
        """See self._backfill_addon_display's own comment for why this is a
        post-construction setter rather than a constructor argument."""
        self._backfill_addon_display = callback

    async def _async_hourly_refresh(self, now: datetime) -> None:
        """The same two force-refreshes as the manual refresh button
        (community votes, firmware-version tables), automatically. On an
        hourly timer rather than the 15-minute one, because both bypass
        their manager's hour-long cache and would otherwise cause
        unnecessary traffic."""
        if self._community_verdict_manager is not None:
            await self.async_force_refresh_community_verdicts()
        if self._firmware_version_manager is not None:
            recent_entity_ids = (
                self._recent_install_entity_ids_provider()
                if self._recent_install_entity_ids_provider is not None
                else set()
            )
            await self.async_force_refresh_firmware_versions(recent_entity_ids)

    async def _async_retry_recent_firmware_submissions(self) -> None:
        """See _async_periodic_recheck's own call site for why this exists.
        A plain per-entity loop, not async_force_refresh_firmware_versions
        (which also force-refreshes display data for literally every
        update entity, the right cost for a single manual click, not for
        something that now also runs every _RECHECK_INTERVAL on its own)."""
        if self._firmware_version_manager is None or self._recent_install_entity_ids_provider is None:
            return
        recent_entity_ids = self._recent_install_entity_ids_provider()
        if not recent_entity_ids:
            return
        await asyncio.gather(
            *(
                self.async_check_firmware_version_submission_for_current_install(entity_id)
                for entity_id in recent_entity_ids
            )
        )

    async def async_update_rules(
        self,
        rules: StagingRules,
        excluded_entities: frozenset[str] | None = None,
        schedule: PostponementSchedule | None = None,
        whitelisted_entities: frozenset[str] | None = None,
    ) -> None:
        """Applies newly saved staging rules, excluded entities and the
        postponement schedule without an entry reload: cached versions and
        available_since don't change, only the derived verdict and
        auto_install_excluded, which are cheap to recompute. A reload
        rebuilt the whole cache and briefly emptied the Updates and History
        tabs."""
        self.rules = rules
        if excluded_entities is not None:
            self.excluded_entities = excluded_entities
        if whitelisted_entities is not None:
            self.whitelisted_entities = whitelisted_entities
        if schedule is not None:
            self.schedule = schedule
            self._schedule_active = any(day.enabled for day in schedule.days)
        self._recompute_all(dt_util.utcnow())
        self._fire_listeners()

    @callback
    def _handle_state_changed(self, event: Event[EventStateChangedData]) -> None:
        entity_id = event.data["entity_id"]
        if not entity_id.startswith("update."):
            return

        old_state = event.data["old_state"]
        new_state = event.data["new_state"]

        # No compare-and-fire here: _check_and_advance_installed_baseline
        # (through _async_refresh_one below) already handles every
        # installed_version change with the same placeholder guard, and doing
        # it here too logged every install twice. This only decides whether
        # anything worth a recompute happened.
        #
        # Every attribute except _STATE_CHANGE_NOISE_ATTRIBUTES is compared,
        # not a hand-picked few, so a late supported_features change (which
        # left cached["installable"] wrong) or the per-entity "Auto update"
        # switch triggers a recompute, and future attributes are covered too.
        old_key = (old_state.state, _meaningful_state_attributes(old_state)) if old_state else None
        new_key = (new_state.state, _meaningful_state_attributes(new_state)) if new_state else None
        if old_state is not None and new_state is not None and old_key == new_key:
            return

        # An entity's first state this session (old_state is None) within the
        # startup grace window is most likely missed by the startup sweep,
        # because the update platform hadn't registered it yet, not a live
        # transition. It is therefore treated as retroactive, like the sweep,
        # instead of as a live change with no context left after the restart.
        # Outside the window, or for a never-tracked entity, it stays False,
        # and a plain reload isn't affected.
        retroactive = old_state is None and self._within_startup_grace()
        self.hass.async_create_task(self._async_handle_changed(entity_id, retroactive=retroactive))

    async def _async_handle_changed(self, entity_id: str, *, retroactive: bool = False) -> None:
        await self._async_refresh_one(entity_id, retroactive=retroactive)
        self._fire_listeners()

    async def async_refresh_one(self, entity_id: str) -> None:
        """Public entry point for a caller that changed something
        is_own_skip depends on (the skip handler): repeating update.skip on
        an already-skipped entity fires no event, so this refreshes the
        cached classification right away."""
        await self._async_handle_changed(entity_id)

    async def async_force_ready(self, entity_id: str, to_version: str) -> None:
        """The panel's "Ready now" button (see self._force_ready): records
        and persists the override, then refreshes this entity right away
        through async_refresh_one, because an override fires no state
        change."""
        self._force_ready[self._stable_key(entity_id)] = {"version": to_version, "at": dt_util.utcnow().isoformat()}
        await self._force_ready_store.async_save(self._force_ready)
        await self.async_refresh_one(entity_id)

    def remember_release_prerelease(self, owner: str, repo: str, tag_name: str, prerelease: bool) -> None:
        """Called by websocket_api.py's own async_fetch_github_release_notes
        as a side effect of a fetch it's already making for an unrelated
        reason (release notes), never triggers one of its own. See
        self._known_prereleases's own comment for why this is worth
        remembering at all."""
        if not tag_name:
            return
        self._known_prereleases[(owner, repo, strip_version_prefix(tag_name))] = prerelease

    def _known_prerelease(self, release_url: str | None, version: str) -> bool:
        """classify_version_size's own known_prerelease argument, from
        whatever remember_release_prerelease has happened to learn so far
        for this exact (repo, version). False (not "unknown", there's no
        third state here) whenever release_url doesn't parse or nothing's
        been learned about this version yet."""
        parsed = parse_release_url(release_url)
        if parsed is None:
            return False
        owner, repo, _ = parsed
        return self._known_prereleases.get((owner, repo, strip_version_prefix(version)), False)

    def async_rename_entity(self, old_entity_id: str, new_entity_id: str) -> None:
        """Moves self.cache's entry after a registry rename.
        self._available_since, self._last_installed_version and
        self._force_ready are keyed by unique_id and need nothing (see
        _stable_key). self.cache is relabelled directly so it is right even
        before the new state arrives.

        Synchronous, called from the listener's callback (#28): as a task,
        async_prune_removed_entities could see the old entity_id's state
        gone first and drop it as removed. The refresh itself is deferred;
        it isn't needed for correctness."""
        cache_entry = relabel_key(self.cache, old_entity_id, new_entity_id)
        if cache_entry is not None:
            cache_entry["entity_id"] = new_entity_id

        # Only refresh once the new entity_id's state exists, because
        # _async_refresh_one's None-state branch would delete everything just
        # relabelled. A later event or the periodic recheck picks it up.
        if self.hass.states.get(new_entity_id) is not None:
            self.hass.async_create_task(self.async_refresh_one(new_entity_id))

    async def _async_refresh_one(
        self, entity_id: str, *, baseline_already_checked: bool = False, retroactive: bool = False
    ) -> None:
        state = self.hass.states.get(entity_id)
        if state is None:
            self.cache.pop(entity_id, None)
            # _stable_key usually can't resolve entity_id here anymore: after a
            # rename the registry only knows the new id, and after a removal
            # the entry is often gone, so this is a no-op. A removed entity's
            # record can be left orphaned, an accepted minor cost.
            key = self._stable_key(entity_id)
            if self._available_since.pop(key, None) is not None:
                await self._available_since_store.async_save(self._available_since)
            if self._last_installed_version.pop(key, None) is not None:
                self._last_installed_store.async_delay_save(lambda: self._last_installed_version, 1.0)
            if self._version_first_seen.pop(key, None) is not None:
                self._version_first_seen_store.async_delay_save(lambda: self._version_first_seen, 1.0)
            if self._force_ready.pop(key, None) is not None:
                await self._force_ready_store.async_save(self._force_ready)
            return

        # Restart-recovery baseline and install detection, whatever the state
        # below: this only concerns installed_version (see
        # _check_and_advance_installed_baseline).
        #
        # Skipped when the startup sweep just ran it for the same entity and
        # state, which would fire the same transition twice. `retroactive`
        # passes the sweep's intent through when this does run again (because
        # the sweep's call was suppressed by _within_startup_grace without
        # advancing the baseline), so the transition is suppressed again within
        # the window and later logged correctly by the periodic recheck,
        # instead of being treated as a live install with no context left after
        # the restart. Skipping it outright left installs missing from History.
        if not baseline_already_checked:
            self._check_and_advance_installed_baseline(entity_id, state, retroactive=retroactive)

        # HA update entities are "on" (update available) or "off"; "off" also
        # covers a skipped update (latest_version == skipped_version).
        if state.state != "on":
            if (
                state.state == "unavailable"
                and entity_id in self.cache
                and dt_util.utcnow() - state.last_changed < _CACHE_UNAVAILABLE_GRACE
            ):
                # See _CACHE_UNAVAILABLE_GRACE: keep what's cached instead of
                # evicting it over a likely blip.
                return
            current = state.attributes.get("installed_version")
            latest = state.attributes.get("latest_version")
            skipped_version = state.attributes.get("skipped_version")
            # `current` is checked explicitly, because `current != latest` is
            # also True when current is None, and classify_version_size calls
            # .strip() on it. The "on" branch below does the same.
            if latest and current and skipped_version == latest and current != latest:
                if self._is_own_skip(entity_id, latest):
                    # staging_skip.py's own skip, only made to hide a postponed
                    # update from HA's count, so it is evaluated as if the
                    # state were still "on".
                    await self._async_cache_active(entity_id, state, current, latest)
                else:
                    # A real user skip (HA's UI or our Skip button), shown
                    # separately in the panel's "Skipped" group.
                    await self._cache_skipped(entity_id, state, current, latest)
                return
            self.cache.pop(entity_id, None)
            return

        current = state.attributes.get("installed_version")
        latest = state.attributes.get("latest_version")
        if not current or not latest:
            if entity_id in self.cache:
                # state "on" already confirms a pending update, so missing
                # versions here only mean this one event's attributes were
                # incomplete (seen with Zigbee2MQTT during a flash under heavy
                # MQTT traffic). Keep what's cached; a later complete event
                # corrects it.
                return
            self.cache.pop(entity_id, None)
            return
        if self._within_startup_grace() and self._last_installed_version.get(self._stable_key(entity_id)) == latest:
            # This entity claims it still needs updating to a version we
            # ourselves already confirmed it was at, before this restart.
            # See _within_startup_grace's own docstring. Leave whatever was
            # already cached (nothing, on a fresh restart) alone rather than
            # listing it as ready to update on the strength of a reading
            # that's very likely just an upstream integration not having
            # caught up yet; a later, correct refresh (this grace window
            # elapsing, or the entity's own next real state_changed) settles
            # it either way.
            self.cache.pop(entity_id, None)
            return
        await self._async_cache_active(entity_id, state, current, latest)

    async def _version_first_seen_at(
        self, key: str, entity_id: str, version: str, *, fallback: datetime | None = None
    ) -> datetime:
        """The permanent moment `version` was first seen for this entity
        (see self._version_first_seen), a plain lookup once recorded.
        `fallback` replaces a fresh _async_available_since lookup for a
        version not yet on record, because the caller just did that lookup."""
        table = self._version_first_seen.setdefault(key, {})
        stored = table.get(version)
        parsed = dt_util.parse_datetime(stored) if stored else None
        if parsed is not None:
            return parsed
        seen_at = fallback if fallback is not None else await _async_available_since(self.hass, entity_id, version)
        table[version] = seen_at.isoformat()
        self._version_first_seen_store.async_delay_save(lambda: self._version_first_seen, 1.0)
        return seen_at

    async def _async_get_available_since(
        self, entity_id: str, latest_version: str, size: Size, *, known_prerelease: bool = False
    ) -> AvailableSince:
        """When an update of this size or smaller first became available
        since the last real install (AvailableSince.anchor, the wait-period
        start). Read from self._available_since while its max_size is at
        least `size` and `latest_version` isn't a genuinely new release on
        top of the stored one (see is_new_pending_episode), so a restart,
        blip or reload can't re-derive a different answer and a
        same-or-smaller follow-up (2.0.0 to 2.0.1) doesn't restart the clock
        (#17).

        Resets (falling back to _async_available_since's recorder lookup)
        when `size` is bigger than the stored max_size, a new risk that gets
        its own full wait, or when the step from the stored target to the
        new one is itself "large" (see is_new_pending_episode).

        AvailableSince.version_since is a display-only timestamp for when
        the exact current `latest_version` was first seen, so a kept anchor
        doesn't show an older date next to a newer version. It comes from
        self._version_first_seen (see _version_first_seen_at), which never
        depends on install detection (#27)."""
        key = self._stable_key(entity_id)
        async with self._available_since_locks.setdefault(key, asyncio.Lock()):
            return await self._async_get_available_since_locked(key, entity_id, latest_version, size, known_prerelease=known_prerelease)

    async def _async_get_available_since_locked(
        self, key: str, entity_id: str, latest_version: str, size: Size, *, known_prerelease: bool
    ) -> AvailableSince:
        """_async_get_available_since's body, run with the key's lock held;
        split out to keep the lock block short."""
        record = self._available_since.get(key)
        if record is not None:
            stored_max_size: str | None = record.get("max_size")
            stored_version = record.get("version")
            version_changed = stored_version is not None and stored_version != latest_version
            # A stored record whose target has since been installed is always
            # stale, however small the step looks.
            # _check_and_advance_installed_baseline can defer popping it during
            # the startup grace window (#27) while self._last_installed_version
            # advances anyway, so this catches the deferred pop; otherwise the
            # next version would inherit an anchor from before the install.
            already_installed = stored_version is not None and stored_version == self._last_installed_version.get(key)
            new_episode = already_installed or (
                version_changed
                and is_new_pending_episode(cast(str, stored_version), latest_version, known_prerelease=known_prerelease)
            )
            # None covers a record from before this field existed and
            # async_reset_available_since's deliberate re-anchor: trust the
            # anchor once more and start tracking max_size from here.
            if not new_episode and (stored_max_size is None or size_rank(size) <= size_rank(cast(Size, stored_max_size))):
                parsed = dt_util.parse_datetime(record.get("since", ""))
                if parsed is not None:
                    # Keeps the running maximum, never shrinks it: a smaller
                    # follow-up release must not lower the bar a later,
                    # genuinely bigger jump gets compared against (that's
                    # exactly the issue #17 regression this method's own
                    # docstring exists to prevent).
                    new_max_size = stored_max_size if stored_max_size is not None and size_rank(cast(Size, stored_max_size)) >= size_rank(size) else size
                    # Permanent per-version lookup (see
                    # _version_first_seen_at's own docstring), not a fresh
                    # recorder call on every version change: once this exact
                    # version has been seen before (even under a different,
                    # since-superseded accumulator episode), its own first-
                    # seen moment never changes again.
                    version_since = await self._version_first_seen_at(key, entity_id, latest_version)
                    if record.get("version") != latest_version or stored_max_size != new_max_size or record.get("version_since") != version_since.isoformat():
                        record["version"] = latest_version
                        record["max_size"] = new_max_size
                        record["version_since"] = version_since.isoformat()
                        await self._available_since_store.async_save(self._available_since)
                    return AvailableSince(parsed, version_since)

        available_since = await _async_available_since(self.hass, entity_id, latest_version)
        # fallback=available_since: this is the answer _version_first_seen_at
        # would ask the recorder for, so the query isn't repeated.
        version_since = await self._version_first_seen_at(key, entity_id, latest_version, fallback=available_since)
        self._available_since[key] = {
            "version": latest_version,
            "since": available_since.isoformat(),
            "version_since": version_since.isoformat(),
            "max_size": size,
        }
        await self._available_since_store.async_save(self._available_since)
        return AvailableSince(available_since, version_since)

    async def async_reset_available_since(self, entity_id: str, to_version: str) -> None:
        """Re-anchors to_version's available_since to now. Called by
        install_manager.py when an update postponed for a newer HA Core can
        be installed, so the wait starts once it is actionable instead of
        having run while it was blocked. The next staging check reads this
        record before any recorder lookup, so the new anchor sticks.

        No max_size on purpose: _async_get_available_since then trusts this
        anchor and tracks max_size from the next check. Uses the same
        per-key lock as _async_get_available_since, so an in-flight call
        can't overwrite the fresh anchor."""
        key = self._stable_key(entity_id)
        async with self._available_since_locks.setdefault(key, asyncio.Lock()):
            self._available_since[key] = {"version": to_version, "since": dt_util.utcnow().isoformat()}
            await self._available_since_store.async_save(self._available_since)

    def _is_force_ready(self, entity_id: str, latest: str) -> bool:
        record = self._force_ready.get(self._stable_key(entity_id))
        return record is not None and record.get("version") == latest

    def _staging_result(
        self,
        entity_id: str,
        latest: str,
        size: Size,
        available_since: datetime,
        min_ready_at: datetime | None,
        now: datetime,
        rules: StagingRules,
    ) -> StagingResult:
        """The panel's "Ready now" override for this entity and version;
        shared by _staged_result's two callers (_recompute_all and
        _async_cache_active).

        min_ready_at is _min_ready_at(version_since, rules), computed once
        by the caller and passed through here and to _resolve_ready_since."""
        if self._is_force_ready(entity_id, latest):
            return StagingResult("ready", None)
        return evaluate_staging(size, available_since, now, rules, min_ready_at=min_ready_at)

    def _staged_result(
        self,
        entity_id: str,
        latest: str,
        size: Size,
        available_since: datetime,
        min_ready_at: datetime | None,
        now: datetime,
        rules: StagingRules,
    ) -> StagingResult:
        """_staging_result's wait-based verdict with the postponement
        schedule (#4) applied on top; shared by _recompute_all and
        _async_cache_active so the guard, wait_for_size lookup and
        _apply_schedule_gate call live in one place.

        min_ready_at is passed through to _staging_result and
        wait_deadline_for_size unchanged."""
        result = self._staging_result(entity_id, latest, size, available_since, min_ready_at, now, rules)
        if self._is_force_ready(entity_id, latest):
            # The "Ready now" override bypasses the schedule gate entirely,
            # like the wait itself, because it exists to skip past both;
            # otherwise a closed schedule would turn it back into "waiting".
            return result
        wait_deadline = wait_deadline_for_size(size, available_since, rules, min_ready_at=min_ready_at)
        return self._apply_schedule_gate(result, wait_deadline, now)

    def _apply_schedule_gate(self, result: StagingResult, wait_deadline: datetime, now: datetime) -> StagingResult:
        """The schedule composition, called only by _staged_result, whose
        result is always "ready" or "waiting". Shared, because a freshly
        refreshed update (through _async_cache_active) otherwise showed its
        raw deadline until the next periodic recompute.

        `wait_deadline`, not `now`: when this size's wait ends is a fixed
        fact about the update, while `now` depends on when a recompute
        happens to run, which made the schedule's answer depend on timing
        (see next_allowed_ready).

        as_local: the schedule's day and time picks are the user's local
        wall-clock times, so comparing against a UTC instant would shift the
        hour and sometimes the weekday. The aware result still compares
        correctly with `now`. self._schedule_active is checked first, so the
        default (no schedule) skips the conversion and scan."""
        if not self._schedule_active:
            return result
        target = next_allowed_ready(self.schedule, dt_util.as_local(wait_deadline))
        if target is None or target <= now:
            # None: the schedule restricts nothing. target <= now: the resolved
            # instant has already arrived, the same verdict staging gave.
            return result
        return StagingResult("waiting", target - now)

    def _resolve_ready_since(
        self,
        entity_id: str,
        latest: str,
        size: Size,
        available_since: datetime,
        min_ready_at: datetime | None,
        rules: StagingRules,
        status: str,
    ) -> str | None:
        """The real instant this entity and version stopped "waiting", shown
        on the panel's "Ready to update" timeline step (see _buildTimeline).

        Derived fresh from fixed facts (available_since, the size's wait,
        the schedule, and a "Ready now" click) and never stored, like
        ready_at (see _derive_status_fields), mirroring _staged_result's
        logic exactly so it matches `status`.

        min_ready_at is passed in by the caller, which just computed it for
        _staged_result.

        None when there is nothing to show: still "waiting", or a "Ready
        now" override recorded before self._force_ready had an "at"
        timestamp."""
        if status == "waiting":
            return None
        if self._is_force_ready(entity_id, latest):
            record = self._force_ready.get(self._stable_key(entity_id)) or {}
            return record.get("at")
        wait_deadline = wait_deadline_for_size(size, available_since, rules, min_ready_at=min_ready_at)
        if self._schedule_active:
            target = next_allowed_ready(self.schedule, dt_util.as_local(wait_deadline))
            if target is not None:
                return target.isoformat()
        return wait_deadline.isoformat()

    def _status_with_postponed_override(self, entity_id: str, status: str) -> str:
        """Reported as "waiting", like a staging-wait postponement, instead
        of the staging-only "ready" (see self._is_postponed). Shared by
        _derive_status_fields (status_now's path) and _async_cache_active
        (the self.cache write), so sensor counts and hide_postponed, which
        read self.cache directly, agree with the panel.

        Only overrides "ready"; the only other staging result is "waiting"
        anyway."""
        return "waiting" if status == "ready" and self._is_postponed(entity_id) else status

    def _derive_status_fields(self, entity_id: str, cached: dict, now: datetime) -> dict:
        """status, remaining_seconds and ready_at, derived fresh from
        `cached`'s known facts (latest_version, version_size,
        available_since) and the given `now`.

        _recompute_all writes the result back into `cached` for
        install_manager.py, staging_skip.py and sensor.py. status_now calls
        it independently whenever a caller asks, which is what keeps the
        display right: any stored value drifts between recomputes, and
        available_since plus the wait (and schedule) gives the same answer
        whenever it is evaluated, so there is nothing to gain from storing
        it."""
        available_since = dt_util.parse_datetime(cached["available_since"])
        version_since = dt_util.parse_datetime(cached.get("version_available_since", "")) or available_since
        min_ready_at = _min_ready_at(version_since, self.rules)
        result = self._staged_result(
            entity_id, cached["latest_version"], cached["version_size"], available_since, min_ready_at, now, self.rules
        )
        ready_since = self._resolve_ready_since(
            entity_id,
            cached["latest_version"],
            cached["version_size"],
            available_since,
            min_ready_at,
            self.rules,
            result.status,
        )
        status = self._status_with_postponed_override(entity_id, result.status)
        return {"status": status, **_cache_timing_fields(result, now), "ready_since": ready_since}

    def status_now(self, cached: dict, now: datetime | None = None) -> dict:
        """The current status, remaining_seconds and ready_at for one cache
        entry, computed for this instant rather than read from the entry,
        which can be up to _RECHECK_INTERVAL old (see
        _derive_status_fields).

        `now` defaults to dt_util.utcnow(); callers deriving many entities
        in one pass (export_entry's callers in websocket_api.py and
        diagnostics.py) pass one shared instant.

        "skipped" is left as stored, because it reflects HA's
        skipped_version, not a staging verdict."""
        if cached["status"] == "skipped":
            return {"status": "skipped", **_NO_TIMING_FIELDS}
        return self._derive_status_fields(cached["entity_id"], cached, now or dt_util.utcnow())

    def _held_back_by_community(self, entity_id: str, trusted_vote: str | None, verdict: dict | None) -> bool:
        """community_blocks_auto_install with this coordinator's
        whitelisted_entities applied; shared by export_entry,
        _async_refresh_community_verdict and _cache_skipped. See
        announcer.community_blocks_auto_install."""
        return community_blocks_auto_install(
            trusted_vote, (verdict or {}).get("problematic_count", 0), _is_whitelisted_for_auto_install(entity_id, self.whitelisted_entities)
        )

    def export_entry(self, cached: dict, now: datetime | None = None) -> dict:
        """One cache entry's facts with status, remaining_seconds and
        ready_at from status_now; shared by websocket_api.py's
        _handle_updates and diagnostics.py."""
        return {**cached, **self.status_now(cached, now)}

    async def _async_cache_active(self, entity_id: str, state: State, current: str, latest: str) -> None:
        # Corrected, not the raw state attribute: _known_prerelease's own
        # lookup must agree with whichever (owner, repo) remember_release_
        # prerelease actually recorded under, which is itself built from
        # this same corrected URL (the frontend/websocket_api.py's own
        # release-notes fetch always works from release_url_for_entity's
        # own output, never the raw attribute. Core's own native
        # release_url isn't even a GitHub URL at all, so the raw attribute
        # would never match anything remembered for it.
        corrected_release_url = release_url_for_entity(self.hass, entity_id, state.attributes.get("release_url"), latest)
        known_prerelease = self._known_prerelease(corrected_release_url, latest)
        size = classify_version_size(current, latest, known_prerelease=known_prerelease)
        now = dt_util.utcnow()
        # Uses this entry's actual configured rules (settings panel), not
        # always the hardcoded defaults.
        rules = self.rules
        available_since, version_available_since = await self._async_get_available_since(
            entity_id, latest, size, known_prerelease=known_prerelease
        )
        # available_since is still computed normally above either way, it's
        # a real fact used elsewhere (History); only the derived status/
        # remaining is overridden, see _staging_result's own comment.
        min_ready_at = _min_ready_at(version_available_since, rules)
        result = self._staged_result(entity_id, latest, size, available_since, min_ready_at, now, rules)
        ready_since = self._resolve_ready_since(entity_id, latest, size, available_since, min_ready_at, rules, result.status)
        # Some update entities only report that a newer version exists and
        # can't install it (firmware that must be flashed manually). Ready or
        # waiting still means something, but auto-install must never call
        # update.install on them.
        installable = bool(state.attributes.get("supported_features", 0) & UpdateEntityFeature.INSTALL)
        # Whatever's already known, synchronously, no fetch: found by
        # review, this used to await the real lookup right here, serializing
        # a network round-trip (on a cache miss/expiry) into every single
        # entity's staging-status write below, even though the verdict is
        # purely cosmetic and never gates this decision. A real refresh (if
        # needed) is fired as its own background task instead, see
        # _async_refresh_community_verdict.
        community_verdict = (
            self._community_verdict_manager.peek_cached_verdict(entity_id, latest, current)
            if self._community_verdict_manager is not None
            else None
        )
        # Same reasoning as community_verdict above: whatever's already
        # known, synchronously, refreshed as its own background task below.
        trusted_vote, trusted_voters_matched = (
            self._community_verdict_manager.peek_cached_trusted_vote(entity_id, latest, current)
            if self._community_verdict_manager is not None
            else (None, [])
        )
        if self._community_verdict_manager is not None:
            self.hass.async_create_task(
                self._async_refresh_community_verdict(
                    entity_id, state.attributes.get("release_url"), latest, current
                )
            )
        # Whatever is cached, read synchronously without a fetch. Read-only:
        # submissions are triggered by the install listener (see
        # _async_refresh_firmware_version_display).
        installed_version_real, latest_version_real, _ = real_versions_for_entity(
            self.hass, entity_id, current, latest, self._firmware_version_manager
        )
        if self._firmware_version_manager is not None:
            self.hass.async_create_task(
                self._async_refresh_firmware_version_display(entity_id, current, latest)
            )
        installed_version_display, latest_version_display = _addon_display_versions(self.hass, entity_id, current, latest)
        self.cache[entity_id] = {
            "entity_id": entity_id,
            "installed_version": current,
            "latest_version": latest,
            "version_size": size,
            "installed_version_display": installed_version_display,
            "latest_version_display": latest_version_display,
            "installed_version_real": installed_version_real,
            "latest_version_real": latest_version_real,
            "version_size_real": _version_size_real(installed_version_real, latest_version_real),
            "status": self._status_with_postponed_override(entity_id, result.status),
            **_cache_timing_fields(result, now),
            "ready_since": ready_since,
            "installable": installable,
            # Corrected here for Core, whose native release_url always points
            # at the latest release and is useless for the GitHub release-notes
            # fetch (see release_url_for_entity). Unchanged for every other
            # entity; computed once above.
            "release_url": corrected_release_url,
            # Exposed mainly so the recorder lookup above can actually be
            # checked by hand (diagnostics download) instead of only being
            # inferable from status/remaining_seconds.
            "available_since": available_since.isoformat(),
            # When the exact pending version was first seen, for the panel's
            # "Update available" step. Not available_since when a patch kept
            # the original anchor (see AvailableSince).
            "version_available_since": version_available_since.isoformat(),
            # Core/Supervisor/HAOS, plus whatever the user picked themselves:
            # always manual, regardless of the size/auto-install settings --
            # install_manager.py checks this before ever auto-installing.
            # Doesn't change size/status here, those stay informational.
            "auto_install_excluded": _is_excluded_from_auto_install(entity_id, self.excluded_entities),
            "auto_install_whitelisted": _is_whitelisted_for_auto_install(entity_id, self.whitelisted_entities),
            "native_auto_update": has_native_auto_update(state),
            # True only for a "waiting" entity that staging_skip.py's auto-skip
            # currently hides from HA's count, exposed on the sensor and in the
            # websocket payload for debugging.
            "hidden_by_update_manager": bool(
                state.attributes.get("skipped_version") == latest and self._is_own_skip(entity_id, latest)
            ),
            # None when not HACS-identified (see community_verdict.py) or
            # not yet rated, never a placeholder/empty object. The panel
            # renders no badge at all for either case, matching this
            # feature's own read-only-first scope (see community_verdict.py).
            "community_verdict": community_verdict,
            # (verdict, matched usernames) from the configured trusted voters
            # (CONF_TRUSTED_VOTERS), already aggregated; (None, []) when none
            # is configured or none voted on this version. announcer.py's
            # effective_auto_install_state reads trusted_vote; the panel uses
            # both to explain a block.
            "trusted_vote": trusted_vote,
            "trusted_voters_matched": trusted_voters_matched,
            # Computed once here, server-side, replacing the panel's former
            # copy of this precedence (see
            # announcer.community_blocks_auto_install).
            "held_back_by_community": self._held_back_by_community(entity_id, trusted_vote, community_verdict),
        }

    async def _async_refresh_community_verdict(
        self,
        entity_id: str,
        release_url: str | None,
        latest: str,
        installed_version: str,
        *,
        force: bool = False,
    ) -> None:
        """Its own task, not awaited by _async_cache_active: patches the
        entity's cache entry once the lookup resolves, but only if it still
        refers to the same jump (same latest_version and installed_version).
        Also patches trusted_vote and trusted_voters_matched, which
        async_get_verdict fetches in the same call.

        force=True bypasses CommunityVerdictManager's hour-long cache (only
        async_force_refresh_community_verdicts passes it)."""
        assert self._community_verdict_manager is not None
        verdict = await self._community_verdict_manager.async_get_verdict(
            entity_id, release_url, latest, installed_version, force=force
        )
        trusted_vote, trusted_voters_matched = self._community_verdict_manager.peek_cached_trusted_vote(
            entity_id, latest, installed_version
        )
        self.patch_cached_community_verdict(
            entity_id, latest, verdict, trusted_vote, trusted_voters_matched, installed_version=installed_version
        )

    def patch_cached_community_verdict(
        self,
        entity_id: str,
        latest_version: str,
        verdict: dict,
        trusted_vote: str | None,
        trusted_voters_matched: list[str],
        *,
        installed_version: str | None = None,
    ) -> None:
        """Writes an already fetched live community-verdict result into
        entity_id's cache entry. Shared by _async_refresh_community_verdict
        and the verdict_for_version handler, so a dialog's live fetch also
        updates the row's badge instead of being thrown away.

        Only applied while the entry still refers to the same jump.
        installed_version is optional: the dialog caller has none, and
        latest_version alone catches a newer version appearing."""
        cached = self.cache.get(entity_id)
        if cached is None or cached.get("latest_version") != latest_version:
            return
        if installed_version is not None and cached.get("installed_version") != installed_version:
            return
        cached["community_verdict"] = verdict
        cached["trusted_vote"] = trusted_vote
        cached["trusted_voters_matched"] = trusted_voters_matched
        # Kept in sync with the fields above, not just set once at the
        # initial cache build: this is what makes community_verdict/
        # trusted_vote go stale in the first place, held_back_by_community
        # would silently follow if left alone here.
        cached["held_back_by_community"] = self._held_back_by_community(entity_id, trusted_vote, verdict)

    async def async_force_refresh_community_verdicts(self) -> None:
        """Bypasses CommunityVerdictManager's hour-long cache for every
        active entity, so the manual refresh button shows current
        community-votes data.

        Concurrent: raw.githubusercontent.com reads aren't rate-limited (see
        community_verdict.py), this is a rare user action, and self.cache
        only holds entities with something pending.

        Snapshotted with list(...), because a state change could modify
        self.cache meanwhile."""
        if self._community_verdict_manager is None:
            return

        async def _refresh_one(entity_id: str, cached: dict[str, Any]) -> None:
            state = self.hass.states.get(entity_id)
            if state is None:
                return
            await self._async_refresh_community_verdict(
                entity_id,
                state.attributes.get("release_url"),
                cached["latest_version"],
                cached["installed_version"],
                force=True,
            )

        await asyncio.gather(*(_refresh_one(entity_id, cached) for entity_id, cached in list(self.cache.items())))

    async def _async_refresh_firmware_version_display(
        self, entity_id: str, installed_version: str | None, latest_version: str | None, *, force: bool = False
    ) -> None:
        """Its own task from _async_cache_active, patching the entry in
        place once the fetch resolves, like
        _async_refresh_community_verdict. Read-only display refresh; a no-op
        for non-Zigbee entities (see real_versions_for_entity).

        Submission is never triggered from here, because every existing
        Zigbee device would then submit at once on first boot. It only
        happens after a real install (see
        async_check_firmware_version_submission, the install listener).

        force=True bypasses FirmwareVersionManager's hour-long cache (only
        async_force_refresh_firmware_versions passes it)."""
        if self._firmware_version_manager is None:
            return
        manufacturer_model_id = resolve_zigbee_manufacturer_model_for_entity(self.hass, entity_id)
        if manufacturer_model_id is None:
            return
        manufacturer, model_id = manufacturer_model_id

        await self._firmware_version_manager.async_get_versions(manufacturer, model_id, force=force)
        installed_version_real, latest_version_real, _ = real_versions_for_entity(
            self.hass,
            entity_id,
            installed_version,
            latest_version,
            self._firmware_version_manager,
            manufacturer_model_id=manufacturer_model_id,
        )

        cached = self.cache.get(entity_id)
        if (
            cached is not None
            and cached.get("latest_version") == latest_version
            and cached.get("installed_version") == installed_version
        ):
            cached["installed_version_real"] = installed_version_real
            cached["latest_version_real"] = latest_version_real
            cached["version_size_real"] = _version_size_real(installed_version_real, latest_version_real)

    async def async_force_refresh_firmware_versions(self, recent_entity_ids: set[str]) -> None:
        """Bypasses FirmwareVersionManager's hour-long cache and refreshes
        every update entity's display data, not only active ones (see
        _async_refresh_firmware_version_display).

        Also retries the submission check
        (async_check_firmware_version_submission_for_current_install, as
        install_manager.py's async_dispatch_install does), because the
        listener's grace period is one-shot and a device that re-interviewed
        later never got another chance.

        Limited to recent_entity_ids (from install_log.py's
        entity_ids_installed_since), so a refresh doesn't submit unrelated
        devices installed weeks ago. The display refresh stays unlimited,
        because it is read-only."""
        if self._firmware_version_manager is None:
            return

        async def _refresh_one(entity_id: str) -> None:
            state = self.hass.states.get(entity_id)
            if state is None:
                return
            await self._async_refresh_firmware_version_display(
                entity_id,
                state.attributes.get("installed_version"),
                state.attributes.get("latest_version"),
                force=True,
            )
            if entity_id in recent_entity_ids:
                await self.async_check_firmware_version_submission_for_current_install(entity_id)

        await asyncio.gather(
            *(_refresh_one(entity_id) for entity_id in self.hass.states.async_entity_ids("update"))
        )

    async def async_check_firmware_version_submission(
        self, entity_id: str, old_version: str | None, old_version_real: str | None
    ) -> None:
        """Registered as the coordinator's install listener (see
        __init__.py): the only place a firmware-version pairing is
        submitted, once per real install completion, never from a periodic
        scan.

        old_version and old_version_real are the entity's just-left raw
        integer and its real version if known (see the
        same_value_for_different_raw check below).

        Waits _FIRMWARE_SUBMISSION_INTERVIEW_GRACE first, because
        Zigbee2MQTT only updates sw_version after re-interviewing the
        device; a one-shot wait, not a retry loop.

        submission_candidate (see firmware_version_discovery.py's
        real_versions_for_entity) already ensures the workflow would accept
        it: a version-shaped string for a raw integer missing from the
        table, never a conflict. A model's first submission has nothing in
        the table to compare against, though, so a stuck sw_version is
        caught by comparing against this device's own just-left reading.

        There is no local "already submitted" record: a live GitHub check
        runs right before submitting (see firmware_version_submit.py's
        async_has_pending_submission), and the table is force-refreshed
        first."""
        if self._firmware_version_manager is None:
            return
        if resolve_zigbee_manufacturer_model_for_entity(self.hass, entity_id) is None:
            return
        await asyncio.sleep(_FIRMWARE_SUBMISSION_INTERVIEW_GRACE.total_seconds())

        state = self.hass.states.get(entity_id)
        if state is None:
            return
        installed_version = state.attributes.get("installed_version")
        latest_version = state.attributes.get("latest_version")
        manufacturer_model_id = resolve_zigbee_manufacturer_model_for_entity(self.hass, entity_id)
        if manufacturer_model_id is None:
            return
        manufacturer, model_id = manufacturer_model_id

        await self._firmware_version_manager.async_get_versions(manufacturer, model_id, force=True)
        _, _, submission_candidate = real_versions_for_entity(
            self.hass,
            entity_id,
            installed_version,
            latest_version,
            self._firmware_version_manager,
            manufacturer_model_id=manufacturer_model_id,
        )
        if submission_candidate is None:
            return
        _, _, raw_version, real_version, _ = submission_candidate
        if same_value_for_different_raw(
            parse_zigbee_ota_version(old_version), old_version_real, raw_version, real_version
        ):
            return
        await self._async_submit_firmware_candidate(entity_id, submission_candidate)

    async def async_check_firmware_version_submission_for_current_install(self, entity_id: str) -> None:
        """Called from install_manager.py's own async_dispatch_install,
        right before the actual update.install service call for a genuine
        install (manual, auto, or a queued rollout entry, every real
        install path funnels through that one call), and from
        async_force_refresh_firmware_versions above (a manual refresh
        click's own retry), the counterpart to
        async_check_firmware_version_submission above, but for the version
        about to be left behind rather than the one an install just
        produced.

        Why this needs its own path: submission has normally only ever
        reacted to a genuine install *completing*, learning
        whatever version an install just produced. A device's starting
        firmware, whatever it was already running before this feature
        (or this entity) was ever observed completing an install here,
        never gets that same reactive moment, and once the device actually
        updates away from it, its live sw_version can never attest to that
        raw integer again (see firmware_version_discovery.py's own module
        docstring: a device's own sw_version only ever describes what it's
        running *right now*). Dispatch time, right before the version
        actually changes, is the last possible moment that pairing is still
        observable at all.

        No sleep, unlike the grace period above: this version has already
        been settled on for a while (not just freshly flashed), so there's
        no analogous "hasn't been re-interviewed yet" risk to wait out. No
        old_version comparison either, that one exists purely to catch a
        just-flashed, not-yet-settled sw_version repeating what it reported
        for the version it just left; there's no such freshly-changed state
        here at all, this reads the one that's about to become old.
        "Already have it" is still covered for free, same as any other
        candidate: real_versions_for_entity's own submission_candidate is
        only ever set when the raw integer is genuinely missing from the
        table (see that function's own docstring).

        Safe to call from anywhere already awaited (both callers above),
        since nothing races the state read below here. install_manager.py's
        own async_dispatch_install is different: there, the state read
        needs to happen synchronously before update.install, not from
        inside a detached background task awaited later, so it calls
        snapshot_firmware_version_submission_candidate and
        async_submit_firmware_version_submission_candidate (both below)
        directly instead of this combined method, split for exactly that
        reason (found by code review: a detached task calling this combined
        method could run its own state read at any point during or after
        that same install, seeing the entity's already-updated
        installed_version/latest_version instead of the ones this is
        actually meant to capture)."""
        snapshot = self.snapshot_firmware_version_submission_candidate(entity_id)
        if snapshot is None:
            return
        await self.async_submit_firmware_version_submission_candidate(entity_id, snapshot)

    def snapshot_firmware_version_submission_candidate(
        self, entity_id: str
    ) -> tuple[str, str, str | None, str | None] | None:
        """The synchronous part of
        async_check_firmware_version_submission_for_current_install above
        (see its own docstring for why this is split out): (manufacturer,
        model_id, installed_version, latest_version) for entity_id's own
        current firmware pairing, or None when there's nothing to check at
        all (not a Zigbee-identified entity, or firmware tracking isn't
        configured). Must be captured synchronously, before anything else
        changes entity_id's own live state."""
        if self._firmware_version_manager is None:
            return None
        manufacturer_model_id = resolve_zigbee_manufacturer_model_for_entity(self.hass, entity_id)
        if manufacturer_model_id is None:
            return None
        state = self.hass.states.get(entity_id)
        if state is None:
            return None
        manufacturer, model_id = manufacturer_model_id
        return manufacturer, model_id, state.attributes.get("installed_version"), state.attributes.get("latest_version")

    async def async_submit_firmware_version_submission_candidate(
        self, entity_id: str, snapshot: tuple[str, str, str | None, str | None]
    ) -> None:
        """The async, network-bound part of
        async_check_firmware_version_submission_for_current_install above
        (see its own docstring for why this is split out): checks a
        snapshot already captured by
        snapshot_firmware_version_submission_candidate against the shared
        firmware-versions table and submits it if it's genuinely new.
        Nothing here reads entity_id's live state anymore, so this is the
        one part that's actually safe to run from a detached background
        task."""
        manufacturer, model_id, installed_version, latest_version = snapshot
        await self._firmware_version_manager.async_get_versions(manufacturer, model_id, force=True)
        _, _, submission_candidate = real_versions_for_entity(
            self.hass,
            entity_id,
            installed_version,
            latest_version,
            self._firmware_version_manager,
            manufacturer_model_id=(manufacturer, model_id),
        )
        if submission_candidate is None:
            return
        await self._async_submit_firmware_candidate(entity_id, submission_candidate)

    async def _async_submit_firmware_candidate(
        self, entity_id: str, submission_candidate: tuple[str, str, int, str, str | None]
    ) -> None:
        """The actual GitHub submission, shared by both
        async_check_firmware_version_submission (reacting to a completed
        install) and async_check_firmware_version_submission_for_current_install
        (reacting to one about to start), found by /simplify-style review
        while adding the second caller: identical auth/lock/authoritative-
        check/submit sequence, only how submission_candidate itself gets
        produced differs between the two."""
        submission_manufacturer, submission_model_id, raw_version, real_version, submission_model_name = submission_candidate
        if self._github_auth_manager is None:
            return
        # Serializes every submission from this instance, because two devices
        # of one model on different new versions write the same remote
        # firmware-versions/<manufacturer>/<model_id>.json file. Submissions
        # are rare, so this costs nothing.
        async with self._firmware_submission_lock:
            if not self._github_auth_manager.is_linked:
                return
            access_token = await self._github_auth_manager.async_get_valid_access_token()
            if access_token is None:
                return
            try:
                # Checked against GitHub's backend directly, because
                # raw.githubusercontent.com can lag a just-written file by
                # minutes, which would miss a pairing written moments ago.
                authoritative_path = (
                    f"firmware-versions/{submission_manufacturer}/{slugify_zigbee_model(submission_model_id)}.json"
                )
                authoritative_table = (
                    await async_fetch_authoritative_json(self.hass, access_token, authoritative_path) or {}
                )
                if str(raw_version) in authoritative_table:
                    return
                if await async_has_pending_submission(
                    self.hass, access_token, submission_manufacturer, submission_model_id, raw_version
                ):
                    # Already submitted (by this instance moments ago, or
                    # another one entirely) and still being processed --
                    # let that one run its course instead of duplicating it.
                    return
                await async_submit_firmware_version(
                    self.hass,
                    access_token,
                    submission_manufacturer,
                    submission_model_id,
                    raw_version,
                    real_version,
                    self._integration_version or "unknown",
                    model_name=submission_model_name,
                )
            except Exception:
                # Debug level only, because this runs automatically with nobody
                # to show an error to (see firmware_version_submit.py).
                _LOGGER.debug("Couldn't submit firmware version for %s", entity_id, exc_info=True)

    async def _cache_skipped(self, entity_id: str, state: State, current: str, latest: str) -> None:
        # No staging here (the state is "off"), but available_since is a
        # persisted fact in self._available_since, unlike self.cache, which is
        # empty after every restart.
        #
        # Read-only: never falls back to a recorder lookup, because that could
        # hang the Skip and Unskip handlers when the recorder's executor is
        # busy, and a skipped entity has no wait to compute.
        previous = self.cache.get(entity_id)
        record = self._available_since.get(self._stable_key(entity_id))
        # No exact-version match required (issue #17's own fix, applied
        # here too for the same reason): this is a plain read of whatever
        # _async_get_available_since's own logic already decided is the
        # right anchor, not a second opinion of its own, so there's nothing
        # left to re-derive a fresher value for even when the exact target
        # version has moved on since.
        if record is not None:
            available_since = record["since"]
            # The same read-only reasoning; falls back to "since" for an older
            # record without this field.
            version_available_since = record.get("version_since", record["since"])
        else:
            available_since = previous["available_since"] if previous else dt_util.utcnow().isoformat()
            version_available_since = previous.get("version_available_since", available_since) if previous else available_since
        # ready_since has no persisted store: a skipped entity never runs
        # _resolve_ready_since, so the last resolved value is the closest fact,
        # or None.
        ready_since = previous.get("ready_since") if previous else None
        # Corrected, same reasoning as _async_cache_active's own comment on
        # this exact line: the raw state attribute can't ever match what
        # remember_release_prerelease recorded for this entity.
        corrected_release_url = release_url_for_entity(self.hass, entity_id, state.attributes.get("release_url"), latest)
        installed_version_display, latest_version_display = _addon_display_versions(self.hass, entity_id, current, latest)
        self.cache[entity_id] = {
            "entity_id": entity_id,
            "installed_version": current,
            "latest_version": latest,
            "version_size": classify_version_size(current, latest, known_prerelease=self._known_prerelease(corrected_release_url, latest)),
            # A cheap registry lookup, so it is done fresh like version_size.
            "installed_version_display": installed_version_display,
            "latest_version_display": latest_version_display,
            # Not fetched for a skipped entity, only carried over, like
            # community_verdict below.
            "installed_version_real": previous.get("installed_version_real") if previous else None,
            "latest_version_real": previous.get("latest_version_real") if previous else None,
            "version_size_real": previous.get("version_size_real") if previous else None,
            "status": "skipped",
            **_NO_TIMING_FIELDS,
            "ready_since": ready_since,
            "installable": bool(state.attributes.get("supported_features", 0) & UpdateEntityFeature.INSTALL),
            # The same Core correction as in _async_cache_active (see
            # release_url_for_entity); computed once above.
            "release_url": corrected_release_url,
            "available_since": available_since,
            "version_available_since": version_available_since,
            "auto_install_excluded": _is_excluded_from_auto_install(entity_id, self.excluded_entities),
            "auto_install_whitelisted": _is_whitelisted_for_auto_install(entity_id, self.whitelisted_entities),
            "native_auto_update": has_native_auto_update(state),
            # Always False here: reaching _cache_skipped means is_own_skip said
            # it isn't ours (see _async_refresh_one).
            "hidden_by_update_manager": False,
            # Not fetched for a skipped entity (this method isn't async, and
            # a skipped/postponed row isn't this slice's target anyway),
            # key still present so every cache entry has the same shape,
            # see _async_cache_active's own comment.
            "community_verdict": previous.get("community_verdict") if previous else None,
            # trusted_vote itself isn't tracked as its own top-level field
            # here (this entry has no live community-verdict refresh of
            # its own to keep it current), only ever carried over from
            # previous the same way community_verdict just above already
            # is, purely to feed this one computation.
            "held_back_by_community": self._held_back_by_community(
                entity_id,
                previous.get("trusted_vote") if previous else None,
                previous.get("community_verdict") if previous else None,
            ),
        }
