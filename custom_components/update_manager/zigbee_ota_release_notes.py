"""Matches a device's pending firmware update against zigpy-ota's index
(zigpy_v2_ota.json, see zigbee_ota_index.py) as a last fallback for release
notes. Zigbee2MQTT benefits most, because its update entity never exposes
release notes, but nothing here is specific to it. services.py's
_async_zigbee_ota_fallback is the only caller.

Matching is deliberately strict. model_id must appear in model_names, and
manufacturer in manufacturer_names when the entry lists any. All candidates
must share one (manufacturer_id, image_type) slot. latest_version must equal
a real entry's file_version; a lower from_version expands the result to
every entry in between, newest first. Entries sharing a file_version
(zigpy-ota's specificity tie-break for hardware revisions) appear once.

file_version is Zigbee's raw OTA integer and Zigbee2MQTT reports versions as
that same integer, so every comparison is a literal equality."""
from __future__ import annotations

from typing import Any, NamedTuple


def parse_zigbee_ota_version(value: Any) -> int | None:
    """value as an int, or None when it isn't one (missing, or a version
    string such as semver)."""
    try:
        return int(value) if value is not None else None
    except (TypeError, ValueError):
        return None


class ZigbeeOtaMatch(NamedTuple):
    release_notes: str
    # The newest entry's release_url (the zigpy-ota PR it came from) when
    # present, else its binary_url.
    source_url: str | None


def find_zigbee_ota_release_notes(
    index: list[dict[str, Any]],
    manufacturer: str | None,
    model_id: str | None,
    from_version: int | None,
    to_version: int | None,
) -> ZigbeeOtaMatch | None:
    """See the module docstring for the matching rules. A missing model_id
    or to_version gives None straight away."""
    if not model_id or to_version is None:
        return None
    manufacturer_lower = manufacturer.lower() if manufacturer else None
    candidates = []
    for entry in index:
        # The index is only checked to be a list, so a malformed entry is
        # skipped here instead of breaking get_release_notes for every entity.
        if not isinstance(entry, dict):
            continue
        model_names = entry.get("model_names") or []
        if not any(str(name) == model_id for name in model_names):
            continue
        manufacturer_names = entry.get("manufacturer_names")
        if manufacturer_names and (
            not manufacturer_lower or not any(str(name).lower() == manufacturer_lower for name in manufacturer_names)
        ):
            continue
        if not entry.get("release_notes"):
            continue
        candidates.append(entry)
    if not candidates:
        return None
    slots = {(entry.get("manufacturer_id"), entry.get("image_type")) for entry in candidates}
    if len(slots) != 1:
        return None
    if not any(entry.get("file_version") == to_version for entry in candidates):
        return None
    if from_version is not None and from_version < to_version:
        selected = [entry for entry in candidates if from_version < entry.get("file_version", -1) <= to_version]
    else:
        selected = [entry for entry in candidates if entry.get("file_version") == to_version]
    if not selected:
        return None
    # One entry per file_version; the first wins.
    by_version: dict[int, dict[str, Any]] = {}
    for entry in selected:
        by_version.setdefault(entry["file_version"], entry)
    selected = sorted(by_version.values(), key=lambda entry: entry["file_version"], reverse=True)
    notes = "\n\n---\n\n".join(entry["release_notes"] for entry in selected)
    newest = selected[0]
    return ZigbeeOtaMatch(release_notes=notes, source_url=newest.get("release_url") or newest.get("binary_url"))
