"""Shared, thin HTTP helpers for community-votes' own two surfaces: its
plain public JSON files (read directly via raw.githubusercontent.com, no
auth, no API rate limit) and its GitHub Issues endpoint (write, via a
linked account's own access token). Reused by community_verdict.py/
community_vote.py (votes) and firmware_version_registry.py/
firmware_version_submit.py (the firmware-version mapping), which each used
to carry their own identical copy of one or the other (found by
/simplify)."""
from __future__ import annotations

import base64
import json
from typing import Any

from homeassistant.core import HomeAssistant
from homeassistant.helpers.aiohttp_client import async_get_clientsession

ISSUES_URL = "https://api.github.com/repos/HA-Update-Manager/community-votes/issues"
_CONTENTS_URL = "https://api.github.com/repos/HA-Update-Manager/community-votes/contents"


async def _async_get_json(
    hass: HomeAssistant, url: str, *, headers: dict[str, str] | None = None, treat_404_as_none: bool = True
) -> Any:
    """Shared GET and JSON parsing for the two fetch helpers below: a 404
    gives None (unless treat_404_as_none is False), anything else raises."""
    session = async_get_clientsession(hass)
    async with session.get(url, headers=headers, timeout=10) as response:
        if treat_404_as_none and response.status == 404:
            return None
        response.raise_for_status()
        return await response.json(content_type=None)


async def async_fetch_public_json(hass: HomeAssistant, url: str) -> dict[str, Any] | None:
    """None only for a confirmed 404; other errors are raised so each caller
    can decide how to handle them."""
    return await _async_get_json(hass, url)


async def async_fetch_authenticated_json(
    hass: HomeAssistant, access_token: str, url: str, *, treat_404_as_none: bool = True
) -> Any:
    """Shared authenticated GET against GitHub's own API (Bearer token,
    vnd.github+json Accept header), used by async_fetch_authoritative_json
    below and by firmware_version_submit.py's own
    async_has_pending_submission. The two differ only in whether a 404 is a
    normal "not found" (returned as None) or should raise like any other
    error (never expected for a plain issues list)."""
    return await _async_get_json(
        hass,
        url,
        headers={"Authorization": f"Bearer {access_token}", "Accept": "application/vnd.github+json"},
        treat_404_as_none=treat_404_as_none,
    )


async def async_fetch_authoritative_json(hass: HomeAssistant, access_token: str, path: str) -> dict[str, Any] | None:
    """Like async_fetch_public_json, but through GitHub's authenticated
    Contents API. raw.githubusercontent.com is cached for minutes, so a
    check right before or after a submission could see old data and submit a
    duplicate."""
    payload = await async_fetch_authenticated_json(hass, access_token, f"{_CONTENTS_URL}/{path}")
    if payload is None:
        return None
    return json.loads(base64.b64decode(payload["content"]).decode("utf-8"))


async def async_post_community_votes_issue(hass: HomeAssistant, access_token: str, title: str, body: str) -> None:
    """Raises on failure (a non-2xx response or a network error); each
    caller decides what that means for its feature."""
    session = async_get_clientsession(hass)
    async with session.post(
        ISSUES_URL,
        json={"title": title, "body": body},
        headers={"Authorization": f"Bearer {access_token}", "Accept": "application/vnd.github+json"},
        timeout=10,
    ) as response:
        response.raise_for_status()
