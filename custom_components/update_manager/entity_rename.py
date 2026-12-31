"""Moves a dict entry from an entity's old id to its new one, the step every
manager's async_rename_entity shares. Save timing and nested fields stay in
each manager."""
from __future__ import annotations

from typing import Any


def relabel_key(mapping: dict[str, Any], old_key: str, new_key: str) -> Any | None:
    """Pops old_key and reinserts its value at new_key. Returns the value
    (so a caller can patch a nested field on it before persisting) if
    old_key existed, None if there was nothing to rename."""
    value = mapping.pop(old_key, None)
    if value is None:
        return None
    mapping[new_key] = value
    return value
