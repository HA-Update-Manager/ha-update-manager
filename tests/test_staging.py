"""Tests for the pure, HA-independent staging logic."""
from __future__ import annotations

import importlib.util
from datetime import datetime, timedelta, timezone
from pathlib import Path

_MODULE_PATH = (
    Path(__file__).resolve().parent.parent
    / "custom_components" / "update_manager" / "staging.py"
)
_spec = importlib.util.spec_from_file_location("update_manager_staging", _MODULE_PATH)
staging = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(staging)

NOW = datetime(2026, 7, 15, 12, 0, 0, tzinfo=timezone.utc)


class TestEvaluateStagingDefaults:
    def test_large_is_blocked_by_default(self):
        result = staging.evaluate_staging("large", available_since=NOW, now=NOW)
        assert result.status == "blocked"
        assert result.remaining is None

    def test_large_blocked_by_default_even_after_a_long_time(self):
        # Blocked means "needs a manual decision", not "waiting" -- time
        # passing never resolves it on its own under the default rules.
        long_ago = NOW - timedelta(days=365)
        result = staging.evaluate_staging("large", available_since=long_ago, now=NOW)
        assert result.status == "blocked"

    def test_small_ready_immediately_with_default_rules(self):
        result = staging.evaluate_staging("small", available_since=NOW, now=NOW)
        assert result.status == "ready"
        assert result.remaining is None

    def test_medium_waiting_right_after_appearing(self):
        result = staging.evaluate_staging("medium", available_since=NOW, now=NOW)
        assert result.status == "waiting"
        assert result.remaining == timedelta(days=7)

    def test_medium_still_waiting_partway_through(self):
        now = NOW + timedelta(days=3)
        result = staging.evaluate_staging("medium", available_since=NOW, now=now)
        assert result.status == "waiting"
        assert result.remaining == timedelta(days=4)

    def test_medium_ready_exactly_at_the_wait_boundary(self):
        now = NOW + timedelta(days=7)
        result = staging.evaluate_staging("medium", available_since=NOW, now=now)
        assert result.status == "ready"
        assert result.remaining is None

    def test_medium_ready_well_past_the_wait(self):
        now = NOW + timedelta(days=30)
        result = staging.evaluate_staging("medium", available_since=NOW, now=now)
        assert result.status == "ready"


class TestEvaluateStagingCustomRules:
    def test_custom_rules_override_small_and_medium(self):
        rules = staging.StagingRules(
            small_wait=timedelta(days=1),
            medium_wait=timedelta(days=14),
            large_wait=None,
        )
        result = staging.evaluate_staging("small", available_since=NOW, now=NOW, rules=rules)
        assert result.status == "waiting"
        assert result.remaining == timedelta(days=1)

    def test_zero_wait_custom_rule_for_medium(self):
        rules = staging.StagingRules(
            small_wait=timedelta(0),
            medium_wait=timedelta(0),
            large_wait=None,
        )
        result = staging.evaluate_staging("medium", available_since=NOW, now=NOW, rules=rules)
        assert result.status == "ready"

    def test_large_can_be_given_a_real_wait_instead_of_always_blocked(self):
        # Nothing in this module hardcodes "large is always blocked" -- that's
        # just what DEFAULT_RULES chooses. A user who explicitly wants large
        # updates to become "ready" after a (probably long) wait can
        # configure that.
        rules = staging.StagingRules(
            small_wait=timedelta(0),
            medium_wait=timedelta(days=7),
            large_wait=timedelta(days=30),
        )
        waiting = staging.evaluate_staging("large", available_since=NOW, now=NOW, rules=rules)
        assert waiting.status == "waiting"
        assert waiting.remaining == timedelta(days=30)

        ready = staging.evaluate_staging(
            "large", available_since=NOW, now=NOW + timedelta(days=30), rules=rules
        )
        assert ready.status == "ready"

    def test_small_can_be_forced_to_always_blocked_too(self):
        # Symmetric with the above: any size can be locked to "always
        # blocked" via None, not just "large".
        rules = staging.StagingRules(
            small_wait=None,
            medium_wait=timedelta(days=7),
            large_wait=None,
        )
        result = staging.evaluate_staging("small", available_since=NOW, now=NOW, rules=rules)
        assert result.status == "blocked"


class TestEvaluateStagingMinReadyAt:
    """min_ready_at (issue #17 follow-up, WashWise, 2026-12-12): a frozen
    anchor whose own wait already elapsed used to let a brand new
    patch-level follow-up inherit a zero remaining wait."""

    def test_min_ready_at_raises_an_already_elapsed_deadline(self):
        # available_since is 30 days ago, the medium wait (7 days) is long
        # since satisfied, but the exact version just appeared and still
        # needs its own small_wait before counting as ready.
        rules = staging.StagingRules(
            small_wait=timedelta(days=4),
            medium_wait=timedelta(days=7),
            large_wait=None,
        )
        version_since = NOW
        result = staging.evaluate_staging(
            "medium",
            available_since=NOW - timedelta(days=30),
            now=NOW,
            rules=rules,
            min_ready_at=version_since + rules.small_wait,
        )
        assert result.status == "waiting"
        assert result.remaining == timedelta(days=4)

    def test_min_ready_at_below_the_normal_deadline_changes_nothing(self):
        # The normal case: the anchor's own wait hasn't elapsed yet, and
        # min_ready_at (a fresh version just seen) is well before it, so
        # the later of the two (the normal deadline) still wins.
        rules = staging.StagingRules(small_wait=timedelta(0), medium_wait=timedelta(days=7), large_wait=None)
        result = staging.evaluate_staging(
            "medium",
            available_since=NOW,
            now=NOW + timedelta(days=3),
            rules=rules,
            min_ready_at=NOW + timedelta(days=3),
        )
        assert result.status == "waiting"
        assert result.remaining == timedelta(days=4)

    def test_min_ready_at_satisfied_resolves_ready(self):
        rules = staging.StagingRules(small_wait=timedelta(days=4), medium_wait=timedelta(days=7), large_wait=None)
        result = staging.evaluate_staging(
            "medium",
            available_since=NOW - timedelta(days=30),
            now=NOW + timedelta(days=4),
            rules=rules,
            min_ready_at=NOW + timedelta(days=4),
        )
        assert result.status == "ready"

    def test_min_ready_at_none_leaves_the_elapsed_deadline_as_is(self):
        # No floor at all when the caller doesn't pass one, the exact
        # pre-existing behavior, confirming this parameter is opt-in.
        result = staging.evaluate_staging("medium", available_since=NOW - timedelta(days=30), now=NOW)
        assert result.status == "ready"
