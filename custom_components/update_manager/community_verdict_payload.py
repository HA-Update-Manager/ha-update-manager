"""Pure extraction over an already fetched community-votes to_version
payload, kept free of HA so it can be unit tested.

Votes belong to an exact version jump (from_version to to_version).
community-votes stores every jump to the same to_version in one file
({"jumps": {"<from_version>": {"votes": {...}, "verdict": {...}}}}), so each
function here answers one question about that single payload."""
from __future__ import annotations

from typing import Any

# Other jumps to the same destination, shown below the user's own jump and
# capped to keep the dialog compact.
MAX_OTHER_JUMPS = 5

# Same reasoning as MAX_OTHER_JUMPS above, applied to problematic_reasons_from_payload.
MAX_PROBLEMATIC_REASONS = 5


def _lookup_vote(votes: dict[str, Any], username: str) -> dict[str, Any] | None:
    """votes[username], matched case-insensitively and without a leading
    '@', like every other username comparison in this project."""
    normalized = username.lstrip("@").lower()
    for stored_username, entry in votes.items():
        if str(stored_username).lstrip("@").lower() == normalized:
            return entry
    return None


def verdict_from_payload(payload: dict[str, Any] | None, from_version: str) -> dict[str, Any] | None:
    """My own jump's aggregate verdict from an already-fetched to_version
    payload, or None if that jump has no votes at all yet."""
    if not payload:
        return None
    return payload.get("jumps", {}).get(from_version, {}).get("verdict")


def my_vote_from_payload(payload: dict[str, Any] | None, from_version: str, username: str) -> str | None:
    """One specific username's own verdict for one specific jump, from an
    already-fetched to_version payload."""
    if not payload:
        return None
    votes = payload.get("jumps", {}).get(from_version, {}).get("votes", {})
    entry = _lookup_vote(votes, username)
    return entry.get("verdict") if entry else None


def trusted_vote_from_payload(
    payload: dict[str, Any] | None, from_version: str, trusted_voters: list[str]
) -> tuple[str | None, list[str]]:
    """The trusted voters' votes for my exact jump, aggregated like the
    auto-install quorum: any "problematic" wins, otherwise at least one
    "healthy" applies. (None, []) when no trusted voter is configured."""
    if not trusted_voters or not payload:
        return None, []
    votes = payload.get("jumps", {}).get(from_version, {}).get("votes", {})
    voted = {}
    for username in trusted_voters:
        entry = _lookup_vote(votes, username)
        if entry is not None:
            voted[username] = entry["verdict"]
    problematic = [username for username, verdict in voted.items() if verdict == "problematic"]
    if problematic:
        return "problematic", problematic
    healthy = [username for username, verdict in voted.items() if verdict == "healthy"]
    if healthy:
        return "healthy", healthy
    return None, []


def other_jumps_from_payload(payload: dict[str, Any] | None, from_version: str) -> list[dict[str, Any]]:
    """Every other jump to this destination, sorted by vote count and capped
    at MAX_OTHER_JUMPS. Empty when there are none; the dialog then shows
    nothing."""
    if not payload:
        return []
    others = []
    for jump_from_version, jump in payload.get("jumps", {}).items():
        if jump_from_version == from_version:
            continue
        verdict = jump.get("verdict")
        if not verdict:
            continue
        others.append(
            {
                "from_version": jump_from_version,
                "healthy_count": verdict.get("healthy_count", 0),
                "problematic_count": verdict.get("problematic_count", 0),
                "quorum_reached": verdict.get("quorum_reached", False),
                "auto_install_eligible": verdict.get("auto_install_eligible", False),
            }
        )
    others.sort(key=lambda j: j["healthy_count"] + j["problematic_count"], reverse=True)
    return others[:MAX_OTHER_JUMPS]


def _reason_entry(username: str, entry: dict[str, Any]) -> dict[str, Any]:
    """The shared shape both problematic_reasons_from_payload and
    my_problematic_reason_from_payload return per voter."""
    return {
        "username": username,
        "reason_category": entry.get("reason_category"),
        "notes": entry.get("notes"),
        "link": entry.get("link"),
        "created_at": entry.get("created_at"),
    }


def problematic_reasons_from_payload(
    payload: dict[str, Any] | None, from_version: str, *, exclude_username: str | None = None
) -> list[dict[str, Any]]:
    """Every other problematic voter's reason for my exact jump, newest
    first, capped like other_jumps_from_payload.

    exclude_username is filtered out before capping, so the caller's own
    reason can't push others out. Use my_problematic_reason_from_payload for
    the caller's own reason."""
    if not payload:
        return []
    votes = payload.get("jumps", {}).get(from_version, {}).get("votes", {})
    reasons = [
        _reason_entry(username, entry)
        for username, entry in votes.items()
        if entry.get("verdict") == "problematic" and username != exclude_username
    ]
    reasons.sort(key=lambda r: r["created_at"] or "", reverse=True)
    return reasons[:MAX_PROBLEMATIC_REASONS]


def my_problematic_reason_from_payload(
    payload: dict[str, Any] | None, from_version: str, username: str | None
) -> dict[str, Any] | None:
    """One specific username's own problematic-vote reason for my exact
    jump, or None if they have no vote at all or it isn't problematic --
    a direct lookup, deliberately independent of
    problematic_reasons_from_payload's own top-N cap (see that function's
    own docstring for why: capping first and filtering for "mine" after
    could silently lose your own reason once enough other, more recent
    votes exist)."""
    if not payload or not username:
        return None
    votes = payload.get("jumps", {}).get(from_version, {}).get("votes", {})
    entry = votes.get(username)
    if not entry or entry.get("verdict") != "problematic":
        return None
    return _reason_entry(username, entry)
