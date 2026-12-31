"""In-memory cache of fetched release-notes results, so the pending-update
dialog and recent History entries open without waiting on a fetch.

Not persisted: the notes can be refetched and can be large. Lost on restart;
`pending` refills within one recompute, `history` doesn't.

Two parts, both keyed by entity_id:

- `pending`: the last get_release_notes result for each pending update,
  replaced whenever its (from_version, to_version) changes.

- `history`: up to HISTORY_FLOOR GitHub results for an entity's latest
  installs, newest first, taken from `pending` at install time (see
  __init__.py's _on_install), never fetched separately."""
from __future__ import annotations

from typing import Any

from .install_log_retention import DEFAULT_POLICY

# Same value as install_log_retention.py's DEFAULT_POLICY.per_entity_floor,
# referenced so the two can't drift.
HISTORY_FLOOR = DEFAULT_POLICY.per_entity_floor


class ReleaseNotesCache:
    def __init__(self) -> None:
        self._pending: dict[str, dict[str, Any]] = {}
        # entity_ids being prefetched, so concurrent recomputes don't fetch the
        # same entity twice.
        self._fetching: set[str] = set()
        self._history: dict[str, list[dict[str, Any]]] = {}

    @staticmethod
    def _matches(result: dict[str, Any] | None, from_version: str | None, to_version: str | None) -> bool:
        """Whether `result` is for this exact (from_version, to_version)
        jump."""
        return (
            result is not None
            and result.get("from_version") == from_version
            and result.get("to_version") == to_version
        )

    def get_pending(self, entity_id: str, from_version: str | None, to_version: str | None) -> dict[str, Any] | None:
        result = self._pending.get(entity_id)
        return result if self._matches(result, from_version, to_version) else None

    def peek_pending(self, entity_id: str) -> dict[str, Any] | None:
        """The entity's entry for whichever jump it was built for."""
        return self._pending.get(entity_id)

    def set_pending(self, entity_id: str, result: dict[str, Any]) -> None:
        self._pending[entity_id] = result

    def pop_pending(self, entity_id: str, from_version: str | None, to_version: str | None) -> dict[str, Any] | None:
        """Removes and returns the entity's entry if it matches this exact
        jump. Called when an install is detected, so it also evicts the
        entry either way."""
        result = self._pending.pop(entity_id, None)
        return result if self._matches(result, from_version, to_version) else None

    def evict_pending(self, entity_id: str) -> None:
        """Unconditional pop for an entity that stopped being pending
        another way (skipped, removed)."""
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
        """Prepends and truncates to HISTORY_FLOOR. Only for GitHub results;
        native notes are stored in full by install_log.py."""
        entries = self._history.setdefault(entity_id, [])
        entries.insert(0, result)
        del entries[HISTORY_FLOOR:]

    def get_from_history(self, entity_id: str, from_version: str | None, to_version: str | None) -> dict[str, Any] | None:
        for entry in self._history.get(entity_id, []):
            if entry.get("from_version") == from_version and entry.get("to_version") == to_version:
                return entry
        return None
