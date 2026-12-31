"""Shared DeviceInfo for Update Manager's own entities.

One virtual service device groups every entity on a single device page.
__init__.py registers it and each entity attaches to it through this same
function, so the identifiers can't drift. Single-instance, so entry_id is a
stable identifier."""
from __future__ import annotations

from homeassistant.helpers.device_registry import DeviceEntryType, DeviceInfo

from .const import DOMAIN
from .panel import PANEL_URL_PATH
from .runtime_data import UpdateManagerConfigEntry


def device_info(entry: UpdateManagerConfigEntry) -> DeviceInfo:
    return DeviceInfo(
        identifiers={(DOMAIN, entry.entry_id)},
        name="Update Manager",
        entry_type=DeviceEntryType.SERVICE,
        # Manufacturer and version follow core's backup integration, with
        # "Update Manager" as manufacturer since this isn't core. No model,
        # since there is only ever one device. runtime_data is always set by
        # the time this runs.
        manufacturer="Update Manager",
        sw_version=entry.runtime_data.integration_version,
        # The device page's "Visit" link opens the Updates tab;
        # homeassistant:// is HA's scheme for an internal frontend path.
        configuration_url=f"homeassistant://{PANEL_URL_PATH}/updates",
    )
