"""In-memory (never persisted to disk) cache of already-fetched release-notes
results, so the Updates tab's pending-update dialog and History's own "most
recently installed" entries never have to wait on a live GitHub/native fetch
when one already ran moments ago.

Deliberately not a homeassistant.helpers.storage.Store, unlike install_log.py:
release-notes text is reproducible on demand (from GitHub, or from an
entity's own native notes while the update is still pending), and can be tens
of KB per entry -- the same "never worth writing to disk" reasoning
coordinator.py's own self.cache (a live recomputation, also never persisted)
already follows. Lost on restart; refilled within one recompute cycle for
`pending`, and never refilled for `history` (see that dict's own comment),
same as everything else that lives only in memory.

Two independent purposes, kept in one small class since they're both "the
same shaped result, keyed by entity_id, evicted once it's no longer true":

- `pending`: one slot per entity with a pending update, keyed by entity_id,
  holding whatever get_release_notes last returned for it. Overwritten
  (never merged) whenever the entity's own (from_version, to_version) pair
  changes -- a newer version becoming available while the old one was still
  pending makes the old entry stale, not additive.
- `history`: a short, per-entity floor (HISTORY_FLOOR entries, newest
  first) of already-fetched GitHub results for an entity's most recently
  *installed* versions -- install_log.py's own instant-open equivalent of
  `pending`, populated by reusing whatever `pending` already had at the
  exact moment of install (see __init__.py's own _on_install), never by a
  fresh fetch of its own.
"""
from __future__ import annotations

from typing import Any

from .install_log_retention import DEFAULT_POLICY

# install_log_retention.py's own DEFAULT_POLICY.per_entity_floor -- same
# "always keep at least this many of an entity's own most recent installs
# instantly available" concept, just in memory here instead of on disk.
# Referenced, not re-duplicated as its own magic number -- found by
# /simplify, 2026-12-17: the two are explicitly meant to match, so tuning
# one without the other would otherwise silently drift.
HISTORY_FLOOR = DEFAULT_POLICY.per_entity_floor


class ReleaseNotesCache:
    def __init__(self) -> None:
        self._pending: dict[str, dict[str, Any]] = {}
        # entity_id currently being prefetched -- guards against two
        # concurrent recomputes (e.g. several entities all becoming
        # available at once right after a restart) both kicking off their
        # own redundant get_release_notes call for the same entity before
        # the first one has had a chance to land in `_pending` at all.
        self._fetching: set[str] = set()
        self._history: dict[str, list[dict[str, Any]]] = {}

    @staticmethod
    def _matches(result: dict[str, Any] | None, from_version: str | None, to_version: str | None) -> bool:
        """Whether `result` is still for this exact (from_version,
        to_version) jump -- shared by get_pending/pop_pending below, both
        of which need the identical "stale entry for a since-superseded
        version is never served" check."""
        return (
            result is not None
            and result.get("from_version") == from_version
            and result.get("to_version") == to_version
        )

    def get_pending(self, entity_id: str, from_version: str | None, to_version: str | None) -> dict[str, Any] | None:
        result = self._pending.get(entity_id)
        return result if self._matches(result, from_version, to_version) else None

    def set_pending(self, entity_id: str, result: dict[str, Any]) -> None:
        self._pending[entity_id] = result

    def pop_pending(self, entity_id: str, from_version: str | None, to_version: str | None) -> dict[str, Any] | None:
        """Removes and returns the cached entry for this entity, but only if
        it matches this exact (from_version, to_version) jump -- called once,
        synchronously, at the exact moment an install is detected (see
        __init__.py's own _on_install), so this doubles as that entity's own
        eviction from `pending` (it just stopped being pending, regardless of
        whether the match succeeds) without a second, separate cache lookup."""
        result = self._pending.pop(entity_id, None)
        return result if self._matches(result, from_version, to_version) else None

    def evict_pending(self, entity_id: str) -> None:
        """For an entity that stopped being pending some other way (skipped,
        removed) -- a plain, unconditional pop, see pop_pending's own
        docstring for the install-specific case that also wants the value
        back."""
        self._pending.pop(entity_id, None)

    def is_fetching(self, entity_id: str) -> bool:
        return entity_id in self._fetching

    def mark_fetching(self, entity_id: str) -> None:
        self._fetching.add(entity_id)

    def clear_fetching(self, entity_id: str) -> None:
        self._fetching.discard(entity_id)

    def pending_entity_ids(self) -> set[str]:
        return set(self._pending)

    def add_to_history(self, entity_id: str, result: dict[str, Any]) -> None:
        """Prepends (newest-first) and truncates to HISTORY_FLOOR -- called
        only for a result that actually came from GitHub (see __init__.py's
        own _on_install), never for a native-sourced one, which install_log.py
        persists in full instead of relying on this at all."""
        entries = self._history.setdefault(entity_id, [])
        entries.insert(0, result)
        del entries[HISTORY_FLOOR:]

    def get_from_history(self, entity_id: str, from_version: str | None, to_version: str | None) -> dict[str, Any] | None:
        for entry in self._history.get(entity_id, []):
            if entry.get("from_version") == from_version and entry.get("to_version") == to_version:
                return entry
        return None
