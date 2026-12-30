"""Pure, HA-independent logic for the Phone push channel (Settings >
Notifications), following the same no-homeassistant-imports pattern as
announcer.py/semver.py -- independently testable via the importlib trick
the existing tests already use, without pytest-homeassistant-custom-
component. notification_dispatcher.py does the actual sending (needs
hass.services.async_call); this module only decides what to send.

Content is a straight port of the Notifications blueprint's own five
notify_target branches (notifications.yaml), so switching a category's
Phone toggle on reproduces exactly what that branch already sends --
same wording, same tag/group/color per category -- minus two details
deliberately not ported:

- The blueprint's "in {time_until} (on {date})" phrasing for a scheduled
  install needs Jinja's own time_until filter; this uses a plain,
  already-formatted date string instead (see notification_dispatcher.py's
  own call site), dropping just the relative half.
- The installed message's "(auto-installed, {reason})"/"(installed
  manually)" suffix is computed in __init__.py's own install listener,
  from state private to that closure (requested/user_id), not available
  here -- dropped rather than duplicating that computation a second time.

Unlike the blueprint, titles and messages are bilingual (en/nl), matching
notification_dispatcher.py's own Activity messages instead of the
blueprint's English-only text -- a native improvement, not a parity gap.
"""
from __future__ import annotations

_TITLES = {
    "en": {
        "scheduled": "Scheduled update",
        "installed": "Update installed",
        "failed": "Update failed",
        "manual": "Needs manual install",
        "stuck": "Update stuck",
    },
    "nl": {
        "scheduled": "Geplande update",
        "installed": "Update geïnstalleerd",
        "failed": "Update mislukt",
        "manual": "Handmatige installatie nodig",
        "stuck": "Update vastgelopen",
    },
}

# Which app sent this stays out of the title itself -- it goes in the
# notification's secondary heading instead (iOS calls that field
# "subtitle", Android calls it "subject", see notification_dispatcher.py's
# own _phone_data), the platform-native place for this, rather than
# crowding the title with a prefix or suffix.
PHONE_APP_NAME = "Update Manager"

# Tag is entity-only, not per category: only the latest status for a
# given entity should ever sit on the phone, so a later category's push
# replaces an earlier one's for that same entity instead of stacking
# next to it. Direct user feedback, 2026-12-27 -- a deliberate departure
# from the blueprint's own per-category tag, which can't unify across
# categories either (see _GROUP below, which still is per category: that
# only affects how simultaneous different entities' pushes stack in the
# notification shade, not this same-entity-replaces rule).
_GROUP = {
    "scheduled": "update_manager_scheduled",
    "installed": "update_manager_installed",
    "failed": "update_manager_failed",
    "manual": "update_manager_manual",
    "stuck": "update_manager_stuck",
}
# HA's own design tokens (light mode), same as the blueprint's own four
# color: lines -- confirmed there against --ha-color-on-primary-normal/
# -success-normal/-danger-normal/-warning-normal; "stuck" stays the
# blueprint's own plain, non-token purple (its own comment: "just needs to
# read as its own, fourth category at a glance").
_COLOR = {
    "scheduled": "#009ac7",
    "installed": "#036730",
    "failed": "#b30532",
    "manual": "#9d3800",
    "stuck": "#6a1b9a",
}


def is_notify_entity(target: str) -> bool:
    """Entity ids always contain a dot (`notify.xxx`); legacy service
    names never do (`xxx`). Checked by domain, not just "has a dot": the
    panel's own target picker allows a free-typed custom value (see
    update-manager-panel.js's own custom_value: true), so a user could
    otherwise paste any dotted entity_id at all (e.g. `light.kitchen`) and
    have it silently treated as a valid notify entity -- it does exist,
    just not as something notify.send_message can ever do anything useful
    with, and no missing-target repair issue would ever catch that since
    the entity itself is real."""
    return target.startswith("notify.")


def notify_targets_from_options(options: dict) -> list[str]:
    """options['notify_targets'], same "extract with a default" shape as
    coordinator.py's own excluded_entities_from_options/
    whitelisted_entities_from_options. The literal "notify_targets" string
    here must match const.py's own CONF_NOTIFY_TARGETS -- duplicated, not
    imported, so this module stays free of any homeassistant import (see
    this file's own docstring)."""
    return list(options.get("notify_targets", []))


def phone_title(category: str, language: str) -> str:
    return _TITLES.get(language, _TITLES["en"])[category]


def phone_message(
    category: str,
    language: str,
    *,
    name: str,
    to_version: str = "",
    from_version: str = "",
    when: str = "",
    reason: str = "",
) -> str:
    """The blueprint's own per-category message, ported 1:1 (see this
    module's own docstring for the two deliberate exceptions). `reason`
    only matters for "failed": "warning_not_accepted" gets the same
    distinct, actionable wording the other two install paths (plain
    auto-install, manual install) already show for that exact condition,
    everything else gets the generic failure message."""
    if language == "nl":
        if category == "scheduled":
            return f"{name} naar versie {to_version} op {when}."
        if category == "installed":
            return f"{name} bijgewerkt van {from_version} naar {to_version}."
        if category == "failed":
            if reason == "warning_not_accepted":
                return f"{name} heeft het nodig dat je Marketplace een keer opent en de eerste-keer-waarschuwing accepteert."
            return f"{name} kon niet worden bijgewerkt naar versie {to_version}. Bekijk de Home Assistant-logs, of installeer het handmatig."
        if category == "manual":
            return f"{name}: {from_version} \u2192 {to_version}"
        if category == "stuck":
            return (
                f"{name} is vastgelopen tijdens het installeren van versie {to_version}. "
                "Dit annuleert de installatie zelf niet, die mogelijk nog vanzelf afrondt."
            )
        raise ValueError(f"Unknown category: {category}")

    if category == "scheduled":
        return f"{name} to version {to_version} on {when}."
    if category == "installed":
        return f"{name} updated from {from_version} to {to_version}."
    if category == "failed":
        if reason == "warning_not_accepted":
            return f"{name} needs you to open Marketplace once and accept its first-run warning."
        return f"{name} couldn't be updated to version {to_version}. Check the Home Assistant logs, or install it manually."
    if category == "manual":
        return f"{name}: {from_version} \u2192 {to_version}"
    if category == "stuck":
        return f"{name} got stuck installing version {to_version}. This won't cancel the install itself, which may still finish on its own."
    raise ValueError(f"Unknown category: {category}")


def phone_tag(entity_id: str) -> str:
    return f"update_manager_{entity_id}"


def phone_group(category: str) -> str:
    return _GROUP[category]


def phone_color(category: str) -> str:
    return _COLOR[category]
