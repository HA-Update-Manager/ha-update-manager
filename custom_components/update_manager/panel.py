"""Registers Update Manager's own sidebar panel --
a plain custom element, no build step, same convention as this project's
sibling Lovelace cards (cover-media-card.js etc.), just loaded as a HA
sidebar panel instead of a dashboard card resource.
"""
from __future__ import annotations

import asyncio
import hashlib
from pathlib import Path

from homeassistant.components.frontend import async_register_built_in_panel
from homeassistant.components.http import StaticPathConfig
from homeassistant.core import HomeAssistant
from homeassistant.loader import async_get_integration

from .const import DOMAIN

PANEL_URL_PATH = "update-manager"
_STATIC_URL_PATH = "/update_manager_panel"
_PANEL_DIR = Path(__file__).parent / "panel"
_PANEL_JS_PATH = _PANEL_DIR / "update-manager-panel.js"
_TRANSLATIONS_JS_PATH = _PANEL_DIR / "translations.js"
_STATIC_PATH_REGISTERED = f"{DOMAIN}_static_path_registered"
# brand/ holds the icon.png and logo.png submitted to the brands repo. Served
# on its own route so the Settings tab can show the logo without a copy under
# panel/.
_BRAND_DIR = Path(__file__).parent / "brand"
_BRAND_STATIC_URL_PATH = "/update_manager_brand"


def _panel_js_cache_key(*contents: bytes) -> str:
    """A short hash of the panel files' content, used as the module URL's
    cache buster. The files are served with long cache headers and change
    far more often than the version.

    translations.js is included because it is imported with the same hash.
    Takes already-read bytes, so the blocking reads happen in the executor
    and this stays pure and testable."""
    return hashlib.sha256(b"".join(contents)).hexdigest()[:12]


async def async_register_update_manager_panel(hass: HomeAssistant) -> None:
    """Registers the panel again with a fresh module_url on every call
    (every reload), so a changed panel file is picked up without a restart.

    panel_custom.async_register_panel can't update an existing panel, so
    this calls frontend.async_register_built_in_panel with update=True and
    panel_custom's config shape. Only the static route is registered once."""
    if not hass.data.get(_STATIC_PATH_REGISTERED):
        hass.data[_STATIC_PATH_REGISTERED] = True
        await hass.http.async_register_static_paths(
            [
                StaticPathConfig(_STATIC_URL_PATH, str(_PANEL_DIR), True),
                # cache_headers=True is fine here unlike the panel JS above:
                # a brand logo isn't actively edited during a live session,
                # so there's no need for _panel_js_cache_key's own busting
                # query string, just to serve it once and let the browser
                # cache it aggressively.
                StaticPathConfig(_BRAND_STATIC_URL_PATH, str(_BRAND_DIR), True),
            ]
        )

    # Read in the executor, because Path.read_bytes() blocks the event loop.
    panel_js_content, translations_js_content = await asyncio.gather(
        hass.async_add_executor_job(_PANEL_JS_PATH.read_bytes),
        hass.async_add_executor_job(_TRANSLATIONS_JS_PATH.read_bytes),
    )

    # The version comes from Integration.version (manifest.json) instead of a
    # constant in the JS, so it can't drift. Read on every registration.
    integration = await async_get_integration(hass, DOMAIN)

    async_register_built_in_panel(
        hass,
        component_name="custom",
        sidebar_title="Update Manager",
        sidebar_icon="mdi:update",
        frontend_url_path=PANEL_URL_PATH,
        config={
            "_panel_custom": {
                "name": "update-manager-panel",
                "embed_iframe": False,
                "trust_external": False,
                # Opts out of ha-panel-custom's safe-area padding, because
                # hass-tabs-subpage already applies it and both would stack.
                "handle_safe_area": True,
                "module_url": f"{_STATIC_URL_PATH}/update-manager-panel.js?v={_panel_js_cache_key(panel_js_content, translations_js_content)}",
            },
            "integration_version": str(integration.version),
        },
        require_admin=True,
        update=True,
    )
