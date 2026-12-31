"""Exposes Update Manager's computed state over HA's websocket API. This,
not the summary sensor, is the panel's data source; a growing update list
and install history don't belong in an entity state.

Also the panel's only way to change settings: save_settings writes the
config entry's options through hass.config_entries.async_update_entry, as
the old options flow did. Single-instance integration, so there is at most
one entry and one set of managers."""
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

# How long a remembered vote (my_votes.py) is trusted before
# _handle_verdict_for_version cross-checks it against live community-votes
# data: longer than process-vote.yml needs to process a new vote plus the up
# to 5 minutes raw.githubusercontent.com can serve the old file, short enough
# that a deleted vote heals on a later dialog open. See
# MyVotesManager.is_stale.
_STALE_VOTE_GRACE_PERIOD = timedelta(minutes=15)


async def async_apply_options(hass: HomeAssistant, options: dict) -> None:
    """Applies newly saved settings to every manager in place. Shared by
    _handle_save_settings (awaited, so the panel's reload sees fresh data)
    and __init__.py's update_listener (a harmless repeat as a background
    task)."""
    data = _get_data(hass)
    if not data:
        return
    master_enabled = bool(options.get(CONF_ENABLED, True))
    # The coordinator's rules recompute goes first, because both managers read
    # its cache. install_manager and staging_skip_manager are independent, so
    # they run concurrently; staging_skip_manager's two calls stay sequential
    # because they share one lock.
    # Before the coordinator's, whose recompute fires the listeners that read
    # install_manager's rules (the "Needs manual install" sensor and
    # notifications).
    data.install_manager.update_rules(auto_install_rules_from_options(options))
    await data.coordinator.async_update_rules(
        rules_from_options(options),
        excluded_entities_from_options(options),
        schedule_from_options(options),
        whitelisted_entities_from_options(options),
    )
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
        # Empties any Zigbee or tier wait as soon as the switch turns off (see
        # rollout_manager.py's async_set_master_enabled), so nothing looks like
        # it is still happening while paused.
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
    # One shared instant for the whole response, so every entity describes the
    # same moment.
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
                # See install_manager.py's is_cancelled docstring: a "waiting"
                # update whose auto-install was cancelled before it became
                # ready has no PendingAnnouncement (pending_install below stays
                # None) to show that, so this lets the panel's
                # projectedAutoInstallTime tell it apart from an untouched one.
                "auto_install_cancelled": install_manager.is_cancelled(entry["entity_id"], entry["latest_version"]),
                # None for a plain, manual cancel; the AI safety check's own
                # short explanation when that's what cancelled it instead,
                # see install_manager.py's own cancelled_reason docstring.
                "auto_install_cancel_reason": install_manager.cancelled_reason(
                    entry["entity_id"], entry["latest_version"]
                ),
                # The AI safety check's outcome ("passed" or "failed") for this
                # jump, or None if it never ran (see install_manager.py's
                # ai_check_result). ai_check_reason_code picks a translated
                # "failed" sentence for the timeline; without one,
                # ai_check_reason (free text or a provider error) is only shown
                # behind the "why" button.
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
                        # The real PendingAnnouncement of a "ready" update, so
                        # the dialog can show "Announced" like History does.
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
            # Tier-gate counterpart of rollout_groups (see rollout_manager.py):
            # who is held back until something less disruptive finishes
            # (entity_id -> the blocking entity_id, or null), and who has
            # passed the stuck threshold and shows the wrench badge.
            "tier_waiting": data.rollout_manager.tier_blocked_entity_ids(),
            # The tier_waiting keys blocked by HA's backup lock in particular,
            # so the panel can say "waiting for X's backup to finish" (see
            # tier_blocked_due_to_backup_entity_ids).
            "tier_waiting_backup": list(data.rollout_manager.tier_blocked_due_to_backup_entity_ids()),
            "stuck": data.rollout_manager.stuck_since_snapshot(),
            # Entities recently seen in_progress (see rollout_manager.py's
            # _RECENTLY_INSTALLING_GRACE), so the panel's "is this installing"
            # state survives a reload.
            "recently_installing": data.rollout_manager.recently_installing_entity_ids(dt_util.utcnow()),
        },
    )


@websocket_api.require_admin
@websocket_api.async_response
@websocket_api.websocket_command({vol.Required("type"): "update_manager/refresh_community_verdicts"})
async def _handle_refresh_community_verdicts(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict
) -> None:
    """The panel's manual refresh button: also pulls in the latest
    community-votes data rather than CommunityVerdictManager's hour-long
    cache. Awaited, so the panel's next update_manager/updates call sees the
    patched cache.

    It first prunes entities whose integration or app is gone
    (async_prune_removed_entities, #20), then re-evaluates pending and
    postponed auto-installs (install_manager.py's async_force_reevaluate) so
    a stale "Scheduled updates" entry clears right away."""
    data = _get_data(hass)
    if not data:
        connection.send_error(msg["id"], "not_found", "Update Manager isn't set up")
        return
    await data.coordinator.async_prune_removed_entities()
    # A manual refresh also refreshes the shared firmware-version table and
    # re-checks what is worth submitting, limited to recent installs (see
    # coordinator.py's async_force_refresh_firmware_versions). Both run
    # concurrently, because they hit independent resources.
    recent_entity_ids = data.install_log.entity_ids_installed_since(
        dt_util.utcnow() - FIRMWARE_SUBMISSION_RECENT_INSTALL_WINDOW
    )
    await asyncio.gather(
        data.coordinator.async_force_refresh_community_verdicts(),
        data.coordinator.async_force_refresh_firmware_versions(recent_entity_ids),
    )
    # Fills in real from/to versions for History entries logged before they
    # were known, now that the refresh may have learned them.
    await data.install_log.async_backfill_real_versions(data.firmware_version_manager)
    # The same catch-up for a known add-on's release_url and display versions
    # (see async_backfill_addon_display); registry-only and cheap.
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
    """Checks remembered votes against live community-votes data when the
    panel's refresh button is pressed, and forgets the ones that are gone.

    A vote younger than _STALE_VOTE_GRACE_PERIOD is skipped: the live file
    may still be a cached copy from before it, so its absence proves
    nothing yet (#41). A failed fetch is skipped too, so a network hiccup
    never forgets a real vote. The fetches run concurrently since they
    share no state."""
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
    # One save for all forgotten votes, not one per vote.
    stale_jump_keys = [jump_key for jump_key, live_vote in (r for r in results if r is not None) if live_vote is None]
    await data.my_votes_manager.async_forget_many(stale_jump_keys)


async def async_fetch_github_release_notes(
    hass: HomeAssistant,
    release_url: str | None,
    access_token: str | None,
    from_version: str | None = None,
    to_version: str | None = None,
) -> tuple[str, str, str | None, str | None, bool] | None:
    """(owner, repo, notes, corrected_url, degraded) taken from GitHub's
    release(s) at release_url. Used for History and as the panel's fallback
    when the entity has no notes of its own: HACS returns None while a
    restart is pending or the installed version isn't in its published tags,
    and Supervisor add-ons have no release_url without
    addon_upstream_repos.py's table (see vendor_fallback_urls.py's
    release_url_for_entity). owner and repo are returned so the frontend can
    linkify #1234 and @username.

    to_version, when given, corrects release_url's tag by matching the
    fetched list (see find_release_by_version), because for HACS release_url
    means "latest available", which showed the wrong notes after a
    downgrade. Without a match it stays uncorrected. A matched release's
    body is used directly instead of fetching it again.

    corrected_url is that match's `html_url`, or None without a correction,
    so the frontend's "Read release announcement" link follows the corrected
    notes (see insertReleaseNotesSection).

    With from_version, the notes of every release in the jump are compiled
    first (see compile_release_range), falling back to the single release's
    body when the listing fails, so a hiccup on the heavier endpoint never
    loses the notes.

    degraded is True when a range was expected but only a single body or
    nothing came back, so release_notes_prefetch.py retries instead of
    caching it as final. False without from_version or when the full range
    compiled.

    For home-assistant/core every .0 release's body in the result is
    replaced by its blog announcement intro, because a jump often crosses a
    .0 boundary; patch releases keep their GitHub body.

    Uses the linked GitHub account's token when available (5000 requests an
    hour instead of 60), but doesn't require one. None when release_url
    isn't a GitHub release URL or the lookup fails."""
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
                    # calendar_dot_zero_versions_between only returns something
                    # for calendar-style versions. Without it, a .0 release
                    # between the two versions (2026.12.0 in a 2026.11.3 to
                    # 2026.12.1 jump) could be missing from GitHub's /releases
                    # list, and its blog summary never showed. See that
                    # function.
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
                            # Capped like _async_ensure_releases_present's
                            # fetch above, because a long-overdue jump can feed
                            # just as many entries here.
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
                    # matched already holds this release's body, so the
                    # single-tag fetch below isn't needed.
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
    # Same "## {tag_name}" heading and Core .0 substitution as the
    # matched-release path. Reached when neither from_version nor to_version
    # was given, or the listing fetch failed.
    owner_, repo_, notes_, corrected_url_ = await _async_single_release_result(hass, owner, repo, data, tag, None, access_token)
    return (owner_, repo_, notes_, corrected_url_, bool(from_version))


_T = TypeVar("_T")
_R = TypeVar("_R")


async def _gather_capped(items: Iterable[_T], fn: Callable[[_T], Awaitable[_R]]) -> list[_R]:
    """asyncio.gather(*(fn(item) for item in items)), with at most
    _MAX_CONCURRENT_GITHUB_FETCHES calls at once; shared by this module's
    two call sites."""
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
    """(owner, repo, notes, corrected_url) for an already fetched release
    dict, shared by async_fetch_github_release_notes's matched-release path
    and its single-tag fallback. It stays a 4-tuple, because whether a
    single release is degraded depends on from_version, which this helper
    doesn't know.

    access_token only decides whether a download count is added, not whether
    the release is fetched."""
    downloads = release_download_count(release, repo) if access_token else None
    notes = await _async_blog_aware_section(
        hass, owner, repo, release.get("tag_name", tag), release.get("body"), release.get("published_at"), downloads
    )
    return (owner, repo, notes, corrected_url)


async def _async_ensure_releases_present(
    hass: HomeAssistant, headers: dict[str, str], owner: str, repo: str, releases: list[dict[str, Any]], versions: list[str]
) -> list[dict[str, Any]]:
    """`releases` (GitHub's newest-first /releases list) with any of
    `versions` missing from it spliced in at the right place. A published
    release can be absent from the list while still fetching fine by tag
    (`GET /releases/tags/{tag}`), and select_release_range then treated it
    as nonexistent and walked to the end of the page, so a single-version
    jump showed months of notes.

    Spliced by published_at, because the position matters for the prerelease
    window and the from_version stop.

    Versions that also fail the direct fetch (a nonexistent tag, a network
    error, or an unprefixed version whose real tag is "v24.0.1") are left
    out, and select_release_range's own fallback applies."""
    present = {strip_version_prefix(r.get("tag_name", "")) for r in releases}
    missing = {v for v in versions if strip_version_prefix(v) not in present}
    if not missing:
        return releases
    session = async_get_clientsession(hass)
    # Capped, because calendar_dot_zero_versions_between can return one entry
    # per month of the jump, dozens for a very outdated version. _gather_capped
    # uses _MAX_CONCURRENT_GITHUB_FETCHES, the same limit
    # release_notes_prefetch.py uses.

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
    """The small grey date and download line placed under a version
    heading (#37), or "" when neither is known.

    HA's sanitizer strips style and class, so the size and colour come from
    <font size="1" color="gray">, which it keeps. The panel's
    _tightenReleaseMetaSpacing matches this exact div/font shape, so keep
    it. The date is shown in the instance's local timezone."""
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
    """A "## {tag_name}" heading followed by the body, except for projects
    whose monthly .0 releases are better explained by their blog
    announcement than by GitHub's PR list: home-assistant/core
    (async_fetch_core_announcement) and esphome/esphome
    (async_fetch_esphome_announcement), looked up in
    BLOG_ANNOUNCEMENT_FETCHERS by (owner, repo). Only the short intro is
    used, not the whole post.

    Falls back to the GitHub body when the announcement fetch finds nothing.
    None, without a heading, when there is nothing to show, so an empty
    section adds no bare heading."""
    fetch_announcement = BLOG_ANNOUNCEMENT_FETCHERS.get((owner, repo))
    if fetch_announcement is not None and strip_version_prefix(tag_name).endswith(".0"):
        announcement = await fetch_announcement(hass, tag_name)
        if announcement and announcement.get("intro"):
            body = announcement["intro"]
    if not body:
        return None
    # Below the heading rather than above it, so trimming the changelog
    # from a version's heading onward keeps the line with its own version.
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
        # Optional: with entity_id a correct release_url is derived again
        # through corrected_release_url instead of trusting the caller's.
        # install_log.py entries keep the release_url captured at install time,
        # and old Core entries still have a non-GitHub URL that
        # parse_release_url can't use. A no-op for everything except Core,
        # Supervisor and OS.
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
    # Fast path: install_log.py's async_log_install already fetched this at
    # install time (release_notes_cache.py's `history`), and an installed
    # release's notes don't change. Needs entity_id, because `history` is keyed
    # by it; only History entries pass one.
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
    """The project-agnostic replacement for the former Core and ESPHome
    announcement handlers (see BLOG_ANNOUNCEMENT_FETCHERS). Returns the same
    "nothing to show" shape for an unknown project and for a fetch that
    found nothing."""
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
    """How many of the user's automations use this project's Notifications
    blueprint, so the panel can link to them instead of only offering the
    import link.

    The saved file can be at any path (an imported blueprint is only
    suggested "<github-owner>/<file-basename>.yaml" and can be renamed), so
    the file is found by matching each automation blueprint's source_url
    against our published URL, and automations_with_blueprint is asked about
    that path."""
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
            # automations_with_blueprint ignores whether an automation is
            # enabled, so disabled ones are filtered out here: they can't send
            # duplicate notifications.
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
    """Fills the panel's Phone field: every notify entity (a Companion App
    device, through notify.send_message) plus every legacy notify service
    (such as a YAML group), except send_message itself. An entity selector
    can't show legacy services, so both are listed here, as in
    ha-notify-dashboard's _mirror_dismiss_options."""
    entity_options = [{"value": entity_id, "label": entity_id} for entity_id in sorted(hass.states.async_entity_ids("notify"))]
    service_options = [
        {"value": service, "label": f"{service} (notify group/service)"}
        for service in sorted(hass.services.async_services_for_domain("notify"))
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
            # Not info.count: on a NamedTuple that is the built-in .count()
            # method, which can't be serialized, so SpookBlueprintInfo uses
            # another field name.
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
        # Set by the panel's "load older history" click or the dialog's
        # backfill (see _loadOlderHistory); True asks for everything the
        # default page left out.
        vol.Optional("all"): bool,
    }
)
def _handle_install_log(hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict) -> None:
    # install_log.entries stays the full, oldest-first list; only this response
    # is sliced, so _release_url_for_version and _from_version_for_version are
    # unaffected.
    data = _get_data(hass)
    all_entries = data.install_log.entries if data else []
    # Default (unpaginated) page: recent entries unioned with each entity's
    # own per-entity floor, reusing install_log_retention.py's same policy
    # shape (just a shorter window, see DEFAULT_PAGE_POLICY's own comment)
    # so a rarely-updating entity's history is never missing on first load
    # just because it's older than the recent window.
    keep = entries_to_keep_full_notes(all_entries, DEFAULT_PAGE_POLICY, dt_util.utcnow())
    if msg.get("all"):
        # The complement of the default page's `keep` set rather than a date
        # cursor: another entity's per-entity pick can be older than the
        # client's oldest entry without being on the default page, and a date
        # cutoff would never send it.
        entries = [entry for i, entry in enumerate(all_entries) if i not in keep]
        has_more = False
    else:
        # has_more tells the panel whether its "show older history" button has
        # anything to load.
        entries = [all_entries[i] for i in sorted(keep)]
        has_more = len(entries) < len(all_entries)
    connection.send_result(msg["id"], {"entries": entries, "has_more": has_more})


@websocket_api.require_admin
@websocket_api.async_response
@websocket_api.websocket_command(
    {
        vol.Required("type"): "update_manager/cancel_pending_install",
        vol.Required("entity_id"): str,
        # The version to cancel auto-install for. Required, because this can be
        # called before a PendingAnnouncement exists (see install_manager.py's
        # async_cancel).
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
        # Required, to pin the retry to the jump the dialog showed; a stale
        # click is a no-op (see install_manager.py's async_retry_ai_check).
        vol.Required("to_version"): str,
    }
)
async def _handle_retry_ai_check(hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict) -> None:
    """The panel's "Try again" button next to a failed AI safety check.
    Awaited until done (see async_retry_ai_check), because the progress
    button shows a spinner until then and then reads the result."""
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
        # Required, to pin the override to the jump the panel showed.
        vol.Required("to_version"): str,
    }
)
async def _handle_force_ready(hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict) -> None:
    """The panel's "Ready now" button for a "waiting" update; see
    coordinator.py's async_force_ready."""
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
    """The panel's Cancel button for anything waiting its turn and not yet
    dispatched, a queued Zigbee rollout or a tier-blocked entry (see
    rollout_manager.py's async_cancel_queued). No coordinator refresh is
    needed, because the staging status didn't change."""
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
    """The non-queued half of _handle_install's dispatch, run as a task.
    Mirrors install_manager.py's _async_run_install, so a failure gets the
    same "Failed updates" notification (through
    handle_manual_install_failure, without a retry).

    Goes through install_manager.async_dispatch_install and its lock,
    because "Update all" otherwise dispatched every install at once and HACS
    backups collide in one shared directory. Falls back to the plain service
    call without data."""
    try:
        if data:
            await data.install_manager.async_dispatch_install(service_data, context=ha_context)
        else:
            await hass.services.async_call("update", "install", service_data, blocking=True, context=ha_context)
    except Exception as exception:
        # Classified before logging, so a too-old HA Core is logged at debug
        # like the auto-install path rather than with a traceback.
        required_version = min_ha_version_required(exception) if data and to_version else None
        reason = failure_reason_for(exception) if required_version is None else None
        if required_version is not None:
            _LOGGER.debug(
                "Update Manager postponed %s: needs Home Assistant %s or newer", entity_id, required_version
            )
        elif reason is not None:
            # The same for Marketplace's one-time "accept the warning" gate
            # (see install_manager.py's _MARKETPLACE_WARNING_NOT_ACCEPTED_KEY):
            # a known condition that needs no traceback.
            _LOGGER.debug("Update Manager's manual install for %s failed: %s", entity_id, reason)
        else:
            _LOGGER.exception("Update Manager's manual install failed for %s", entity_id)
        if data and to_version:
            # Parked in self._postponed like the auto-install path, because a
            # too-old HA Core is true however it was discovered.
            if required_version is not None:
                await data.install_manager.async_mark_postponed(entity_id, to_version, required_version)
            else:
                data.install_manager.handle_manual_install_failure(entity_id, to_version, reason=reason)


async def async_start_manual_install(hass: HomeAssistant, entity_id: str, ha_context: Context) -> bool:
    """A user-initiated install, from the panel's Install button or a phone
    notification's Install action: clears a postponement or skip, requests a
    backup where supported, goes through the Zigbee rollout queue, and runs
    the install with the same failure handling as an automatic one. Returns
    whether the install was queued behind a rollout sibling."""
    data = _get_data(hass)
    if data:
        await data.staging_skip_manager.async_forget(entity_id)
    state = hass.states.get(entity_id)
    if state is not None and state.attributes.get("skipped_version"):
        await hass.services.async_call("update", "clear_skipped", {"entity_id": entity_id}, blocking=True)
    service_data = install_service_data(hass, entity_id)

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
        # Awaited, because the state change from clear_skipped is handled in a
        # background task that may not have run before the panel reloads.
        await data.coordinator.async_refresh_one(entity_id)
    return queued


@websocket_api.require_admin
@websocket_api.async_response
@websocket_api.websocket_command(
    vol.All(
        vol.Schema(
            {
                vol.Required("type"): "update_manager/install",
                vol.Required("entity_id"): str,
            },
            # A `backup` field used to be accepted here. vol.REMOVE_EXTRA
            # quietly drops it instead of failing a stale panel or script, as
            # save_settings does for unknown keys. The outer vol.All is
            # required, because HA's websocket_command decorator reads
            # schema.validators[0] for the command type, which a bare
            # vol.Schema doesn't have.
            extra=vol.REMOVE_EXTRA,
        )
    )
)
async def _handle_install(hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict) -> None:
    """The panel's Install button. Not a plain passthrough, because
    installing now overrides a postponement or a skip (also our
    hide_postponed one), which should clear immediately instead of after the
    install.

    update.install runs as a task rather than awaited, because an install
    can take long; its progress streams to the panel through state updates.
    It is wrapped in _async_run_manual_install so a failure gets the same
    notification as an automatic one.

    A backup is requested under the same condition as install_manager.py's
    _async_execute (the entity supports UpdateEntityFeature.BACKUP), not
    from a frontend flag."""
    # This connection's user context rather than a fresh one, so History
    # records the install as "manual" instead of "external" (see __init__.py's
    # "manual" vs "external" comment and _QueuedEntry.ha_context).
    queued = await async_start_manual_install(hass, msg["entity_id"], connection.context(msg))
    connection.send_result(msg["id"], {"queued": queued})


@websocket_api.require_admin
@websocket_api.async_response
@websocket_api.websocket_command(
    {vol.Required("type"): "update_manager/stop_waiting", vol.Required("entity_id"): str}
)
async def _handle_stop_waiting(hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict) -> None:
    """The same action as rollout_manager.py's Repair issue fix flow
    (repairs.py), also reachable from the entity's dialog. Never touches the
    install; it only stops this entity from blocking others (see
    RolloutManager.async_stop_waiting_for)."""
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
    """The panel's Skip button. If staging_skip.py already auto-skipped the
    entity, update.skip changes nothing and is_own_skip keeps it
    "postponed". So the record is forgotten first, and the entity is
    refreshed afterwards because a no-op call fires no event."""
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
    # No bookkeeping of our own, because this only applies to a real user skip.
    # The explicit refresh is needed because coordinator.py handles
    # clear_skipped's state change in a separate task that may not have run
    # before the panel reloads.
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
    # extra=vol.REMOVE_EXTRA, because stored options can carry keys from older
    # settings versions that HA never cleans up. The panel already filters them
    # (pickKnownSettings); the backend drops them too instead of failing the
    # save.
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
                # 14 generated entries, 2 per weekday (see const.py's
                # WEEKDAY_READY_OPTION_KEYS). An empty time means "any time
                # that day"; anything else must be HH:MM.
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
    # "Never" and "always" for the same entity can't both apply, so this is
    # rejected (see const.py's CONF_WHITELISTED_ENTITIES). The panel's pickers
    # already prevent it (see _buildAutoInstallCard); this guards other
    # callers.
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
    # Applied here too and awaited, because update_listener only runs as a
    # background task and the panel reloads right after this call.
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
    """The release_url for this (entity_id, version) pair, decided in one
    place instead of by the caller. install_log.py's entry for a past
    install comes first; the entity's live state covers the pending update."""
    for entry in reversed(data.install_log.entries):
        if entry["entity_id"] == entity_id and entry["to_version"] == version:
            return entry.get("release_url")
    state = hass.states.get(entity_id)
    if state is not None and state.attributes.get("latest_version") == version:
        return state.attributes.get("release_url")
    return None


def _from_version_for_version(hass: HomeAssistant, data: UpdateManagerData, entity_id: str, version: str) -> str | None:
    """The from_version for this (entity_id, version) pair, looked up like
    _release_url_for_version so the whole jump is resolved server-side: the
    install_log.py entry first, the live installed_version second."""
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
    """_release_url_for_version, _from_version_for_version and
    resolve_full_identity together, shared by _handle_verdict_for_version
    and _handle_vote. None when the from_version can't be determined."""
    release_url = _release_url_for_version(hass, data, entity_id, version)
    from_version = _from_version_for_version(hass, data, entity_id, version)
    if from_version is None:
        return None
    return await resolve_full_identity(hass, entity_id, release_url, version, from_version)


async def _async_resolve_my_verdict(hass: HomeAssistant, data: UpdateManagerData, identity: ResolvedIdentity) -> str | None:
    """Your own verdict on this identity: the local my_votes.py record first
    (available right after voting), otherwise your vote file on
    community-votes, which is then stored locally. Shared by
    _handle_verdict_for_version and _handle_vote."""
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
        # The cast is safe because of the check above: mypy's "in" narrowing
        # against a tuple of literals only rules out None and doesn't narrow a
        # plain str to the matching Literal type.
        my_verdict = cast(Verdict, fetched_verdict)
    else:
        my_verdict = None
    if my_verdict is not None:
        await data.my_votes_manager.async_remember(identity.jump_key, my_verdict)
    return my_verdict


def _is_own_repo(identity: ResolvedIdentity | None, username: str | None) -> bool:
    """Whether username (the linked GitHub account) owns the identity's
    repo; shared by _handle_vote and _handle_verdict_for_version. owner_repo
    only exists for "hacs" identities, matching process-vote.yml's "hacs
    only" weighting rule."""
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
    # Reported separately from "verdict": many update entities, such as Zigbee
    # firmware, have no release_url and can never be identified, which a null
    # verdict alone can't tell from "no votes yet". The panel hides the vote
    # controls for these.
    identity = await _resolve_identity_for_version(hass, data, msg["entity_id"], msg["version"])
    # Always the uncached fetch: after voting, the user expects the dialog to
    # show the current state, not CommunityVerdictManager's hour-old cache. Run
    # concurrently with your own verdict lookup, which can make its own
    # request. Resolved first and passed to async_fetch_verdict_uncached, so
    # your entry is excluded from the list before it is capped and your reason
    # is found directly (see problematic_reasons_from_payload).
    username = data.github_auth_manager.linked_username if data else None
    if identity is not None:
        (
            (verdict, other_jumps, trusted_vote, trusted_voters_matched, problematic_reasons, my_reason, my_live_verdict, fetch_ok),
            my_verdict,
        ) = await asyncio.gather(
            async_fetch_verdict_uncached(hass, identity, data.community_verdict_manager.trusted_voters, username),
            _async_resolve_my_verdict(hass, data, identity),
        )
        # Corrects my_votes.py's record for a vote deleted on community-votes,
        # so the panel doesn't keep showing "you voted". Only when the fetch
        # worked (see EMPTY_VERDICT_RESULT), a vote is remembered, and it is
        # stale; a fresh vote can be briefly missing while process-vote.yml is
        # still running.
        if fetch_ok and my_verdict is not None and my_live_verdict is None:
            if data.my_votes_manager.is_stale(identity.jump_key, _STALE_VOTE_GRACE_PERIOD):
                await data.my_votes_manager.async_forget(identity.jump_key)
                my_verdict = None
        # Shares this live result with the row's badge too. Only when the fetch
        # worked, so a failure's zeros don't overwrite a good cache entry.
        if fetch_ok:
            data.coordinator.patch_cached_community_verdict(
                msg["entity_id"], msg["version"], verdict, trusted_vote, trusted_voters_matched
            )
    else:
        verdict, other_jumps, trusted_vote, trusted_voters_matched, problematic_reasons, my_reason, _, _ = EMPTY_VERDICT_RESULT
        my_verdict = None
    # A vote on your own repo is accepted but doesn't count (see _handle_vote's
    # is_own_repo_healthy_vote), so the vote nudge (_scanVoteNudgeCandidates)
    # skips these.
    own_repo = _is_own_repo(identity, username)
    connection.send_result(
        msg["id"],
        {
            "verdict": verdict,
            "identifiable": identity is not None,
            "my_verdict": my_verdict,
            "own_repo": own_repo,
            "restart_pending": _is_restart_pending(hass, msg["entity_id"], msg["version"]),
            # Every other jump to the same destination version, excluding your
            # own, which "verdict" and "my_verdict" already cover.
            "other_jumps": other_jumps,
            # Whether a trusted voter voted on this jump, like
            # community_verdict.py computes for the current pending jump, now
            # for any History entry too.
            "trusted_vote": trusted_vote,
            "trusted_voters_matched": trusted_voters_matched,
            # The reason, notes and link of every other problematic voter for
            # your jump. Your own is in my_reason below.
            "problematic_reasons": problematic_reasons,
            # Your own reason, shown on your "You reported this jump as
            # problematic" row.
            "my_reason": my_reason,
        },
    )


def _validate_web_url(value: str) -> str:
    """Only accepts real http(s) URLs: a vote's link is shown as a clickable
    link to every user who looks at this jump, so a javascript: URL would be
    stored XSS. The panel's buildReasonItem and process-vote.yml check this
    too."""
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

    # Two separate messages: a stored link that failed to refresh is not the
    # same as never having linked. is_linked is checked before the refresh, so
    # it reflects whether a link exists.
    if not data.github_auth_manager.is_linked:
        connection.send_error(msg["id"], "not_linked", "Link your GitHub account first")
        return

    access_token = await data.github_auth_manager.async_get_valid_access_token()
    if access_token is None:
        connection.send_error(
            msg["id"], "link_broken", "Couldn't refresh your GitHub link. Try voting again, or check Settings if this keeps happening."
        )
        return

    # Checked before submitting, so the panel can say "updated" instead of
    # "submitted" when you change your vote; process-vote.yml replaces a repeat
    # vote from the same person. Uses the same lookup as
    # _handle_verdict_for_version.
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
    # Mirrors process-vote.yml's rule that a maintainer's own "healthy" vote on
    # a hacs repo weighs 0, so the panel can explain why the tally didn't move.
    linked_username = data.github_auth_manager.linked_username
    is_own_repo_healthy_vote = msg["verdict"] == "healthy" and _is_own_repo(identity, linked_username)
    connection.send_result(
        msg["id"], {"updated": is_vote_update, "own_repo_healthy_vote": is_own_repo_healthy_vote}
    )


def async_setup_websocket_api(hass: HomeAssistant) -> None:
    """Registers the commands once. Safe to call again on an entry reload,
    because HA raises on a duplicate registration."""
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
