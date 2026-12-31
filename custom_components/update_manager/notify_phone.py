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
# replaces the older one. The group stays per category.
# HA's light-mode design tokens, as in the blueprint; "stuck" uses the
# blueprint's own purple.
_COLOR = {
    "scheduled": "#009ac7",
    "installed": "#036730",
    "failed": "#b30532",
    "manual": "#9d3800",
    "stuck": "#6a1b9a",
}


_MESSAGES = {
    "en": {
        "scheduled": "{name} to version {to_version} on {when}.",
        "installed": "{name} updated from {from_version} to {to_version}.",
        "failed": "{name} couldn't be updated to version {to_version}. Check the Home Assistant logs, or install it manually.",
        "failed_warning_not_accepted": "{name} needs you to open Marketplace once and accept its first-run warning.",
        "manual": "{name}: {from_version} \u2192 {to_version}",
        "stuck": "{name} got stuck installing version {to_version}. This won't cancel the install itself, which may still finish on its own.",
    },
    "nl": {
        "scheduled": "{name} naar versie {to_version} op {when}.",
        "installed": "{name} bijgewerkt van {from_version} naar {to_version}.",
        "failed": "{name} kon niet worden bijgewerkt naar versie {to_version}. Bekijk de Home Assistant-logs, of installeer het handmatig.",
        "failed_warning_not_accepted": "{name} heeft het nodig dat je Marketplace een keer opent en de eerste-keer-waarschuwing accepteert.",
        "manual": "{name}: {from_version} \u2192 {to_version}",
        "stuck": (
            "{name} is vastgelopen tijdens het installeren van versie {to_version}. "
            "Dit annuleert de installatie zelf niet, die mogelijk nog vanzelf afrondt."
        ),
    },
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
    """The blueprint's per-category message (see the module docstring for
    the two exceptions). `reason` only matters for "failed":
    "warning_not_accepted" gets the same actionable wording the auto and
    manual install paths show; anything else gets the generic message."""
    messages = _MESSAGES.get(language, _MESSAGES["en"])
    key = category
    if category == "failed" and reason == "warning_not_accepted":
        key = "failed_warning_not_accepted"
    if key not in messages:
        raise ValueError(f"Unknown category: {category}")
    return messages[key].format(
        name=name, to_version=to_version, from_version=from_version, when=when
    )


def phone_tag(entity_id: str, category: str = "") -> str:
    """One tag per entity, so a newer push replaces the older one and an
    entity leaving a category clears it. "installed" gets its own tag,
    because the install also drops the entity from scheduled, manual or
    failed, and that clear must not remove the installed push."""
    suffix = "_installed" if category == "installed" else ""
    return f"update_manager_{entity_id}{suffix}"


def phone_group(category: str) -> str:
    return f"update_manager_{category}"


def phone_color(category: str) -> str:
    return _COLOR[category]
