"""Static per-manufacturer release-notes URLs, the last fallback for the
"Open release announcement" link once every more specific source is empty.

Keyed by device.manufacturer from the device registry, so it covers Zigbee
devices and others such as UniFi alike. The table is aligned with
Zigbee2MQTT's own vendor links (OTALink):

- IKEA of Sweden keeps releases.homesmart.ikea.com rather than Zigbee2MQTT's
  URL.

- Philips/Signify splits lamps from accessories, like Zigbee2MQTT. Both
  "Philips" and "Signify" are listed because devices report either.

- Ubiquiti Networks points at community.ui.com/releases, the only reliable
  single URL."""
from __future__ import annotations

from homeassistant.core import HomeAssistant
from homeassistant.helpers import entity_registry as er

from .addon_upstream_repos import addon_upstream_repo, normalize_addon_version
from .hacs_identity import corrected_release_url
from .zigbee import device_for_entity

_STATIC_MANUFACTURER_URLS = {
    "ikea of sweden": "https://releases.homesmart.ikea.com/",
    "ubiquiti networks": "https://community.ui.com/releases",
    "inovelli": "https://help.inovelli.com/en/articles/8503774-what-is-the-latest-firmware-version-for-your-device",
}

# Zigbee's model_id rather than the model description, because Ubisys' URL is
# built from it ("S2" becomes "change-logs-s2").
_UBISYS_CHANGE_LOG_URL = "https://www.ubisys.de/en/support/firmware/change-logs-{model_slug}/"


def _is_light_device(hass: HomeAssistant, device_id: str) -> bool:
    """Whether device_id has at least one entity in the light domain --
    mirrors Zigbee2MQTT's own OTALink component, which picks its Philips
    "lamps" vs "accessories" release-notes page the same way (does this
    device's own exposes list a light feature)."""
    registry = er.async_get(hass)
    return any(
        entry.domain == "light" for entry in er.async_entries_for_device(registry, device_id)
    )


def vendor_fallback_release_url(hass: HomeAssistant, entity_id: str) -> str | None:
    """A generic, non-version-specific vendor release-notes URL for
    entity_id's own device, or None if it has no device at all, the device
    has no manufacturer set, or that manufacturer isn't covered. Callers
    only use this once every more specific source has already come back
    empty, see this module's own docstring."""
    device = device_for_entity(hass, entity_id)
    if device is None or not device.manufacturer:
        return None
    manufacturer = device.manufacturer.strip().lower()

    if manufacturer in ("philips", "signify netherlands b.v."):
        page = "lamps" if _is_light_device(hass, device.id) else "accessories"
        return f"https://www.philips-hue.com/en-us/support/release-notes/{page}"

    if manufacturer == "ubisys" and device.model:
        model_slug = device.model.replace("-", "").lower()
        return _UBISYS_CHANGE_LOG_URL.format(model_slug=model_slug)

    return _STATIC_MANUFACTURER_URLS.get(manufacturer)


def release_url_for_entity(
    hass: HomeAssistant, entity_id: str, native_release_url: str | None, version: str
) -> str | None:
    """The release_url to show: corrected_release_url first, then this
    module's per-manufacturer fallback, then addon_upstream_repos.py's
    per-add-on table, since add-on update entities set no release_url.
    Shared so no caller forgets a tier."""
    return (
        corrected_release_url(entity_id, native_release_url, version)
        or vendor_fallback_release_url(hass, entity_id)
        or _addon_fallback_release_url(hass, entity_id, version)
    )


def _addon_fallback_release_url(hass: HomeAssistant, entity_id: str, version: str) -> str | None:
    """A specific github.com/.../releases/tag/{tag} URL for a known add-on
    (addon_upstream_repos.py's own small table), same "build a specific tag
    URL ourselves" shape corrected_release_url already uses for Core.
    normalize_addon_version strips this add-on's own Docker-image-tag
    suffix first, since its upstream project's real GitHub tags never carry
    one (see that function's own docstring)."""
    known_repo = addon_upstream_repo(hass, entity_id)
    if known_repo is None:
        return None
    owner, repo = known_repo
    return f"https://github.com/{owner}/{repo}/releases/tag/{normalize_addon_version(version)}"
