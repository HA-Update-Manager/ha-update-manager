"""HA-dependent counterpart to hacs_identity.py's pure resolve_identity:
reads the device and entity registries to supply what it needs (HACS
ownership, the devices and apps categories, and a Spook blueprint's
source_url read from disk). Kept separate so hacs_identity.py stays free of
homeassistant imports.

hassio add-on devices carry identifiers={("hassio", slug)}. Core,
Supervisor, OS and other hassio devices use the same domain with fixed
values; hacs_identity.py's entity_id map claims those first, and
_NOT_A_REAL_ADDON_SLUG guards against them anyway.

"hassio" is hardcoded because the hassio component isn't installed on a
Core-only system, like zigbee.py hardcodes "zha"."""
from __future__ import annotations

from typing import NamedTuple
from urllib.parse import quote

from homeassistant.components.automation import automations_with_blueprint
from homeassistant.components.blueprint import DOMAIN as _BLUEPRINT_DOMAIN
from homeassistant.components.script import scripts_with_blueprint
from homeassistant.core import HomeAssistant
from homeassistant.helpers import device_registry as dr
from homeassistant.helpers import entity_registry as er

from .hacs_identity import ResolvedIdentity, resolve_identity
from .zigbee import device_for_entity, zigbee_network_id

_HASSIO_DOMAIN = "hassio"

# HACS's own integration domain (verified against hacs/integration's real
# source, custom_components/hacs/const.py: DOMAIN = "hacs"). Hardcoded
# rather than imported: HACS isn't a dependency of this integration and
# isn't guaranteed to be installed at all, same reasoning as "hassio"/"zha"
# being hardcoded elsewhere in this module/zigbee.py.
#
# HA 2026.11 replaces HACS with a core "marketplace" integration; existing
# HACS-installed update entities keep their entity_id but their
# entity_registry entry's platform changes from "hacs" to "marketplace".
# Both domains are checked so this keeps working across that migration
# instead of silently losing every HACS-identified entity the moment a
# user updates past 2026.11.
_HACS_DOMAIN = "hacs"
_MARKETPLACE_DOMAIN = "marketplace"


def is_hacs_entity(hass: HomeAssistant, entity_id: str) -> bool:
    """Whether entity_id belongs to HACS or, since HA 2026.11, Marketplace.
    A GitHub release_url alone isn't enough, because built-in integrations
    such as ESPHome set one too. Every HACS-installed repository, including
    plain cards, gets its update entity from HACS's own domain."""
    entry = er.async_get(hass).async_get(entity_id)
    return entry is not None and entry.platform in (_HACS_DOMAIN, _MARKETPLACE_DOMAIN)


# Spook's own integration domain (verified against frenck/spook's real
# source, custom_components/spook/const.py: DOMAIN = "spook"). Hardcoded,
# same reasoning as _HACS_DOMAIN/_HASSIO_DOMAIN above: Spook isn't a
# dependency of this integration and isn't guaranteed to be installed.
_SPOOK_DOMAIN = "spook"

# One entry per blueprint_domain ("automation"/"script", the only two
# Spook supports), each a (unique_id prefix, dashboard path, usage-count
# helper) triple:
#
# - prefix: Spook's own unique_id prefix for its blueprint-update entities
#   (custom_components/spook/ectoplasms/blueprint/update.py's own
#   _unique_id(): f"blueprint_{blueprint_domain}_{blueprint_path}").
#   entry.platform alone isn't enough to tell this apart from any of
#   Spook's own other update entities (its own integration self-update,
#   for one); this prefix is what's actually specific to the blueprint
#   feature.
# - dashboard path: both dashboards share one query-param module between
#   them (confirmed against home-assistant/frontend's real source, stable
#   tag 20261028.5: src/common/url/automations-query-params.ts and
#   scripts-query-params.ts are identical in shape, both reading/writing a
#   "blueprint" key the same way), so the same ?blueprint=<path> filtering
#   this module's own blueprint_path already matches works for either
#   domain, just under a different dashboard path.
# - counter: automations_with_blueprint/scripts_with_blueprint (verified
#   against home-assistant/core's real source, stable tag 2026.10.0):
#   plain, synchronous @callback helpers, each returning the entity_ids of
#   every automation/script currently using a given blueprint path, the
#   same fact the dashboard's own ?blueprint= filter above shows as a
#   list, just as a count here. No extra I/O: both just walk that domain's
#   already-loaded entities in memory.
_SPOOK_BLUEPRINT = {
    "automation": ("blueprint_automation_", "/config/automation/dashboard", automations_with_blueprint),
    "script": ("blueprint_script_", "/config/script/dashboard", scripts_with_blueprint),
}


class SpookBlueprintInfo(NamedTuple):
    source_url: str | None
    list_url: str | None
    # Not named count: tuple's own built-in .count(value) method already
    # claims that name, which mypy correctly flags as a real type
    # conflict (a NamedTuple field named count would need to be the
    # method's own Callable type, not a plain int).
    usage_count: int
    # "automation" or "script": the panel needs this to label its own
    # menu item correctly (Automations vs Scripts), not just to build
    # list_url/usage_count above.
    blueprint_domain: str


async def async_spook_blueprint_info(hass: HomeAssistant, entity_id: str) -> SpookBlueprintInfo | None:
    """What Spook's blueprint update feature (https://spook.boo/blueprint/)
    knows about entity_id, or None if it isn't one of its entities.

    source_url: Spook leaves release_url empty, so this reads it from the
    blueprint file through the automation or script component's
    DomainBlueprints, which also handles `!input`.

    list_url: the automations or scripts dashboard filtered to this
    blueprint. It only needs blueprint_path, so it is set even when the file
    read fails.

    usage_count: the number of automations or scripts using it."""
    entry = er.async_get(hass).async_get(entity_id)
    if entry is None or entry.platform != _SPOOK_DOMAIN or entry.unique_id is None:
        return None
    blueprint_path = None
    blueprint_domain = None
    for candidate_domain, (prefix, _dashboard_path, _counter) in _SPOOK_BLUEPRINT.items():
        if entry.unique_id.startswith(prefix):
            blueprint_domain = candidate_domain
            blueprint_path = entry.unique_id[len(prefix) :]
            break
    if blueprint_path is None:
        return None
    # Always set together, in the same loop iteration above, just not
    # something mypy's own flow analysis follows from one loop back out
    # to here.
    assert blueprint_domain is not None
    _prefix, dashboard_path, counter = _SPOOK_BLUEPRINT[blueprint_domain]
    list_url = f"{dashboard_path}?blueprint={quote(blueprint_path)}"
    usage_count = len(counter(hass, blueprint_path))
    source_url = None
    domain_blueprints = hass.data.get(_BLUEPRINT_DOMAIN, {}).get(blueprint_domain)
    if domain_blueprints is not None:
        try:
            blueprint = await domain_blueprints.async_get_blueprint(blueprint_path)
        except Exception:  # noqa: BLE001 - best-effort UI hint, never worth failing the dialog over
            blueprint = None
        if blueprint is not None:
            candidate = blueprint.metadata.get("source_url")
            source_url = candidate if isinstance(candidate, str) else None
    return SpookBlueprintInfo(
        source_url=source_url, list_url=list_url, usage_count=usage_count, blueprint_domain=blueprint_domain
    )


# Real, literal identifier values hassio's own entity.py uses for its
# non-add-on devices (Core/Supervisor/OS/host/mount), never a real add-on
# slug. See this module's own docstring. Verified against hassio's own
# update.py (2026.7.3): it only ever creates update entities for
# core/supervisor/os/add-ons, so these are the only non-slug values that
# could ever reach an update entity's device at all; host/mount_* are kept
# as a defensive, currently-unreachable extra guard anyway, cheap insurance
# against a future hassio update entity for one of those.
_NOT_A_REAL_ADDON_SLUG = {"core", "supervisor", "OS", "host"}


def resolve_device_manufacturer_model(hass: HomeAssistant, device: dr.DeviceEntry) -> tuple[str, str] | None:
    """(manufacturer, model) for vendor-issued Zigbee firmware (ZHA or
    Zigbee2MQTT). None for anything else, including self-compiled firmware
    such as ESPHome or Tasmota, which isn't comparable across installs.
    Other ecosystems such as Z-Wave aren't covered yet."""
    if zigbee_network_id(hass, device) is None:
        return None
    if not device.manufacturer or not device.model:
        return None
    return device.manufacturer, device.model


def resolve_zigbee_manufacturer_model_id(hass: HomeAssistant, device: dr.DeviceEntry) -> tuple[str, str] | None:
    """(manufacturer, model_id), only for the firmware-version mapping; the
    community-vote "devices" category keeps keying on `model`, because
    changing it would mean migrating existing votes.

    `model` can be shared by different hardware (two Hue motion sensors,
    "9290012607" and "9290030674"), while Zigbee2MQTT's model_id is
    unambiguous. Falls back to `model` when model_id isn't set, as with ZHA
    today (zigpy/zha#216)."""
    if zigbee_network_id(hass, device) is None:
        return None
    if not device.manufacturer:
        return None
    model_id = device.model_id or device.model
    if not model_id:
        return None
    return device.manufacturer, model_id


def resolve_zigbee_manufacturer_model_for_entity(hass: HomeAssistant, entity_id: str) -> tuple[str, str] | None:
    """device_for_entity plus resolve_zigbee_manufacturer_model_id, for
    callers that start from an entity_id."""
    device = device_for_entity(hass, entity_id)
    if device is None:
        return None
    return resolve_zigbee_manufacturer_model_id(hass, device)


def resolve_app_slug(device: dr.DeviceEntry) -> str | None:
    """The Supervisor add-on slug backing this device, or None if it isn't a
    Supervisor add-on device at all (or is one of hassio's own non-add-on
    devices, see _NOT_A_REAL_ADDON_SLUG)."""
    for domain, value in device.identifiers:
        if domain == _HASSIO_DOMAIN and value not in _NOT_A_REAL_ADDON_SLUG and not value.startswith("mount_"):
            return value
    return None


async def resolve_full_identity(
    hass: HomeAssistant, entity_id: str, release_url: str | None, latest_version: str, installed_version: str
) -> ResolvedIdentity | None:
    """resolve_identity, extended with the categories that need hass
    (devices, apps) or an async file read (blueprint). Cheap pure checks run
    first, then the blueprint check (a fast reject for non-Spook entities),
    and only then a single shared registry lookup for devices and apps.

    installed_version is passed straight to resolve_identity; callers have
    already treated a missing one as unidentifiable."""
    spook_info = await async_spook_blueprint_info(hass, entity_id)
    identity = resolve_identity(
        entity_id,
        release_url,
        latest_version,
        installed_version,
        is_hacs_entity=is_hacs_entity(hass, entity_id),
        blueprint_source_url=spook_info.source_url if spook_info is not None else None,
    )
    if identity is not None:
        return identity

    device = device_for_entity(hass, entity_id)
    if device is None:
        return None

    # resolve_identity is called once more with only the matching category's
    # kwargs, so the earlier checks don't rerun.
    device_manufacturer: str | None = None
    device_model: str | None = None
    app_slug: str | None = None
    manufacturer_model = resolve_device_manufacturer_model(hass, device)
    if manufacturer_model is not None:
        device_manufacturer, device_model = manufacturer_model
    else:
        app_slug = resolve_app_slug(device)

    if device_manufacturer is None and app_slug is None:
        return None
    return resolve_identity(
        entity_id,
        release_url,
        latest_version,
        installed_version,
        device_manufacturer=device_manufacturer,
        device_model=device_model,
        app_slug=app_slug,
    )
