from __future__ import annotations

import asyncio
import contextlib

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

# See setup_complete in async_setup_entry.
_SETUP_WAIT_FOR_INSTALL_LOG = 120

_ENABLED_SWITCH_UNIQUE_ID = f"{DOMAIN}_enabled"
_ENABLED_SWITCH_NEW_ENTITY_ID = "switch.update_manager"


def _migrate_enabled_switch_entity_id(hass: HomeAssistant) -> None:
    """One-time rename of the master switch's entity_id from
    switch.update_manager_enabled to switch.update_manager, now that it is
    the device's unnamed main entity.

    unique_id stays _ENABLED_SWITCH_UNIQUE_ID. An existing entity_id doesn't
    follow a name change by itself, so older installs would keep the old id;
    renaming the same registry row keeps customizations and statistics
    attached.

    Safe on every startup: a no-op once the old entity_id is gone."""
    registry = er.async_get(hass)
    old_entity_id = registry.async_get_entity_id("switch", DOMAIN, _ENABLED_SWITCH_UNIQUE_ID)
    if old_entity_id is None or old_entity_id == _ENABLED_SWITCH_NEW_ENTITY_ID:
        return
    if registry.async_get(_ENABLED_SWITCH_NEW_ENTITY_ID) is not None:
        # Something else already has the new id; never overwrite an unrelated
        # entity for a cosmetic rename.
        return
    registry.async_update_entity(old_entity_id, new_entity_id=_ENABLED_SWITCH_NEW_ENTITY_ID)


# Old option key to new one, for the "big" to "large" size rename.
_OLD_TO_NEW_OPTION_KEYS = {
    "big_wait_days": CONF_LARGE_WAIT_DAYS,
    "big_auto_install": CONF_LARGE_AUTO_INSTALL,
}


def _migrate_large_size_option_keys(hass: HomeAssistant, entry: UpdateManagerConfigEntry) -> None:
    """One-time rename of the two option keys for the former "big" size, now
    "large", so a saved choice isn't silently lost. Only the keys change; a
    no-op once the old keys are gone. Must run before `options =
    dict(entry.options)` below."""
    options = dict(entry.options)
    changed = False
    for old_key, new_key in _OLD_TO_NEW_OPTION_KEYS.items():
        if old_key in options:
            # setdefault, so an existing value under the new key is never
            # overwritten.
            options.setdefault(new_key, options.pop(old_key))
            changed = True
    if changed:
        hass.config_entries.async_update_entry(entry, options=options)


# Core, Supervisor and OS update entities, the default members of
# excluded_entities (see coordinator.py's _is_excluded_from_auto_install).
# Users can remove them to allow auto-install (#6).
_DEFAULT_EXCLUDED_ENTITIES = (
    "update.home_assistant_core_update",
    "update.home_assistant_supervisor_update",
    "update.home_assistant_operating_system_update",
)


_EXCLUDED_ENTITIES_MIGRATED_FLAG = "default_excluded_entities_seeded"


def _migrate_default_excluded_entities(hass: HomeAssistant, entry: UpdateManagerConfigEntry) -> None:
    """One-time seed for fresh installs and for upgrades from before this
    list existed.

    Tracked with a flag in entry.data, because CONF_EXCLUDED_ENTITIES is
    present in options as soon as settings were ever saved (often as []), so
    its absence says nothing. The three entity_ids are merged into what's
    saved, keeping existing exclusions."""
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
    # Set before coordinator.async_start()'s first scan; async_apply_options
    # updates it on every save.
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
    # Only needs hass; read by the voter_stats websocket handler.
    voter_stats_manager = VoterStatsManager(hass)
    # Same community_verdict_manager precedent again: needs only hass, the
    # coordinator takes a reference to it (synchronous peek during its own
    # bulk scan, same as community_verdict_manager).
    firmware_version_manager = FirmwareVersionManager(hass)
    # Created before the coordinator, whose firmware-version retry asks
    # install_log.py's entity_ids_installed_since, and before InstallLog, which
    # reuses the cache's pending result at install time.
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
    # coordinator.py's periodic recheck also retries a "failed" AI safety check
    # (see set_retry_failed_ai_checks).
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
    # Same reasoning, see rollout_manager.py's set_failure_handler docstring: a
    # queued entry's install can fail too once this module dispatches it, and
    # needs the same cleanup and notification as install_manager.py's
    # non-queued path. Two separate handlers, because a queued entry can come
    # from auto-install or from a manual click that had to wait its turn.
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
    # The shared master-enabled flag (see coordinator.py's set_master_enabled),
    # set before either manager starts; both read it from the coordinator.
    coordinator.set_master_enabled(bool(options.get(CONF_ENABLED, True)))
    # Wired before the first scan, so an entity we skipped earlier reads as
    # "postponed" from the start.
    coordinator.set_own_skip_checker(staging_skip_manager.is_own_skip)
    # Same reasoning/ordering as set_own_skip_checker just above, see
    # coordinator.py's own set_postponed_checker/self._is_postponed
    # comments.
    coordinator.set_postponed_checker(lambda entity_id: install_manager.postponed_for(entity_id) is not None)

    # staging_skip_manager.async_load() is awaited before
    # coordinator.async_start(), because the first scanned entity could be one
    # we auto-skipped and is_own_skip would read an empty store.
    await staging_skip_manager.async_load()
    # install_log, community_verdict_manager, install_manager and
    # firmware_version_manager must finish loading before
    # coordinator.async_start(), because its first scan reads their data
    # synchronously (and may log a retroactive install). rollout_manager and
    # github_auth_manager have no such dependency and start together with the
    # coordinator below. The integration version is fetched here too, purely
    # for efficiency.
    _, _, _, integration, _ = await asyncio.gather(
        install_log.async_load(),
        community_verdict_manager.async_load(),
        install_manager.async_load(),
        async_get_integration(hass, DOMAIN),
        firmware_version_manager.async_load(),
    )
    coordinator.set_integration_version(str(integration.version))

    # Set once services.py has wired get_release_notes. An install found by
    # coordinator.async_start()'s first scan is logged from a task that would
    # otherwise run before that and store its History entry without notes.
    setup_complete = asyncio.Event()

    @callback
    def _on_install(entity_id: str, old_version: str, new_version: str, new_state: State, retroactive: bool) -> None:
        # Evaluated right here, not in the task: was_auto_installed() pops its
        # record, and coordinator.cache still holds the entry for the version
        # just installed, because this listener fires before the cache
        # recompute.
        context = install_manager.was_auto_installed(entity_id, new_version)
        reason = context.reason if context else None
        trusted_voter_usernames = context.trusted_voter_usernames if context else None
        announced_at = context.announced_at.isoformat() if context and context.announced_at else None
        # "manual" means a resolvable context.user_id from an observed
        # update.install call; "external" only means no such call was seen, not
        # where the install happened (a blueprint reimport looks the same as a
        # device updating itself). Checked after "auto" is ruled out, because
        # our own dispatch has no user_id either.
        #
        # rollout_manager.py's was_manually_requested record is preferred over
        # new_state.context.user_id, because HA only attributes a state write
        # to a call's context within 5 seconds (CONTEXT_RECENT_TIME_SECONDS)
        # and real installs take longer. The context stays the fallback for
        # installs we didn't dispatch.
        #
        # was_manually_requested returns (found, user_id), because an
        # automation's call often has no user; only `found` decides "manual".
        #
        # `retroactive`: a transition first seen by the startup sweep or the
        # periodic recheck has no reliable link to when it happened, so it is
        # "external" unless our own record says otherwise.
        #
        # dispatched_via_panel is only True for a dispatch our panel itself
        # sent, not one HA's own dialog sent (see install_log.py's
        # backup_used).
        dispatched_via_panel = False
        if context is not None:
            install_method = "auto"
        else:
            # was_manually_requested survives a restart, so it is checked here
            # too: Core always restarts to finish, which makes it the main
            # retroactive case. new_state.context.user_id is never trusted for
            # a retroactive transition.
            requested, _, dispatched_via_panel = rollout_manager.was_manually_requested(entity_id, new_version)
            install_method = "manual" if requested or (not retroactive and new_state.context.user_id) else "external"
        cached = coordinator.cache.get(entity_id)
        available_since_from_cache = cached.get("available_since") if cached else None
        version_available_since_from_cache = cached.get("version_available_since") if cached else None
        # Read now from the cache, like available_since: the real version
        # strings known at this moment (installed_version_real for the version
        # left behind, latest_version_real for the new one). They are not
        # backfilled here.
        from_version_real = cached.get("installed_version_real") if cached else None
        to_version_real = cached.get("latest_version_real") if cached else None
        # Read now: release_notes_cache.py's `pending` slot is evicted by the
        # recompute this listener runs before, so the install-log task would
        # find nothing. pop_pending also evicts it.
        prefetched_release_notes = release_notes_cache.pop_pending(entity_id, old_version, new_version)
        # A known add-on's display versions; None only when cached is None (a
        # retroactive install).
        from_version_display = cached.get("installed_version_display") if cached else None
        to_version_display = cached.get("latest_version_display") if cached else None

        async def _async_log_install() -> None:
            # On a live transition the cache already holds available_since.
            # After a restart the rebuilt entry doesn't, so the persisted store
            # behind coordinator._async_get_available_since supplies it.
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
            if not setup_complete.is_set():
                # Bounded, so a failed setup still logs the entry, without
                # notes, as before.
                with contextlib.suppress(TimeoutError):
                    await asyncio.wait_for(setup_complete.wait(), _SETUP_WAIT_FOR_INSTALL_LOG)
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
        # Feeds the "Installed updates" Sidebar notification
        # (install_manager.py's self._recently_installed), for every completed
        # install.
        install_manager.record_installed(entity_id, old_version, new_version)
        # Fired for every completed install, auto or manual (see const.py's
        # EVENT_ANNOUNCED for the event design).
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

    # Registered, with install_log loaded, before coordinator.async_start(),
    # whose first scan can fire this listener for an install that finished
    # while HA was down. Logging into a not yet loaded log would wipe the saved
    # entries.
    coordinator.async_add_install_listener(_on_install)
    # Settings > Notifications' Activity and Phone halves. notify_settings is
    # the same dict install_manager and rollout_manager already got, now also
    # holding the 5 Phone toggles. Its install listener is registered here
    # for the same reason as _on_install's; the rest starts further down.
    notification_dispatcher = NotificationDispatcher(
        hass, coordinator, install_manager, rollout_manager, entry.entry_id, notify_settings, notify_targets_from_options(options)
    )
    notification_dispatcher.async_listen_installs()

    @callback
    def _on_install_check_firmware_version(
        entity_id: str, old_version: str, new_version: str, new_state: State, retroactive: bool
    ) -> None:
        # A separate listener for community-votes firmware submissions, which
        # also fires for a retroactive completion.
        #
        # old_version's real string is captured now, before the recompute, so
        # the submission check can tell a genuinely new version from
        # Zigbee2MQTT repeating a stale sw_version, even on a model's first
        # submission.
        cached = coordinator.cache.get(entity_id)
        old_version_real = cached.get("installed_version_real") if cached else None
        hass.async_create_task(
            coordinator.async_check_firmware_version_submission(entity_id, old_version, old_version_real)
        )

    coordinator.async_add_install_listener(_on_install_check_firmware_version)

    def _apply_entity_rename(old_entity_id: str, new_entity_id: str) -> None:
        """Moves every entity_id reference this integration stores, across 5
        managers, after a registry rename, so history and state aren't
        orphaned. MyVotesManager (keyed by jump_key) and StagingSkipManager
        (keyed by unique_id) need no call.

        Synchronous, called from _on_entity_registry_updated's callback
        (#28): as a separate task, the entity's new state could arrive first
        and make the old id look removed, dropping its record. Each
        manager's async_rename_entity is synchronous for the same reason."""
        install_log.async_rename_entity(old_entity_id, new_entity_id)
        community_verdict_manager.async_rename_entity(old_entity_id, new_entity_id)
        coordinator.async_rename_entity(old_entity_id, new_entity_id)
        install_manager.async_rename_entity(old_entity_id, new_entity_id)
        rollout_manager.async_rename_entity(old_entity_id, new_entity_id)
        # excluded_entities lives in the config entry options, so a rename must
        # update it there too, or auto-install would silently re-enable. Saved
        # through entry.options so it takes the normal options path.
        excluded = list(entry.options.get(CONF_EXCLUDED_ENTITIES, []))
        whitelisted = list(entry.options.get(CONF_WHITELISTED_ENTITIES, []))
        new_options = dict(entry.options)
        changed = False
        if old_entity_id in excluded:
            new_options[CONF_EXCLUDED_ENTITIES] = [new_entity_id if e == old_entity_id else e for e in excluded]
            changed = True
        # whitelisted_entities lives in the same options, so it is renamed the
        # same way.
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
            # Reacts to the registry's removal event right away instead of
            # waiting up to _RECHECK_INTERVAL. The periodic sweep
            # (async_prune_removed_entities, #20) stays as the backstop for
            # missed events.
            hass.async_create_task(coordinator._async_refresh_one(entity_id))
            return
        # old_entity_id is only on the event when the entity_id changed, so a
        # plain name or area edit doesn't trigger this.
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
    notification_dispatcher.async_start()

    # Registered as soon as all five managers have started: anything below can
    # still raise, and without this a retry would build new managers on top of
    # leaked ones.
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

    # The integration's single virtual device (see device.py), registered
    # before any platform creates an entity that refers to it.
    device_registry = dr.async_get(hass)
    # async_get_or_create_from_info with the DeviceInfo object, the fix
    # recommended in
    # contributors.home-assistant.io/blog/2026/11/19/device-info-mapping for
    # dict-style unpacking, which is deprecated and removed in 2027.12.
    device_registry.async_get_or_create_from_info(
        config_entry_id=entry.entry_id, device_info=update_manager_device_info(entry)
    )
    _migrate_enabled_switch_entity_id(hass)

    async_setup_websocket_api(hass)
    async_setup_services(hass)
    setup_complete.set()
    await async_register_update_manager_panel(hass)

    await hass.config_entries.async_forward_entry_setups(entry, PLATFORMS)
    entry.async_on_unload(entry.add_update_listener(update_listener))
    return True


async def async_unload_entry(hass: HomeAssistant, entry: UpdateManagerConfigEntry) -> bool:
    # Reset after a successful unload: _get_entry still finds the entry, so a
    # websocket call from an open panel would otherwise act on stopped managers
    # instead of hitting the "not set up" guard.
    unloaded = await hass.config_entries.async_unload_platforms(entry, PLATFORMS)
    if unloaded:
        entry.runtime_data = None
    return unloaded


async def update_listener(hass: HomeAssistant, entry: UpdateManagerConfigEntry) -> None:
    """Applies saved settings in place instead of reloading the entry, which
    rebuilt the cache from scratch and briefly emptied the Updates and
    History tabs. Shares its logic with the save_settings handler
    (async_apply_options)."""
    await async_apply_options(hass, dict(entry.options))
