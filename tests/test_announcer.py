"""Tests for the pure, HA-independent auto-install announcement logic."""
from __future__ import annotations

import importlib.util
from datetime import datetime, timedelta, timezone
from pathlib import Path

_MODULE_PATH = (
    Path(__file__).resolve().parent.parent
    / "custom_components" / "update_manager" / "announcer.py"
)
_spec = importlib.util.spec_from_file_location("update_manager_announcer", _MODULE_PATH)
announcer = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(announcer)

NOW = datetime(2026, 7, 15, 12, 0, 0, tzinfo=timezone.utc)
WAIT = timedelta(hours=24)


def _existing(to_version="2.0.0", announced_at=NOW):
    return announcer.PendingAnnouncement(
        entity_id="update.thing",
        to_version=to_version,
        announced_at=announced_at,
        execute_at=announced_at + WAIT,
    )


class TestSizeAutoInstallEnabled:
    def test_reads_correct_field_per_size(self):
        rules = announcer.AutoInstallRules(
            small_auto_install=True,
            medium_auto_install=False,
            large_auto_install=True,
            announce_wait=WAIT,
        )
        assert announcer.size_auto_install_enabled("small", rules) is True
        assert announcer.size_auto_install_enabled("medium", rules) is False
        assert announcer.size_auto_install_enabled("large", rules) is True


class TestEffectiveAutoInstallState:
    def test_no_trusted_vote_falls_through_to_today(self):
        assert announcer.effective_auto_install_state(
            status="ready", size_enabled=True, auto_install_excluded=False, trusted_vote=None
        ) == (True, True, "rules")
        # reason says why auto_install_enabled has its value, independent of
        # readiness: still "rules" while waiting, because that is why it would
        # auto-install once ready.
        assert announcer.effective_auto_install_state(
            status="waiting", size_enabled=True, auto_install_excluded=False, trusted_vote=None
        ) == (False, True, "rules")
        assert announcer.effective_auto_install_state(
            status="ready", size_enabled=False, auto_install_excluded=False, trusted_vote=None
        ) == (True, False, None)

    def test_trusted_healthy_overrides_wait_and_toggle(self):
        # Neither ready nor toggle-enabled, but a trusted healthy vote still
        # forces both, which is the point of the feature.
        assert announcer.effective_auto_install_state(
            status="waiting", size_enabled=False, auto_install_excluded=False, trusted_vote="healthy"
        ) == (True, True, "trusted_voter")

    def test_trusted_problematic_blocks_even_when_otherwise_eligible(self):
        # A trusted voter's problematic vote is always counted in the aggregate
        # community_problematic_count (install_manager.py reads it from the
        # same verdict payload trusted_vote comes from), so there is no
        # separate branch for trusted_vote == "problematic"; see
        # test_community_problematic_count_blocks_with_no_trusted_vote below.
        assert announcer.effective_auto_install_state(
            status="ready",
            size_enabled=True,
            auto_install_excluded=False,
            trusted_vote="problematic",
            community_problematic_count=1,
        ) == (True, False, None)

    def test_community_problematic_count_blocks_with_no_trusted_vote_at_all(self):
        # A 100% negative community verdict without trusted voters
        # (trusted_vote stays None) used to have no effect on auto-install. Any
        # problematic vote now blocks, no quorum needed.
        assert announcer.effective_auto_install_state(
            status="ready",
            size_enabled=True,
            auto_install_excluded=False,
            trusted_vote=None,
            community_problematic_count=1,
        ) == (True, False, None)
        # A single problematic vote is enough, like a lopsided majority: no
        # percentage or majority logic, deliberately erring on the safe side.
        assert announcer.effective_auto_install_state(
            status="ready",
            size_enabled=True,
            auto_install_excluded=False,
            trusted_vote=None,
            community_problematic_count=1,
        ) == announcer.effective_auto_install_state(
            status="ready",
            size_enabled=True,
            auto_install_excluded=False,
            trusted_vote=None,
            community_problematic_count=50,
        )

    def test_community_problematic_count_of_zero_has_no_effect(self):
        # Default value, and the common case (no votes, or all healthy):
        # falls straight through to the plain rules/size-toggle behavior,
        # unchanged from before this parameter existed.
        assert announcer.effective_auto_install_state(
            status="ready", size_enabled=True, auto_install_excluded=False, trusted_vote=None
        ) == announcer.effective_auto_install_state(
            status="ready",
            size_enabled=True,
            auto_install_excluded=False,
            trusted_vote=None,
            community_problematic_count=0,
        )

    def test_trusted_healthy_wins_over_a_nonzero_community_problematic_count(self):
        # A trusted healthy vote still forces the install when an untrusted
        # voter reported a problem on the same jump; otherwise naming someone
        # as trusted would be pointless, because any negative report could
        # override them.
        assert announcer.effective_auto_install_state(
            status="waiting",
            size_enabled=False,
            auto_install_excluded=False,
            trusted_vote="healthy",
            community_problematic_count=3,
        ) == (True, True, "trusted_voter")

    def test_auto_install_excluded_wins_over_a_healthy_trusted_vote(self):
        # Core/Supervisor/OS, or anything explicitly excluded: never
        # auto-installed no matter what anyone voted.
        assert announcer.effective_auto_install_state(
            status="ready", size_enabled=True, auto_install_excluded=True, trusted_vote="healthy"
        ) == (True, False, None)
        assert announcer.effective_auto_install_state(
            status="waiting", size_enabled=False, auto_install_excluded=True, trusted_vote="healthy"
        ) == (False, False, None)

    def test_explicit_skip_wins_over_a_healthy_trusted_vote(self):
        # A deliberate update.skip outranks an indirect trust setting: a
        # trusted healthy vote must not un-skip a version the user chose to
        # skip.
        assert announcer.effective_auto_install_state(
            status="skipped", size_enabled=True, auto_install_excluded=False, trusted_vote="healthy"
        ) == (False, False, None)

    def test_whitelisted_overrides_wait_toggle_and_trusted_vote(self):
        # Not ready, size toggle off and no trusted vote: the whitelist
        # override still forces is_ready and auto_install_enabled, with reason
        # "whitelist".
        assert announcer.effective_auto_install_state(
            status="waiting",
            size_enabled=False,
            auto_install_excluded=False,
            trusted_vote=None,
            auto_install_whitelisted=True,
        ) == (True, True, "whitelist")
        # Also wins over an explicit trusted "problematic" vote, because a
        # standing whitelist entry is a stronger signal than a vote about one
        # version.
        assert announcer.effective_auto_install_state(
            status="waiting",
            size_enabled=False,
            auto_install_excluded=False,
            trusted_vote=None,
            community_problematic_count=5,
            auto_install_whitelisted=True,
        ) == (True, True, "whitelist")

    def test_auto_install_excluded_wins_over_whitelist(self):
        assert announcer.effective_auto_install_state(
            status="ready",
            size_enabled=True,
            auto_install_excluded=True,
            trusted_vote=None,
            auto_install_whitelisted=True,
        ) == (True, False, None)

    def test_explicit_skip_wins_over_whitelist(self):
        assert announcer.effective_auto_install_state(
            status="skipped",
            size_enabled=True,
            auto_install_excluded=False,
            trusted_vote=None,
            auto_install_whitelisted=True,
        ) == (False, False, None)


class TestNeedsManualAction:
    RULES_ALL_ENABLED = announcer.AutoInstallRules(
        small_auto_install=True, medium_auto_install=True, large_auto_install=True, announce_wait=WAIT
    )
    RULES_ALL_DISABLED = announcer.AutoInstallRules(
        small_auto_install=False, medium_auto_install=False, large_auto_install=False, announce_wait=WAIT
    )

    def test_not_ready_is_never_manual_action_regardless_of_rules(self):
        assert (
            announcer.needs_manual_action(
                status="waiting",
                version_size="small",
                auto_install_excluded=False,
                trusted_vote=None,
                community_problematic_count=0,
                rules=self.RULES_ALL_DISABLED,
                master_enabled=True,
            )
            is False
        )

    def test_ready_with_size_auto_install_enabled_is_not_manual(self):
        # Handled on its own; not yours to act on.
        assert (
            announcer.needs_manual_action(
                status="ready",
                version_size="small",
                auto_install_excluded=False,
                trusted_vote=None,
                community_problematic_count=0,
                rules=self.RULES_ALL_ENABLED,
                master_enabled=True,
            )
            is False
        )

    def test_ready_with_size_auto_install_disabled_is_manual(self):
        assert (
            announcer.needs_manual_action(
                status="ready",
                version_size="small",
                auto_install_excluded=False,
                trusted_vote=None,
                community_problematic_count=0,
                rules=self.RULES_ALL_DISABLED,
                master_enabled=True,
            )
            is True
        )

    def test_paused_master_switch_makes_everything_ready_manual(self):
        # Nothing auto-installs while paused, whatever the per-size rules say:
        # the same master_enabled gate decide_action uses.
        assert (
            announcer.needs_manual_action(
                status="ready",
                version_size="small",
                auto_install_excluded=False,
                trusted_vote=None,
                community_problematic_count=0,
                rules=self.RULES_ALL_ENABLED,
                master_enabled=False,
            )
            is True
        )

    def test_auto_install_excluded_is_always_manual_even_with_rules_enabled(self):
        assert (
            announcer.needs_manual_action(
                status="ready",
                version_size="small",
                auto_install_excluded=True,
                trusted_vote=None,
                community_problematic_count=0,
                rules=self.RULES_ALL_ENABLED,
                master_enabled=True,
            )
            is True
        )

    def test_trusted_healthy_vote_makes_it_not_manual_even_with_rules_disabled(self):
        assert (
            announcer.needs_manual_action(
                status="ready",
                version_size="small",
                auto_install_excluded=False,
                trusted_vote="healthy",
                community_problematic_count=0,
                rules=self.RULES_ALL_DISABLED,
                master_enabled=True,
            )
            is False
        )

    def test_community_problematic_count_makes_it_manual_even_with_rules_enabled(self):
        assert (
            announcer.needs_manual_action(
                status="ready",
                version_size="small",
                auto_install_excluded=False,
                trusted_vote=None,
                community_problematic_count=1,
                rules=self.RULES_ALL_ENABLED,
                master_enabled=True,
            )
            is True
        )

    def test_whitelisted_is_not_manual_even_with_rules_disabled(self):
        assert (
            announcer.needs_manual_action(
                status="ready",
                version_size="small",
                auto_install_excluded=False,
                trusted_vote=None,
                community_problematic_count=0,
                rules=self.RULES_ALL_DISABLED,
                master_enabled=True,
                auto_install_whitelisted=True,
            )
            is False
        )


class TestDecideAction:
    def test_not_ready_with_no_existing_announcement_does_nothing(self):
        action = announcer.decide_action(
            is_ready=False, auto_install_enabled=True, master_enabled=True, installable=True,
            existing=None, cancelled_to_version=None, current_to_version="2.0.0",
            now=NOW, announce_wait=WAIT,
        )
        assert action == "none"

    def test_no_longer_ready_removes_existing_announcement(self):
        # For example, the wait rule changed or the update resolved itself, so
        # there is nothing to fire on.
        action = announcer.decide_action(
            is_ready=False, auto_install_enabled=True, master_enabled=True, installable=True,
            existing=_existing(), cancelled_to_version=None, current_to_version="2.0.0",
            now=NOW, announce_wait=WAIT,
        )
        assert action == "remove"

    def test_auto_install_disabled_removes_existing_announcement(self):
        action = announcer.decide_action(
            is_ready=True, auto_install_enabled=False, master_enabled=True, installable=True,
            existing=_existing(), cancelled_to_version=None, current_to_version="2.0.0",
            now=NOW, announce_wait=WAIT,
        )
        assert action == "remove"

    def test_not_installable_removes_existing_announcement(self):
        # UpdateEntityFeature.INSTALL missing: must never be acted on, even if
        # it was announced before (for example because feature flags changed).
        action = announcer.decide_action(
            is_ready=True, auto_install_enabled=True, master_enabled=True, installable=False,
            existing=_existing(), cancelled_to_version=None, current_to_version="2.0.0",
            now=NOW, announce_wait=WAIT,
        )
        assert action == "remove"

    def test_eligible_with_no_existing_announcement_announces(self):
        action = announcer.decide_action(
            is_ready=True, auto_install_enabled=True, master_enabled=True, installable=True,
            existing=None, cancelled_to_version=None, current_to_version="2.0.0",
            now=NOW, announce_wait=WAIT,
        )
        assert action == "announce"

    def test_recently_announced_same_version_within_cooldown_does_nothing(self):
        # existing=None simulates a flapping entity: something removed the real
        # PendingAnnouncement (such as a "remove" after a momentary eligibility
        # drop), but the same version was announced seconds earlier, so no
        # fresh announce may fire.
        action = announcer.decide_action(
            is_ready=True, auto_install_enabled=True, master_enabled=True, installable=True,
            existing=None, cancelled_to_version=None, current_to_version="2.0.0",
            now=NOW, announce_wait=WAIT,
            last_announced=("2.0.0", NOW - timedelta(seconds=5)),
        )
        assert action == "none"

    def test_recently_announced_same_version_past_cooldown_announces_again(self):
        action = announcer.decide_action(
            is_ready=True, auto_install_enabled=True, master_enabled=True, installable=True,
            existing=None, cancelled_to_version=None, current_to_version="2.0.0",
            now=NOW, announce_wait=WAIT,
            last_announced=("2.0.0", NOW - announcer.RE_ANNOUNCE_COOLDOWN),
        )
        assert action == "announce"

    def test_recently_announced_a_different_version_announces_immediately(self):
        # A newer version appearing right after the last announcement isn't the
        # flapping case this guards against, so it doesn't wait out the
        # cooldown.
        action = announcer.decide_action(
            is_ready=True, auto_install_enabled=True, master_enabled=True, installable=True,
            existing=None, cancelled_to_version=None, current_to_version="2.1.0",
            now=NOW, announce_wait=WAIT,
            last_announced=("2.0.0", NOW - timedelta(seconds=5)),
        )
        assert action == "announce"

    def test_instant_executes_directly_without_ever_announcing(self):
        # The whitelist case (see effective_auto_install_state's
        # auto_install_whitelisted): no countdown, straight to "execute"
        # without an announcement.
        action = announcer.decide_action(
            is_ready=True, auto_install_enabled=True, master_enabled=True, installable=True,
            existing=None, cancelled_to_version=None, current_to_version="2.0.0",
            now=NOW, announce_wait=WAIT, instant=True,
        )
        assert action == "execute"

    def test_instant_still_respects_not_ready_or_disabled(self):
        action = announcer.decide_action(
            is_ready=False, auto_install_enabled=True, master_enabled=True, installable=True,
            existing=None, cancelled_to_version=None, current_to_version="2.0.0",
            now=NOW, announce_wait=WAIT, instant=True,
        )
        assert action == "none"

    def test_instant_still_respects_an_explicit_cancellation(self):
        # A direct cancel_scheduled_install for this version still outranks the
        # standing whitelist override: a direct action beats an indirect
        # setting, as everywhere else.
        action = announcer.decide_action(
            is_ready=True, auto_install_enabled=True, master_enabled=True, installable=True,
            existing=None, cancelled_to_version="2.0.0", current_to_version="2.0.0",
            now=NOW, announce_wait=WAIT, instant=True,
        )
        assert action == "none"

    def test_instant_respects_a_failure_backoff_record_instead_of_reexecuting(self):
        # install_manager.py's backoff after a hard failure writes a real
        # PendingAnnouncement into self._pending even for an otherwise instant
        # (whitelisted) entity (see handle_install_failure). existing takes
        # priority over instant then, so a retry respects its backoff instead
        # of executing again on the next tick.
        backoff = announcer.PendingAnnouncement(
            entity_id="update.thing", to_version="2.0.0", announced_at=NOW, execute_at=NOW + timedelta(minutes=5)
        )
        action = announcer.decide_action(
            is_ready=True, auto_install_enabled=True, master_enabled=True, installable=True,
            existing=backoff, cancelled_to_version=None, current_to_version="2.0.0",
            now=NOW, announce_wait=WAIT, instant=True,
        )
        assert action == "none"

    def test_instant_executes_once_its_own_backoff_record_is_due(self):
        backoff = announcer.PendingAnnouncement(
            entity_id="update.thing", to_version="2.0.0", announced_at=NOW, execute_at=NOW - timedelta(seconds=1)
        )
        action = announcer.decide_action(
            is_ready=True, auto_install_enabled=True, master_enabled=True, installable=True,
            existing=backoff, cancelled_to_version=None, current_to_version="2.0.0",
            now=NOW, announce_wait=WAIT, instant=True,
        )
        assert action == "execute"

    def test_zero_wait_executes_directly_without_ever_announcing(self):
        # issue #19: announce_wait=0 is the other way to skip straight to
        # "execute", same as instant, for a user who wants no cancel-window
        # notification at all for this size, not just a shorter one.
        action = announcer.decide_action(
            is_ready=True, auto_install_enabled=True, master_enabled=True, installable=True,
            existing=None, cancelled_to_version=None, current_to_version="2.0.0",
            now=NOW, announce_wait=timedelta(0),
        )
        assert action == "execute"

    def test_zero_wait_respects_a_failure_backoff_record_instead_of_reexecuting(self):
        backoff = announcer.PendingAnnouncement(
            entity_id="update.thing", to_version="2.0.0", announced_at=NOW, execute_at=NOW + timedelta(minutes=5)
        )
        action = announcer.decide_action(
            is_ready=True, auto_install_enabled=True, master_enabled=True, installable=True,
            existing=backoff, cancelled_to_version=None, current_to_version="2.0.0",
            now=NOW, announce_wait=timedelta(0),
        )
        assert action == "none"

    def test_existing_announcement_not_yet_due_does_nothing(self):
        action = announcer.decide_action(
            is_ready=True, auto_install_enabled=True, master_enabled=True, installable=True,
            existing=_existing(announced_at=NOW), cancelled_to_version=None,
            current_to_version="2.0.0", now=NOW + timedelta(hours=1), announce_wait=WAIT,
        )
        assert action == "none"

    def test_existing_announcement_exactly_due_executes(self):
        action = announcer.decide_action(
            is_ready=True, auto_install_enabled=True, master_enabled=True, installable=True,
            existing=_existing(announced_at=NOW), cancelled_to_version=None,
            current_to_version="2.0.0", now=NOW + WAIT, announce_wait=WAIT,
        )
        assert action == "execute"

    def test_existing_announcement_well_past_due_executes(self):
        action = announcer.decide_action(
            is_ready=True, auto_install_enabled=True, master_enabled=True, installable=True,
            existing=_existing(announced_at=NOW), cancelled_to_version=None,
            current_to_version="2.0.0", now=NOW + timedelta(days=30), announce_wait=WAIT,
        )
        assert action == "execute"

    def test_target_version_changed_underneath_removes_stale_announcement(self):
        # A newer version appeared before the older one was installed, so the
        # stale announcement is cleared instead of fired; a fresh "announce"
        # follows on the next run with existing=None.
        action = announcer.decide_action(
            is_ready=True, auto_install_enabled=True, master_enabled=True, installable=True,
            existing=_existing(to_version="2.0.0"), cancelled_to_version=None,
            current_to_version="2.1.0", now=NOW, announce_wait=WAIT,
        )
        assert action == "remove"

    def test_cancelled_version_with_no_existing_announcement_stays_quiet(self):
        action = announcer.decide_action(
            is_ready=True, auto_install_enabled=True, master_enabled=True, installable=True,
            existing=None, cancelled_to_version="2.0.0", current_to_version="2.0.0",
            now=NOW, announce_wait=WAIT,
        )
        assert action == "none"

    def test_cancelled_version_with_existing_announcement_removes_it(self):
        action = announcer.decide_action(
            is_ready=True, auto_install_enabled=True, master_enabled=True, installable=True,
            existing=_existing(to_version="2.0.0"), cancelled_to_version="2.0.0",
            current_to_version="2.0.0", now=NOW, announce_wait=WAIT,
        )
        assert action == "remove"

    def test_cancellation_does_not_apply_to_a_newer_version(self):
        # Cancelling 2.0.0 shouldn't silently suppress 2.1.0 too.
        action = announcer.decide_action(
            is_ready=True, auto_install_enabled=True, master_enabled=True, installable=True,
            existing=None, cancelled_to_version="2.0.0", current_to_version="2.1.0",
            now=NOW, announce_wait=WAIT,
        )
        assert action == "announce"

    def test_not_ready_never_announces_even_when_close(self):
        # Deliberately sequential: announcing only starts once is_ready is
        # True, however close staging.py's wait is to finishing.
        action = announcer.decide_action(
            is_ready=False, auto_install_enabled=True, master_enabled=True, installable=True,
            existing=None, cancelled_to_version=None, current_to_version="2.0.0",
            now=NOW, announce_wait=WAIT,
        )
        assert action == "none"

    def test_paused_with_no_existing_announcement_does_nothing(self):
        action = announcer.decide_action(
            is_ready=True, auto_install_enabled=True, master_enabled=False, installable=True,
            existing=None, cancelled_to_version=None, current_to_version="2.0.0",
            now=NOW, announce_wait=WAIT,
        )
        assert action == "none"

    def test_paused_freezes_an_existing_announcement_instead_of_removing_it(self):
        # Resuming continues the same countdown instead of starting a new one,
        # so the announcement must survive the pause untouched rather than be
        # removed like after a real rules change.
        action = announcer.decide_action(
            is_ready=True, auto_install_enabled=True, master_enabled=False, installable=True,
            existing=_existing(), cancelled_to_version=None, current_to_version="2.0.0",
            now=NOW, announce_wait=WAIT,
        )
        assert action == "none"

    def test_paused_does_not_execute_even_when_overdue(self):
        action = announcer.decide_action(
            is_ready=True, auto_install_enabled=True, master_enabled=False, installable=True,
            existing=_existing(announced_at=NOW), cancelled_to_version=None,
            current_to_version="2.0.0", now=NOW + timedelta(days=30), announce_wait=WAIT,
        )
        assert action == "none"

    def test_resuming_executes_immediately_if_already_overdue(self):
        # The countdown wasn't reset by the pause (see the two tests above), so
        # once master_enabled is back on, an execute_at in the past fires right
        # away instead of waiting a fresh announce_wait.
        action = announcer.decide_action(
            is_ready=True, auto_install_enabled=True, master_enabled=True, installable=True,
            existing=_existing(announced_at=NOW), cancelled_to_version=None,
            current_to_version="2.0.0", now=NOW + timedelta(days=30), announce_wait=WAIT,
        )
        assert action == "execute"


class TestStartAnnouncement:
    def test_sets_execute_at_using_announce_wait(self):
        result = announcer.start_announcement("update.thing", "2.0.0", NOW, WAIT)
        assert result.entity_id == "update.thing"
        assert result.to_version == "2.0.0"
        assert result.announced_at == NOW
        assert result.execute_at == NOW + WAIT
