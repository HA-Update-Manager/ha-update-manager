"""Persists a history of completed updates (entity, old and new version,
when, release notes) for the panel's History tab. Unlike the coordinator's
live status this is data only Update Manager creates, so it needs real
storage. Not an entity, because an ever-growing list doesn't belong in state
attributes."""
from __future__ import annotations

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
from .install_log_retention import DEFAULT_POLICY, apply_release_notes_retention, enforce_byte_backstop
from .release_notes_cache import ReleaseNotesCache

_LOGGER = logging.getLogger(__name__)

STORAGE_VERSION = 1
STORAGE_KEY = f"{DOMAIN}_install_log"

# Keeps the store from growing forever on a busy instance, with plenty of
# history left.
MAX_ENTRIES = 1000

# Absolute size backstop on top of install_log_retention.py's policy, which
# normally keeps the file well under 2 MB (see its DEGRADED_POLICIES).
_MAX_STORE_BYTES = 8 * 1024 * 1024


async def _async_release_notes(hass: HomeAssistant, entity_id: str, to_version: str) -> dict[str, Any] | None:
    """Best effort: the same full release notes the dialog and
    get_release_notes show, through the same pipeline (native,
    GitHub-compiled, Zigbee OTA), rather than the bare native call that
    missed many integrations. Calls the pipeline directly rather than the
    deprecated service.

    Returns the whole response (notes, owner, repo), so the caller can make
    the same GitHub-versus-native storage decision as the prefetch path."""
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
        """Every entity_id with a logged install at or after cutoff
        (tz-aware, like dt_util.utcnow()). The refresh handler uses it so
        firmware-version submissions only cover recent installs, not every
        old device at once. Entries without a valid installed_at are
        skipped."""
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
        # "auto_installed" stays as a derived bool because sensors,
        # diagnostics, the panel and EVENT_INSTALLED read it. install_method is
        # the source of truth (see __init__.py's _on_install).
        auto_installed = install_method == "auto"
        # prefetched_release_notes: what release_notes_cache.py's `pending`
        # slot held for this jump, captured by _on_install at detection time
        # because the slot may be gone by now. None (prefetch not finished, or
        # detected after a restart) falls back to a fresh fetch with the same
        # shape.
        release_notes_result = prefetched_release_notes
        if release_notes_result is None:
            release_notes_result = await _async_release_notes(self._hass, entity_id, to_version)
        # A GitHub-sourced result isn't stored, because release_url is enough
        # to fetch it again; it only joins the in-memory `history` floor for a
        # quick reopen. A native result is stored, since it can't be recovered
        # later.
        if release_notes_result is not None and release_notes_result.get("owner") and release_notes_result.get("repo"):
            # Keyed by the versions a reopen will ask for: the display versions
            # when they exist (add-ons whose Docker tag suffix is stripped),
            # otherwise the raw ones.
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
                # True for an auto-install, or a manual install dispatched by
                # our own panel: both always pass `backup: True` when the
                # entity supports UpdateEntityFeature.BACKUP, so it is a fact.
                # A manual install from HA's own dialog has its own backup
                # checkbox we can't see, so it stays None, like an unknown
                # auto_install_reason.
                "backup_used": (
                    bool(supported_features & UpdateEntityFeature.BACKUP)
                    if auto_installed or dispatched_via_panel
                    else None
                ),
                # None for a manual install or an older entry; the panel then
                # hides these facts instead of showing "unknown".
                "auto_install_reason": auto_install_reason,
                "trusted_voter_usernames": trusted_voter_usernames or [],
                "announced_at": announced_at,
                "available_since": available_since,
                # The first-seen date of this exact to_version, for the History
                # dialog's "Update available" row. It can differ from
                # available_since, the wait anchor, which a follow-up release
                # can leave on an older version (#17).
                "version_available_since": version_available_since,
                # What was known at logging time (coordinator.cache's
                # installed_version_real and latest_version_real). May still be
                # None; async_backfill_real_versions fills it in later.
                "from_version_real": from_version_real,
                "to_version_real": to_version_real,
                # Computed once: an add-on's Docker tag suffix
                # (addon_upstream_repos.py) is known up front, so no backfill
                # is needed.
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
        """Fills in from_version_real and to_version_real for logged entries
        still missing them, now that the shared table might know them. Runs
        from the panel's refresh button, not every tick, because the values
        rarely change once learned.

        Uses backfill_real_versions_for_entry, because a live sw_version
        only describes the device's current version, never a past entry.

        Complete entries are left alone, unless both real versions are
        identical while the raw ones differ, a stale guess from before the
        duplicate guard; those are cleared and derived again."""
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
        """Fills in release_url and the display versions for a known add-on
        (see addon_upstream_repos.py) on entries logged before they could be
        resolved. Registry lookups only, so it is cheap to redo every run."""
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

    def async_rename_entity(self, old_entity_id: str, new_entity_id: str) -> None:
        """Moves every entry to the new entity_id after a registry rename,
        so the history doesn't split, synchronously from the listener (see
        staging_skip.py's async_rename_entity, #28). The save runs as a
        background task."""
        changed = False
        for entry in self._entries:
            if entry.get("entity_id") == old_entity_id:
                entry["entity_id"] = new_entity_id
                changed = True
        if changed:
            self._hass.async_create_task(self._store.async_save(self._entries))
