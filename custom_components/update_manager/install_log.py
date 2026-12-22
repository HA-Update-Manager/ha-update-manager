"""Persists a history of completed updates -- entity, old version, new
version, when, and release notes -- so the panel has something to show
under its "History" tab. This is genuinely new data only
Update Manager creates, unlike coordinator.py's ready/waiting/blocked status
(a live recomputation of HA's own update-entity state, never stored), so
unlike that one this does need real persistent storage. No entity: a
growing, unbounded history list doesn't belong in an entity's state/attribute
footprint, and the intended reader is the panel's own websocket_api call,
not the state machine.
"""
from __future__ import annotations

import asyncio
import logging
from typing import Any

from homeassistant.components.update import UpdateEntityFeature
from homeassistant.core import HomeAssistant
from homeassistant.helpers.storage import Store
from homeassistant.util import dt as dt_util

from .addon_upstream_repos import addon_upstream_repo, normalize_addon_version
from .const import DOMAIN
from .firmware_version_discovery import backfill_real_versions_for_entry
from .firmware_version_registry import FirmwareVersionManager
from .github_release_notes import parse_release_url
from .install_log_retention import DEFAULT_POLICY, apply_release_notes_retention, enforce_byte_backstop
from .release_notes_cache import ReleaseNotesCache

_LOGGER = logging.getLogger(__name__)

STORAGE_VERSION = 1
STORAGE_KEY = f"{DOMAIN}_install_log"

# Keeps the store from growing forever on an instance with a lot of update
# churn -- generous enough that the future panel will have plenty of history
# to show without needing to worry about pruning itself.
MAX_ENTRIES = 1000

# Absolute backstop on the store's own serialized size, on top of the
# release-notes retention policy (install_log_retention.py) that normally
# keeps this file well under 2 MB even on a busy instance -- see that
# module's own DEGRADED_POLICIES for what happens if this is ever reached.
_MAX_STORE_BYTES = 8 * 1024 * 1024


async def _async_release_notes(hass: HomeAssistant, entity_id: str, to_version: str) -> dict[str, Any] | None:
    """Best-effort: the same full release notes the live dialog and the
    get_release_notes service action already show, not just the native
    update entity's own async_release_notes() in isolation. Confirmed
    live, 2026-11-27: a HACS integration with no native release-notes
    support of its own (arjenhiemstra/ithowifi) showed full notes on the
    Updates tab (services.py's own full native/GitHub-compiled/zigbee-OTA
    fallback chain) but nothing at all once logged here to History, back
    when this only ever tried the bare native call, with none of that
    fallback. Routed through the exact same pipeline the get_release_notes
    service itself uses (UpdateManagerData.get_release_notes, set once by
    services.py's own async_setup_services), same reasoning
    ai_safety_check.py already uses this for -- not hass.services.
    async_call, which would make this routine, internal History logging
    look like outside use of a service that's actually deprecated, see
    services.py's own module docstring and runtime_data.py's own matching
    field comment.

    Returns the full response dict (notes/owner/repo), not just notes, so
    a caller can apply the same GitHub-vs-native persist decision
    async_log_install's own prefetch-cache-hit path already applies --
    found by /simplify's own altitude review: this retroactive-install
    path (this cache is always empty right after a restart, so this is
    the common path then, not a rare corner case) used to always persist
    full text regardless of source, reverting that decision silently."""
    # Deferred, not a top-level import: runtime_data.py itself imports
    # InstallLog from this very module, so a module-level import back
    # from here would be a genuine circular import (runtime_data ->
    # install_log -> runtime_data), not just a style preference.
    from .runtime_data import get_data

    data = get_data(hass)
    if data is None or data.get_release_notes is None:
        _LOGGER.debug("Couldn't fetch release notes for %s: Update Manager isn't fully set up yet", entity_id)
        return None
    try:
        result = await data.get_release_notes(entity_id, to_version)
    except Exception:
        _LOGGER.debug("Couldn't fetch release notes for %s", entity_id, exc_info=True)
        return None
    return result or None


class InstallLog:
    def __init__(self, hass: HomeAssistant, release_notes_cache: ReleaseNotesCache) -> None:
        self._hass = hass
        self._release_notes_cache = release_notes_cache
        self._store: Store[list[dict[str, Any]]] = Store(hass, STORAGE_VERSION, STORAGE_KEY)
        self._entries: list[dict[str, Any]] = []

    async def async_load(self) -> None:
        self._entries = await self._store.async_load() or []

    @property
    def entries(self) -> list[dict[str, Any]]:
        return self._entries

    def entity_ids_installed_since(self, cutoff: Any) -> set[str]:
        """Every entity_id with at least one logged install at or after
        cutoff (a real datetime, same tz-aware shape dt_util.utcnow()
        returns). Read by websocket_api.py's own manual-refresh handler to
        scope coordinator.py's own firmware-version submission retry to
        genuinely recent installs only, direct user feedback, 2026-11-25:
        a real refresh click submitted three unrelated devices at once,
        each one installed weeks earlier, simply because nothing had ever
        checked them before, the exact "every pre-existing device
        submits at once" risk this feature was always meant to stay away
        from (see coordinator.py's own _async_refresh_firmware_version_
        display docstring), just reached a different way than the one
        already guarded against. A malformed/missing installed_at on an
        old entry (logged before that field existed) is simply excluded,
        not an error."""
        result = set()
        for entry in self._entries:
            installed_at = dt_util.parse_datetime(entry.get("installed_at", ""))
            if installed_at is not None and installed_at >= cutoff:
                result.add(entry["entity_id"])
        return result

    async def async_log_install(
        self,
        entity_id: str,
        from_version: str,
        to_version: str,
        *,
        release_url: str | None,
        supported_features: int,
        install_method: str,
        dispatched_via_panel: bool = False,
        auto_install_reason: str | None = None,
        trusted_voter_usernames: list[str] | None = None,
        announced_at: str | None = None,
        available_since: str | None = None,
        version_available_since: str | None = None,
        from_version_real: str | None = None,
        to_version_real: str | None = None,
        from_version_display: str | None = None,
        to_version_display: str | None = None,
        prefetched_release_notes: dict[str, Any] | None = None,
    ) -> None:
        # "auto_installed" kept as its own bool key too (derived, not a
        # second independent input) -- existing readers (sensor.py,
        # diagnostics.py, the panel, the EVENT_INSTALLED event) already
        # depend on it, and backup_used's own gate right below needs a
        # plain bool anyway. install_method is the new, more specific
        # source of truth callers pass in -- see __init__.py's own
        # _on_install for how "auto"/"manual"/"external" gets decided.
        auto_installed = install_method == "auto"
        # prefetched_release_notes: whatever release_notes_cache.py's own
        # `pending` slot already held for this exact (from_version,
        # to_version) jump, captured synchronously by __init__.py's own
        # _on_install at the moment this install was first detected -- see
        # that function's own comment for why it must be read there, not
        # here (by the time this runs, as its own scheduled task, the
        # pending slot may already be gone). None (a cache miss: the
        # background prefetch hadn't finished yet, or this install was
        # detected retroactively after a restart, when this cache is
        # always empty) falls back to the exact same fetch this always
        # used to do, fetching the same owner/repo/notes shape so the
        # decision right below applies identically either way.
        release_notes_result = prefetched_release_notes
        if release_notes_result is None:
            release_notes_result = await _async_release_notes(self._hass, entity_id, to_version)
        # A GitHub-sourced result (owner/repo both set) is never persisted
        # as release_notes at all -- release_url alone is always enough to
        # re-fetch it later (see async_fetch_github_release_notes, called
        # on demand instead), so it only joins the in-memory `history`
        # floor here, for an instant re-open of one of this entity's most
        # recent installs without either a disk write or a second live
        # fetch. A native-sourced result (GitHub had nothing) is persisted
        # as release_notes exactly like a fresh fetch would have been --
        # there's nowhere else to recover that text from later.
        if release_notes_result is not None and release_notes_result.get("owner") and release_notes_result.get("repo"):
            # Stored keyed by whichever version a reopen will actually ask
            # for, not always the raw from_version/to_version this result
            # itself came tagged with -- found by code review, 2026-12-17:
            # a known add-on's own History reopen (update-manager-panel.js's
            # own _fetchGithubReleaseNotesFallback call) sends
            # from_version_display/to_version_display when they exist
            # (same fallback idiom as entry.from_version_display ||
            # entry.from_version below), which get_from_history's own
            # _matches then compared against this entry's raw versions --
            # never equal for exactly the add-ons (Scrypted and friends)
            # whose display strips a Docker-image-tag suffix the real tag
            # never had, so the "instant reopen" floor silently missed
            # every single time for those. `or` falls back to the plain
            # version when no display override exists (every non-add-on
            # entity), identical either way.
            self._release_notes_cache.add_to_history(
                entity_id,
                {
                    **release_notes_result,
                    "from_version": from_version_display or from_version,
                    "to_version": to_version_display or to_version,
                },
            )
            release_notes = None
        else:
            release_notes = (release_notes_result or {}).get("notes")
        self._entries.append(
            {
                "entity_id": entity_id,
                "from_version": from_version,
                "to_version": to_version,
                "installed_at": dt_util.utcnow().isoformat(),
                "release_url": release_url,
                "release_notes": release_notes,
                "auto_installed": auto_installed,
                "install_method": install_method,
                # True for an auto-install, or a manual one this project's
                # own panel genuinely dispatched itself (dispatched_via_panel,
                # __init__.py's own rollout_manager.was_manually_requested
                # check): install_manager.py's own _async_execute, and
                # websocket_api.py's own _handle_install (our panel's
                # Install/Update all button, confirmed doing the identical
                # check since 2026-11-18) both unconditionally set
                # `backup: True` on the dispatched update.install call
                # whenever the entity's supported_features includes
                # UpdateEntityFeature.BACKUP, no other condition, so for
                # either of those this is a sure fact, not a guess.
                # Found live, 2026-11-25: install_method alone couldn't
                # distinguish that case from the OTHER thing "manual" also
                # covers, a recent context.user_id this project didn't
                # itself dispatch, most plausibly HA's own native install
                # dialog (its own separate backup checkbox, entirely
                # invisible to us), so a real, panel-dispatched "Update
                # all" batch silently showed nothing here at all, the exact
                # same "hide the fact entirely rather than show an
                # unreliable guess" treatment auto_install_reason below
                # still correctly gets for a case that's genuinely unknown.
                # Direct user feedback, 2026-08-01: nowhere did the panel
                # actually show whether that backup succeeded
                # (following up on an earlier request to verify this
                # actually happens at all) -- this is what makes that
                # already-verified behaviour visible per install, not just
                # true in the code.
                "backup_used": (
                    bool(supported_features & UpdateEntityFeature.BACKUP)
                    if auto_installed or dispatched_via_panel
                    else None
                ),
                # None on a manual install, or on any entry logged before
                # this field existed at all -- the panel hides these facts
                # entirely rather than showing "unknown" when they're None,
                # added alongside CONF_TRUSTED_VOTERS/effective_auto_install_state.
                "auto_install_reason": auto_install_reason,
                "trusted_voter_usernames": trusted_voter_usernames or [],
                "announced_at": announced_at,
                "available_since": available_since,
                # The exact to_version's own first-seen date, for the panel
                # History dialog's "Update available" row -- deliberately
                # not always the same as available_since just above (that's
                # the wait-period anchor, which a patch-level follow-up can
                # leave pointing at an older, superseded version, issue #17
                # follow-up, found live 2026-12-08). See coordinator.py's
                # own AvailableSince docstring.
                "version_available_since": version_available_since,
                # Whatever was already known at the moment of logging, from
                # coordinator.cache's own installed_version_real/
                # latest_version_real -- see __init__.py's own
                # _async_log_install. May still be None here even when the
                # real strings become known later; async_backfill_real_versions
                # below is what catches up an already-logged entry at that
                # point, direct user feedback, 2026-11-24 ("als we de
                # versies weten moeten we ze kunnen laten zien").
                "from_version_real": from_version_real,
                "to_version_real": to_version_real,
                # Deterministic, computed once at logging time, unlike
                # from_version_real/to_version_real above -- a known add-on's
                # own Docker-image-tag suffix (addon_upstream_repos.py's own
                # table) is never going to "become known later" the way a
                # crowd-sourced firmware version can, so this needs no
                # backfill-style catch-up method of its own.
                "from_version_display": from_version_display,
                "to_version_display": to_version_display,
            }
        )
        if len(self._entries) > MAX_ENTRIES:
            del self._entries[: len(self._entries) - MAX_ENTRIES]
        now = dt_util.utcnow()
        apply_release_notes_retention(self._entries, DEFAULT_POLICY, now)
        enforce_byte_backstop(self._entries, now, _MAX_STORE_BYTES)
        await self._store.async_save(self._entries)

    async def async_backfill_real_versions(self, firmware_version_manager: FirmwareVersionManager | None) -> None:
        """Fills in from_version_real/to_version_real for every already-
        logged entry still missing one or both, now that the shared table
        (or the device's own current sw_version) might know a real string
        that wasn't available yet at the time this entry was first logged
        -- direct user feedback, 2026-11-24: "als we de versies weten
        moeten we ze kunnen laten zien". Triggered by the panel's own
        manual refresh button (see websocket_api.py), not run
        automatically on every tick: a full sweep (up to MAX_ENTRIES) isn't
        worth paying on every coordinator cycle for data that, once
        learned, essentially never changes again.

        Uses backfill_real_versions_for_entry, not real_versions_for_entity
        -- the latter trusts a live sw_version read as describing whatever
        raw version it's handed, which only holds for the entity's own
        *current* state, never a past entry's from_version (the device has
        since moved past it, by definition) and not even every entry's
        to_version (not once a later install has superseded it too).

        An entry whose own from_version_real/to_version_real are already
        both set is normally left alone (nothing left to learn) -- except
        when they're identical despite from_version != to_version, a sign
        this entry was filled in before firmware_version_discovery.py's own
        same-jump-duplicate guard existed (found live, 2026-11-24: entries
        logged that way can never self-correct otherwise, since they look
        exactly as "already complete" as a genuinely correct one). Cleared
        first, then re-derived the normal way below -- which may restore
        one side, both, or neither, depending on what's actually known now,
        never just re-applies the same stale guess."""
        if firmware_version_manager is None:
            return
        changed = False
        for entry in self._entries:
            from_version_real = entry.get("from_version_real")
            to_version_real = entry.get("to_version_real")
            stale_duplicate = (
                from_version_real
                and to_version_real
                and from_version_real == to_version_real
                and entry.get("from_version") != entry.get("to_version")
            )
            if from_version_real and to_version_real and not stale_duplicate:
                continue
            if stale_duplicate:
                entry["from_version_real"] = None
                entry["to_version_real"] = None
                changed = True
            entity_id = entry.get("entity_id")
            if not entity_id:
                continue
            from_real, to_real = backfill_real_versions_for_entry(
                self._hass, entity_id, entry.get("from_version"), entry.get("to_version"), firmware_version_manager
            )
            if from_real and not entry.get("from_version_real"):
                entry["from_version_real"] = from_real
                changed = True
            if to_real and not entry.get("to_version_real"):
                entry["to_version_real"] = to_real
                changed = True
        if changed:
            await self._store.async_save(self._entries)

    async def async_backfill_addon_display(self) -> None:
        """Catches up an already-logged entry for a known add-on (see
        addon_upstream_repos.py) whose own release_url/from_version_display/
        to_version_display weren't resolved yet at the time it was first
        logged -- either because the entry predates addon_upstream_repos.py
        entirely, or because the install itself raced ahead of a Home
        Assistant restart that would have picked up a newer entry in its own
        table (confirmed live, 2026-12-09: Scrypted's own entry stayed
        unresolved despite a restart, traced back to addon_upstream_repo's
        own slug lookup matching the bare config slug instead of the real,
        repository-prefixed one -- fixed there, but this entry was already
        frozen with the broken result by then).

        Registry-only, no network involved (device_for_entity's own
        reasoning), so always safe to redo for every entry each time this
        runs, not just once -- the device registry lookup is cheap, unlike
        async_backfill_broken_release_notes's own GitHub fetches right
        below, which is why that one bothers with a narrower candidate set
        and this one doesn't need to."""
        changed = False
        for entry in self._entries:
            entity_id = entry.get("entity_id")
            if not entity_id:
                continue
            known_repo = addon_upstream_repo(self._hass, entity_id)
            if known_repo is None:
                continue
            owner, repo = known_repo
            from_version = entry.get("from_version")
            to_version = entry.get("to_version")
            from_display = normalize_addon_version(from_version)
            to_display = normalize_addon_version(to_version)
            if from_display and entry.get("from_version_display") != from_display:
                entry["from_version_display"] = from_display
                changed = True
            if to_display and entry.get("to_version_display") != to_display:
                entry["to_version_display"] = to_display
                changed = True
            if to_version and not entry.get("release_url"):
                entry["release_url"] = f"https://github.com/{owner}/{repo}/releases/tag/{normalize_addon_version(to_version)}"
                changed = True
        if changed:
            await self._store.async_save(self._entries)

    async def async_backfill_broken_release_notes(self, access_token: str | None) -> None:
        """Repairs an already-logged entry's own release_notes whenever it
        still exactly matches the broken output of a now-fixed tuple-
        unpacking bug in services.py's own _async_get_release_notes (fixed
        2026-12-04, shipped since 0.12.0, 30 September): (owner, repo,
        notes, corrected_url) was unpacked as (notes, owner, repo,
        corrected_url), so every entry logged through that function's
        GitHub-fallback branch got the bare repo owner name (e.g.
        "home-assistant") instead of the real changelog, with the actual
        notes text landing unused in a variable nothing read. Confirmed
        live, 2026-12-04, on Supervisor's own History entries.

        Triggered by the panel's own manual refresh button (see
        websocket_api.py), same reasoning as async_backfill_real_versions
        above -- a full sweep isn't worth paying on every coordinator cycle.

        Re-checks an entry's own current content every time, rather than a
        persisted "already tried this one" flag an earlier version of this
        method had: direct user feedback, 2026-12-04, still showing the
        broken owner name after refresh, with nothing in the logs. That
        flag was set unconditionally on the very first attempt, including a
        failed one (a transient network hiccup, no linked GitHub account
        yet, a rate limit) -- permanently locking out any later repair for
        that entry the moment that happened, with no warning it had.

        Only ever reaches the network for an entry whose stored text is
        *exactly* the broken signature (current == owner) -- a bounded,
        shrinking set (every real repair removes one from it for good).
        Deliberately not "current is falsy", despite that reading as
        "nothing to lose either way": direct user feedback, 2026-12-04,
        still slow and still broken after the notes_backfill_attempted
        removal above -- that broader condition also re-fetched every
        entry that simply never had notes at all (an unrelated, much
        larger, genuinely never-shrinking set, e.g. an old entry whose
        release has since been deleted upstream), starving the one-time
        repair this function actually exists for of its own refresh
        click, sequentially, behind however many of those came first.
        Fetches for the real candidates now also run concurrently
        (asyncio.gather), not one response awaited before the next request
        even starts -- same "independent remote fetches, no reason to
        serialize" reasoning already applied to this file's own sibling
        refresh calls in websocket_api.py."""
        # Deferred: websocket_api.py already imports install_log.py's own
        # InstallLog, so importing it back at module level here would be
        # circular. Safe the other way around -- this module isn't imported
        # by websocket_api.py or anything it itself imports.
        from .websocket_api import async_fetch_github_release_notes

        candidates: list[dict[str, Any]] = []
        for entry in self._entries:
            parsed = parse_release_url(entry.get("release_url"))
            if parsed is None:
                continue
            owner, _repo, _tag = parsed
            if entry.get("release_notes") == owner:
                candidates.append(entry)

        async def _repair(entry: dict[str, Any]) -> bool:
            result = await async_fetch_github_release_notes(
                self._hass, entry.get("release_url"), access_token, entry.get("from_version"), entry.get("to_version")
            )
            if result is None:
                return False
            _owner, _repo, notes, _corrected_url, _degraded = result
            if notes and notes != entry.get("release_notes"):
                entry["release_notes"] = notes
                return True
            return False

        results = await asyncio.gather(*(_repair(entry) for entry in candidates))
        if any(results):
            await self._store.async_save(self._entries)

    async def async_patch_release_notes(self, entity_id: str, to_version: str, release_notes: str) -> None:
        """Writes a live-fetched release_notes straight into every already-
        logged entity_id/to_version entry whose own stored text still
        exactly matches async_backfill_broken_release_notes's own broken
        bare-owner signature -- the panel's own History-entry expand
        already pays for a live GitHub fetch to *show* the real notes once
        (see update-manager-panel.js's own ensureReleaseNotesSection), this
        makes that the last time this one entry ever needs it too, not
        just that one render. Same temporary lifetime as
        async_backfill_broken_release_notes itself -- see TODO-CLAUDE.md
        for removing both once the bug they're repairing is far enough in
        the past that no live entry can still carry its broken output."""
        changed = False
        for entry in self._entries:
            if entry.get("entity_id") != entity_id or entry.get("to_version") != to_version:
                continue
            parsed = parse_release_url(entry.get("release_url"))
            if parsed is None:
                continue
            owner, _repo, _tag = parsed
            if entry.get("release_notes") != owner:
                continue
            entry["release_notes"] = release_notes
            changed = True
        if changed:
            await self._store.async_save(self._entries)

    def async_rename_entity(self, old_entity_id: str, new_entity_id: str) -> None:
        """Relabels every existing entry's entity_id after a live HA entity
        registry rename, so this entity's history doesn't silently split in
        two -- see __init__.py's own EVENT_ENTITY_REGISTRY_UPDATED listener.
        Deliberately synchronous, called directly from that listener's own
        @callback instead of scheduled as a separate task -- see
        staging_skip.py's own async_rename_entity docstring (issue #28,
        2026-12-20) for the exact window this closes. The actual save is
        still deferred below, as a background task rather than awaited."""
        changed = False
        for entry in self._entries:
            if entry.get("entity_id") == old_entity_id:
                entry["entity_id"] = new_entity_id
                changed = True
        if changed:
            self._hass.async_create_task(self._store.async_save(self._entries))
