"""Fetches and caches zigpy-ota's OTA index (zigpy_v2_ota.json), which
zigbee_ota_release_notes.py matches against. The zigpy_v2 format is what HA
itself uses, lists every model per image and keeps every historical version,
unlike the z2m export.

The download URL is discovered through release/version/{channel}.json, as
zigpy-ota's README recommends, because it points at a pinned release asset.
The index changes rarely, so it is refetched at most every _REFRESH_INTERVAL
and only cached in memory."""
from __future__ import annotations

import asyncio
import logging
from datetime import timedelta
from typing import Any

from homeassistant.core import HomeAssistant
from homeassistant.helpers.aiohttp_client import async_get_clientsession
from homeassistant.util import dt as dt_util

_LOGGER = logging.getLogger(__name__)

_VERSION_DISCOVERY_URL = "https://raw.githubusercontent.com/zigpy/zigpy-ota/release/version/stable.json"
_REFRESH_INTERVAL = timedelta(hours=6)


async def _async_fetch_firmwares(hass: HomeAssistant) -> list[dict[str, Any]] | None:
    """The index's "firmwares" list, or None on any failure; never raises."""
    session = async_get_clientsession(hass)
    try:
        async with session.get(_VERSION_DISCOVERY_URL, timeout=15) as response:
            if response.status != 200:
                return None
            discovery = await response.json()
        index_url = discovery.get("schemas", {}).get("zigpy_v2", {}).get("url")
        if not index_url:
            return None
        async with session.get(index_url, timeout=15) as response:
            if response.status != 200:
                return None
            data = await response.json()
    except Exception:
        _LOGGER.debug("Couldn't fetch zigpy-ota's own native OTA index", exc_info=True)
        return None
    firmwares = data.get("firmwares") if isinstance(data, dict) else None
    return firmwares if isinstance(firmwares, list) else None


class _ZigbeeOtaIndexCache:
    def __init__(self) -> None:
        self._data: list[dict[str, Any]] | None = None
        self._cached_at: Any = None
        self._lock = asyncio.Lock()

    async def async_get(self, hass: HomeAssistant) -> list[dict[str, Any]]:
        """The cached index, refetched first when missing or stale. Returns
        the last good result instead of raising, so a network error never
        breaks the release-notes section."""
        async with self._lock:
            if (
                self._data is not None
                and self._cached_at is not None
                and dt_util.utcnow() - self._cached_at < _REFRESH_INTERVAL
            ):
                return self._data
            firmwares = await _async_fetch_firmwares(hass)
            if firmwares is not None:
                self._data = firmwares
                self._cached_at = dt_util.utcnow()
        return self._data or []


_INDEX_CACHE = _ZigbeeOtaIndexCache()


async def async_get_zigbee_ota_index(hass: HomeAssistant) -> list[dict[str, Any]]:
    return await _INDEX_CACHE.async_get(hass)
