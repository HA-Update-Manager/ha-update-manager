"""Static table of Supervisor add-ons with an upstream GitHub project, the
last fallback for the GitHub-compiled release notes. Add-on update entities
set no release_url, so without this that fallback has nothing to start from.

Keyed by the add-on slug in the device's hassio identifier. That slug is
always "{repository}_{own_slug}", where the repository part is "core",
"local" or a hash of a custom repository's URL (for example
"09e60fb6_scrypted"); addon_upstream_repo strips it before the lookup.

No module-level homeassistant import, so the table and
normalize_addon_version load in plain pytest."""
from __future__ import annotations

from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

_HASSIO_DEVICE_DOMAIN = "hassio"

# Scrypted reports a Docker image tag ("v0.147.0-noble-full") instead of its
# GitHub tag ("v0.147.0"); normalize_addon_version handles that.
#
# go2rtc's native notes only point at its releases page. Its "v"-prefixed tags
# are already handled by strip_version_prefix.
_ADDON_UPSTREAM_REPOS: dict[str, tuple[str, str]] = {
    "scrypted": ("koush", "scrypted"),
    "go2rtc": ("AlexxIT", "go2rtc"),
}


def _repo_for_full_slug(full_slug: str | None) -> tuple[str, str] | None:
    """Pure half of addon_upstream_repo, so the slug-prefix handling has its
    own test."""
    if not full_slug:
        return None
    own_slug = full_slug.split("_", 1)[1] if "_" in full_slug else full_slug
    return _ADDON_UPSTREAM_REPOS.get(own_slug)


def addon_upstream_repo(hass: HomeAssistant, entity_id: str) -> tuple[str, str] | None:
    """(owner, repo) of a known add-on's upstream project, or None for any
    other add-on or entity.

    The device identifier is "{repository}_{own_slug}" and the repository
    part never contains an underscore, so splitting on the first one
    recovers the slug ("core_google_drive_backup" becomes
    "google_drive_backup")."""
    from .zigbee import device_for_entity

    device = device_for_entity(hass, entity_id)
    if device is None:
        return None
    full_slug = next((identifier for domain, identifier in device.identifiers if domain == _HASSIO_DEVICE_DOMAIN), None)
    return _repo_for_full_slug(full_slug)


def normalize_addon_version(version: str | None) -> str | None:
    """Strips a Docker tag's base-image suffix ("v0.147.0-noble-full"
    becomes "v0.147.0"), cutting at the first "-" so other variants such as
    "bookworm-slim" work too.

    Only used for versions resolved through addon_upstream_repo, because
    elsewhere a "-" starts a real pre-release suffix."""
    return version.split("-", 1)[0] if version else version
