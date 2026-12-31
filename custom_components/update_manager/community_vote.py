"""Submits a vote to community-votes as a GitHub Issue, mirroring
community_verdict.py's own shape but for writing (confirmed via a live
test: any GitHub account can open an issue on a public
repo the target App is installed on, regardless of collaborator status, so
no fork/App-install is needed on the voter's side, only the linked account's
own access token, see github_auth.py).

The issue body itself is built by vote_issue_body.py, kept pure/HA-
independent and unit-tested there rather than here, same reasoning as
hacs_identity.py.
"""
from __future__ import annotations

from homeassistant.core import HomeAssistant

from .community_votes_api import async_post_community_votes_issue
from .hacs_identity import ResolvedIdentity
from .vote_issue_body import Verdict, build_issue_body


async def async_submit_vote(
    hass: HomeAssistant,
    access_token: str,
    identity: ResolvedIdentity,
    verdict: Verdict,
    reason_category: str | None,
    notes: str | None,
    link: str | None,
) -> None:
    """Raises on failure (a non-2xx response or a network error), so the
    vote handler can show a clear error.

    No "labels" field: process-vote.yml adds the "vote" label itself, and
    GitHub drops labels from anyone without push access anyway."""
    body = build_issue_body(identity, verdict, reason_category, notes, link)
    await async_post_community_votes_issue(hass, access_token, "[vote]", body)
