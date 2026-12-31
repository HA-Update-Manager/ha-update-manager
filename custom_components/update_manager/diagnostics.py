"""Config entry diagnostics with the per-update status, settings and install
log, downloadable from the integration's menu."""
from __future__ import annotations

from typing import Any

from homeassistant.core import HomeAssistant
from homeassistant.util import dt as dt_util

from .runtime_data import UpdateManagerConfigEntry


async def async_get_config_entry_diagnostics(hass: HomeAssistant, entry: UpdateManagerConfigEntry) -> dict[str, Any]:
    data = entry.runtime_data
    # runtime_data is None before setup and after an unload, which a reload can
    # briefly expose.
    if data is None:
        return {"options": dict(entry.options)}
    # One timestamp for the whole export, like _handle_updates.
    now = dt_util.utcnow()
    return {
        # The raw stored settings.
        "options": dict(entry.options),
        # export_entry computes status and timing fresh, like _handle_updates.
        "updates": [
            data.coordinator.export_entry(cached, now) for cached in data.coordinator.cache.values()
        ],
        "install_log": data.install_log.entries,
        "pending_installs": [
            {
                "entity_id": p.entity_id,
                "to_version": p.to_version,
                "announced_at": p.announced_at.isoformat(),
                "execute_at": p.execute_at.isoformat(),
            }
            for p in data.install_manager.all_pending
        ],
    }
