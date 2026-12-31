"""Grouping logic for the per-status sensors in sensor.py, mirroring the
panel's groupUpdates() so sensors and Updates tab sections agree. Pure, so
it can be unit tested."""
from __future__ import annotations

from typing import Any

# Order matters for STATUS_SENSORS in sensor.py (iterated to build entities
# in a stable order) but not for this function itself.
STATUSES = ("ready", "waiting", "skipped", "not_installable")


def categorize_updates(updates: list[dict[str, Any]]) -> dict[str, list[dict[str, Any]]]:
    """Buckets `updates` into the Updates tab's 5 groups, in the same order
    of precedence.

    installable is checked before status, as in groupUpdates() and HA's own
    Updates page: a skipped update that can't be installed counts only as
    "not_installable"."""
    not_installable = [u for u in updates if not u.get("installable")]
    rest = [u for u in updates if u.get("installable")]
    skipped = [u for u in rest if u.get("status") == "skipped"]
    remaining = [u for u in rest if u.get("status") != "skipped"]
    return {
        "ready": [u for u in remaining if u.get("status") == "ready"],
        "waiting": [u for u in remaining if u.get("status") == "waiting"],
        "skipped": skipped,
        "not_installable": not_installable,
    }


# icons.json can only match exact state strings, not counts. Only "not
# installable" needs attention, so only it gets a dynamic icon; the others keep
# their icons.json defaults, mirrored here by hand.
_CALM_ICONS = {
    "not_installable": "mdi:check-circle-outline",
    # Also used for UpdateManagerNeedsManualActionSensor in sensor.py, which
    # needs the same count-based icon.
    "needs_manual_action": "mdi:check-circle-outline",
    # sensor.py's own UpdateManagerFailedInstallsSensor, same "a genuinely
    # dynamic, count-based icon" reasoning as needs_manual_action above. Not
    # applied to UpdateManagerPendingInstallsSensor: nothing pending is the
    # normal, neutral state most of the time, not something worth a
    # special reassuring icon the way zero failures/zero blocked are.
    "failed_installs": "mdi:check-circle-outline",
    # sensor.py's own UpdateManagerStuckInstallsSensor, same reasoning as
    # failed_installs above.
    "stuck_installs": "mdi:check-circle-outline",
}


def icon_for_status(status: str, count: int) -> str | None:
    """None means "use icons.json's translated default"."""
    calm_icon = _CALM_ICONS.get(status)
    if calm_icon is not None and count == 0:
        return calm_icon
    return None
