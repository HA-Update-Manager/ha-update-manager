from __future__ import annotations

import asyncio

from homeassistant.const import ATTR_DOMAIN, ATTR_ENTITY_ID, ATTR_SERVICE, ATTR_SERVICE_DATA, EVENT_CALL_SERVICE
from homeassistant.core import Event, HomeAssistant, State, callback
from homeassistant.helpers import device_registry as dr
from homeassistant.helpers import entity_registry as er
from homeassistant.loader import async_get_integration
from homeassistant.util import dt as dt_util

from .community_verdict import CommunityVerdictManager
from .const import (
    CONF_ENABLED,
    CONF_EXCLUDED_ENTITIES,
    CONF_HIDE_POSTPONED,
    CONF_LARGE_AUTO_INSTALL,
    CONF_LARGE_WAIT_DAYS,
    CONF_WHITELISTED_ENTITIES,
    DOMAIN,
    EVENT_INSTALLED,
)
from .coordinator import (
    FIRMWARE_SUBMISSION_RECENT_INSTALL_WINDOW,
    UpdateManagerCoordinator,
    excluded_entities_from_options,
    rules_from_options,
    schedule_from_options,
    trusted_voters_from_options,
    whitelisted_entities_from_options,
)
from .device import device_info as update_manager_device_info
from .firmware_version_registry import FirmwareVersionManager
from .github_auth import GitHubAuthManager
from .install_log import InstallLog
from .install_manager import InstallManager, auto_install_rules_from_options, notify_settings_from_options
from .my_votes import MyVotesManager
from .notification_dispatcher import NotificationDispatcher
from .notify_phone import notify_targets_from_options
from .panel import async_register_update_manager_panel
from .release_notes_cache import ReleaseNotesCache
from .release_notes_prefetch import ReleaseNotesPrefetcher
from .rollout_manager import RolloutManager
from .runtime_data import UpdateManagerConfigEntry, UpdateManagerData
from .semver import classify_version_size
from .services import async_setup_services
from .staging_skip import StagingSkipManager
from .vendor_fallback_urls import release_url_for_entity
from .voter_stats import VoterStatsManager
from .websocket_api import async_apply_options, async_setup_websocket_api

PLATFORMS: list[str] = ["sensor", "switch"]

_ENABLED_SWITCH_UNIQUE_ID = f"{DOMAIN}_enabled"
_ENABLED_SWITCH_NEW_ENTITY_ID = "switch.update_manager"


def _migrate_enabled_switch_entity_id(hass: HomeAssistant) -> None:
    """One-time rename of the master switch's own entity_id, from
    switch.update_manager_enabled to switch.update_manager -- direct user
    feedback, 2026-08-07: now that the switch is the device's own unnamed
    primary entity (see switch.py's own docstring), its entity_id should
    read as plainly as the device itself, not carry a now-redundant
    "_enabled" suffix.

    unique_id itself is unchanged (still _ENABLED_SWITCH_UNIQUE_ID) -- only
    entity_id moves. That matters: entity_id doesn't follow a name/
    translation_key change on its own once an entity already exists (only
    freshly-created entities get one derived from the current name), so
    without this, every install that set this integration up before this
    device existed would keep the old entity_id forever, silently
    diverging from a fresh install's own switch.update_manager. Renaming
    the *same* registry row (not creating a new entity) also means
    anything already tied to it, like an entity customization or long-term
    statistics, follows along instead of being orphaned.

    Safe to run on every startup: a no-op once the rename has already
    happened, since the old entity_id simply won't be found anymore after
    that. Runs before platform setup, but doesn't strictly need to --
    entity_registry entries persist independently of whether their entity
    is currently loaded."""
    registry = er.async_get(hass)
    old_entity_id = registry.async_get_entity_id("switch", DOMAIN, _ENABLED_SWITCH_UNIQUE_ID)
    if old_entity_id is None or old_entity_id == _ENABLED_SWITCH_NEW_ENTITY_ID:
        return
    if registry.async_get(_ENABLED_SWITCH_NEW_ENTITY_ID) is not None:
        # Something else already claimed the new id -- shouldn't normally
        # happen for a single-instance integration's own bare-domain id,
        # but never silently clobber a different, unrelated entity over
        # this cosmetic rename.
        return
    registry.async_update_entity(old_entity_id, new_entity_id=_ENABLED_SWITCH_NEW_ENTITY_ID)


# Old option key -> new one, for the "big"->"large" size rename (direct user
# feedback, 2026-08-07, same conversation as the switch rename above: "large"
# reads as a plain size next to small/medium, where "big" read more like a
# judgment call about the update itself rather than the size of its version
# jump).
_OLD_TO_NEW_OPTION_KEYS = {
    "big_wait_days": CONF_LARGE_WAIT_DAYS,
    "big_auto_install": CONF_LARGE_AUTO_INSTALL,
}


def _migrate_large_size_option_keys(hass: HomeAssistant, entry: UpdateManagerConfigEntry) -> None:
    """One-time rename of the two stored option keys for the former "big"
    size, now "large" -- without this, every existing install would have its
    real, deliberately-saved wait/auto-install choice for that size silently
    discarded the moment the const.py keys changed, quietly falling back to
    DEFAULT_WAIT_DAYS's own large_wait_days default (7 days, no
    auto-install) instead, with no warning that a customization was lost.

    Renames the *keys* only, preserving whatever value was already saved.
    Safe to run on every startup: a no-op once the old keys are gone. Must
    run before `options = dict(entry.options)` below reads them into the
    rules this same setup builds."""
    options = dict(entry.options)
    changed = False
    for old_key, new_key in _OLD_TO_NEW_OPTION_KEYS.items():
        if old_key in options:
            # setdefault, not a plain overwrite -- if the new key
            # somehow already has a value (shouldn't normally happen),
            # never clobber it, just drop the now-redundant old one.
            options.setdefault(new_key, options.pop(old_key))
            changed = True
    if changed:
        hass.config_entries.async_update_entry(entry, options=options)


# Home Assistant's own Core/Supervisor/OS update entities -- pre-populated
# default members of excluded_entities (see coordinator.py's own
# _is_excluded_from_auto_install), not a separate hard-coded exclusion
# anymore (issue #6: users who want these eligible for auto-install too
# can just remove them from this list, same as removing any other entity).
_DEFAULT_EXCLUDED_ENTITIES = (
    "update.home_assistant_core_update",
    "update.home_assistant_supervisor_update",
    "update.home_assistant_operating_system_update",
)


_EXCLUDED_ENTITIES_MIGRATED_FLAG = "default_excluded_entities_seeded"


def _migrate_default_excluded_entities(hass: HomeAssistant, entry: UpdateManagerConfigEntry) -> None:
    """One-time seed, covering both a genuinely fresh install (config_flow.py
    itself sets no default for this option) and an existing install
    upgrading from before this list existed at all.

    Tracked via a private flag in entry.data, not by checking whether
    CONF_EXCLUDED_ENTITIES is already present in entry.options -- found live,
    2026-08-11: that key isn't a reliable "never configured" signal at all,
    since websocket_api.py's own _handle_save_settings writes the *entire*
    options dict from the Settings tab's current form data on every single
    autosave, always including this field (vol.Required). Any install that
    had ever saved settings before this feature existed already had
    excluded_entities present (typically `[]`) long before this migration
    got a chance to run, so the key-absence check found nothing to seed for
    almost every real install -- the exact bug this flag replaces. entry.data
    is never touched by that save handler (or anything else), so a flag
    stored there survives indefinitely, and merges the three entity_ids into
    whatever's already saved (instead of only seeding an empty list) so a
    late-running migration doesn't clobber an unrelated exclusion someone
    already added."""
    if entry.data.get(_EXCLUDED_ENTITIES_MIGRATED_FLAG):
        return
    options = dict(entry.options)
    excluded = list(options.get(CONF_EXCLUDED_ENTITIES) or [])
    for entity_id in _DEFAULT_EXCLUDED_ENTITIES:
        if entity_id not in excluded:
            excluded.append(entity_id)
    options[CONF_EXCLUDED_ENTITIES] = excluded
    hass.config_entries.async_update_entry(
        entry, options=options, data={**entry.data, _EXCLUDED_ENTITIES_MIGRATED_FLAG: True}
    )


async def async_setup_entry(hass: HomeAssistant, entry: UpdateManagerConfigEntry) -> bool:
    _migrate_large_size_option_keys(hass, entry)
    _migrate_default_excluded_entities(hass, entry)
    options = dict(entry.options)
    rules = rules_from_options(options)
    # Constructed before the coordinator: it takes a reference to this (see
    # community_verdict.py's own docstring), and this manager itself needs
    # nothing but hass, so there's no reason to reach for a setter/callback
    # like rollout_manager.py's own set_recently_executed_setter does for a
    # genuine two-way dependency.
    community_verdict_manager = CommunityVerdictManager(hass)
    # Set once, here, before coordinator.async_start()'s own initial bulk
    # scan below picks it up for the very first refresh -- same reasoning/
    # timing as coordinator.set_master_enabled further down. Re-applied by
    # async_apply_options on every settings save, no reload needed either.
    community_verdict_manager.set_trusted_voters(trusted_voters_from_options(options))
    # Same reasoning as community_verdict_manager just above: needs only
    # hass, nothing else holds a reference into it, so no setter/callback
    # wiring needed here either. Constructed before InstallManager below,
    # which does read it (a valid access token for its own proactive
    # hacs.json lookups, min_ha_version_fetch.py), same "needs this in hand
    # before construction, not wired in after" reasoning as rollout_manager
    # just below.
    github_auth_manager = GitHubAuthManager(hass, entry.entry_id)
    # Same reasoning again: needs only hass, read by websocket_api.py's own
    # verdict_for_version handler, written by its vote handler.
    my_votes_manager = MyVotesManager(hass)
    # Same reasoning again: needs only hass, read by websocket_api.py's own
    # new voter_stats handler, direct user feedback, 2026-11-27.
    voter_stats_manager = VoterStatsManager(hass)
    # Same community_verdict_manager precedent again: needs only hass, the
    # coordinator takes a reference to it (synchronous peek during its own
    # bulk scan, same as community_verdict_manager).
    firmware_version_manager = FirmwareVersionManager(hass)
    # Constructed before the coordinator below (moved up from right after
    # it, 2026-11-25): the coordinator's own periodic self-healing retry
    # for a firmware-version submission needs a way to ask "which entities
    # installed something recently", and install_log.py's own
    # entity_ids_installed_since is the only place that fact lives at all.
    # Needs nothing but its own constructor (plain in-memory dicts, no
    # Store, see its own module docstring) -- constructed before InstallLog
    # below, which takes a reference to it (reuses whatever this already
    # holds for an entity's current pending update, right as that update
    # gets installed, instead of re-fetching identical content a second
    # time).
    release_notes_cache = ReleaseNotesCache()
    install_log = InstallLog(hass, release_notes_cache)
    coordinator = UpdateManagerCoordinator(
        hass,
        rules,
        excluded_entities_from_options(options),
        community_verdict_manager,
        schedule_from_options(options),
        whitelisted_entities_from_options(options),
        firmware_version_manager=firmware_version_manager,
        github_auth_manager=github_auth_manager,
        recent_install_entity_ids_provider=lambda: install_log.entity_ids_installed_since(
            dt_util.utcnow() - FIRMWARE_SUBMISSION_RECENT_INSTALL_WINDOW
        ),
    )
    # Constructed before InstallManager/StagingSkipManager: both take a
    # reference to it (see rollout_manager.py's own docstring: gates every
    # install dispatch, and staging_skip.py hides a queued entry the same
    # way it already hides a plain "waiting" one).
    notify_settings = notify_settings_from_options(options)
    rollout_manager = RolloutManager(hass, coordinator, entry.entry_id, notify_settings)
    release_notes_prefetcher = ReleaseNotesPrefetcher(hass, coordinator, release_notes_cache)
    install_manager = InstallManager(
        hass, coordinator, auto_install_rules_from_options(options), rollout_manager, github_auth_manager, notify_settings
    )
    staging_skip_manager = StagingSkipManager(hass, coordinator, rollout_manager)
    # The reverse direction: only wireable once install_manager exists, see
    # rollout_manager.py's own set_recently_executed_setter docstring for
    # why this is a setter/callback rather than a constructor argument on
    # either side (avoids an import cycle between the two modules).
    rollout_manager.set_recently_executed_setter(install_manager.mark_recently_executed)
    # Same reasoning again: coordinator.py's own periodic self-healing
    # recheck retries a "failed" AI safety check too now (direct user
    # feedback, 2026-11-27), see its own set_retry_failed_ai_checks
    # docstring.
    coordinator.set_retry_failed_ai_checks(install_manager.async_retry_missing_ai_checks)
    # Same reasoning again, see coordinator.py's own set_backfill_real_versions
    # docstring: an already-logged History entry's own from/to real firmware
    # version is now also backfilled on every periodic recheck, not just a
    # manual refresh click.
    coordinator.set_backfill_real_versions(install_log.async_backfill_real_versions)
    # Same reasoning again, see coordinator.py's own set_backfill_addon_display
    # docstring: a known app's own already-logged History entries now also
    # get their display versions backfilled on every periodic recheck, not
    # just a manual refresh click.
    coordinator.set_backfill_addon_display(install_log.async_backfill_addon_display)
    # Same reasoning, see rollout_manager.py's own set_failure_handler
    # docstring: a queued entry's install can fail too, once this module is
    # the one dispatching it, and it needs the exact same cleanup/
    # notification install_manager.py's own non-queued path already has --
    # two separate handlers since a queued entry can be either auto-install's
    # own doing or a manual click that simply had to wait its turn.
    rollout_manager.set_failure_handler(install_manager.handle_install_failure)
    rollout_manager.set_manual_failure_handler(install_manager.handle_manual_install_failure)
    # Same reasoning again, see rollout_manager.py's own set_postponed_handler
    # docstring: a queued install can also hit the "needs a newer HA Core"
    # case the two non-queued paths already handle via async_mark_postponed.
    rollout_manager.set_postponed_handler(install_manager.async_mark_postponed)
    # Same reasoning again, see rollout_manager.py's own set_install_dispatcher
    # docstring: a queued install's actual update.install call needs the same
    # shared lock install_manager.py's own non-queued path already dispatches
    # through, so two installs from different Zigbee networks/tiers never hit
    # HACS's own shared-backup-directory race.
    rollout_manager.set_install_dispatcher(install_manager.async_dispatch_install)
    # The single shared master-enabled flag (see coordinator.py's own
    # set_master_enabled) -- set once, here, before either manager's
    # async_start() runs; both read it directly off the coordinator from
    # then on, no separate copy of their own to keep in sync.
    coordinator.set_master_enabled(bool(options.get(CONF_ENABLED, True)))
    # Wired up before coordinator.async_start()'s own initial bulk scan
    # below, not after -- so even the very first refresh of an entity
    # already skipped by us (e.g. a restart with an existing skip in
    # place) correctly reads as "postponed", not "skipped", from the
    # start.
    coordinator.set_own_skip_checker(staging_skip_manager.is_own_skip)
    # Same reasoning/ordering as set_own_skip_checker just above, see
    # coordinator.py's own set_postponed_checker/self._is_postponed
    # comments.
    coordinator.set_postponed_checker(lambda entity_id: install_manager.postponed_for(entity_id) is not None)

    # staging_skip_manager.async_load() awaited on its own, *before*
    # coordinator.async_start() -- found live (well, found by review, not
    # yet live): wiring the checker above doesn't actually guarantee its
    # data is ready. coordinator.async_start()'s bulk-scan loop calls
    # _async_refresh_one for its first entity with no `await` beforehand,
    # so if that first entity happens to be one this module auto-skipped
    # in a previous run, is_own_skip would run against a still-empty
    # self._skipped (async_load() hadn't even started yet inside the same
    # asyncio.gather) and misclassify it as a genuine user skip. A single
    # Store read is cheap -- not worth serializing the other three (the
    # coordinator's own staggered bulk scan is the actual slow part on a
    # large instance) behind it too.
    await staging_skip_manager.async_load()
    # install_log.async_load(), community_verdict_manager.async_load(), and
    # now install_manager.async_load() too must all finish before
    # coordinator.async_start(): install_log for the reason given at
    # _on_install's own registration further down, community_verdict_manager
    # because coordinator.py's own _async_cache_active reads
    # CommunityVerdictManager.peek_cached_verdict/peek_cached_trusted_vote
    # synchronously, straight from its in-memory cache, during the bulk
    # scan async_start() itself runs. Found by code review, 2026-07-27:
    # gathering it concurrently with async_start() again (an earlier
    # efficiency fix) reintroduced exactly the kind of race this whole
    # split was meant to avoid, just for a different manager: whichever
    # entities the scan reaches before this Store read resolves would
    # silently get None/empty community-verdict data for a moment, even
    # though a persisted cache exists on disk. install_manager joined this
    # same group for the exact same reason, found by code review,
    # 2026-11-03: set_postponed_checker above reads install_manager's own
    # self._postponed synchronously, same as set_own_skip_checker reads
    # staging_skip_manager's, so its own data needs to already be loaded
    # by the time coordinator.async_start()'s bulk scan reaches its first
    # already-postponed entity too, not still mid-gather with it.
    # rollout_manager/github_auth_manager still have no such ordering
    # dependency and stay gathered together with coordinator.async_start()
    # itself further down. integration fetched alongside the others here
    # purely for efficiency (see this gather's own docstring above for why
    # install_log/community_verdict_manager/install_manager specifically
    # can't just join coordinator.async_start()'s own gather further down):
    # fetching the manifest.json version has no ordering dependency on
    # anything else at all, so it's free to run concurrently with them.
    # firmware_version_manager joins this same group for the identical
    # community_verdict_manager reason: coordinator.py's own bulk scan peeks
    # its cache synchronously too.
    _, _, _, integration, _ = await asyncio.gather(
        install_log.async_load(),
        community_verdict_manager.async_load(),
        install_manager.async_load(),
        async_get_integration(hass, DOMAIN),
        firmware_version_manager.async_load(),
    )
    coordinator.set_integration_version(str(integration.version))

    @callback
    def _on_install(entity_id: str, old_version: str, new_version: str, new_state: State, retroactive: bool) -> None:
        # Evaluated synchronously, right here, not inside the task below:
        # was_auto_installed() consumes (pops) install_manager's own record
        # of what it just dispatched, so it must be read at the moment this
        # callback fires, not whenever the scheduled task happens to run.
        # Same reasoning for reading coordinator.cache here rather than
        # inside the task: verified live 2026-07-23, this install-listener
        # fires synchronously from coordinator.py's own _handle_state_changed,
        # strictly before its own cache recompute (a separate, scheduled
        # task) has a chance to run, so this entity's cache entry still
        # reflects the version that just finished installing, in particular
        # its own available_since.
        context = install_manager.was_auto_installed(entity_id, new_version)
        reason = context.reason if context else None
        trusted_voter_usernames = context.trusted_voter_usernames if context else None
        announced_at = context.announced_at.isoformat() if context and context.announced_at else None
        # "manual" vs "external" (found live, 2026-08-18, confirmed against
        # three real cases in Home Assistant's own Logbook before building
        # this: a genuine human-triggered install always carries a
        # resolvable context.user_id, propagated synchronously from the
        # update.install service call all the way to this exact state,
        # confirmed against core.py's own source too, not guessed. "external"
        # itself only ever means that -- no observed update.install call to
        # attribute this to -- not a confirmed fact about where the install
        # actually happened (2026-11-09: a real case, reimporting a blueprint
        # through Home Assistant's own blueprint UI, looks identical here to
        # an entity genuinely self-updating outside Home Assistant entirely,
        # like a UniFi switch's own auto-update; neither ever goes through
        # that service call, so user_id is always empty for both). The UI
        # (panel/update-manager-panel.js's own installMethodText, the notify
        # Blueprint's own "Update installed" message) only ever shows this as
        # the absence of a known method, never a specific claim about one.
        # Only checked once "auto" (our own dispatch) is already ruled out:
        # install_manager.py's own service calls have no user_id either
        # (backend code, not a logged-in session), which would otherwise
        # misread as "external" too.
        #
        # Prefers rollout_manager.py's own was_manually_requested record
        # (this project's own, not time-limited memory of who actually
        # clicked, see that method's own docstring) over
        # new_state.context.user_id: Home Assistant only honors a service
        # call's Context for a state write made within 5 seconds of that
        # call (homeassistant/helpers/entity.py's own
        # CONTEXT_RECENT_TIME_SECONDS), and a real install (a HACS download,
        # a firmware flash) almost always takes longer than that.
        # new_state.context.user_id stays the fallback for any install this
        # project didn't itself dispatch through rollout_manager.py (a
        # script or automation calling update.install directly, missed by
        # __init__.py's own global EVENT_CALL_SERVICE listener for some
        # reason) or one that genuinely finished within that 5-second
        # window.
        #
        # was_manually_requested itself returns (found, user_id), not just
        # user_id: an automation or Blueprint action rarely carries an
        # attributable user even for a real, observed update.install call,
        # so a bare, possibly-None user_id can't tell that apart from no
        # record at all. Only the found flag decides "manual" here, exactly
        # the gap that misread a notify-Blueprint install as "External".
        #
        # A previous attempt at this exact fix was reverted, 2026-08-25,
        # direct user feedback, on suspicion it had caused a
        # real ESPHome install to go missing from History entirely rather
        # than merely misattributed. That suspicion turned out to be wrong:
        # the real cause was coordinator.py's own _within_startup_grace
        # suppressing a live, real transition shortly after a restart,
        # unrelated to this code, confirmed live with targeted debug
        # logging and fixed there instead (see that method's own docstring).
        # Reapplied here once that was confirmed.
        #
        # `retroactive` (found by code review, 2026-08-18): a transition
        # first noticed by coordinator.py's own startup sweep or periodic
        # recheck reads whatever the *current* state happens to be, at a
        # moment with no guaranteed relationship to when the install
        # actually happened (possibly across a restart). Neither
        # was_manually_requested nor new_state.context.user_id can be
        # trusted there either, so this is as unconfirmed as install_method
        # ever gets -- "external" exactly, now that that value means "not
        # confirmed", not "confirmed to have happened somewhere else"
        # (2026-11-09, see this function's own comment on "manual" vs
        # "external" below). Used to default to "manual" instead, back when
        # "external" still carried that stronger, wrong implication.
        # Whether this is a dispatch this project's own panel genuinely
        # requested, not just one install_method happens to label "manual"
        # via the looser, unconfirmed context.user_id fallback, nor even
        # one was_manually_requested itself found a record for: that record
        # also matches an install Home Assistant's own native more-info
        # dialog dispatched (note_external_install_request's own wildcard
        # entry, see was_manually_requested's own docstring), which this
        # project never actually controlled the backup flag for. See
        # install_log.py's own backup_used docstring for why that
        # distinction matters.
        dispatched_via_panel = False
        if context is not None:
            install_method = "auto"
        else:
            # was_manually_requested's own record now survives a restart
            # (2026-11-10, see rollout_manager.py's own _recently_manual
            # comment), so it's worth checking even here: Home Assistant
            # Core's own update is the prime retroactive case (it always
            # restarts itself to finish), and pressing Install/Update All
            # for it is exactly the kind of request this record exists to
            # remember past that restart. new_state.context.user_id is
            # still never trusted for a retroactive transition though (see
            # this function's own comment above): a moment with no
            # guaranteed relationship to when the install actually
            # happened can't tell a genuine recent context from a stale
            # leftover one.
            requested, _, dispatched_via_panel = rollout_manager.was_manually_requested(entity_id, new_version)
            install_method = "manual" if requested or (not retroactive and new_state.context.user_id) else "external"
        cached = coordinator.cache.get(entity_id)
        available_since_from_cache = cached.get("available_since") if cached else None
        version_available_since_from_cache = cached.get("version_available_since") if cached else None
        # Same "cache already has the right value, read it synchronously
        # before the recompute" reasoning as available_since_from_cache just
        # above -- whatever's already known at this exact moment, never
        # retroactively backfilled later if a real string becomes known
        # only afterward (see install_log.py's own docstring for that
        # scope decision). old_version/new_version are this entity's own
        # from/to, matching cached's own installed_version_real (the
        # version just left behind) / latest_version_real (the version just
        # installed, if its real string happened to already be known).
        from_version_real = cached.get("installed_version_real") if cached else None
        to_version_real = cached.get("latest_version_real") if cached else None
        # Same "read it synchronously, right here" reasoning as
        # available_since_from_cache above, for release_notes_cache.py's own
        # `pending` slot: that slot is evicted the moment this entity leaves
        # coordinator.cache (release_notes_prefetch.py's own _on_recompute,
        # fired by the very same recompute this install-listener fires
        # strictly before, see this function's own opening comment) -- a
        # read inside install_log.py's own scheduled _async_log_install task
        # below would arrive after that eviction has already happened,
        # finding nothing, every time. pop_pending doubles as this entity's
        # own eviction from `pending` regardless of whether the match below
        # succeeds (it just stopped being pending either way), so no second,
        # separate eviction is needed for this exact entity on top of it.
        prefetched_release_notes = release_notes_cache.pop_pending(entity_id, old_version, new_version)
        # Same reasoning, for a known add-on's own display versions
        # (addon_upstream_repos.py's own table) -- always present on a cache
        # entry that has one (coordinator.py's own _addon_display_versions
        # never returns None), so this is None here only when cached itself
        # is None (a retroactive install, same as every other field above).
        from_version_display = cached.get("installed_version_display") if cached else None
        to_version_display = cached.get("latest_version_display") if cached else None

        async def _async_log_install() -> None:
            # Live transition: coordinator.cache already has the right
            # available_since (this listener fires before cache's own
            # recompute, see this function's own opening comment), so the
            # synchronous read above is already correct and this never
            # needs the async fallback below. A retroactive install's own
            # cache entry has just been rebuilt from scratch after the
            # restart though, with no available_since in it yet. Found by
            # review, 2026-11-10: the persisted store behind
            # coordinator._async_get_available_since (unlike coordinator.cache,
            # it survives a restart intact) still knows it, so fall back
            # to that instead of logging this field blank for every
            # retroactively-detected install (Home Assistant Core chief
            # among them, since it always restarts itself to finish).
            available_since = available_since_from_cache
            version_available_since = version_available_since_from_cache
            # Corrected for Core the same way coordinator.py's own cache
            # already is, see release_url_for_entity's own docstring.
            # Computed once here, reused below for the History entry's own
            # release_url too, rather than redoing the same lookup twice.
            corrected_release_url = release_url_for_entity(hass, entity_id, new_state.attributes.get("release_url"), new_version)
            if available_since is None and retroactive:
                # Same size coordinator.py's own _async_cache_active derives
                # for a live transition (see that method's own comment):
                # _async_get_available_since needs it to know whether this
                # retroactive jump is itself a new, bigger risk or still
                # covered by whatever max_size was already anchored.
                known_prerelease = coordinator._known_prerelease(corrected_release_url, new_version)
                size = classify_version_size(old_version, new_version, known_prerelease=known_prerelease)
                since = await coordinator._async_get_available_since(entity_id, new_version, size, known_prerelease=known_prerelease)
                available_since = since.anchor.isoformat()
                version_available_since = since.version_since.isoformat()
            await install_log.async_log_install(
                entity_id,
                old_version,
                new_version,
                # A History entry's own release_url is captured once, right
                # here, and never revisited, so getting this right at
                # logging time matters even more than for the live cache:
                # there's no later recompute to fix a wrong value.
                release_url=corrected_release_url,
                supported_features=new_state.attributes.get("supported_features", 0),
                install_method=install_method,
                dispatched_via_panel=dispatched_via_panel,
                auto_install_reason=reason,
                trusted_voter_usernames=trusted_voter_usernames,
                announced_at=announced_at,
                available_since=available_since,
                version_available_since=version_available_since,
                from_version_real=from_version_real,
                to_version_real=to_version_real,
                from_version_display=from_version_display,
                to_version_display=to_version_display,
                prefetched_release_notes=prefetched_release_notes,
            )

        hass.async_create_task(_async_log_install())
        # Same "this is the one unified place an install is confirmed done"
        # reasoning as the EVENT_INSTALLED fire right below -- feeds the
        # Settings > Notifications "Installed updates" Sidebar notification
        # (install_manager.py's own self._recently_installed), auto or
        # manual, retroactive or live alike.
        install_manager.record_installed(entity_id, old_version, new_version)
        # See const.py's own EVENT_ANNOUNCED docstring for the events
        # design overall. Fired for every completed install, auto or
        # manual alike -- same "this is the one unified place an install
        # is confirmed done" reasoning install_log.py's own entry above
        # already relies on, not a second, separately-tracked notion of
        # "installed".
        hass.bus.async_fire(
            EVENT_INSTALLED,
            {
                "entity_id": entity_id,
                "from_version": old_version,
                "to_version": new_version,
                "auto_installed": context is not None,
                "install_method": install_method,
                "auto_install_reason": reason,
                "trusted_voter_usernames": trusted_voter_usernames or [],
            },
        )

    # Registered, and install_log's own persisted entries loaded above,
    # *before* coordinator.async_start() below -- changed 2026-07-27:
    # that call's own bulk scan can now retroactively fire this exact
    # listener, synchronously, inline, for an install that completed
    # entirely while HA was down (see coordinator.py's own
    # _check_and_advance_installed_baseline), not only from a later live
    # state_changed event like before. install_log.async_load() had to be
    # pulled out of the gather below and awaited on its own first for this
    # reason: if it hadn't finished loading yet, _on_install's own
    # async_log_install would append to (and then save) an empty in-memory
    # list, silently wiping out every previously-logged install.
    coordinator.async_add_install_listener(_on_install)

    @callback
    def _on_install_check_firmware_version(
        entity_id: str, old_version: str, new_version: str, new_state: State, retroactive: bool
    ) -> None:
        # Separate listener, not folded into _on_install above: a genuinely
        # different concern (community-votes submission, not this
        # project's own install_log/notifications), same "add a listener,
        # don't grow the existing one" reasoning async_add_install_listener
        # already supports several of. Fires for a retroactive (restart-
        # detected) completion too, same as _on_install itself -- a Zigbee
        # device's own install never actually needs a restart to finish,
        # so this case is rare here, but harmless either way.
        #
        # Captured synchronously, same "cache already has the right value,
        # read it before the recompute" reasoning as _on_install's own
        # from_version_real just above (this listener fires before cache's
        # own recompute too) -- old_version's own real string, if already
        # known, passed through so the submission check can tell a
        # genuinely new real version apart from Zigbee2MQTT's own stuck
        # sw_version simply repeating what it already reported for
        # old_version, even on this model's very first-ever submission
        # (when the shared table alone would have nothing yet to catch
        # that against, see async_check_firmware_version_submission's own
        # docstring).
        cached = coordinator.cache.get(entity_id)
        old_version_real = cached.get("installed_version_real") if cached else None
        hass.async_create_task(
            coordinator.async_check_firmware_version_submission(entity_id, old_version, old_version_real)
        )

    coordinator.async_add_install_listener(_on_install_check_firmware_version)

    def _apply_entity_rename(old_entity_id: str, new_entity_id: str) -> None:
        """Relabels every persisted/live entity_id reference this
        integration holds, across 5 of its stateful managers, after a
        real HA entity registry rename -- found live, 2026-08-18: every one
        of this integration's own storage keys is keyed directly by
        entity_id, and a rename silently orphaned all of it (history, skip/
        vote/verdict state, in-flight rollout/stall tracking) with no
        repair mechanism. Two managers need no call here: MyVotesManager
        (keyed by jump_key, version/identity derived, never entity_id) and,
        since 2026-12-22, StagingSkipManager too (migrated to unique_id
        keys, see staging_skip.py's own _stable_key -- a rename never
        changes that, so there's nothing left to relabel).

        Deliberately synchronous, called directly from
        _on_entity_registry_updated's own @callback instead of scheduled
        as `hass.async_create_task(...)` -- found live, issue #28,
        2026-12-20: scheduling this as a separate task left a window where
        something else could react to the entity's own new state (itself
        arriving almost immediately after a rename) before this had a
        chance to run, and misread the *old* entity_id -- already gone
        from the registry by then, a rename is itself synchronous -- as
        that entity having been removed for good, dropping its own record
        on the spot before there was anything left here to relabel. Each
        of the remaining managers' own async_rename_entity is
        correspondingly synchronous too now, for exactly the same reason."""
        install_log.async_rename_entity(old_entity_id, new_entity_id)
        community_verdict_manager.async_rename_entity(old_entity_id, new_entity_id)
        coordinator.async_rename_entity(old_entity_id, new_entity_id)
        install_manager.async_rename_entity(old_entity_id, new_entity_id)
        rollout_manager.async_rename_entity(old_entity_id, new_entity_id)
        # excluded_entities lives in the config entry's own options (a
        # user's Settings-tab picker choice), not in one of the Store-backed
        # managers above -- found by code review, 2026-08-18: without this,
        # a rename silently dropped the entity out of its own auto-install
        # exclusion, re-enabling auto-install for it without the user ever
        # touching that setting. Persisted through entry.options (not
        # coordinator.excluded_entities directly) so it goes through the
        # exact same apply path every other options change already does --
        # update_listener -> async_apply_options -> coordinator.async_update_rules.
        excluded = list(entry.options.get(CONF_EXCLUDED_ENTITIES, []))
        whitelisted = list(entry.options.get(CONF_WHITELISTED_ENTITIES, []))
        new_options = dict(entry.options)
        changed = False
        if old_entity_id in excluded:
            new_options[CONF_EXCLUDED_ENTITIES] = [new_entity_id if e == old_entity_id else e for e in excluded]
            changed = True
        # Same reasoning as excluded_entities above, same rename event --
        # whitelisted_entities lives in the exact same config-entry-options
        # shape, added 2026-10-10.
        if old_entity_id in whitelisted:
            new_options[CONF_WHITELISTED_ENTITIES] = [
                new_entity_id if e == old_entity_id else e for e in whitelisted
            ]
            changed = True
        if changed:
            hass.config_entries.async_update_entry(entry, options=new_options)

    @callback
    def _on_entity_registry_updated(event) -> None:
        action = event.data.get("action")
        entity_id = event.data["entity_id"]
        if action == "remove" and entity_id.startswith("update.") and entity_id in coordinator.cache:
            # Reacts immediately to the registry's own authoritative removal
            # event, rather than waiting for coordinator.py's own periodic
            # recheck (up to _RECHECK_INTERVAL stale, 15 minutes) to notice
            # the same thing -- found by /code-review, 2026-12-02. Still not
            # a replacement for that periodic sweep (see
            # async_prune_removed_entities's own docstring, issue #20): this
            # one event, like the live state_changed one it already layers
            # on top of, can itself still be missed, so the periodic sweep
            # stays as the self-healing backstop for whatever either of
            # these ever drops.
            hass.async_create_task(coordinator._async_refresh_one(entity_id))
            return
        # old_entity_id is only present on the event when entity_id itself
        # changed, not on a plain name/area edit -- confirmed against real
        # homeassistant/helpers/entity_registry.py source, so this can't
        # misfire on an unrelated registry update.
        old_entity_id = event.data.get("old_entity_id")
        if action != "update" or not old_entity_id:
            return
        new_entity_id = entity_id
        if not new_entity_id.startswith("update."):
            return
        _apply_entity_rename(old_entity_id, new_entity_id)

    entry.async_on_unload(
        hass.bus.async_listen(er.EVENT_ENTITY_REGISTRY_UPDATED, _on_entity_registry_updated)
    )

    @callback
    def _on_update_install_call(event: Event) -> None:
        # Every update.install call, not just this project's own, see
        # rollout_manager.py's own note_external_install_request docstring
        # for why this needs to exist at all: an install started from Home
        # Assistant's own native more-info dialog never goes through this
        # project's own panel/rollout_manager at all, so that path alone
        # has no way to record who asked. Fired with the real calling
        # Context already attached (confirmed against Home Assistant's own
        # real source, homeassistant/core.py's own async_call: this event
        # fires before the service handler itself even runs), so
        # event.context.user_id is exactly the same fact
        # new_state.context.user_id would carry for the first 5 seconds,
        # just captured immediately instead of racing that window.
        if event.data.get(ATTR_DOMAIN) != "update" or event.data.get(ATTR_SERVICE) != "install":
            return
        entity_ids = event.data.get(ATTR_SERVICE_DATA, {}).get(ATTR_ENTITY_ID)
        if isinstance(entity_ids, str):
            entity_ids = [entity_ids]
        for entity_id in entity_ids or []:
            rollout_manager.note_external_install_request(entity_id, event.context.user_id)

    entry.async_on_unload(hass.bus.async_listen(EVENT_CALL_SERVICE, _on_update_install_call))

    # The remaining loads have no such ordering dependency on
    # coordinator.async_start(). Gathered together with it, not awaited
    # in front of it, so they still overlap with the coordinator's own
    # slow, staggered bulk scan the same way they did before install_log/
    # community_verdict_manager/install_manager needed to move out on their
    # own above.
    await asyncio.gather(
        coordinator.async_start(),
        rollout_manager.async_load(),
        github_auth_manager.async_load(),
        my_votes_manager.async_load(),
        voter_stats_manager.async_load(),
    )
    install_manager.async_start()
    staging_skip_manager.async_start(bool(options.get(CONF_HIDE_POSTPONED, True)))
    rollout_manager.async_start()
    release_notes_prefetcher.async_start()
    # Settings > Notifications' own Activity and Phone halves -- the
    # Sidebar half is already live by this point too, gated directly
    # inside install_manager/rollout_manager (see async_apply_options
    # below, which both of this function's own calls already route
    # through). notify_settings is the same shared dict already passed to
    # install_manager/rollout_manager above (now also carrying the 5
    # Phone booleans, see const.py's own DEFAULT_NOTIFY_SETTINGS) --
    # reused, not recomputed, same object all three managers read.
    notification_dispatcher = NotificationDispatcher(
        hass, coordinator, install_manager, rollout_manager, entry.entry_id, notify_settings, notify_targets_from_options(options)
    )
    notification_dispatcher.async_start()

    # Registered right here, the moment all five managers above have
    # actually started (not at the very end of this function) -- found by
    # review, 2026-12-22: everything below this point (device registry,
    # websocket/service/panel setup, async_forward_entry_setups) can still
    # raise, and used to leave these five managers' own listeners/timers
    # completely unregistered for cleanup until then. A raise in any of
    # that (e.g. a transient ConfigEntryNotReady from a platform) used to
    # exit this function with nothing to undo them; Home Assistant's own
    # automatic retry then built a brand-new set of managers on top of the
    # still-running leaked ones, compounding on every retry for the life
    # of the process.
    entry.async_on_unload(coordinator.async_stop)
    entry.async_on_unload(install_manager.async_stop)
    entry.async_on_unload(staging_skip_manager.async_stop)
    entry.async_on_unload(rollout_manager.async_stop)
    entry.async_on_unload(release_notes_prefetcher.async_stop)
    entry.async_on_unload(notification_dispatcher.async_stop)

    entry.runtime_data = UpdateManagerData(
        coordinator=coordinator,
        install_log=install_log,
        install_manager=install_manager,
        staging_skip_manager=staging_skip_manager,
        rollout_manager=rollout_manager,
        community_verdict_manager=community_verdict_manager,
        release_notes_cache=release_notes_cache,
        github_auth_manager=github_auth_manager,
        my_votes_manager=my_votes_manager,
        firmware_version_manager=firmware_version_manager,
        voter_stats_manager=voter_stats_manager,
        notification_dispatcher=notification_dispatcher,
        integration_version=str(integration.version),
    )

    # A single virtual device for every one of this integration's own
    # entities to attach to (see device.py's own docstring) -- registered
    # explicitly here (rather than relying on whichever entity happens to
    # be set up first) so it exists before any platform below creates an
    # entity that references it.
    device_registry = dr.async_get(hass)
    # async_get_or_create_from_info, not **update_manager_device_info(entry)
    # -- found live, 2026-12-04, from HA's own deprecation warning:
    # DeviceInfo moved from a TypedDict to a real dataclass, and dict-style
    # unpacking (which its own compatibility shim still allows today) is
    # deprecated, removed in 2027.12 (see contributors.home-assistant.io/
    # blog/2026/11/19/device-info-mapping). That post's own recommended fix
    # is this method (taking the DeviceInfo object directly), not
    # `.as_dict()` -- as_dict() avoids the warning too, but is meant for
    # serializing a DeviceInfo (Store/event data/WebSocket), not for
    # registering one.
    device_registry.async_get_or_create_from_info(
        config_entry_id=entry.entry_id, device_info=update_manager_device_info(entry)
    )
    _migrate_enabled_switch_entity_id(hass)

    async_setup_websocket_api(hass)
    async_setup_services(hass)
    await async_register_update_manager_panel(hass)

    await hass.config_entries.async_forward_entry_setups(entry, PLATFORMS)
    entry.async_on_unload(entry.add_update_listener(update_listener))
    return True


async def async_unload_entry(hass: HomeAssistant, entry: UpdateManagerConfigEntry) -> bool:
    # Reset on success, found by code review, 2026-07-29: unlike the old
    # hass.data.pop(DOMAIN, None) this replaced, nothing was clearing
    # runtime_data itself back to None after an unload. websocket_api.py's
    # own _get_entry resolves the entry via hass.config_entries.async_entries,
    # which returns it regardless of load state, so _get_data would still
    # return the stale, already-stopped UpdateManagerData from before the
    # unload instead of None -- any websocket call arriving during that
    # window (e.g. from a panel tab left open) would silently operate on
    # managers whose own async_stop already ran, instead of hitting the
    # "not set up" guard every handler already has for the genuinely
    # pre-setup case.
    unloaded = await hass.config_entries.async_unload_platforms(entry, PLATFORMS)
    if unloaded:
        entry.runtime_data = None
    return unloaded


async def update_listener(hass: HomeAssistant, entry: UpdateManagerConfigEntry) -> None:
    """Applies newly-saved settings in place, not via a full entry reload
    (changed 2026-07-16): a rules-only change doesn't need the coordinator's
    cache rebuilt from scratch (a multi-second, recorder-querying bulk
    scan) -- found live, the Updates/History tabs briefly went empty after
    every settings save while the old reload-based approach was rebuilding
    it from nothing. Shares its actual application logic with
    websocket_api.py's own save_settings handler (async_apply_options) --
    see that function's own docstring."""
    await async_apply_options(hass, dict(entry.options))
