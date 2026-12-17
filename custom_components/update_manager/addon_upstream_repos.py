"""Static, per-add-on-slug table of known Supervisor add-ons with a real
upstream GitHub project -- a last-resort fallback the GitHub-compiled
release-notes fetch (websocket_api.py's own async_fetch_github_release_notes)
can use once nothing else (native release_summary, a corrected release_url)
has anything to offer. A Supervisor add-on's own update entity never sets
release_url at all (confirmed elsewhere in this project, services.py's own
docstring), so without this, that fallback never even gets a URL to start
from.

Same spirit as vendor_fallback_urls.py (a small, hand-maintained table, used
only once every more specific source is already empty), but keyed by an
add-on's own stable slug instead of a Zigbee device's manufacturer -- a
different registry field (device.identifiers, not device.manufacturer),
confirmed against home-assistant/core's own source (hassio/entity.py's
HassioAddonEntity): every such entity's device_info sets
identifiers={(DOMAIN, slug)} with DOMAIN="hassio". That slug is never the
add-on's own bare config slug on its own, though -- confirmed against
home-assistant/supervisor's own store/data.py: it is always
"{repository}_{own_slug}", the repository part being a fixed name ("core",
"local") or an 8-hex-char hash of a custom repository's URL, e.g.
"09e60fb6_scrypted" for Scrypted (matching that install's own entity_id,
"update.09e60fb6_scrypted"). See addon_upstream_repo below for how that
prefix is stripped before the table lookup.

No module-level homeassistant/relative import, deliberately, same reasoning
as semver.py/staging.py (see tests/test_addon_upstream_repos.py): the real
dependency (zigbee.py's own device_for_entity) is imported inside
addon_upstream_repo below instead, so normalize_addon_version and the table
itself stay loadable standalone for plain pytest.
"""
from __future__ import annotations

from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

_HASSIO_DEVICE_DOMAIN = "hassio"

# Found live, 2026-12-08 (Scrypted): the add-on's own reported version is a
# Docker-image-tag ("v0.147.0-noble-full"), not the plain tag its upstream
# project actually uses on GitHub ("v0.147.0") -- see normalize_addon_version
# below for the generic fix.
#
# go2rtc added 2026-12-17, direct user feedback: its own native notes are
# just a static "See https://github.com/AlexxIT/go2rtc/releases" pointer,
# with no release_url set at all (confirmed live against AlexxIT/hassio-
# addons' own config.yaml: slug "go2rtc", version plain "1.11.0", no Docker-
# variant suffix to strip unlike Scrypted's own entry above). Upstream's
# real tags are "v"-prefixed ("v1.11.0") -- already handled generically by
# strip_version_prefix on both sides wherever this table's result is
# compared against a version string, no normalize_addon_version call needed
# for this one.
_ADDON_UPSTREAM_REPOS: dict[str, tuple[str, str]] = {
    "scrypted": ("koush", "scrypted"),
    "go2rtc": ("AlexxIT", "go2rtc"),
}


def _repo_for_full_slug(full_slug: str | None) -> tuple[str, str] | None:
    """Pure half of addon_upstream_repo below, split out so the slug-prefix
    handling itself (where the original version of this lookup actually
    broke -- it matched the bare config slug, which a real install's
    identifier never is, see addon_upstream_repo's own docstring) has a
    plain pytest case, not just the hass-dependent live verification the
    rest of this function still needs."""
    if not full_slug:
        return None
    own_slug = full_slug.split("_", 1)[1] if "_" in full_slug else full_slug
    return _ADDON_UPSTREAM_REPOS.get(own_slug)


def addon_upstream_repo(hass: HomeAssistant, entity_id: str) -> tuple[str, str] | None:
    """(owner, repo) for a known add-on's own upstream project, keyed by its
    stable slug (this module's own docstring explains why that's hassio's
    own device identifier, not anything parsed out of entity_id). None for
    any add-on not in the small table above, or for anything that isn't a
    Supervisor add-on at all.

    device.identifiers never carries the add-on's own bare config slug on
    its own (confirmed against home-assistant/supervisor's own
    store/data.py, 2026-12-09): every installed add-on's real slug is
    "{repository}_{own_slug}", the repository part being either a fixed
    name ("core", "local") or an 8-hex-char hash of a custom repository's
    URL (store/utils.py's own get_hash_from_repository) -- e.g.
    "09e60fb6_scrypted" for Scrypted, not plain "scrypted". That repository
    part never itself contains an underscore, so splitting on the first one
    always recovers the add-on's own slug cleanly, regardless of how many
    underscores that slug itself has (e.g. "core_google_drive_backup" ->
    "google_drive_backup")."""
    from .zigbee import device_for_entity

    device = device_for_entity(hass, entity_id)
    if device is None:
        return None
    full_slug = next((identifier for domain, identifier in device.identifiers if domain == _HASSIO_DEVICE_DOMAIN), None)
    return _repo_for_full_slug(full_slug)


def normalize_addon_version(version: str | None) -> str | None:
    """The add-on's own Docker-image-tag-style version (e.g.
    "v0.147.0-noble-full") with its base-image/variant suffix stripped, back
    to the plain tag its upstream project actually uses on GitHub (e.g.
    "v0.147.0"). Generic on purpose (everything from the first "-" onward),
    not keyed to "noble-full" specifically -- an OS-codename-plus-variant
    Docker tag shape (e.g. "bookworm-slim", "cuda-noble") is common well
    beyond this one add-on, so the next table entry added above needs no
    normalizer of its own.

    Only ever called for a version resolved through addon_upstream_repo
    above, never applied to an ordinary entity's own version string: a real
    semver pre-release suffix (e.g. "1.2.3-beta.1") is part of that tag, not
    a Docker artifact to strip."""
    return version.split("-", 1)[0] if version else version
