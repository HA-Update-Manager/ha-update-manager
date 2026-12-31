"""Reads, and through firmware_version_submit.py contributes to, a
crowd-sourced mapping of raw OTA integers to real firmware versions per
device model, from https://github.com/HA-Update-Manager/community-votes.

Same peek and background-refresh shape as community_verdict.py, but just a
flat {raw_version: real_version} dict per "manufacturer/model", read from
firmware-versions/<manufacturer>/<model>.json. aiohttp handles the URL
encoding. The model is slugified (see slugify_zigbee_model) exactly as
process-firmware-version.yml does, because a "/" in a model would otherwise
become a path separator."""
from __future__ import annotations

import logging
from datetime import timedelta
from typing import Any

from homeassistant.core import HomeAssistant
from homeassistant.helpers.storage import Store
from homeassistant.util import dt as dt_util

from .cache_freshness import is_cache_fresh
from .community_votes_api import async_fetch_public_json
from .const import DOMAIN
from .zigbee import slugify_zigbee_model

_LOGGER = logging.getLogger(__name__)

STORAGE_VERSION = 1
STORAGE_KEY = f"{DOMAIN}_firmware_versions"

FIRMWARE_VERSIONS_REPO_RAW_BASE = "https://raw.githubusercontent.com/HA-Update-Manager/community-votes/main"

# Same cadence as community_verdict.py: at most one request per model per hour.
_REFRESH_INTERVAL = timedelta(hours=1)


def _cache_key(manufacturer: str, model: str) -> str:
    return f"{manufacturer}/{model}"


class FirmwareVersionManager:
    def __init__(self, hass: HomeAssistant) -> None:
        self.hass = hass
        self._store: Store[dict[str, dict[str, Any]]] = Store(hass, STORAGE_VERSION, STORAGE_KEY)
        # "manufacturer/model" -> {"versions": {"<raw>": "<real>", ...}, "fetched_at": iso}
        self._cache: dict[str, dict[str, Any]] = {}

    async def async_load(self) -> None:
        self._cache = await self._store.async_load() or {}

    def peek_cached_versions(self, manufacturer: str, model: str) -> dict[str, str]:
        """Whatever is cached for this model, or {} if never fetched. No
        network, safe for a hot path."""
        record = self._cache.get(_cache_key(manufacturer, model))
        return record.get("versions", {}) if record else {}

    def _fresh_cached(self, key: str) -> bool:
        record = self._cache.get(key)
        return record is not None and is_cache_fresh(record.get("fetched_at"), _REFRESH_INTERVAL)

    async def async_get_versions(self, manufacturer: str, model: str, *, force: bool = False) -> dict[str, str]:
        key = _cache_key(manufacturer, model)
        if not force and self._fresh_cached(key):
            return self._cache[key].get("versions", {})

        try:
            payload = await async_fetch_public_json(
                self.hass,
                f"{FIRMWARE_VERSIONS_REPO_RAW_BASE}/firmware-versions/{manufacturer}/{slugify_zigbee_model(model)}.json",
            )
        except Exception:
            # Transient (timeout, 5xx, DNS hiccup): falls back to whatever
            # was last known for this model instead of blanking it, same
            # graceful-degradation reasoning as community_verdict.py's own
            # async_get_verdict.
            _LOGGER.debug("Couldn't fetch firmware versions for %s/%s", manufacturer, model, exc_info=True)
            record = self._cache.get(key)
            return record.get("versions", {}) if record else {}

        versions = payload or {}
        self._cache[key] = {"versions": versions, "fetched_at": dt_util.utcnow().isoformat()}
        # A delayed save is enough: a lost write only costs one refetch.
        self._store.async_delay_save(lambda: self._cache, 1.0)
        return versions
