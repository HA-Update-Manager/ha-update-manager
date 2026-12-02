"""Shared TTL-staleness check for a cached fetched_at timestamp, split out
by review (2026-12-01): community_verdict.py/firmware_version_registry.py/
voter_stats.py's own _fresh_cached methods had each hand-copied the same
"parse fetched_at, compare against max_age" check.
"""
from __future__ import annotations

from datetime import timedelta

from homeassistant.util import dt as dt_util


def is_cache_fresh(fetched_at: str | None, max_age: timedelta) -> bool:
    """True if fetched_at (an ISO 8601 string as stored by
    dt_util.utcnow().isoformat(), or None/empty if never fetched) is recent
    enough that a caller may skip a re-fetch."""
    parsed = dt_util.parse_datetime(fetched_at or "")
    return parsed is not None and dt_util.utcnow() - parsed < max_age
