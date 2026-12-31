"""An optional, shared schedule of weekdays and times when an update may
become ready (#4), applied after staging.py's per-size wait, not instead of
it. To let only the schedule decide, set that size's wait to 0.
coordinator.py combines both gates.

Kept free of homeassistant imports so it can be unit tested."""
from __future__ import annotations

from datetime import datetime, time, timedelta
from typing import NamedTuple


class DayRule(NamedTuple):
    enabled: bool
    # None (with enabled=True) means any time that day.
    time: time | None


class PostponementSchedule(NamedTuple):
    # Length 7, index 0 is Monday, matching datetime.weekday().
    days: tuple[DayRule, DayRule, DayRule, DayRule, DayRule, DayRule, DayRule]


# Every day disabled, the default: next_allowed_ready then always returns None,
# as if the feature didn't exist.
EMPTY_SCHEDULE = PostponementSchedule(days=tuple(DayRule(False, None) for _ in range(7)))  # type: ignore[arg-type]


def next_allowed_ready(schedule: PostponementSchedule, wait_deadline: datetime) -> datetime | None:
    """None when the schedule restricts nothing (every day disabled).
    Otherwise the first allowed instant at or after `wait_deadline`, which
    may already be in the past; the caller compares it with the current
    time.

    It is resolved against `wait_deadline` rather than `now`, so the answer
    doesn't depend on when the recompute happens to run.

    A day without a time allows any moment that day. A day with a time is a
    checkpoint: a deadline on or before it is satisfied at that time, a
    later one waits for the next occurrence, up to 7 days later, which is
    why 8 days are checked.

    `wait_deadline` must be timezone-aware (or naive like the stored times),
    the same contract as evaluate_staging."""
    if not any(day.enabled for day in schedule.days):
        return None
    for offset in range(8):
        day = wait_deadline + timedelta(days=offset)
        rule = schedule.days[day.weekday()]
        if not rule.enabled:
            continue
        if rule.time is None:
            start_of_day = datetime.combine(day.date(), time.min, tzinfo=wait_deadline.tzinfo)
            return wait_deadline if start_of_day <= wait_deadline else start_of_day
        allowed_from = datetime.combine(day.date(), rule.time, tzinfo=wait_deadline.tzinfo)
        if allowed_from < wait_deadline:
            continue  # checkpoint already passed for this deadline, keep looking
        return allowed_from
    # Unreachable: with at least one enabled weekday, offsets 0 to 7 always
    # include a match. Raising beats returning a wrong None.
    raise AssertionError("next_allowed_ready: no enabled day matched within 8 days despite any(enabled)")
