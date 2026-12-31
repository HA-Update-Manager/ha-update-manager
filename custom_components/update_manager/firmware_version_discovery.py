"""Decides which real firmware version strings are known for a Zigbee update
entity's installed and latest raw OTA integers, and whether a newly seen
pairing is worth submitting to community-votes. Needs hass for registry
lookups, so it has no unit tests.

Only peeks at what firmware_version_registry.py has cached and never
fetches, so it is safe on a hot path. Keyed by model_id rather than the
generic model description, which can be shared by different hardware (see
resolve_zigbee_manufacturer_model_id).

Display reads the shared table, never the device's live sw_version, which
can be stale. The one exception is the currently installed raw integer: its
live sw_version is shown straight away once it passes the same check a
submission would (_sw_version_is_trustworthy)."""
from __future__ import annotations

import re

from homeassistant.core import HomeAssistant
from homeassistant.helpers import device_registry as dr

from .device_identity import resolve_zigbee_manufacturer_model_id
from .firmware_version_registry import FirmwareVersionManager
from .zigbee import device_for_entity
from .zigbee_ota_release_notes import parse_zigbee_ota_version

# (manufacturer, model_id, raw_version, real_version, model_name). model_name
# only makes the submitted issue readable; matching uses model_id.
SubmissionCandidate = tuple[str, str, int, str, str | None]

# Kept in sync by hand with process-firmware-version.yml's shape check (2 to 4
# numeric parts, optional suffix), so a submission that would be rejected is
# never sent.
#
# The suffix may start with "_" as well as "-", because Hue firmware carries a
# build hash after an underscore (for example "2.44.0_hBB3C188"). The full
# string is stored and shown.
_REAL_VERSION_RE = re.compile(r"^\d+(\.\d+){1,3}([-_].+)?$")


def _looks_like_real_version(value: str, raw_version: int) -> bool:
    """False for anything community-votes would reject: not version-shaped,
    or the same as the raw integer."""
    return bool(_REAL_VERSION_RE.match(value)) and value != str(raw_version)


def _sw_version_is_trustworthy(sw_version: str, raw_version: int, cached_table: dict[str, str]) -> bool:
    """Whether a device's live sw_version may be submitted as raw_version's
    real version. False when _looks_like_real_version rejects it, or when
    the table already maps that string to a different raw integer:
    Zigbee2MQTT can keep reporting an old sw_version after several installs,
    which would corrupt the shared table.

    This only works once the table has another value to compare with, so it
    is a cheap check, not a guarantee."""
    if not _looks_like_real_version(sw_version, raw_version):
        return False
    return all(raw == str(raw_version) or real != sw_version for raw, real in cached_table.items())


def _real_version_for_raw(raw_version: int | None, cached_table: dict[str, str]) -> str | None:
    """The shared table's real version for one raw integer, so the same
    integer always shows the same result."""
    if raw_version is None:
        return None
    return cached_table.get(str(raw_version))


def same_value_for_different_raw(
    raw_a: int | None, real_a: str | None, raw_b: int | None, real_b: str | None
) -> bool:
    """True when two different raw integers would show the same real
    version, usually a stale table entry. Display then shows neither rather
    than guessing."""
    return raw_a is not None and raw_b is not None and raw_a != raw_b and real_a is not None and real_a == real_b


def _resolve_model_table(
    hass: HomeAssistant,
    entity_id: str,
    firmware_version_manager: FirmwareVersionManager | None,
    *,
    manufacturer_model_id: tuple[str, str] | None = None,
) -> tuple[dr.DeviceEntry, str, str, dict[str, str]] | None:
    """(device, manufacturer, model_id, cached_table) for entity_id's
    device, or None when the manager isn't ready, there is no device, or it
    isn't Zigbee.

    A caller that already resolved manufacturer_model_id can pass it in; the
    table is always peeked fresh."""
    if firmware_version_manager is None:
        return None
    device = device_for_entity(hass, entity_id)
    if device is None:
        return None
    if manufacturer_model_id is None:
        manufacturer_model_id = resolve_zigbee_manufacturer_model_id(hass, device)
        if manufacturer_model_id is None:
            return None
    manufacturer, model_id = manufacturer_model_id
    cached_table = firmware_version_manager.peek_cached_versions(manufacturer, model_id)
    return device, manufacturer, model_id, cached_table


def _display_reals(
    version_a: str | None, version_b: str | None, cached_table: dict[str, str]
) -> tuple[str | None, str | None]:
    """(real_a, real_b) for two raw versions from the shared table, both
    cleared when they would show the same real version for different raw
    integers."""
    raw_a = parse_zigbee_ota_version(version_a)
    raw_b = parse_zigbee_ota_version(version_b)
    real_a = _real_version_for_raw(raw_a, cached_table)
    real_b = _real_version_for_raw(raw_b, cached_table)
    if same_value_for_different_raw(raw_a, real_a, raw_b, real_b):
        return None, None
    return real_a, real_b


def real_versions_for_entity(
    hass: HomeAssistant,
    entity_id: str,
    installed_version: str | None,
    latest_version: str | None,
    firmware_version_manager: FirmwareVersionManager | None,
    *,
    manufacturer_model_id: tuple[str, str] | None = None,
) -> tuple[str | None, str | None, SubmissionCandidate | None]:
    """(installed_version_real, latest_version_real, submission_candidate).

    The first two come from the shared table, except for the installed
    version's live preference below.

    submission_candidate comes from a trustworthy live sw_version, and only
    when the table has no entry yet for this raw integer; a conflicting
    entry would be rejected upstream. coordinator.py only submits after a
    real install.

    manufacturer_model_id: see _resolve_model_table."""
    resolved = _resolve_model_table(
        hass, entity_id, firmware_version_manager, manufacturer_model_id=manufacturer_model_id
    )
    if resolved is None:
        return None, None, None
    device, manufacturer, model_id, cached_table = resolved

    installed_raw = parse_zigbee_ota_version(installed_version)
    latest_raw = parse_zigbee_ota_version(latest_version)
    installed_version_real = _real_version_for_raw(installed_raw, cached_table)
    latest_version_real = _real_version_for_raw(latest_raw, cached_table)
    # Read for any Zigbee device, ZHA or Zigbee2MQTT. Some devices report
    # Zigbee2MQTT's bridge version ("Zigbee2MQTT 2.14.3") as sw_version, which
    # the shape check rejects because it doesn't start with a digit, and some
    # briefly report "-1", which installed_raw > 0 rejects.
    sw_version = device.sw_version
    sw_version_valid = (
        bool(sw_version)
        and installed_raw is not None
        and installed_raw > 0
        and _sw_version_is_trustworthy(sw_version, installed_raw, cached_table)
    )
    # Shown ahead of the table only after passing the same check a submission
    # would, so it is what the table will hold anyway. Never used for History,
    # because the device has since moved on.
    if sw_version_valid:
        installed_version_real = sw_version

    submission_candidate = (
        (manufacturer, model_id, installed_raw, sw_version, device.model)
        if sw_version_valid and str(installed_raw) not in cached_table
        else None
    )

    if same_value_for_different_raw(installed_raw, installed_version_real, latest_raw, latest_version_real):
        installed_version_real = None
        latest_version_real = None
        submission_candidate = None

    return installed_version_real, latest_version_real, submission_candidate


def backfill_real_versions_for_entry(
    hass: HomeAssistant,
    entity_id: str,
    from_version: str | None,
    to_version: str | None,
    firmware_version_manager: FirmwareVersionManager | None,
) -> tuple[str | None, str | None]:
    """(from_version_real, to_version_real) for a History entry's raw
    integers, from the shared table."""
    resolved = _resolve_model_table(hass, entity_id, firmware_version_manager)
    if resolved is None:
        return None, None
    _, _, _, cached_table = resolved
    return _display_reals(from_version, to_version, cached_table)
