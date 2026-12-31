"""Pure, HA-independent staleness check for a remembered vote, split out
from my_votes.py specifically so this stays unit-testable without a live
hass, same reasoning as semver.py/staging.py/hacs_identity.py/
vote_issue_body.py/community_verdict_payload.py being their own
dependency-free modules.
"""
from __future__ import annotations

from collections.abc import Mapping
from datetime import datetime, timedelta
from typing import Any


def is_vote_stale(voted_at: str | None, now: datetime, grace_period: timedelta) -> bool:
    """True once a remembered vote is old enough to check against live
    community-votes data, which can lag a few minutes behind a new vote.

    A vote without voted_at (from before that field existed) always counts
    as old enough."""
    if voted_at is None:
        return True
    # voted_at is an ISO 8601 string with a UTC offset, which
    # datetime.fromisoformat parses without HA's dt_util.
    return now - datetime.fromisoformat(voted_at) > grace_period


def stale_jump_keys(votes: Mapping[str, Mapping[str, Any]], now: datetime, grace_period: timedelta) -> list[str]:
    """The jump_keys of every remembered vote (my_votes.py's own stored
    shape) that is_vote_stale says may be checked against live data."""
    return [jump_key for jump_key, entry in votes.items() if is_vote_stale(entry.get("voted_at"), now, grace_period)]
