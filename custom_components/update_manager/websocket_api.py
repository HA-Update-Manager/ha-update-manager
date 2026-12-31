"""Exposes Update Manager's computed state over HA's websocket API. This,
not the summary sensor, is the intended data source for the panel -- the
sensor stays around as a cheap debug view, but a growing update list /
install history doesn't belong in an entity's state machine footprint.

Also the panel's only way to change the staging rules: a config_entry's
options can't be written from a plain custom element, so save_settings
mutates it the same way the (now superseded) options flow did, going
through hass.config_entries.async_update_entry so the existing
update_listener/reload picks up the new rules exactly as before.

Single-instance integration (config_flow enforces this), so there is at
most one entry/coordinator/install log/install manager to read from at a
time.
"""
from __future__ import annotations

import asyncio
import logging
from datetime import timedelta
from collections.abc import Awaitable, Callable, Iterable
from typing import Any, TypeVar, cast
from urllib.parse import quote, urlsplit

import voluptuous as vol
from homeassistant.components import websocket_api
from homeassistant.components.automation import automations_with_blueprint
from homeassistant.components.blueprint import DOMAIN as _BLUEPRINT_DOMAIN
from homeassistant.components.blueprint.models import Blueprint
from homeassistant.core import Context, HomeAssistant, callback
from homeassistant.helpers.aiohttp_client import async_get_clientsession
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers import issue_registry as ir
from homeassistant.util import dt as dt_util

_LOGGER = logging.getLogger(__name__)

from .const import (
    CONF_AI_SAFETY_CHECK_ENTITY_ID,
    CONF_ANNOUNCE_HOURS,
    CONF_ENABLED,
    CONF_EXCLUDED_ENTITIES,
    CONF_HIDE_POSTPONED,
    CONF_LARGE_AUTO_INSTALL,
    CONF_LARGE_WAIT_DAYS,
    CONF_MEDIUM_AUTO_INSTALL,
    CONF_MEDIUM_WAIT_DAYS,
    CONF_NOTIFY_TARGETS,
    CONF_SHOW_NOT_INSTALLABLE_UPDATES,
    CONF_SHOW_SKIPPED_UPDATES,
    CONF_SMALL_AUTO_INSTALL,
    CONF_SMALL_WAIT_DAYS,
    CONF_TRUSTED_VOTERS,
    CONF_WHITELISTED_ENTITIES,
    DEFAULT_NOTIFY_SETTINGS,
    DEFAULT_NOTIFY_TARGETS,
    DEFAULT_WAIT_DAYS,
    DOMAIN,
    NOTIFICATIONS_BLUEPRINT_SOURCE_URL,
    WEEKDAY_READY_OPTION_KEYS,
)
from .community_verdict import (
    EMPTY_VERDICT_RESULT,
    async_fetch_my_vote,
    async_fetch_verdict_uncached,
    async_fetch_vote_for_jump_key,
)
from .community_vote import async_submit_vote
from .coordinator import (
    FIRMWARE_SUBMISSION_RECENT_INSTALL_WINDOW,
    excluded_entities_from_options,
    rules_from_options,
    schedule_from_options,
    trusted_voters_from_options,
    whitelisted_entities_from_options,
)
from .blog_announcements import BLOG_ANNOUNCEMENT_FETCHERS
from .device_identity import async_spook_blueprint_info, resolve_device_manufacturer_model, resolve_full_identity
from .github_release_notes import (
    calendar_dot_zero_versions_between,
    find_release_by_version,
    parse_release_url,
    release_download_count,
    release_meta_sentence,
    select_release_range,
)
from .hacs_identity import ResolvedIdentity, corrected_release_url
from .install_log_retention import DEFAULT_PAGE_POLICY, entries_to_keep_full_notes
from .zigbee import device_for_entity, zigbee2mqtt_device_url
from .install_manager import (
    auto_install_rules_from_options,
    failure_reason_for,
    install_service_data,
    notify_settings_from_options,
)
from .my_votes import Verdict
from .notify_phone import notify_targets_from_options
from .restart_pending import has_restart_issue
from .release_notes_prefetch import _MAX_CONCURRENT_GITHUB_FETCHES
from .runtime_data import UpdateManagerData, get_data as _get_data, get_entry as _get_entry
from .semver import min_ha_version_required, strip_version_prefix
from .vote_issue_body import REASON_CATEGORIES

_WS_REGISTERED = f"{DOMAIN}_ws_registered"

# How long a remembered vote (my_votes.py) is trusted unconditionally before
# _handle_verdict_for_version starts cross-checking it against live
# community-votes data at all -- comfortably longer than community-votes'
# own process-vote.yml Action typically takes to process a freshly opened
# vote issue (seconds), short enough that a genuinely externally-deleted
# vote still self-heals within one reasonable dialog-reopen. See
# MyVotesManager.is_stale's own docstring for the full reasoning.
_STALE_VOTE_GRACE_PERIOD = timedelta(minutes=5)


async def async_apply_options(hass: HomeAssistant, options: dict) -> None:
    """Applies newly-saved settings to every manager in place, no reload
    needed -- shared by _handle_save_settings below (awaited directly, so
    the panel's own post-save reload sees fresh data) and __init__.py's
    update_listener (HA's own config-entry update mechanism, fired as an
    unawaited background task shortly after -- a harmless, idempotent
    re-application of the same already-applied state). Found by review:
    the two used to duplicate this exact sequence by hand, needing every
    future setting/manager added here to be edited in both places."""
    data = _get_data(hass)
    if not data:
        return
    master_enabled = bool(options.get(CONF_ENABLED, True))
    # coordinator's own rules recompute goes first -- both managers below
    # read its freshly-recomputed cache. From there, install_manager and
    # staging_skip_manager are fully independent of each other (different
    # managers, don't touch each other's state), so they're gathered
    # concurrently instead of awaited one after the other -- found live:
    # a settings save awaits install_manager's own tick (now potentially
    # over every tracked entity, see install_manager.py's own async_start)
    # and staging_skip_manager's two calls one after another, so the panel's
    # Save button spun for roughly the *sum* of both instead of the max.
    # staging_skip_manager's own two calls stay sequential relative to each
    # other (both act on the same self._skipped dict via the same lock, so
    # gathering them wouldn't add real concurrency, only reorder which one
    # "wins" the lock first).
    await data.coordinator.async_update_rules(
        rules_from_options(options),
        excluded_entities_from_options(options),
        schedule_from_options(options),
        whitelisted_entities_from_options(options),
    )
    data.install_manager.update_rules(auto_install_rules_from_options(options))
    data.community_verdict_manager.set_trusted_voters(trusted_voters_from_options(options))
    notify_settings = notify_settings_from_options(options)
    data.install_manager.update_notify_settings(notify_settings)
    data.rollout_manager.update_notify_settings(notify_settings)
    data.notification_dispatcher.update_notify_settings(notify_settings)
    data.notification_dispatcher.update_notify_targets(notify_targets_from_options(options))

    async def _apply_staging_skip() -> None:
        await data.staging_skip_manager.async_update_enabled(options.get(CONF_HIDE_POSTPONED, True))
        await data.staging_skip_manager.async_set_master_enabled(master_enabled)

    await asyncio.gather(
        data.install_manager.async_set_master_enabled(master_enabled),
        _apply_staging_skip(),
        # Empties any Zigbee/tier-gate wait the moment this turns off (see
        # rollout_manager.py's own async_set_master_enabled) -- direct user
        # feedback, 2026-08-12: an entity still showing "waiting for" its
        # own turn while paused read as an automatic action still quietly
        # happening despite the pause.
        data.rollout_manager.async_set_master_enabled(master_enabled),
    )


@callback
@websocket_api.require_admin
@websocket_api.websocket_command({vol.Required("type"): "update_manager/updates"})
def _handle_updates(hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict) -> None:
    data = _get_data(hass)
    if not data:
        connection.send_result(msg["id"], {"updates": []})
        return

    install_manager = data.install_manager
    # One shared instant for this whole response, not one dt_util.utcnow()
    # call per entity inside export_entry -- every entity in one response
    # describes "the state of things right now", not each read at its own,
    # slightly later instant as the loop progresses.
    now = dt_util.utcnow()
    updates = []
    for entry in data.coordinator.cache.values():
        pending = install_manager.pending_for(entry["entity_id"])
        ai_check_result = install_manager.ai_check_result(entry["entity_id"], entry["latest_version"])
        updates.append(
            {
                # export_entry: entry's own cached facts, with status/
                # remaining_seconds/ready_at overridden by a version computed
                # fresh right now, instead of trusting entry's own possibly-
                # stale stored ones (see coordinator.py's own status_now/
                # _derive_status_fields docstrings for why storing them at
                # all was the actual bug behind an earlier "ready at" pill
                # drift, not just how often they got refreshed).
                **data.coordinator.export_entry(entry, now),
                # See install_manager.py's own is_cancelled docstring: a
                # "waiting" update whose auto-install was cancelled before
                # it ever became ready has no real PendingAnnouncement
                # (pending_install below stays None) to reflect that --
                # this is what lets the panel's own projectedAutoInstallTime
                # tell that apart from an untouched one.
                "auto_install_cancelled": install_manager.is_cancelled(entry["entity_id"], entry["latest_version"]),
                # None for a plain, manual cancel; the AI safety check's own
                # short explanation when that's what cancelled it instead,
                # see install_manager.py's own cancelled_reason docstring.
                "auto_install_cancel_reason": install_manager.cancelled_reason(
                    entry["entity_id"], entry["latest_version"]
                ),
                # The AI safety check's own non-cancelling outcome
                # ("passed"/"failed") for this exact jump, or None if it
                # never ran, see install_manager.py's own ai_check_result
                # docstring. ai_check_reason_code picks one of a handful of
                # known, already-translated "failed" sentences the
                # timeline shows directly (direct user feedback,
                # 2026-11-27); when it's None, ai_check_reason (an AI's own
                # free text, or a raw provider error) is only surfaced
                # through its own "why" info button instead, same as
                # before.
                "ai_check_result": ai_check_result[0] if ai_check_result else None,
                "ai_check_reason": ai_check_result[1] if ai_check_result else None,
                "ai_check_reason_code": ai_check_result[2] if ai_check_result else None,
                # Whether a "passed" result's own reason is worth a "why"
                # button at all, the AI's own call (see
                # ai_safety_check.py's own AiSafetyCheckResult comment):
                # its routine-pass reason usually just restates the
                # timeline's own generic label, not genuinely new
                # information. Defaults True (show it) when there's no
                # result at all, matching ai_check_result's own real
                # default, though the panel never reads this without also
                # checking ai_check_result/ai_check_reason are set first.
                "ai_check_notable": ai_check_result[3] if ai_check_result else True,
                "pending_install": (
                    {
                        "to_version": pending.to_version,
                        "execute_at": pending.execute_at.isoformat(),
                        # Added 2026-08-01, direct user feedback: History
                        # shows "Announced" as its own fact once installed,
                        # but a still-pending "ready" update (this exact
                        # PendingAnnouncement, already real, not projected)
                        # had no equivalent anywhere in the live dialog.
                        "announced_at": pending.announced_at.isoformat(),
                    }
                    if pending is not None
                    else None
                ),
                # See install_manager.py's own postponed_for docstring:
                # the HA Core version this entity's auto-install is still
                # waiting for, or None if it isn't postponed for that
                # reason, see update-manager-panel.js's own "Postponed"
                # badge/section.
                "postponed_min_ha_version": install_manager.postponed_for(entry["entity_id"]),
                # set_custom_message's own free-text slot for this exact
                # jump, or None if nothing was ever set for it (or it's
                # since moved on to a newer latest_version), see
                # install_manager.py's own custom_message docstring. Shown
                # by the detail dialog's own timeline, as its own final
                # block.
                "custom_message": install_manager.custom_message(entry["entity_id"], entry["latest_version"]),
            }
        )
    connection.send_result(
        msg["id"],
        {
            "updates": updates,
            # Only ever non-empty once a *second* device from the same
            # Zigbee network/model/version is asked to install while one is
            # already in flight, see rollout_manager.py's own docstring.
            # The panel renders these as their own queue card(s), above the
            # normal ready/waiting/blocked groups.
            "rollout_groups": data.rollout_manager.rollout_groups_snapshot(),
            # Tier-gate equivalent of rollout_groups above (see
            # rollout_manager.py's own install_tiers.py-driven gate) -- who's
            # currently held back purely by "something less disruptive still
            # needs to finish first" (entity_id -> the specific other
            # entity_id blocking it, or null), and who's crossed the stuck
            # threshold and now shows the wrench badge instead.
            "tier_waiting": data.rollout_manager.tier_blocked_entity_ids(),
            # Subset of tier_waiting's own keys blocked specifically by
            # Home Assistant's own backup lock, not just "some other
            # entity still mid-install" -- lets the panel say "waiting
            # for X's own backup to finish" instead of its more general
            # "waiting for X to finish" (see tier_blocked_due_to_backup_
            # entity_ids's own docstring).
            "tier_waiting_backup": list(data.rollout_manager.tier_blocked_due_to_backup_entity_ids()),
            "stuck": data.rollout_manager.stuck_since_snapshot(),
            # Entities recently observed in_progress, per this module's own
            # periodic tracking (see rollout_manager.py's own
            # _RECENTLY_INSTALLING_GRACE) -- lets the panel's own "is this
            # installing" decision survive a page reload/panel re-entry,
            # which resets its own client-side memory of the same thing but
            # not this module's.
            "recently_installing": data.rollout_manager.recently_installing_entity_ids(dt_util.utcnow()),
        },
    )


@websocket_api.require_admin
@websocket_api.async_response
@websocket_api.websocket_command({vol.Required("type"): "update_manager/refresh_community_verdicts"})
async def _handle_refresh_community_verdicts(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict
) -> None:
    """The panel's own manual refresh button, direct user feedback,
    2026-07-25: pressing it should also pull in the latest community-votes
    data, not just whatever CommunityVerdictManager's own hour-long cache
    still happens to have. Awaited here (not fired as a background task)
    so the panel's own immediately-following update_manager/updates call
    sees the freshly-patched cache, not a stale one with a refresh still
    in flight.

    Also re-evaluates pending/postponed auto-install state right away (see
    install_manager.py's own async_force_reevaluate), found live,
    2026-11-04: without it, this button looked like it refreshed
    everything, but a stale "Scheduled updates" entry still waited for the
    next periodic timer or unrelated coordinator recompute to clear.

    First prunes any entity whose own integration/app has been removed
    entirely (coordinator.py's own async_prune_removed_entities), found
    live, 2026-11-28 (issue #20): the reevaluation two calls below reads
    coordinator.cache as-is, so a stale entry there for an entity that no
    longer exists at all would otherwise still look perfectly normal to
    it, pending/postponed state included."""
    data = _get_data(hass)
    if not data:
        connection.send_error(msg["id"], "not_found", "Update Manager isn't set up")
        return
    await data.coordinator.async_prune_removed_entities()
    # Same "a manual refresh should do both kinds of refresh" intent for
    # both: the shared firmware-version table and an immediate re-check of
    # whether anything newly-observed is worth submitting, not waiting for
    # the next natural coordinator cycle, alongside the community-votes
    # refresh. Submission itself stays scoped to a recent install though,
    # found live, 2026-11-25: unscoped, this submitted three unrelated
    # devices at once, each installed weeks earlier, see
    # coordinator.py's own async_force_refresh_firmware_versions docstring.
    # Concurrent, not sequential -- found by /simplify, 2026-12-01: these
    # two hit independent remote resources (community-votes verdicts vs.
    # the firmware-version tables) with no data dependency between them.
    recent_entity_ids = data.install_log.entity_ids_installed_since(
        dt_util.utcnow() - FIRMWARE_SUBMISSION_RECENT_INSTALL_WINDOW
    )
    await asyncio.gather(
        data.coordinator.async_force_refresh_community_verdicts(),
        data.coordinator.async_force_refresh_firmware_versions(recent_entity_ids),
    )
    # Catches up any already-logged History entry whose from/to real
    # version wasn't known yet at the time it was first logged, now that
    # the refresh above may have just learned it -- direct user feedback,
    # 2026-11-24.
    await data.install_log.async_backfill_real_versions(data.firmware_version_manager)
    # Same catch-up, for a known add-on's own release_url/display versions
    # (see async_backfill_addon_display's own docstring) -- registry-only,
    # cheap enough to just always run alongside the version-real backfill
    # above rather than behind its own narrower trigger.
    await data.install_log.async_backfill_addon_display()
    await _async_reconcile_my_votes(hass, data)
    await data.install_manager.async_force_reevaluate()
    # Same "a manual refresh should also retry what's stale" intent as
    # every other call above, see install_manager.py's own
    # async_retry_missing_or_failed_ai_checks docstring (both an entity
    # that never got a first check at all, and one that explicitly failed
    # one). Not awaited: each retry is its own detached task, same
    # reasoning the original check itself already runs by.
    data.install_manager.async_retry_missing_or_failed_ai_checks()
    connection.send_result(msg["id"])


async def _async_reconcile_my_votes(hass: HomeAssistant, data: UpdateManagerData) -> None:
    """Checks every locally remembered vote against live community-votes data
    right now -- the panel's own manual refresh button is an explicit,
    deliberate "tell me the truth now" action (direct user feedback,
    2026-08-01: "ik zou dit alsnog in de refresh knop willen"). A vote still
    within _STALE_VOTE_GRACE_PERIOD is left alone, same as in
    _handle_verdict_for_version: its absence says nothing yet, since
    community-votes' own Action might still be processing it and
    raw.githubusercontent.com may serve a copy from before it for up to 5
    minutes (cache-control: max-age=300), so forgetting it would offer the
    vote again (#41). A per-jump_key fetch failure is skipped, not
    treated as "confirmed gone" -- same reasoning as fetch_ok elsewhere in
    this file (a transient network hiccup must never forget a real vote).

    All jump_keys are fetched concurrently (found by review, 2026-08-01:
    the previous one-at-a-time loop turned N remembered votes into N
    sequential round-trips, each waiting for the last) -- independent
    fetches with no shared state until the forgetting step below, so
    there's nothing to serialize for."""
    username = data.github_auth_manager.linked_username
    if not username:
        return

    async def _fetch(jump_key: str) -> tuple[str, str | None] | None:
        to_version_path, _, from_version = jump_key.partition("::")
        try:
            return jump_key, await async_fetch_vote_for_jump_key(hass, to_version_path, from_version, username)
        except Exception:
            return None

    jump_keys = data.my_votes_manager.stale_jump_keys(_STALE_VOTE_GRACE_PERIOD)
    results = await asyncio.gather(*(_fetch(jump_key) for jump_key in jump_keys))
    # async_forget_many, not async_forget in a loop -- found by review,
    # 2026-08-01: a per-key await here meant N genuinely-gone votes did N
    # sequential full Store.async_save() writes for no reason (nothing
    # reads self._votes in between them), even after the fetches above were
    # already made concurrent.
    stale_jump_keys = [jump_key for jump_key, live_vote in (r for r in results if r is not None) if live_vote is None]
    await data.my_votes_manager.async_forget_many(stale_jump_keys)


async def async_fetch_github_release_notes(
    hass: HomeAssistant,
    release_url: str | None,
    access_token: str | None,
    from_version: str | None = None,
    to_version: str | None = None,
) -> tuple[str, str, str | None, str | None, bool] | None:
    """(owner, repo, notes, corrected_url, degraded) straight from GitHub's own
    release(s) at this exact release_url -- a last-resort fallback for the
    panel's changelog/release-notes section when neither the entity's own
    UpdateEntityFeature.RELEASE_NOTES fetch nor its release_summary
    attribute had anything to show. Not a rare edge case: HACS's own
    async_release_notes() (custom_components/hacs/update.py) returns None
    whenever pending_restart is still true, or the installed version isn't
    in its own published_tags; a Supervisor add-on's own update entity does
    support UpdateEntityFeature.RELEASE_NOTES (corrects an earlier, 2026-08-01
    version of this comment claiming it supported neither this nor
    release_summary at all -- no longer accurate, verified live against
    hassio's own update.py, 2026-12-08), but never sets release_url at all,
    so this fallback still has nothing to start from without
    addon_upstream_repos.py's own small table (see vendor_fallback_urls.py's
    own release_url_for_entity). owner/repo are
    returned alongside the notes so the frontend can turn #1234/@username
    references in the notes into real GitHub links without having to
    re-parse release_url itself.

    to_version, when given, corrects release_url's own tag before doing
    anything else, by matching it against the fetched releases list (see
    github_release_notes.find_release_by_version's own docstring) -- direct
    user feedback, 2026-08-01, found on a real downgrade (2.0 -> 1.0):
    release_url reflects "latest available", not "what was actually
    installed" (true for HACS specifically, confirmed against its own
    source), so trusting its own embedded tag blindly showed 2.0's notes for
    an entry that actually downgraded to 1.0. Left uncorrected (silently, no
    error) whenever the match isn't found in the fetched page -- same
    graceful "best effort, never loud about it" treatment as everything else
    in this fallback. A successful to_version match's own body is returned
    directly (once no from_version compile also succeeded) rather than
    re-requesting the exact same release a second time from the single-tag
    endpoint below -- that fetch already has it.

    corrected_url is that same match's own `html_url` (GitHub's own field
    for the release's real web page), None whenever no correction happened
    (to_version missing, or no match found in the fetched page) -- found by
    review, 2026-08-03: the notes body was corrected for a downgrade, but
    the "Read release announcement" link the frontend builds from the
    original, uncorrected release_url was never updated to match, so it
    kept pointing at the newest release even once the notes right above it
    correctly described an older one. The frontend substitutes this in
    place of its own release_url whenever it's non-None, see
    insertReleaseNotesSection's own comment.

    When from_version is given, tries to compile notes across every release
    skipped between from_version and the (possibly to_version-corrected)
    target tag first (same gap HACS's own async_release_notes() already
    closes when it can, see github_release_notes.compile_release_range's own
    docstring) -- falls back to the single release's own body (the
    from_version-less behavior) whenever that listing fetch fails or turns
    up nothing usable, so a transient rate-limit/network hiccup on the
    (heavier) list endpoint never loses the notes the single-release
    endpoint would have found on its own.

    degraded is True whenever from_version was given (a real range was
    genuinely expected) but this call still ended up returning only a
    single release's own body, or nothing at all -- found live, 2026-12-17
    (ESPHome, a GitHub rate-limit/network hiccup on the listing endpoint
    specifically): release_notes_prefetch.py's own background cache has no
    other way to tell "the best, complete answer" apart from "a best-effort
    fallback for right now, worth trying again shortly" -- without it, a
    single transient hiccup at the exact moment an update first became
    pending got cached as if it were final, silently missing every
    in-between release until the next version bump, with nothing left to
    ever retry it. False whenever from_version was never given at all (no
    range was ever expected, a single release's own body already is the
    complete, correct answer) or the full range compiled successfully.

    For home-assistant/core specifically, every .0 release's own body in the
    result (compiled range or single release alike) is replaced outright
    with that release's own blog announcement intro (_async_fetch_core_
    announcement's own short, human-written frontmatter description), never
    shown alongside GitHub's raw PR-list body -- direct user feedback,
    2026-08-08: Core releases every month or so, so a real multi-version
    jump (e.g. 2026.7.0 -> 2026.8.4) routinely spans a .0 boundary, and the
    same "just the intro, not the technical PR list" rule already applied to
    the *latest* .0 (see the frontend's old withCoreAnnouncement, now
    removed in favor of doing this once here, for every .0 in range, not
    just the last one) has to hold for every .0 release encountered in that
    range, not only the newest. Every patch release in the same range keeps
    its own raw GitHub body untouched, same as any other integration.

    Uses the linked GitHub account's own token when available (5000
    requests/hour) rather than requiring it -- an unauthenticated request
    still works for a public repo (60/hour), this is a nice-to-have
    enrichment, not something worth gating behind linking an account (unlike
    voting, which genuinely needs an identity). None whenever release_url
    doesn't parse as a real GitHub release URL, or the lookup fails/404s for
    any reason -- same graceful "nothing to add" treatment used throughout
    this module."""
    parsed = parse_release_url(release_url)
    if parsed is None:
        _LOGGER.debug("Release notes: %r doesn't look like a GitHub release URL", release_url)
        return None
    owner, repo, tag = parsed
    headers = {"Accept": "application/vnd.github+json"}
    if access_token:
        headers["Authorization"] = f"Bearer {access_token}"
    session = async_get_clientsession(hass)

    if from_version or to_version:
        try:
            async with session.get(
                f"https://api.github.com/repos/{owner}/{repo}/releases", headers=headers, timeout=10
            ) as response:
                if response.status != 200:
                    _LOGGER.debug(
                        "Release notes: listing %s/%s releases returned %s (auth: %s)",
                        owner, repo, response.status, bool(access_token),
                    )
                if response.status == 200:
                    releases = await response.json()
                    # calendar_dot_zero_versions_between only ever returns
                    # anything for two calendar-shaped versions -- found
                    # live, 2026-12-17 (ESPHome, 2026.11.3 -> 2026.12.1):
                    # without this, 2026.12.0 (neither this jump's own
                    # from_version nor to_version, the only two versions
                    # _async_ensure_releases_present otherwise defends) was
                    # simply missing from GitHub's own /releases listing,
                    # so its own blog-substituted summary never showed at
                    # all, only 2026.12.1's. See that function's own
                    # docstring for why this is the same already-known
                    # listing quirk, just hitting an intermediate release
                    # this time.
                    ensure_present = [v for v in (from_version, to_version) if v]
                    if from_version and to_version:
                        ensure_present.extend(calendar_dot_zero_versions_between(from_version, to_version))
                    releases = await _async_ensure_releases_present(hass, headers, owner, repo, releases, ensure_present)
                    # Opportunistic, free side effect of this listing fetch
                    # we're already making for release notes: every release
                    # here carries GitHub's own real "prerelease" flag,
                    # which classify_version_size's own known_prerelease
                    # parameter can use later, whenever this exact version
                    # happens to come up again; see
                    # remember_release_prerelease's own docstring.
                    runtime_data = _get_data(hass)
                    if runtime_data is not None:
                        for release in releases:
                            runtime_data.coordinator.remember_release_prerelease(
                                owner, repo, release.get("tag_name", ""), bool(release.get("prerelease"))
                            )
                    matched = find_release_by_version(releases, to_version) if to_version else None
                    if to_version and matched is None:
                        _LOGGER.debug(
                            "Release notes: %s not found among %s/%s's %d fetched releases",
                            to_version, owner, repo, len(releases),
                        )
                    corrected_url = matched.get("html_url") if matched is not None else None
                    if matched is not None:
                        tag = matched.get("tag_name", tag)
                    if from_version:
                        selected = select_release_range(releases, from_version, tag)
                        if selected:
                            # Capped the same way, for the same reason, as
                            # _async_ensure_releases_present's own sibling
                            # fetch right above -- found by /simplify,
                            # 2026-12-17: a multi-month-overdue jump can
                            # feed `selected` just as many entries as that
                            # other loop, each its own concurrent GitHub-
                            # raw-content fetch inside _async_blog_aware_
                            # section, left unguarded while the neighbor
                            # was already fixed for the identical problem.
                            sections = await _gather_capped(
                                selected,
                                lambda release: _async_blog_aware_section(
                                    hass,
                                    owner,
                                    repo,
                                    release.get("tag_name", ""),
                                    release.get("body"),
                                    release.get("published_at"),
                                    release_download_count(release, repo) if access_token else None,
                                ),
                            )
                            sections = [s for s in sections if s]
                            compiled = "\n\n".join(sections)
                            if compiled:
                                return (owner, repo, compiled, corrected_url, False)
                    # matched already carries this exact release's own body --
                    # found by review, 2026-08-01: falling through to the
                    # single-tag fetch below used to re-request the very same
                    # release a second time whenever from_version was absent,
                    # or its own compile attempt above found nothing usable.
                    if matched is not None:
                        owner_, repo_, notes_, corrected_url_ = await _async_single_release_result(
                            hass, owner, repo, matched, tag, corrected_url, access_token
                        )
                        return (owner_, repo_, notes_, corrected_url_, bool(from_version))
        except Exception:
            _LOGGER.debug("Release notes: listing %s/%s releases raised", owner, repo, exc_info=True)

    try:
        async with session.get(
            f"https://api.github.com/repos/{owner}/{repo}/releases/tags/{tag}", headers=headers, timeout=10
        ) as response:
            if response.status != 200:
                _LOGGER.debug(
                    "Release notes: single-tag fetch for %s/%s@%s returned %s (auth: %s)",
                    owner, repo, tag, response.status, bool(access_token),
                )
                return (owner, repo, None, None, True)
            data = await response.json()
    except Exception:
        _LOGGER.debug("Release notes: single-tag fetch for %s/%s@%s raised", owner, repo, tag, exc_info=True)
        return (owner, repo, None, None, True)
    # Same "## {tag_name}" heading (and Core .0 intro-substitution) treatment
    # as the matched-release path above, for the same reason -- this is
    # reached whenever from_version/to_version were both absent, or the
    # listing fetch above failed.
    owner_, repo_, notes_, corrected_url_ = await _async_single_release_result(hass, owner, repo, data, tag, None, access_token)
    return (owner_, repo_, notes_, corrected_url_, bool(from_version))


_T = TypeVar("_T")
_R = TypeVar("_R")


async def _gather_capped(items: Iterable[_T], fn: Callable[[_T], Awaitable[_R]]) -> list[_R]:
    """asyncio.gather(*(fn(item) for item in items)), capped at
    _MAX_CONCURRENT_GITHUB_FETCHES concurrent calls -- shared by both
    this module's own call sites that used to each carry their own,
    otherwise identical, semaphore-wrapped gather (found by /simplify,
    2026-12-20)."""
    semaphore = asyncio.Semaphore(_MAX_CONCURRENT_GITHUB_FETCHES)

    async def _capped(item: _T) -> _R:
        async with semaphore:
            return await fn(item)

    return await asyncio.gather(*(_capped(item) for item in items))


async def _async_single_release_result(
    hass: HomeAssistant,
    owner: str,
    repo: str,
    release: dict[str, Any],
    tag: str,
    corrected_url: str | None,
    access_token: str | None,
) -> tuple[str, str, str | None, str | None]:
    """(owner, repo, notes, corrected_url) for a single already-fetched release dict -- shared by
    async_fetch_github_release_notes's own matched-release path and its single-tag fallback, which
    both used to build this same tuple independently. Stays a 4-tuple, unlike its own caller's 5-tuple
    (see that function's own degraded comment) -- whether a single release is a degraded answer or
    the genuinely correct one depends on whether from_version was ever given at all, something this
    narrower helper has no reason to know about.

    access_token only ever decides whether a download count is computed at
    all (release_download_count, direct user feedback, 2026-12-27) -- not
    whether this whole fetch happens, see async_fetch_github_release_notes's
    own "nice-to-have enrichment" comment for why an unlinked instance still
    gets everything else here."""
    downloads = release_download_count(release, repo) if access_token else None
    notes = await _async_blog_aware_section(
        hass, owner, repo, release.get("tag_name", tag), release.get("body"), release.get("published_at"), downloads
    )
    return (owner, repo, notes, corrected_url)


async def _async_ensure_releases_present(
    hass: HomeAssistant, headers: dict[str, str], owner: str, repo: str, releases: list[dict[str, Any]], versions: list[str]
) -> list[dict[str, Any]]:
    """`releases` (GitHub's own newest-first /releases listing), with any of
    `versions` spliced in at its own chronologically-correct position if
    missing from that listing entirely -- found live, 2026-08-08, on a real
    Home Assistant Core .0 release (2026.8.0): a genuine, published,
    non-draft, non-prerelease release can be completely absent from GitHub's
    own /releases *list* endpoint while still fetching fine, with real data,
    directly by its own tag (`GET /releases/tags/{tag}`, confirmed live: a
    real id, published_at, and body, sitting chronologically between
    2026.8.0's own last beta and 2026.8.1) -- a GitHub-side listing quirk,
    not anything wrong with the release itself. select_release_range's own
    from_version/target_tag index lookups then silently treated it as
    "doesn't exist", which (for the from_version case specifically) fell
    through to its own documented "walk to the end of the fetched page"
    recovery -- meant for a genuinely too-old installed version, not a
    same-page release GitHub's list just happened to skip -- confirmed
    live: a single-version jump (2026.8.0 -> 2026.8.1) showed a multi-month
    wall of notes going all the way back to 2026.5.3 instead.

    Splices by published_at (newest-first, same ordering compile_release_
    range already assumes throughout) rather than appending at the end --
    the missing release's real position in the list matters for both the
    prerelease-skip window and the from_version stop condition.

    Silently leaves `releases` unchanged for any version that also fails
    this direct fetch (a genuinely non-existent tag, or a real network
    failure, or -- for a non-Core entity whose real tags carry a prefix
    (e.g. "v24.0.1") -- a plain, unprefixed `version` that was never a real
    tag string to begin with) -- same graceful "best effort" treatment as
    the rest of this module; select_release_range's own existing "not
    found" fallback still applies in that case, unchanged."""
    present = {strip_version_prefix(r.get("tag_name", "")) for r in releases}
    missing = {v for v in versions if strip_version_prefix(v) not in present}
    if not missing:
        return releases
    session = async_get_clientsession(hass)
    # Capped, not a bare asyncio.gather over every missing tag at once --
    # found by code review, 2026-12-17: calendar_dot_zero_versions_between
    # can now feed in one entry per calendar month a jump spans, which for
    # an installed_version years out of date is dozens of entries, each its
    # own concurrent GitHub request, in a single release-notes fetch. Same
    # "stay gentle" reasoning as coordinator.py's own _STARTUP_QUERY_STAGGER
    # and release_notes_prefetch.py's own _PREFETCH_STAGGER, just a
    # concurrency cap here instead of a start-time stagger: these requests
    # have no natural one-at-a-time loop to space out (they're already
    # gathered together), so bounding how many run at once is the direct
    # equivalent. _gather_capped (shared with this module's own sibling
    # fetch above) already uses _MAX_CONCURRENT_GITHUB_FETCHES, the same
    # number release_notes_prefetch.py picked for the identical reason, so
    # tuning one without the other can't silently drift.

    async def _fetch(tag: str) -> dict[str, Any] | None:
        try:
            async with session.get(
                f"https://api.github.com/repos/{owner}/{repo}/releases/tags/{tag}", headers=headers, timeout=10
            ) as response:
                return await response.json() if response.status == 200 else None
        except Exception:
            return None

    fetched = await _gather_capped(missing, _fetch)
    result = list(releases)
    for release in fetched:
        if release is None:
            continue
        published_at = release.get("published_at") or ""
        index = next((i for i, r in enumerate(result) if (r.get("published_at") or "") <= published_at), len(result))
        result.insert(index, release)
    return result


def _release_meta_line(published_at: str | None, downloads: int | None) -> str:
    """"<div><font color="gray" size="1">...</font></div>" as its own block,
    placed right after the "## {tag_name}" heading (the heading itself stays
    unchanged) -- issue #37. It sat before the heading for a while, which the
    changelog trim then cut off, see _async_blog_aware_section.

    A <div>, not a plain paragraph (a blank line in the markdown, or
    none -- an ATX heading always ends its own line regardless, so both
    produce the same two separate blocks): a <div> carries no default top
    margin of its own in every browser's own UA stylesheet, unlike <p>, so
    there's nothing of this div's own to collapse against an adjacent
    heading's own margin -- the closest this can get to "no gap" while still
    being a separate block. Nesting it *inside* the heading via <br> instead,
    tried first, removed the gap completely but made it inherit the
    heading's own bold weight and large size, with no non-CSS way to undo
    either -- confirmed live, 2026-12-27/28. Placed before the heading
    instead of after, tried next: this only has a chance of helping the gap
    above the meta line itself (if ha-markdown's own container resets a
    first child's own top margin, unconfirmed), not the gap between the meta
    line and the heading, nor the heading's own normal gap to the body below
    it -- confirmed live, 2026-12-28, that a plain gap-after-heading
    placement didn't reduce anything, gap stayed on both sides of the meta
    line regardless of tag. Neither position can zero every gap while also
    keeping the text itself small and non-bold -- this is the ceiling for
    the markdown itself. The panel tightens the heading's own gap above
    this line from its side instead (_tightenReleaseMetaSpacing), so keep
    this exact <div><font color="gray" size="1"> shape: that rule matches
    on it.

    The text itself is one running sentence (release_meta_sentence, e.g.
    "Released on 7 December 2026 and downloaded 1,234 times.") rather than
    the earlier "07-12-2026  ↓ 1234" pair of fragments -- direct user
    feedback. Writing it out also sidesteps the icon problem entirely: an
    <ha-svg-icon> rendered oversized here (fixed default size, no style
    attribute survives the sanitizer, confirmed live 2026-12-27) and a
    colorful emoji clashed with the muted grey.

    <font size="1">, not <small>: kept even now that this line is its own
    block rather than nested inside the heading (where <small>'s own
    *relative* "smaller" shrink, ~80% of its parent, was the actual problem
    -- 80% of a heading-sized parent is still large), simply to not
    reintroduce a second font-sizing mechanism for no reason; the legacy
    HTML font `size` attribute (1-7, 3 is a document's own normal/default).
    size 1 (~10px, x-small) is the smallest this attribute goes, and with
    no style attribute surviving the sanitizer, the smallest this line can
    get at all -- direct user feedback, 2026-12-30, asked for exactly that
    (it used to be size 2, ~13px, matching the old Marketplace pill).

    <font color="gray"> is the one exception to "no style/class attribute
    survives" -- confirmed against the `xss` library's own default.js that
    `font` is still whitelisted with a literal, non-CSS `color` attribute,
    direct user feedback once asked whether color was really impossible. A
    literal "gray" instead of var(--secondary-text-color): the HTML color
    attribute predates CSS custom properties and can't resolve one, but a
    plain mid-gray reads fine against both HA's light and dark themes.

    downloads is only ever computed by a caller that itself decided to
    (release_download_count, gated on a linked GitHub account -- direct
    user feedback, 2026-12-27: an unlinked instance keeps today's own
    Marketplace-sourced pill above the notes instead, so this per-version
    figure would otherwise just be a second, less precise copy of the
    exact same number for whichever version happens to be the latest).
    None here is indistinguishable from "not linked" and from "linked, but
    GitHub simply listed no assets for this release" -- both mean the same
    thing to a reader (nothing to show), so this doesn't need to
    distinguish them. Either half, or the whole line, is simply omitted
    when its own data is missing/unparseable. The date is converted to the
    instance's own local timezone first, so a release published late in the
    evening UTC doesn't show as the next day."""
    parsed = dt_util.parse_datetime(published_at) if published_at else None
    released_on = dt_util.as_local(parsed).date() if parsed is not None else None
    sentence = release_meta_sentence(released_on, downloads)
    return f'<div><font color="gray" size="1">{sentence}</font></div>' if sentence else ""


async def _async_blog_aware_section(
    hass: HomeAssistant,
    owner: str,
    repo: str,
    tag_name: str,
    body: str | None,
    published_at: str | None = None,
    downloads: int | None = None,
) -> str | None:
    """"## {tag_name}\n\n{body}", except for a project whose own monthly .0
    releases are better explained by its own release-announcement blog than
    by GitHub's raw PR-list body -- home-assistant/core (async_fetch_core_
    announcement) and esphome/esphome (async_fetch_esphome_announcement,
    added 2026-12-17, same reasoning, direct user feedback after noticing
    ESPHome's own release-notes link never showed anything but a bare,
    always-current changelog URL, see hacs_identity.py's own
    _ESPHOME_CHANGELOG_URL_RE comment), looked up by (owner, repo) in
    BLOG_ANNOUNCEMENT_FETCHERS rather than a per-project bool -- a third
    project needing the same treatment is then one dict entry, not a new
    parameter threaded through every caller. Confirmed live, 2026-08-08,
    that only the short intro sentence belongs here for Core's own .0
    releases too, not the blog post's full body -- the same rule, already
    settled then, simply generalized here rather than re-litigated for
    ESPHome.

    Falls back to the raw GitHub body when the announcement fetch itself
    finds nothing (a changelog/blog-post parsing miss, or a network error)
    -- same graceful "show what's real" treatment as the rest of this
    module, better an unexpected PR list than an empty section. None (no
    heading either) whenever there ends up nothing at all to show, so an
    empty section never contributes a bare heading to the eventual join."""
    fetch_announcement = BLOG_ANNOUNCEMENT_FETCHERS.get((owner, repo))
    if fetch_announcement is not None and strip_version_prefix(tag_name).endswith(".0"):
        announcement = await fetch_announcement(hass, tag_name)
        if announcement and announcement.get("intro"):
            body = announcement["intro"]
    if not body:
        return None
    # Right after the heading, not before it: the panel's own
    # _trimChangelogToVersion (and changelog_trim.py's mirror) cuts from
    # toVersion's heading onward, so a line placed *above* a heading was
    # always cut off for the newest version, and in a multi-version jump
    # each line ended up at the bottom of the previous version's section
    # instead -- found live, 2026-12-30, the line had vanished completely.
    # Below the heading it belongs to its own section and survives any trim;
    # the gap around it is the same either way (see _release_meta_line).
    meta = _release_meta_line(published_at, downloads)
    return f"## {tag_name}\n\n{meta}\n\n{body}" if meta else f"## {tag_name}\n\n{body}"


@websocket_api.require_admin
@websocket_api.async_response
@websocket_api.websocket_command(
    {
        vol.Required("type"): "update_manager/github_release_notes",
        vol.Required("release_url"): str,
        vol.Optional("from_version"): str,
        vol.Optional("to_version"): str,
        # Optional: entity_id lets this re-derive a fresh, correct
        # release_url instead of trusting the caller's own, straight
        # through corrected_release_url (same function coordinator.py/
        # install_log.py already use) -- direct user feedback, 2026-08-08,
        # found on a real History item for a jump that landed on Core's own
        # 2026.8.0: install_log.py's own entries carry a *frozen* snapshot
        # of release_url, captured once at install time. An install logged
        # before corrected_release_url existed at all (this project's own
        # 0.8.0) still carries Core's old, broken, non-version-specific
        # native release_url ("https://www.home-assistant.io/latest-
        # release-notes/", never a real github.com URL) -- parse_release_url
        # can't do anything with that, so the whole release-notes fetch
        # silently came back empty, no heading, no intro, nothing. A no-op
        # for every entity_id corrected_release_url doesn't special-case
        # (everything except Core/Supervisor/OS), so passing this whenever
        # it's known is always safe, not just for Core.
        vol.Optional("entity_id"): str,
    }
)
async def _handle_github_release_notes(hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict) -> None:
    data = _get_data(hass)
    if not data:
        connection.send_error(msg["id"], "not_found", "Update Manager isn't set up")
        return
    release_url = msg["release_url"]
    from_version = msg.get("from_version")
    to_version = msg.get("to_version")
    entity_id = msg.get("entity_id")
    if entity_id and to_version:
        release_url = corrected_release_url(entity_id, release_url, to_version) or release_url
    # Fast path: install_log.py's own async_log_install already ran this
    # exact fetch, the moment this entity's install actually happened (see
    # release_notes_cache.py's own `history` floor) -- a hit here is the
    # same text a fresh fetch would return anyway (nothing about a GitHub
    # release's own content changes once it's already installed), just
    # without the live round-trip. entity_id is required for this: `history`
    # is keyed by it, and this handler's own caller only ever passes it for
    # a real History entry (see update-manager-panel.js's own
    # _fetchGithubReleaseNotesFallback callers), never for the pending-
    # update dialog (which goes through get_release_notes instead).
    if entity_id:
        cached_result = data.release_notes_cache.get_from_history(entity_id, from_version, to_version)
        if cached_result is not None:
            connection.send_result(
                msg["id"],
                {
                    "notes": cached_result.get("notes"),
                    "owner": cached_result.get("owner"),
                    "repo": cached_result.get("repo"),
                    "corrected_url": cached_result.get("release_url"),
                },
            )
            return
    access_token = await data.github_auth_manager.async_get_valid_access_token()
    result = await async_fetch_github_release_notes(hass, release_url, access_token, from_version, to_version)
    if result is None:
        connection.send_result(msg["id"], {"notes": None, "owner": None, "repo": None, "corrected_url": None})
        return
    owner, repo, notes, corrected_url, _degraded = result
    connection.send_result(
        msg["id"], {"notes": notes, "owner": owner, "repo": repo, "corrected_url": corrected_url}
    )


@websocket_api.require_admin
@websocket_api.async_response
@websocket_api.websocket_command(
    {
        vol.Required("type"): "update_manager/blog_announcement",
        vol.Required("owner"): str,
        vol.Required("repo"): str,
        vol.Required("latest_version"): str,
    }
)
async def _handle_blog_announcement(hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict) -> None:
    """The one project-agnostic replacement for the former
    _handle_core_announcement/_handle_esphome_announcement pair -- see
    BLOG_ANNOUNCEMENT_FETCHERS' own comment. None's own "nothing to show"
    shape returned both when (owner, repo) isn't a known project at all,
    and when its own fetcher ran but found nothing -- same graceful
    treatment either way, the frontend never needs to tell the two apart."""
    fetch_announcement = BLOG_ANNOUNCEMENT_FETCHERS.get((msg["owner"], msg["repo"]))
    result = await fetch_announcement(hass, msg["latest_version"]) if fetch_announcement is not None else None
    connection.send_result(msg["id"], result if result is not None else {"url": None, "intro": None})


@websocket_api.require_admin
@websocket_api.async_response
@websocket_api.websocket_command(
    {
        vol.Required("type"): "update_manager/notifications_blueprint_usage",
    }
)
async def _handle_notifications_blueprint_usage(hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict) -> None:
    """How many of the user's own automations already use this project's
    own Notifications blueprint, so the panel can show a link to those
    instead of (or next to) the plain "import it" link once it's already
    in use.

    A user's own saved blueprint file can land at any path at all (direct
    user feedback, first version of this feature hardcoded
    "update_manager/notifications.yaml", our own repo's path, which only
    ever matched a dev checkout of this very project -- confirmed against
    home-assistant/core's own real importer.py: a URL import's own
    *suggested* filename is "<github-owner>/<file-basename>.yaml", not the
    source repo's folder structure, and that's only ever a suggestion the
    user can freely rename before saving). So this finds the right path by
    matching on metadata instead of guessing one: every loaded "automation"
    blueprint's own source_url (set from the exact URL it was originally
    imported from, confirmed against blueprint/models.py) is compared
    against our own known, published source URL, and whichever file
    actually matches is the one automations_with_blueprint is asked about,
    using that file's own real, current path."""
    usage_count = 0
    list_url = None
    domain_blueprints = hass.data.get(_BLUEPRINT_DOMAIN, {}).get("automation")
    if domain_blueprints is not None:
        # Same "best-effort UI hint, never worth failing the dialog over"
        # reasoning as async_spook_blueprint_info's own try/except around
        # this exact same call: a single corrupt/unreadable blueprint file
        # elsewhere shouldn't turn this into an unhandled server-side
        # error instead of just resolving with usage_count 0.
        try:
            blueprints = await domain_blueprints.async_get_blueprints()
        except Exception:  # noqa: BLE001 - best-effort UI hint, never worth failing the dialog over
            blueprints = {}
        for path, blueprint in blueprints.items():
            if not isinstance(blueprint, Blueprint):
                continue  # A BlueprintException/None entry: a file that failed to load/validate.
            if blueprint.metadata.get("source_url") != NOTIFICATIONS_BLUEPRINT_SOURCE_URL:
                continue
            # automations_with_blueprint matches on the static
            # referenced_blueprint property alone (confirmed against
            # home-assistant/core's own real source) -- it has no concept
            # of enabled/disabled, so a disabled automation would
            # otherwise still count here. Direct user feedback: once the
            # automation is off, it can never fire again, so it's no
            # longer a real duplicate-notification risk (the one thing
            # this count exists to warn about, see this function's own
            # caller) -- filtered out here, not left for the panel to
            # second-guess.
            usage_count = sum(1 for entity_id in automations_with_blueprint(hass, path) if hass.states.is_state(entity_id, "on"))
            list_url = f"/config/automation/dashboard?blueprint={quote(path)}"
            break
    connection.send_result(msg["id"], {"usage_count": usage_count, "list_url": list_url})


@websocket_api.require_admin
@websocket_api.async_response
@websocket_api.websocket_command(
    {
        vol.Required("type"): "update_manager/notify_target_options",
    }
)
async def _handle_notify_target_options(hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict) -> None:
    """Populates the panel's own Phone field: every notify *entity* (a
    device's own Companion App registration, dispatched via notify.
    send_message) plus every legacy notify *service* (a YAML `notify: -
    platform: group`/any other BaseNotificationService-based target, which
    never shows up as an entity at all) -- excluding send_message itself,
    the entity-based mechanism's own name, never a real target on its own.
    Same split, same label convention, as ha-notify-dashboard's own
    near-identical _mirror_dismiss_options, for the same
    mirror_dismiss_to-shaped reason: an entity selector alone can never
    show a legacy service, so both kinds need listing here by hand."""
    entity_options = [{"value": entity_id, "label": entity_id} for entity_id in sorted(hass.states.async_entity_ids("notify"))]
    service_options = [
        {"value": service, "label": f"{service} (notify group/service)"}
        for service in sorted(hass.services.async_services().get("notify", {}))
        if service != "send_message"
    ]
    connection.send_result(msg["id"], {"options": entity_options + service_options})


@websocket_api.require_admin
@websocket_api.async_response
@websocket_api.websocket_command(
    {
        vol.Required("type"): "update_manager/spook_blueprint_source",
        vol.Required("entity_id"): str,
    }
)
async def _handle_spook_blueprint_source(hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict) -> None:
    info = await async_spook_blueprint_info(hass, msg["entity_id"])
    connection.send_result(
        msg["id"],
        {
            "source_url": info.source_url if info else None,
            "list_url": info.list_url if info else None,
            # Not info.count: SpookBlueprintInfo deliberately doesn't use
            # that name for its own count field (NamedTuple's own built-in
            # .count(value) method already claims it, see that class's own
            # docstring). info.count here silently returned that bound
            # method object instead of a number, which can't be JSON-
            # serialized, so this whole command failed every single time.
            # Found live, 2026-11-10: a History dialog's own menu stayed
            # stuck on "About" only, no Repository/Automations items, for
            # exactly this reason.
            "count": info.usage_count if info else None,
            "blueprint_domain": info.blueprint_domain if info else None,
        },
    )


@callback
@websocket_api.require_admin
@websocket_api.websocket_command(
    {
        vol.Required("type"): "update_manager/device_identity",
        vol.Required("entity_id"): str,
    }
)
def _handle_device_identity(hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict) -> None:
    device = device_for_entity(hass, msg["entity_id"])
    manufacturer_model = resolve_device_manufacturer_model(hass, device) if device else None
    connection.send_result(
        msg["id"],
        {
            "manufacturer": manufacturer_model[0] if manufacturer_model else None,
            "model": manufacturer_model[1] if manufacturer_model else None,
            "zigbee2mqtt_url": zigbee2mqtt_device_url(hass, device) if device else None,
        },
    )


@callback
@websocket_api.require_admin
@websocket_api.websocket_command(
    {
        vol.Required("type"): "update_manager/install_log",
        # Set by the panel's own "load older history" click, or by the
        # detail dialog's own backfill -- see update-manager-panel.js's own
        # _loadOlderHistory. True asks for everything the default page below
        # left out.
        vol.Optional("all"): bool,
    }
)
def _handle_install_log(hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict) -> None:
    # install_log.entries itself always stays the full, unpaginated,
    # oldest-first list -- only this websocket *response* is ever sliced,
    # so the two other reversed(data.install_log.entries) consumers in this
    # file (_release_url_for_version/_from_version_for_version) are
    # unaffected by anything below.
    data = _get_data(hass)
    all_entries = data.install_log.entries if data else []
    # Default (unpaginated) page: recent entries unioned with each entity's
    # own per-entity floor, reusing install_log_retention.py's same policy
    # shape (just a shorter window, see DEFAULT_PAGE_POLICY's own comment)
    # so a rarely-updating entity's history is never missing on first load
    # just because it's older than the recent window.
    keep = entries_to_keep_full_notes(all_entries, DEFAULT_PAGE_POLICY, dt_util.utcnow())
    if msg.get("all"):
        # The complement of the default page's own `keep` set, not a date
        # cursor -- found by code review, 2026-08-18: a date cutoff anchored
        # to "the oldest entry the client currently has loaded" has a real
        # gap, since a different entity's own per-entity-floor pick can be
        # far older than that cutoff while still not being part of the
        # default page itself (excluded there for being outside *its own*
        # entity's floor and freshness window). Those entries -- newer than
        # the client's oldest-loaded cursor, yet never sent in either
        # response -- were permanently unreachable under the old scheme.
        # The complement can't have that gap: it's defined as "everything
        # not already in `keep`", by construction, regardless of dates.
        entries = [entry for i, entry in enumerate(all_entries) if i not in keep]
        has_more = False
    else:
        # has_more tells the panel whether its own "Toon oudere
        # geschiedenis" button has anything to actually fetch -- on a quiet
        # instance where every entry already fits this page, showing that
        # button would be a dead end.
        entries = [all_entries[i] for i in sorted(keep)]
        has_more = len(entries) < len(all_entries)
    connection.send_result(msg["id"], {"entries": entries, "has_more": has_more})


@websocket_api.require_admin
@websocket_api.async_response
@websocket_api.websocket_command(
    {
        vol.Required("type"): "update_manager/cancel_pending_install",
        vol.Required("entity_id"): str,
        # The version to cancel auto-install for -- required, not read off
        # an existing PendingAnnouncement server-side, since this can now
        # be called before one exists yet (still "waiting", only
        # projected, see install_manager.py's own async_cancel).
        vol.Required("to_version"): str,
    }
)
async def _handle_cancel_pending_install(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict
) -> None:
    data = _get_data(hass)
    if not data:
        connection.send_error(msg["id"], "not_found", "Update Manager isn't set up")
        return
    await data.install_manager.async_cancel(msg["entity_id"], msg["to_version"])
    connection.send_result(msg["id"])


@websocket_api.require_admin
@websocket_api.async_response
@websocket_api.websocket_command(
    {
        vol.Required("type"): "update_manager/retry_ai_check",
        vol.Required("entity_id"): str,
        # Required, same "pin to the exact jump the dialog showed" reasoning
        # cancel_pending_install's own to_version already documents -- a
        # stale dialog's own click is simply a no-op server-side (see
        # install_manager.py's own async_retry_ai_check) rather than
        # retrying whatever jump happens to be live by the time this lands.
        vol.Required("to_version"): str,
    }
)
async def _handle_retry_ai_check(hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict) -> None:
    """The panel's own per-entity "Try again" button, next to a failed AI
    safety check in that one entity's own timeline -- awaited all the way
    through (see install_manager.py's own async_retry_ai_check docstring),
    unlike every other AI-check trigger in this module: the button itself
    is a ha-progress-button that shows a spinner for exactly this long,
    then re-reads the real result, direct user feedback, 2026-12-03."""
    data = _get_data(hass)
    if not data:
        connection.send_error(msg["id"], "not_found", "Update Manager isn't set up")
        return
    await data.install_manager.async_retry_ai_check(msg["entity_id"], msg["to_version"])
    connection.send_result(msg["id"])


@websocket_api.require_admin
@websocket_api.async_response
@websocket_api.websocket_command(
    {
        vol.Required("type"): "update_manager/force_ready",
        vol.Required("entity_id"): str,
        # Required, not read off the entity's own current latest_version
        # server-side -- pins the override to the exact jump the panel
        # showed when the button was clicked, same reasoning
        # cancel_pending_install's own to_version already documents.
        vol.Required("to_version"): str,
    }
)
async def _handle_force_ready(hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict) -> None:
    """The panel's own "Ready now" button, in a still-"waiting" update's
    dialog -- see coordinator.py's own async_force_ready docstring."""
    data = _get_data(hass)
    if not data:
        connection.send_error(msg["id"], "not_found", "Update Manager isn't set up")
        return
    await data.coordinator.async_force_ready(msg["entity_id"], msg["to_version"])
    connection.send_result(msg["id"])


@websocket_api.require_admin
@websocket_api.async_response
@websocket_api.websocket_command(
    {vol.Required("type"): "update_manager/cancel_queued", vol.Required("entity_id"): str}
)
async def _handle_cancel_queued(hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict) -> None:
    """The panel's own Cancel button, in the dialog of anything genuinely
    waiting its turn, not yet dispatched (a queued Zigbee rollout entry or
    a tier-blocked one alike) -- see rollout_manager.py's own
    async_cancel_queued docstring. No coordinator refresh needed
    afterwards: this entity's own staging status never changed (it was
    "ready" the whole time), only the rollout manager's own bookkeeping
    did, which the panel's own post-action _loadAll() already re-fetches."""
    data = _get_data(hass)
    if not data:
        connection.send_error(msg["id"], "not_found", "Update Manager isn't set up")
        return
    await data.rollout_manager.async_cancel_queued(msg["entity_id"])
    connection.send_result(msg["id"])


async def _async_run_manual_install(
    hass: HomeAssistant,
    data: UpdateManagerData | None,
    entity_id: str,
    to_version: str | None,
    service_data: dict[str, Any],
    ha_context: Context,
) -> None:
    """The non-queued half of _handle_install's own dispatch, as its own
    task (see that docstring for why it isn't awaited there) -- mirrors
    install_manager.py's own _async_run_install exactly, down to the log
    message, so a failure here gets the exact same "Failed updates"
    notification an auto-install failure does (via handle_manual_install_
    failure, deliberately without a backoff retry of its own, see that
    method's own docstring).

    Routed through data.install_manager.async_dispatch_install (its own
    lock) rather than calling hass.services.async_call directly whenever
    data exists, found live, 2026-11-04: a panel "Update all" click on a
    real batch (14 updates) dispatched every one of them through this exact
    function at once, none of them serialized against each other at all,
    and HACS's own backup step shares a single /tmp/hacs_backup directory
    across every install (see that lock's own comment), so several
    installing at the same moment raced each other there. Falls back to the
    bare service call whenever data is missing (the one case this already
    tolerated before, see the required_version line below), same as it
    always did."""
    try:
        if data:
            await data.install_manager.async_dispatch_install(service_data, context=ha_context)
        else:
            await hass.services.async_call("update", "install", service_data, blocking=True, context=ha_context)
    except Exception as exception:
        # Classified before logging, not after, so the log level can match
        # install_manager.py's own auto-install path (_async_run_install):
        # a too-old HA Core is a known, recoverable condition there,
        # deliberately logged at debug instead of a full .exception
        # traceback. Found by /simplify review, 2026-11-03: this path
        # still always logged a full traceback for that exact same
        # condition, the one place the two paths' otherwise-shared
        # classification diverged.
        required_version = min_ha_version_required(exception) if data and to_version else None
        reason = failure_reason_for(exception) if required_version is None else None
        if required_version is not None:
            _LOGGER.debug(
                "Update Manager postponed %s: needs Home Assistant %s or newer", entity_id, required_version
            )
        elif reason is not None:
            # Same "known, recoverable, not actually wrong" reasoning as the
            # required_version branch above, for the other labeled failure
            # this project recognizes (Marketplace's own one-time "accept
            # the warning" gate, see install_manager.py's own
            # _MARKETPLACE_WARNING_NOT_ACCEPTED_KEY comment): nothing here
            # needs a developer's traceback, a plain fact does the whole
            # job. Found live, 2026-11-04: this path still always logged a
            # full traceback for that exact same condition, same gap the
            # 2026-11-03 /simplify review above already closed for the
            # required_version case.
            _LOGGER.debug("Update Manager's manual install for %s failed: %s", entity_id, reason)
        else:
            _LOGGER.exception("Update Manager's manual install failed for %s", entity_id)
        if data and to_version:
            # Parked in self._postponed, same as install_manager.py's own
            # auto-install path, rather than just a labeled "Failed updates"
            # entry. Direct user feedback, 2026-11-02: a too-old HA Core
            # is true regardless of which path discovered it, so a manual
            # click learning it should update the same shared state auto-
            # install itself will otherwise only rediscover much later, on
            # its own schedule.
            if required_version is not None:
                await data.install_manager.async_mark_postponed(entity_id, to_version, required_version)
            else:
                data.install_manager.handle_manual_install_failure(entity_id, to_version, reason=reason)


@websocket_api.require_admin
@websocket_api.async_response
@websocket_api.websocket_command(
    vol.All(
        vol.Schema(
            {
                vol.Required("type"): "update_manager/install",
                vol.Required("entity_id"): str,
            },
            # A `backup` flag used to be a real, accepted (if ignored, see
            # this handler's own docstring) field here, removed 2026-11-18
            # once this was found to always decide the real value itself.
            # Without extra=vol.REMOVE_EXTRA, any caller still sending one
            # (a stale cached panel.js bundle, or a script/automation
            # calling this websocket command directly, it's require_admin
            # but otherwise unrestricted) now gets a hard validation
            # failure on a call that used to succeed -- found by
            # /code-review. Quietly dropped instead, same as
            # save_settings' own established precedent just below for an
            # unknown settings key. The outer vol.All(...) isn't optional
            # here (unlike a bare vol.Schema(...)) -- HA's own
            # websocket_command decorator reads schema.validators[0] to
            # find the command's own "type", which only a vol.All wrapper
            # exposes; a bare vol.Schema has no such attribute and breaks
            # this integration's own import entirely (found live,
            # 2026-11-24, confirmed via the real traceback: AttributeError,
            # 'Schema' object has no attribute 'validators').
            extra=vol.REMOVE_EXTRA,
        )
    )
)
async def _handle_install(hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict) -> None:
    """Explicit, user-initiated install (the panel's own Install button) --
    not a plain passthrough to update.install, because the entity might
    currently be "waiting" (postponed) or skipped (either a genuine user
    skip, or our own hide_postponed auto-skip). Direct user feedback
    (2026-07-17): choosing to install right now is a deliberate override of
    all of that -- postponed/skipped should clear immediately, not linger
    until the install itself finishes and a fresh state_changed happens to
    reclassify it (which, for a plain in_progress toggle, coordinator.py's
    own dedup wouldn't even trigger a re-classification for at all).

    update.install itself is dispatched as its own task, not awaited here
    (blocking=True would tie up this handler for as long as the actual
    install takes, e.g. a slow firmware flash) -- its own in_progress/
    installed_version attributes stream back to the panel live through the
    normal hass state-push mechanism regardless (see the panel's own
    _updateInstallProgress/_updateDialogProgress). Wrapped in its own
    try/except (see _async_run_manual_install below), found live,
    2026-10-24, right after install_manager.py's own auto-install failures
    started getting a real notification + backoff retry: this explicit,
    user-clicked path had *less* failure visibility than an automatic one,
    the wrong way around -- a bare async_create_task with no try/except at
    all around it, so a real failure here just vanished into HA's own
    generic unhandled-task-exception log, no Update Manager context, no
    notification, nothing.

    Requests a backup under the exact same condition install_manager.py's
    own _async_execute does (the entity's own supported_features includes
    UpdateEntityFeature.BACKUP), not a frontend-supplied flag. Found live,
    2026-11-18: the panel never actually sent one (update-manager-panel.js's
    own Update all/Install call only ever passes entity_id), so this always
    evaluated to no backup at all, for every entity, regardless of what it
    supports."""
    entity_id = msg["entity_id"]
    data = _get_data(hass)
    if data:
        await data.staging_skip_manager.async_forget(entity_id)
    state = hass.states.get(entity_id)
    if state is not None and state.attributes.get("skipped_version"):
        await hass.services.async_call("update", "clear_skipped", {"entity_id": entity_id}, blocking=True)
    service_data = install_service_data(hass, entity_id)

    # This connection's own user, not the default, fresh, contextless
    # Context HA would otherwise create for a service call made from backend
    # code. Found live, 2026-08-23: a genuinely user-clicked Update All
    # showed up in History as install_method "External", indistinguishable
    # from a real externally-triggered update, because neither dispatch path
    # below used to pass this connection's own context through to the actual
    # update.install call (see __init__.py's own "manual" vs "external"
    # comment, and _QueuedEntry.ha_context's own comment for the queued
    # case).
    ha_context = connection.context(msg)

    # A no-op for anything that isn't part of an active multi-device Zigbee
    # rollout (see rollout_manager.py's own docstring): queued means a
    # sibling device from the same network/model/version is already
    # installing right now; RolloutManager calls update.install for this
    # one itself once it's this entity's turn, so this handler must not
    # also dispatch it here. is_auto=False: a real, user-initiated click,
    # never attributed as "auto_installed" in install_log.py even if it
    # ends up dispatched later by RolloutManager instead of immediately.
    to_version = state.attributes.get("latest_version") if state else None
    queued = False
    if data and to_version:
        result = await data.rollout_manager.async_request_install(
            entity_id, to_version, service_data, is_auto=False, ha_context=ha_context
        )
        queued = result == "queued"
    if not queued:
        hass.async_create_task(_async_run_manual_install(hass, data, entity_id, to_version, service_data, ha_context))
    if data:
        # Awaited, not left to the state_changed event clear_skipped above
        # already schedules on its own -- that's a background task HA
        # fires and forgets, not guaranteed to have run yet by the time
        # this handler returns and the panel's own post-call _loadAll()
        # re-fetches (same race already fixed once this session for
        # save_settings/staging_skip.py's own skip/unskip calls).
        await data.coordinator.async_refresh_one(entity_id)
    connection.send_result(msg["id"], {"queued": queued})


@websocket_api.require_admin
@websocket_api.async_response
@websocket_api.websocket_command(
    {vol.Required("type"): "update_manager/stop_waiting", vol.Required("entity_id"): str}
)
async def _handle_stop_waiting(hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict) -> None:
    """Same action as rollout_manager.py's own Repair issue fix-flow
    (repairs.py), just reachable straight from the entity's own detail
    dialog too, not only via Settings > Repairs -- one obvious place for
    this action beats needing to know a Repair issue exists at all. Never
    touches the install itself, only stops treating this entity as
    blocking anything else -- see RolloutManager.async_stop_waiting_for's
    own docstring."""
    data = _get_data(hass)
    if data:
        await data.rollout_manager.async_stop_waiting_for(msg["entity_id"])
    connection.send_result(msg["id"])


@websocket_api.require_admin
@websocket_api.async_response
@websocket_api.websocket_command(
    {vol.Required("type"): "update_manager/skip", vol.Required("entity_id"): str}
)
async def _handle_skip(hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict) -> None:
    """A genuine user-initiated skip (the panel's own Skip button) -- not
    a plain passthrough like _handle_unskip below, because this one can
    target an entity staging_skip.py already auto-skipped for
    hide_postponed. Found live: clicking Skip there appeared to do nothing
    at all -- skipped_version already equalled latest_version in real HA
    state (the service call was a genuine no-op, no state_changed fired),
    and is_own_skip kept claiming the entity as staging_skip.py's own,
    leaving it classified as "waiting"/postponed instead of turning into a
    real, visible "Skipped". Forgetting the record *before* calling the
    service (so is_own_skip already disagrees by the time anything
    re-evaluates), then forcing coordinator.py to refresh this one entity
    immediately (since a no-op service call fires no event to trigger that
    on its own) fixes both halves of that."""
    entity_id = msg["entity_id"]
    data = _get_data(hass)
    if data:
        await data.staging_skip_manager.async_forget(entity_id)
    await hass.services.async_call("update", "skip", {"entity_id": entity_id}, blocking=True)
    if data:
        await data.coordinator.async_refresh_one(entity_id)
    connection.send_result(msg["id"])


@websocket_api.require_admin
@websocket_api.async_response
@websocket_api.websocket_command(
    {vol.Required("type"): "update_manager/unskip", vol.Required("entity_id"): str}
)
async def _handle_unskip(hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict) -> None:
    # No bookkeeping of our own needed for the skip itself -- this only
    # ever applies to a genuine user-initiated skip (see coordinator.py's
    # own is_own_skip distinction, and the panel's "Skipped" group), never
    # one staging_skip.py itself set, so there's no internal record to
    # reconcile on our side. The explicit refresh below is needed anyway:
    # found live, the panel's own post-call _loadAll() saw stale data
    # (still "Skipped") requiring a manual page refresh -- clear_skipped's
    # own resulting state_changed event is handled by coordinator.py as a
    # separate scheduled task, not guaranteed to have run yet by the time
    # this handler returns (same race already fixed for _handle_skip/
    # _handle_install).
    entity_id = msg["entity_id"]
    await hass.services.async_call("update", "clear_skipped", {"entity_id": entity_id}, blocking=True)
    data = _get_data(hass)
    if data:
        await data.coordinator.async_refresh_one(entity_id)
    connection.send_result(msg["id"])


@callback
@websocket_api.require_admin
@websocket_api.websocket_command({vol.Required("type"): "update_manager/get_settings"})
def _handle_get_settings(hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict) -> None:
    entry = _get_entry(hass)
    options = dict(entry.options) if entry else {}
    connection.send_result(
        msg["id"],
        {
            "options": options,
            "defaults": {**DEFAULT_WAIT_DAYS, **DEFAULT_NOTIFY_SETTINGS, CONF_NOTIFY_TARGETS: DEFAULT_NOTIFY_TARGETS},
        },
    )


@websocket_api.require_admin
@websocket_api.async_response
@websocket_api.websocket_command(
    # extra=vol.REMOVE_EXTRA (not the plain-dict default of rejecting
    # unknown keys): found via live testing that a config entry's stored
    # options can carry fields left over from an earlier settings design
    # (e.g. the removed *_blocked/*_mode from before 2026-07-16) that HA
    # never automatically cleans up. The panel now filters those out on its
    # own (see pickKnownSettings in the panel JS), but the backend
    # shouldn't hard-fail the whole save over stale keys either -- quietly
    # dropping them here is the more robust half of that same fix.
    vol.All(
        vol.Schema(
            {
                vol.Required("type"): "update_manager/save_settings",
                vol.Required(CONF_ENABLED): bool,
                vol.Required(CONF_SMALL_WAIT_DAYS): vol.All(vol.Coerce(int), vol.Range(min=0, max=365)),
                vol.Required(CONF_SMALL_AUTO_INSTALL): bool,
                vol.Required(CONF_MEDIUM_WAIT_DAYS): vol.All(vol.Coerce(int), vol.Range(min=0, max=365)),
                vol.Required(CONF_MEDIUM_AUTO_INSTALL): bool,
                vol.Required(CONF_LARGE_WAIT_DAYS): vol.All(vol.Coerce(int), vol.Range(min=0, max=365)),
                vol.Required(CONF_LARGE_AUTO_INSTALL): bool,
                # min=0, not 1: issue #19, 0 means skip the notice and
                # install as soon as it's otherwise allowed (announcer.py's
                # own decide_action).
                vol.Required(CONF_ANNOUNCE_HOURS): vol.All(vol.Coerce(int), vol.Range(min=0, max=336)),
                # None/"" = feature off entirely, the default. No schema-
                # level domain check (no precedent for that anywhere in
                # this file, see const.py's own comment); the panel's
                # entity: {filter: {domain: "ai_task"}} selector is the
                # first line of defense, a stale/removed entity otherwise
                # just fails open the same way a missing ai_task result
                # already does (ai_safety_check.py).
                vol.Required(CONF_AI_SAFETY_CHECK_ENTITY_ID): vol.Any(None, str),
                vol.Required(CONF_EXCLUDED_ENTITIES): [str],
                vol.Required(CONF_WHITELISTED_ENTITIES): [str],
                vol.Required(CONF_HIDE_POSTPONED): bool,
                vol.Required(CONF_SHOW_SKIPPED_UPDATES): bool,
                vol.Required(CONF_SHOW_NOT_INSTALLABLE_UPDATES): bool,
                vol.Required(CONF_TRUSTED_VOTERS): [str],
                # 14 generated entries (2 per weekday, see const.py's own
                # WEEKDAY_READY_OPTION_KEYS), not typed out by hand -- an
                # empty string for the time half means "any time that day",
                # anything else must be a real HH:MM.
                **{vol.Required(enabled_key): bool for enabled_key, _ in WEEKDAY_READY_OPTION_KEYS},
                **{
                    vol.Required(time_key): vol.Any("", vol.Match(r"^([01]\d|2[0-3]):[0-5]\d$"))
                    for _, time_key in WEEKDAY_READY_OPTION_KEYS
                },
                # 10 generated entries (2 channels x 5 categories, see
                # const.py's own DEFAULT_NOTIFY_SETTINGS), same "generated
                # from the dict of keys" convention as the weekday entries
                # above rather than 10 separately imported CONF_NOTIFY_*
                # names.
                **{vol.Required(key): bool for key in DEFAULT_NOTIFY_SETTINGS},
                vol.Required(CONF_NOTIFY_TARGETS): [str],
            },
            extra=vol.REMOVE_EXTRA,
        )
    )
)
async def _handle_save_settings(hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict) -> None:
    entry = _get_entry(hass)
    if not entry:
        connection.send_error(msg["id"], "not_found", "Update Manager isn't set up")
        return
    # "Never" and "always" contradicting each other for the same entity has
    # no sensible resolution -- rejected outright rather than silently
    # picking a winner, see const.py's own CONF_WHITELISTED_ENTITIES
    # comment. The panel's own entity pickers already filter each other's
    # picks out so this shouldn't normally be reachable through the UI
    # (see _buildAutoInstallCard), this is the backend's own last-resort
    # guard for anything else that might save options directly.
    overlap = set(msg[CONF_EXCLUDED_ENTITIES]) & set(msg[CONF_WHITELISTED_ENTITIES])
    if overlap:
        connection.send_error(
            msg["id"],
            "entity_on_both_lists",
            f"{', '.join(sorted(overlap))} can't be on both the never- and always-auto-update lists at once.",
        )
        return
    options = {k: v for k, v in msg.items() if k not in ("type", "id")}
    hass.config_entries.async_update_entry(entry, options=options)
    # Applied directly here too, awaited -- not just left to HA's own
    # config entry update-listener (__init__.py's update_listener), which
    # still also fires on its own (harmless: re-applying the same
    # already-applied state is a no-op), but only as a background task HA
    # schedules, never awaited by this handler. Found live: the panel's
    # own save button reloads Updates/History right after this call
    # resolves, and saw stale, not-yet-recomputed data (a newly-enabled
    # "hide postponed" hadn't actually skipped anything yet) because that
    # background task hadn't run yet at that point.
    await async_apply_options(hass, options)
    connection.send_result(msg["id"])


@websocket_api.require_admin
@websocket_api.async_response
@websocket_api.websocket_command({vol.Required("type"): "update_manager/github_link_start"})
async def _handle_github_link_start(hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict) -> None:
    data = _get_data(hass)
    if not data:
        connection.send_error(msg["id"], "not_found", "Update Manager isn't set up")
        return
    result = await data.github_auth_manager.async_start_device_flow()
    connection.send_result(msg["id"], result)


@callback
@websocket_api.require_admin
@websocket_api.websocket_command({vol.Required("type"): "update_manager/github_link_status"})
def _handle_github_link_status(hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict) -> None:
    data = _get_data(hass)
    status = data.github_auth_manager.link_status() if data else {"status": "idle", "username": None}
    connection.send_result(msg["id"], status)


@websocket_api.require_admin
@websocket_api.async_response
@websocket_api.websocket_command({vol.Required("type"): "update_manager/voter_stats"})
async def _handle_voter_stats(hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict) -> None:
    """None whenever there's nothing to show (not linked, or genuinely
    never voted, see community-votes' own analysis/README.md). The panel
    treats both the same way, no voter stats section at all."""
    data = _get_data(hass)
    username = data.github_auth_manager.linked_username if data else None
    stats = await data.voter_stats_manager.async_get_stats(username) if data and username else None
    connection.send_result(msg["id"], stats)


@websocket_api.require_admin
@websocket_api.async_response
@websocket_api.websocket_command({vol.Required("type"): "update_manager/github_unlink"})
async def _handle_github_unlink(hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict) -> None:
    data = _get_data(hass)
    if not data:
        connection.send_error(msg["id"], "not_found", "Update Manager isn't set up")
        return
    await data.github_auth_manager.async_unlink()
    connection.send_result(msg["id"])


def _is_restart_pending(hass: HomeAssistant, entity_id: str, version: str) -> bool:
    """Whether `version` is installed but still waiting for a restart. An
    older version that did run can still be rated."""
    state = hass.states.get(entity_id)
    if state is None or state.attributes.get("installed_version") != version:
        return False
    entry = er.async_get(hass).async_get(entity_id)
    if entry is None:
        return False
    return has_restart_issue(ir.async_get(hass).issues.values(), entry.platform, entry.unique_id)


def _release_url_for_version(hass: HomeAssistant, data: UpdateManagerData, entity_id: str, version: str) -> str | None:
    """The release_url that applies to this exact (entity_id, version) pair,
    the single place that decides this instead of trusting each caller to
    reconstruct it correctly (found by review, 2026-07-22: a first version
    of this had the frontend supply release_url itself, fragile, easy for a
    future caller to get subtly wrong or stale). Checked in two places:
    install_log.py's own entries (a specific past install, e.g. voting from
    the History tab, its own release_url captured at that exact time) first,
    since that's authoritative for a version that isn't the entity's current
    one; the entity's live state second, for the still-pending, not-yet-
    installed case, where no install_log entry exists yet."""
    for entry in reversed(data.install_log.entries):
        if entry["entity_id"] == entity_id and entry["to_version"] == version:
            return entry.get("release_url")
    state = hass.states.get(entity_id)
    if state is not None and state.attributes.get("latest_version") == version:
        return state.attributes.get("release_url")
    return None


def _from_version_for_version(hass: HomeAssistant, data: UpdateManagerData, entity_id: str, version: str) -> str | None:
    """The from_version (the version upgraded *from*) that applies to this
    exact (entity_id, version) pair -- mirrors _release_url_for_version's
    own two-case shape exactly, so a vote/verdict lookup resolves the whole
    jump (not just the destination) server-side, the same defensive
    precedent this file already established for release_url. Checked in the
    same two places: install_log.py's own entries (a specific past install,
    e.g. voting from the History tab, already carries its own from_version)
    first; the entity's live installed_version state second, for the
    still-pending, not-yet-installed case."""
    for entry in reversed(data.install_log.entries):
        if entry["entity_id"] == entity_id and entry["to_version"] == version:
            return entry.get("from_version")
    state = hass.states.get(entity_id)
    if state is not None and state.attributes.get("latest_version") == version:
        return state.attributes.get("installed_version")
    return None


async def _resolve_identity_for_version(
    hass: HomeAssistant, data: UpdateManagerData, entity_id: str, version: str
) -> ResolvedIdentity | None:
    """_release_url_for_version + _from_version_for_version +
    resolve_full_identity, the one pairing both _handle_verdict_for_version
    and _handle_vote need, resolved once instead of each handler repeating
    these steps on its own (found by review: resolve_full_identity does a
    device_registry lookup, worth not duplicating). None (rather than
    calling resolve_full_identity with a bogus from_version) whenever the
    from_version can't be determined at all -- same "can't identify this"
    treatment as a missing release_url."""
    release_url = _release_url_for_version(hass, data, entity_id, version)
    from_version = _from_version_for_version(hass, data, entity_id, version)
    if from_version is None:
        return None
    return await resolve_full_identity(hass, entity_id, release_url, version, from_version)


async def _async_resolve_my_verdict(hass: HomeAssistant, data: UpdateManagerData, identity: ResolvedIdentity) -> str | None:
    """Your own past verdict on this exact identity, local-cache-first
    (my_votes.py, immediately available even just after voting, before
    community-votes' own Action has processed it), falling back to your
    real vote file on community-votes (one request, only when the local
    record has nothing -- e.g. a vote cast before my_votes.py existed) and
    backfilling the local record on success. The one place both
    _handle_verdict_for_version ("what did I vote") and _handle_vote
    ("is this a change of vote") need this exact lookup (found by review:
    both used to repeat the same local-then-fallback-then-backfill steps
    by hand, and the _handle_vote copy was missing the backfill, silently
    paying the extra request again on every future check until an actual
    vote was cast)."""
    my_verdict = data.my_votes_manager.my_verdict(identity.jump_key)
    if my_verdict is not None:
        return my_verdict
    username = data.github_auth_manager.linked_username
    if not username:
        return None
    # async_fetch_my_vote reads a raw string straight off community-votes'
    # own real data, typed as plain str (not Verdict) since nothing
    # guarantees it's actually one of the two known values, narrowed
    # here instead of trusting it blindly, same "don't believe external
    # data without checking" reasoning this project already applies
    # elsewhere.
    fetched_verdict = await async_fetch_my_vote(hass, identity, username)
    # An if-statement, not a ternary: mypy's own narrowing for an "in" check
    # against a tuple of literals only reliably applies inside a real
    # branch, not a conditional expression's own two sides.
    if fetched_verdict in ("healthy", "problematic"):
        # The cast is safe exactly because of the check just above --
        # mypy's own "in" narrowing against a tuple of literals doesn't
        # narrow a plain str all the way to the matching Literal type on
        # its own, only rules out None.
        my_verdict = cast(Verdict, fetched_verdict)
    else:
        my_verdict = None
    if my_verdict is not None:
        await data.my_votes_manager.async_remember(identity.jump_key, my_verdict)
    return my_verdict


def _is_own_repo(identity: ResolvedIdentity | None, username: str | None) -> bool:
    """Whether username (the linked GitHub account) is identity's own repo
    owner -- shared by _handle_vote's own is_own_repo_healthy_vote and
    _handle_verdict_for_version's own own_repo (found by /simplify review:
    both independently repeated this exact owner_repo/username comparison).
    owner_repo is only ever set for the "hacs" identity category (see
    hacs_identity.py); a blueprint identity's own blueprint_identity isn't
    checked here, matching process-vote.yml's own "hacs only" asymmetric-
    weight rule this mirrors."""
    return bool(
        identity is not None
        and identity.owner_repo
        and username
        and identity.owner_repo.split("/", 1)[0].lower() == username.lower()
    )


@websocket_api.require_admin
@websocket_api.async_response
@websocket_api.websocket_command(
    {
        vol.Required("type"): "update_manager/verdict_for_version",
        vol.Required("entity_id"): str,
        vol.Required("version"): str,
    }
)
async def _handle_verdict_for_version(hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict) -> None:
    data = _get_data(hass)
    if not data:
        connection.send_error(msg["id"], "not_found", "Update Manager isn't set up")
        return
    # Reported separately from "verdict", not left for the frontend to infer
    # from a null verdict alone: found by review, 2026-07-22, many update
    # entities (every Zigbee/ZHA device firmware update, for one, the exact
    # category this project's own rollout-pacing feature paces) have no
    # release_url at all and can never be identified, "not yet rated" and
    # "can never be rated" look identical as a bare null verdict otherwise.
    # The panel uses this to hide vote controls entirely for these, instead
    # of offering a button that would always fail.
    identity = await _resolve_identity_for_version(hass, data, msg["entity_id"], msg["version"])
    # Deliberately always the uncached fetch, never CommunityVerdictManager's
    # own time-cached entry (tried once, reverted live 2026-07-22): that
    # cache is fine for the passive Updates-tab badge, up to an hour stale
    # is invisible there, but a user opening this exact dialog to check on a
    # vote they just cast found it showing that same up-to-an-hour-old
    # cached answer even after clicking the panel's own refresh button,
    # since nothing about a manual dialog open invalidates that cache
    # early. One extra live HTTP GET per dialog open is the right,
    # deliberate price for "always tell the truth right now" on an
    # interactive, user-initiated check.
    # Gathered concurrently, not two sequential awaits -- found by code
    # review, 2026-07-27: these are fully independent (the community-verdict
    # fetch never depends on your own vote, or vice versa), but
    # _async_resolve_my_verdict's own fallback path (no local my_votes.py
    # record yet) does its own separate live HTTP GET too, so the old
    # sequential order doubled this dialog-open's real network latency in
    # exactly that case.
    # Resolved up front, not after the fetch: passed straight into
    # async_fetch_verdict_uncached so it can exclude your own entry from
    # the generic list *before* capping it, and find your own reason via a
    # direct, cap-independent lookup instead of searching the (possibly
    # already-missing-you) capped result afterward -- found by review,
    # 2026-07-29: the previous post-hoc "search the capped list for my own
    # username" approach could silently come back empty whenever enough
    # other, more recent votes existed, even though a real reason existed
    # (see problematic_reasons_from_payload's own docstring for the full
    # reasoning).
    username = data.github_auth_manager.linked_username if data else None
    if identity is not None:
        (
            (verdict, other_jumps, trusted_vote, trusted_voters_matched, problematic_reasons, my_reason, my_live_verdict, fetch_ok),
            my_verdict,
        ) = await asyncio.gather(
            async_fetch_verdict_uncached(hass, identity, data.community_verdict_manager.trusted_voters, username),
            _async_resolve_my_verdict(hass, data, identity),
        )
        # Self-heals my_votes.py's own local record against a vote that's
        # been deleted directly on community-votes (direct user feedback,
        # 2026-08-01: the panel kept showing "you voted" with no way to
        # vote again, since the local record alone was ever consulted once
        # it had *any* entry -- see _async_resolve_my_verdict's own
        # docstring). Both this fetch and _async_resolve_my_verdict's own
        # cache-first lookup already ran above; reusing my_live_verdict here
        # costs nothing extra. Gated on all three: fetch_ok (never trust an
        # absence caused by a transient failure, not a real one -- see
        # EMPTY_VERDICT_RESULT's own comment), my_verdict is not None (only
        # a remembered vote can ever need forgetting), and is_stale (a vote
        # just cast is expected to be briefly missing from the live payload
        # while community-votes' own Action is still processing it -- must
        # keep being trusted regardless of what this same fetch just said,
        # or that exact "not yet rated" bug comes right back).
        if fetch_ok and my_verdict is not None and my_live_verdict is None:
            if data.my_votes_manager.is_stale(identity.jump_key, _STALE_VOTE_GRACE_PERIOD):
                await data.my_votes_manager.async_forget(identity.jump_key)
                my_verdict = None
        # Already paid for a genuinely live, uncached fetch above (see this
        # handler's own docstring for why) -- shares that same answer with
        # the row's own badge too instead of throwing it away once this
        # dialog closes, direct user feedback, 2026-12-04. Gated on
        # fetch_ok: a transient failure already falls back to EMPTY_VERDICT_RESULT-
        # shaped zeros above, which would otherwise overwrite a perfectly
        # good existing cache entry with a wrong "nobody's voted" one.
        if fetch_ok:
            data.coordinator.patch_cached_community_verdict(
                msg["entity_id"], msg["version"], verdict, trusted_vote, trusted_voters_matched
            )
    else:
        verdict, other_jumps, trusted_vote, trusted_voters_matched, problematic_reasons, my_reason, _, _ = EMPTY_VERDICT_RESULT
        my_verdict = None
    # A vote on your own repo is still accepted (see _handle_vote's own
    # is_own_repo_healthy_vote), but it never moves the public tally, so
    # the Updates-tab vote-nudge (its own _scanVoteNudgeCandidates) uses
    # this to skip offering these at all -- nudging someone to vote on
    # their own release is pointless.
    own_repo = _is_own_repo(identity, username)
    connection.send_result(
        msg["id"],
        {
            "verdict": verdict,
            "identifiable": identity is not None,
            "my_verdict": my_verdict,
            "own_repo": own_repo,
            "restart_pending": _is_restart_pending(hass, msg["entity_id"], msg["version"]),
            # Every other jump landing on this same destination version
            # (direct user feedback, 2026-07-24), my own jump excluded --
            # "verdict"/"my_verdict" above already are my own jump, always
            # shown first/primary in the dialog by construction.
            "other_jumps": other_jumps,
            # Whether a configured trusted voter is among the people who
            # voted on this exact jump (direct user feedback, 2026-07-27) --
            # the same fact community_verdict.py's own cache already
            # computes for the entity's *current* pending jump, now also
            # available for an arbitrary History entry's jump.
            "trusted_vote": trusted_vote,
            "trusted_voters_matched": trusted_voters_matched,
            # Every *other* problematic voter's own reason_category/notes/
            # link for my own jump (direct user feedback, 2026-07-29): a
            # vote's reason used to be write-only, collected on submission
            # but never read back anywhere. Excludes your own (see
            # my_reason below).
            "problematic_reasons": problematic_reasons,
            # Your own reason, split out above -- shown attached to your own
            # "You reported this jump as problematic" row instead of buried,
            # unattributed, in the general list.
            "my_reason": my_reason,
        },
    )


def _validate_web_url(value: str) -> str:
    """Rejects anything but a real http(s) URL -- a vote's own link ends up
    rendered as a clickable anchor for every Update Manager user who later
    looks at this exact version jump, on every instance, via community-
    votes (confirmed real, 2026-10-18, hacs/default PR review): a
    javascript: (or other) scheme here is stored-XSS against all of them,
    not just a mistake by whoever voted. The panel's own buildReasonItem
    already refuses to render anything but http(s) as a link either way,
    this closes the same hole from the submitting side too, matching
    community-votes' own process-vote.yml validation on its end."""
    if urlsplit(value).scheme not in ("http", "https"):
        raise vol.Invalid("link must be an http or https URL")
    return value


@websocket_api.require_admin
@websocket_api.async_response
@websocket_api.websocket_command(
    {
        vol.Required("type"): "update_manager/vote",
        vol.Required("entity_id"): str,
        # The exact version being voted on, either a specific install_log
        # entry (the History tab) or the entity's own current pending
        # version, see _release_url_for_version's own docstring for how the
        # matching release_url is resolved from just this.
        vol.Required("version"): str,
        vol.Required("verdict"): vol.In(["healthy", "problematic"]),
        vol.Optional("reason_category"): vol.In(REASON_CATEGORIES),
        vol.Optional("notes"): str,
        vol.Optional("link"): vol.All(str, _validate_web_url),
    }
)
async def _handle_vote(hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict) -> None:
    data = _get_data(hass)
    if not data:
        connection.send_error(msg["id"], "not_found", "Update Manager isn't set up")
        return

    # Enforced here too: an already-open panel can still show the button.
    # "problematic" stays allowed, an install can break before a restart.
    if msg["verdict"] == "healthy" and _is_restart_pending(hass, msg["entity_id"], msg["version"]):
        connection.send_error(msg["id"], "restart_pending", "Restart Home Assistant before marking this update as healthy")
        return

    identity = await _resolve_identity_for_version(hass, data, msg["entity_id"], msg["version"])
    if identity is None:
        connection.send_error(msg["id"], "not_identifiable", "This update can't be identified for voting yet")
        return

    # Split into two distinct messages (found live, 2026-08-16): a stored
    # link that just failed to refresh (maybe transient, maybe not -- this
    # single attempt can't tell) isn't the same situation as never having
    # linked at all, and "Link your GitHub account first" read as if the
    # link had never happened when it had. is_linked checked first, before
    # attempting the refresh, so it reflects whether a link exists at all,
    # not whatever this one attempt's outcome was.
    if not data.github_auth_manager.is_linked:
        connection.send_error(msg["id"], "not_linked", "Link your GitHub account first")
        return

    access_token = await data.github_auth_manager.async_get_valid_access_token()
    if access_token is None:
        connection.send_error(
            msg["id"], "link_broken", "Couldn't refresh your GitHub link. Try voting again, or check Settings if this keeps happening."
        )
        return

    # Checked before submitting, not derived from the vote itself: this is
    # the one place that already knows whether you voted on this exact
    # version before, so the panel can say "updated" instead of "submitted"
    # -- community-votes' own process-vote.yml now replaces a repeat vote
    # from the same person instead of rejecting it as a duplicate
    # (2026-07-23, direct user feedback: changing your mind about an update
    # you already rated is a completely normal thing to want). Same
    # local-then-fallback lookup _handle_verdict_for_version uses, so this
    # reads correctly even for a vote cast before my_votes.py existed.
    is_vote_update = await _async_resolve_my_verdict(hass, data, identity) is not None

    try:
        await async_submit_vote(
            hass,
            access_token,
            identity,
            msg["verdict"],
            msg.get("reason_category"),
            msg.get("notes"),
            msg.get("link"),
        )
    except Exception:
        connection.send_error(msg["id"], "vote_failed", "Couldn't submit the vote, try again")
        return
    await data.my_votes_manager.async_remember(identity.jump_key, msg["verdict"])
    # Mirrors process-vote.yml's own "Asymmetric weight for the repo owner
    # (hacs only)" rule (weight 0 for a maintainer's own "healthy" vote --
    # not an independent verification, just the maker approving their own
    # release) so the panel can say so instead of silently showing a
    # standing that doesn't reflect the vote just cast. Found live,
    # 2026-07-30: a repo owner voting healthy on their own release saw
    # "0 healthy" right after "Thanks for your vote!" with no explanation.
    linked_username = data.github_auth_manager.linked_username
    is_own_repo_healthy_vote = msg["verdict"] == "healthy" and _is_own_repo(identity, linked_username)
    connection.send_result(
        msg["id"], {"updated": is_vote_update, "own_repo_healthy_vote": is_own_repo_healthy_vote}
    )


def async_setup_websocket_api(hass: HomeAssistant) -> None:
    """Registers the commands once. Safe to call again on entry reload
    (e.g. after saving settings) -- HA raises on a duplicate registration,
    so this is guarded rather than relying on callers."""
    if hass.data.get(_WS_REGISTERED):
        return
    hass.data[_WS_REGISTERED] = True
    websocket_api.async_register_command(hass, _handle_updates)
    websocket_api.async_register_command(hass, _handle_refresh_community_verdicts)
    websocket_api.async_register_command(hass, _handle_github_release_notes)
    websocket_api.async_register_command(hass, _handle_blog_announcement)
    websocket_api.async_register_command(hass, _handle_spook_blueprint_source)
    websocket_api.async_register_command(hass, _handle_notifications_blueprint_usage)
    websocket_api.async_register_command(hass, _handle_notify_target_options)
    websocket_api.async_register_command(hass, _handle_device_identity)
    websocket_api.async_register_command(hass, _handle_install_log)
    websocket_api.async_register_command(hass, _handle_cancel_pending_install)
    websocket_api.async_register_command(hass, _handle_retry_ai_check)
    websocket_api.async_register_command(hass, _handle_force_ready)
    websocket_api.async_register_command(hass, _handle_cancel_queued)
    websocket_api.async_register_command(hass, _handle_install)
    websocket_api.async_register_command(hass, _handle_stop_waiting)
    websocket_api.async_register_command(hass, _handle_skip)
    websocket_api.async_register_command(hass, _handle_unskip)
    websocket_api.async_register_command(hass, _handle_get_settings)
    websocket_api.async_register_command(hass, _handle_save_settings)
    websocket_api.async_register_command(hass, _handle_github_link_start)
    websocket_api.async_register_command(hass, _handle_github_link_status)
    websocket_api.async_register_command(hass, _handle_voter_stats)
    websocket_api.async_register_command(hass, _handle_github_unlink)
    websocket_api.async_register_command(hass, _handle_vote)
    websocket_api.async_register_command(hass, _handle_verdict_for_version)
