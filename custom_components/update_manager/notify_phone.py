"""Pure logic for the Phone push channel (Settings > Notifications): what to
send. notification_dispatcher.py does the sending; no homeassistant imports,
so it can be unit tested.

The content ports the Notifications blueprint's five notify_target branches,
with two differences:

- A scheduled install shows a formatted date instead of the blueprint's "in
  {time_until}", which needs a Jinja filter.

- The installed message drops the "(auto-installed, ...)" suffix, which only
  __init__.py's install listener can compute.

Titles and messages are in English and Dutch, unlike the blueprint."""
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

# The app name goes in the notification's subtitle (iOS) or subject (Android),
# not the title.
PHONE_APP_NAME = "Update Manager"

# The tag is per entity, not per category, so a newer push for an entity
# replaces the older one. _GROUP stays per category.
_GROUP = {
    "scheduled": "update_manager_scheduled",
    "installed": "update_manager_installed",
    "failed": "update_manager_failed",
    "manual": "update_manager_manual",
    "stuck": "update_manager_stuck",
}
# HA's light-mode design tokens, as in the blueprint; "stuck" uses the
# blueprint's own purple.
_COLOR = {
    "scheduled": "#009ac7",
    "installed": "#036730",
    "failed": "#b30532",
    "manual": "#9d3800",
    "stuck": "#6a1b9a",
}


def is_notify_entity(target: str) -> bool:
    """Entity ids contain a dot (`notify.xxx`), legacy service names don't
    (`xxx`). The domain is checked too, because the target picker accepts
    free text such as `light.kitchen`."""
    return target.startswith("notify.")


def notify_targets_from_options(options: dict) -> list[str]:
    """options['notify_targets'] with a default. The key must match
    const.py's CONF_NOTIFY_TARGETS; it is duplicated to keep this module
    free of homeassistant imports."""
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
