"""Size-aware staging: given a version-size classification (small/medium/
large, see semver.py) and how long the update has been available, decide
whether it's ready, still waiting out its cooldown, or blocked pending a
manual decision.

Kept free of any homeassistant import, same reasoning as semver.py -- see
tests/test_staging.py.
"""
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
    """Wait time before showing/installing is allowed, per size. Every
    size -- including "large" -- is independently configurable, but always
    a real, finite wait: there's no "never ready" option (removed
    2026-12-22, see this module's own git history -- a None sentinel for
    that used to exist, but rules_from_options never produced one and
    there was never a settings UI field for it either, so "blocked" could
    never actually occur outside a hand-built StagingRules in a test).
    Being conservative about "large" is the *default* (see DEFAULT_RULES
    below), not a built-in floor a user can't turn off -- same reasoning
    as Core/Supervisor/HAOS being a hard, non-configurable exception
    elsewhere in this project, except here even the default is meant to be
    overridable."""

    small_wait: timedelta
    medium_wait: timedelta
    large_wait: timedelta


# A reasonable, conservative starting point, not this module's own
# hardcoded opinion beyond providing *a* sensible default -- the actual,
# user-configurable choice lives in the Settings tab (see const.py's
# DEFAULT_WAIT_DAYS and its own note on why there's no separate preset
# picker anymore).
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
    """The instant this size's wait ends: `available_since + wait`, raised
    to `min_ready_at` when given and later (see evaluate_staging's own
    docstring for why). Shared by evaluate_staging below and
    coordinator.py's own _staged_result/_resolve_ready_since, which both
    separately need this same deadline besides the ready/waiting/remaining
    verdict itself -- found by code review, 2026-12-16, previously
    hand-copied three times."""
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
    naive) datetimes in the same timezone -- callers are expected to pass
    HA's own dt_util.utcnow()-style values, this function doesn't normalize
    timezones itself.

    `min_ready_at`, when given, raises the effective deadline to at least
    that instant. Fixes issue #17 follow-up (WashWise, 2026-12-12): a frozen
    `available_since` anchor whose own wait had already fully elapsed used
    to let a brand new patch-level follow-up inherit a zero remaining wait
    the moment it appeared. The caller is expected to pass
    `version_since + small_wait` here (coordinator.py's own
    `_min_ready_at`), so a never-before-seen version still gets at least
    its own small-update wait, without disturbing the frozen anchor for
    every other case."""
    deadline = wait_deadline_for_size(size, available_since, rules, min_ready_at=min_ready_at)
    remaining = deadline - now
    if remaining <= timedelta(0):
        return StagingResult("ready", None)
    return StagingResult("waiting", remaining)
