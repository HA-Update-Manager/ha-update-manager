"""Submits a newly seen (manufacturer/model, raw OTA version) to real
firmware version pairing to community-votes as an issue, the same way
community_vote.py writes votes. The body is built by
firmware_version_issue_body.py.

Unlike a vote this runs automatically, so callers only log failures at debug
level."""
from __future__ import annotations

from homeassistant.core import HomeAssistant

from .community_votes_api import ISSUES_URL, async_fetch_authenticated_json, async_post_community_votes_issue
from .firmware_version_issue_body import build_issue_body


async def async_submit_firmware_version(
    hass: HomeAssistant,
    access_token: str,
    manufacturer: str,
    model: str,
    raw_version: int,
    real_version: str,
    integration_version: str,
    model_name: str | None = None,
) -> None:
    """Raises on failure (a non-2xx response or a network error).

    model_name is only a readable label for the issue list; matching always
    uses model_id."""
    body = build_issue_body(manufacturer, model, raw_version, real_version, integration_version, model_name=model_name)
    await async_post_community_votes_issue(hass, access_token, "[firmware-version]", body)


async def async_has_pending_submission(
    hass: HomeAssistant, access_token: str, manufacturer: str, model: str, raw_version: int
) -> bool:
    """True if an open [firmware-version] issue already exists for this
    exact (manufacturer, model, raw_version), checked live so no local cache
    is needed.

    Scans the 100 newest open issues by title prefix and body fields. It
    doesn't use the search API, whose index lags, or the "firmware-version"
    label, which community-votes adds afterward and would race a second
    submission. The newest-first order keeps a colliding issue near the top."""
    issues = await async_fetch_authenticated_json(
        hass, access_token, f"{ISSUES_URL}?state=open&per_page=100", treat_404_as_none=False
    )
    for issue in issues:
        if not str(issue.get("title") or "").startswith("[firmware-version]"):
            continue
        body = issue.get("body") or ""
        if (
            f"### Manufacturer\n\n{manufacturer}\n" in body
            and f"### Model\n\n{model}\n" in body
            and f"### Raw OTA version\n\n{raw_version}\n" in body
        ):
            return True
    return False
