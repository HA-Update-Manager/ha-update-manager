"""Submits a newly-observed (manufacturer/model, raw OTA version) -> real
firmware version pairing to community-votes as a GitHub Issue, mirroring
community_vote.py's own shape for writing (same repo, same account-linking
story: any GitHub account can open an issue on a public repo the target App
is installed on, regardless of collaborator status, see github_auth.py).

The issue body itself is built by firmware_version_issue_body.py, kept
pure/HA-independent and unit-tested there rather than here, same reasoning
as community_vote.py's own split with vote_issue_body.py.

Unlike a vote, this fires automatically and often, with no human decision
moment behind it -- callers (coordinator.py's own background task) catch
whatever this raises and log it at debug level only, never surface a
user-visible error for it.
"""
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
    """Raises on failure (a non-2xx response, a network error) -- the caller
    decides how to treat that, see this module's own docstring.

    model_name (device.model, HA's own human-readable description, e.g.
    "Hue dimmer switch gen 2") is purely a readability label for whoever
    looks at the issue list later, direct user feedback, 2026-11-25, see
    firmware_version_issue_body.py's own docstring. Never the model_id
    every match/conflict check actually keys on."""
    body = build_issue_body(manufacturer, model, raw_version, real_version, integration_version, model_name=model_name)
    await async_post_community_votes_issue(hass, access_token, "[firmware-version]", body)


async def async_has_pending_submission(
    hass: HomeAssistant, access_token: str, manufacturer: str, model: str, raw_version: int
) -> bool:
    """True if an open, not-yet-processed [firmware-version] issue already
    exists for this exact (manufacturer, model, raw_version) -- checked
    live against GitHub itself right before ever submitting a new one.
    Replaces an earlier local, persisted "did I already try this recently"
    cache (removed entirely, direct user feedback, 2026-11-24: "kunnen we
    dit niet slimmer maken? zodat we die cache niet nodig hebben?") -- no
    local state needed at all once the live source of truth is checked
    directly.

    A plain REST list of the 100 most recently created still-open issues
    (not GitHub's own search API, whose index lags behind a just-created
    issue, and not filtered server-side by the "firmware-version" label
    either -- see below), scanned for one whose own title carries this
    submission's own "[firmware-version]" prefix (async_submit_firmware_
    version's own, see that function's own call) and whose body mentions
    all three fields in exactly the shape firmware_version_issue_body.py's
    own _field produces. Raises on a genuine fetch failure, same as
    async_submit_firmware_version itself -- the caller already wraps this
    in the same try/except.

    Not filtered server-side by label: async_post_community_votes_issue
    only ever sends title/body, no labels at all, at creation time (a
    random voter's own GitHub account, not a collaborator on
    community-votes, generally can't apply one of its labels anyway) --
    the real "firmware-version" label is attached afterward, by that
    repo's own automation reacting to the title prefix, not synchronously
    with creation. Found by review, 2026-12-22: filtering this query on
    that same label raced that automation -- two submissions for the
    identical pairing landing within the same short window could both
    check before either one's own label had been attached yet, each
    seeing no match and submitting a duplicate. The title prefix is set
    synchronously, by this exact call, so checking that instead closes
    the race rather than narrowing it. GitHub's own default sort for this
    endpoint is newest-created-first, so the one open issue that would
    actually collide is always near the very top of this list regardless
    of how many other, unrelated open issues (votes, bug reports) exist
    on the repo -- no pagination needed for that reason alone."""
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
