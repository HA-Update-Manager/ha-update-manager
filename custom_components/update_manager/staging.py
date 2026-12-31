"""Size-aware staging: from a version's size class (small, medium or large,
see semver.py) and how long it has been available, decide whether it is
ready or still waiting.

Kept free of homeassistant imports so it can be unit tested."""
from __future__ import annotations

from datetime import datetime, timedelta
from typing import TYPE_CHECKING, Literal, NamedTuple

if TYPE_CHECKING:
    # Only used in a type annotation; guarded so this module (like semver.py)
    # can be loaded standalone via importlib for plain-pytest testing,
    # without needing package-relative imports to resolve.
    from .semver import Size

StagingStatus = Literal["ready", "waiting"]


class StagingRules(NamedTuple):
    """Wait before an update is ready, per size. Every size has a finite,
    configurable wait; caution about "large" is only the default."""

    small_wait: timedelta
    medium_wait: timedelta
    large_wait: timedelta


# A conservative default; the real choice is made on the Settings tab (see
# const.py's DEFAULT_WAIT_DAYS).
DEFAULT_RULES = StagingRules(
    small_wait=timedelta(0),
    medium_wait=timedelta(days=7),
    large_wait=timedelta(days=14),
)


class StagingResult(NamedTuple):
    status: StagingStatus
    # Only meaningful when status == "waiting": how much longer until it
    # naturally becomes "ready" with no other input needed.
    remaining: timedelta | None


def wait_for_size(rules: StagingRules, size: Size) -> timedelta:
    """The one place that maps a size to its field on StagingRules --
    coordinator.py needs this same lookup for its own recorder-query
    shortcut, so it imports this instead of re-deriving it."""
    return {
        "small": rules.small_wait,
        "medium": rules.medium_wait,
        "large": rules.large_wait,
    }[size]


def wait_deadline_for_size(
    size: Size,
    available_since: datetime,
    rules: StagingRules,
    *,
    min_ready_at: datetime | None = None,
) -> datetime:
    """When this size's wait ends: `available_since + wait`, raised to
    `min_ready_at` when that is later. Shared with coordinator.py, which
    needs the deadline itself."""
    deadline = available_since + wait_for_size(rules, size)
    if min_ready_at is not None and min_ready_at > deadline:
        deadline = min_ready_at
    return deadline


def evaluate_staging(
    size: Size,
    available_since: datetime,
    now: datetime,
    rules: StagingRules = DEFAULT_RULES,
    *,
    min_ready_at: datetime | None = None,
) -> StagingResult:
    """`available_since` and `now` must both be timezone-aware (or both
    naive) in the same timezone, like dt_util.utcnow().

    `min_ready_at` raises the deadline to at least that instant (#17).
    Otherwise a new patch release could inherit an already elapsed wait from
    a frozen `available_since`; coordinator.py passes `version_since +
    small_wait`."""
    deadline = wait_deadline_for_size(size, available_since, rules, min_ready_at=min_ready_at)
    remaining = deadline - now
    if remaining <= timedelta(0):
        return StagingResult("ready", None)
    return StagingResult("waiting", remaining)
