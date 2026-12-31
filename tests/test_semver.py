"""Tests for the pure, HA-independent version-size classification logic."""
from __future__ import annotations

import importlib.util
from pathlib import Path

_MODULE_PATH = (
    Path(__file__).resolve().parent.parent
    / "custom_components" / "update_manager" / "semver.py"
)
_spec = importlib.util.spec_from_file_location("update_manager_semver", _MODULE_PATH)
semver = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(semver)


class TestStripVersionPrefix:
    def test_basic(self):
        assert semver.strip_version_prefix("v1.2.3") == "1.2.3"
        assert semver.strip_version_prefix("V1.2.3") == "1.2.3"

    def test_no_prefix_unchanged(self):
        assert semver.strip_version_prefix("1.2.3") == "1.2.3"

    def test_whitespace_trimmed(self):
        assert semver.strip_version_prefix("  v1.2.3  ") == "1.2.3"

    def test_v_not_before_a_digit_left_untouched(self):
        # Public and shared with hacs_identity.py so a version that starts with
        # a word beginning in v isn't mangled: only v or V directly before a
        # digit counts as a version-tag prefix.
        assert semver.strip_version_prefix("vNext-2026.1") == "vNext-2026.1"


class TestParseSemver:
    def test_basic(self):
        assert semver.parse_semver("1.2.3") == (1, 2, 3, 0)

    def test_v_prefix_stripped(self):
        assert semver.parse_semver("v1.2.3") == (1, 2, 3, 0)
        assert semver.parse_semver("V1.2.3") == (1, 2, 3, 0)

    def test_zero_versions(self):
        assert semver.parse_semver("0.0.0") == (0, 0, 0, 0)

    def test_prerelease_and_build_metadata_ignored_for_core(self):
        assert semver.parse_semver("1.2.3-beta.1") == (1, 2, 3, 0)
        assert semver.parse_semver("1.2.3+build.5") == (1, 2, 3, 0)
        assert semver.parse_semver("1.2.3-beta.1+build.5") == (1, 2, 3, 0)

    def test_underscore_build_metadata_ignored_for_core(self):
        # Signify and Hue OTA firmware-version format: a build hash after "_"
        # instead of "+".
        assert semver.parse_semver("2.44.0_hBB3C188") == (2, 44, 0, 0)

    def test_rejects_leading_zeros(self):
        # Strict semver: a numeric component with a leading zero (other
        # than a bare "0") is invalid, not "helpfully" reinterpreted.
        assert semver.parse_semver("1.02.3") is None
        assert semver.parse_semver("01.2.3") is None

    def test_rejects_two_part_version(self):
        assert semver.parse_semver("1.2") is None

    def test_rejects_four_part_version(self):
        assert semver.parse_semver("1.2.3.4") is None

    def test_rejects_non_numeric_component(self):
        assert semver.parse_semver("1.2.x") is None

    def test_rejects_empty_string(self):
        assert semver.parse_semver("") is None

    def test_rejects_calendar_version_shape(self):
        # Valid strict-semver syntax (three dot-separated ints), but
        # is_calendar_version excludes it elsewhere; parse_semver doesn't know
        # about that and correctly still parses its numeric core.
        assert semver.parse_semver("2026.7.1") == (2026, 7, 1, 0)


class TestIsCalendarVersion:
    def test_matches_calendar_shape(self):
        assert semver.is_calendar_version("2026.7.1")
        assert semver.is_calendar_version("2026.12.0")
        assert semver.is_calendar_version("v2026.7.1")

    def test_rejects_month_out_of_range(self):
        assert not semver.is_calendar_version("2026.13.1")
        assert not semver.is_calendar_version("2026.0.1")

    def test_matches_zero_padded_month(self):
        # HA Core reports "2026.07.3", not "2026.7.3", so the zero-padded form
        # is real, not hypothetical.
        assert semver.is_calendar_version("2026.07.3")
        assert not semver.is_calendar_version("2026.00.1")

    def test_rejects_year_out_of_plausible_range(self):
        assert not semver.is_calendar_version("1.7.1")

    def test_does_not_match_ordinary_semver(self):
        assert not semver.is_calendar_version("1.2.3")


class TestIsGitCommitVersion:
    def test_matches_typical_short_hash(self):
        assert semver.is_git_commit_version("4c6e21e")
        assert semver.is_git_commit_version("a8b49eb")

    def test_matches_longer_abbreviations(self):
        # Git extends the abbreviation length as needed to stay unique in a
        # larger repo, so it isn't fixed at 7.
        assert semver.is_git_commit_version("4c6e21ea9")
        assert semver.is_git_commit_version("4c6e21ea9b3d5f7a1c2e4b6d8f0a1b2c3d4e5f6a")

    def test_rejects_too_short(self):
        assert not semver.is_git_commit_version("4c6e2")

    def test_rejects_pure_digits(self):
        # A plain numeric build counter shouldn't be mistaken for a commit
        # hash just because every digit is also a valid hex character.
        assert not semver.is_git_commit_version("123456")
        assert not semver.is_git_commit_version("1234567890")

    def test_rejects_dotted_versions(self):
        assert not semver.is_git_commit_version("1.2.3")
        assert not semver.is_git_commit_version("2026.7.1")

    def test_rejects_non_hex_characters(self):
        assert not semver.is_git_commit_version("4c6e21g")


class TestIsShortSemverVersion:
    def test_matches_two_part_version(self):
        assert semver.is_short_semver_version("18.1")
        assert semver.is_short_semver_version("v18.1")

    def test_does_not_match_three_part_version(self):
        # No ambiguity between the two shapes: a third dot-separated
        # component (even a valid one) fails the short-semver match.
        assert not semver.is_short_semver_version("1.2.3")

    def test_two_part_calendar_looking_version_still_matches(self):
        # Purely a shape check, like is_calendar_version and
        # is_git_commit_version: whether the numbers look like a year is
        # irrelevant, and is_calendar_version only recognises the three-part
        # year.month.patch shape, never two parts, so the two functions can't
        # be ambiguous here.
        assert semver.is_short_semver_version("2026.7")

    def test_rejects_leading_zeros(self):
        assert not semver.is_short_semver_version("1.02")
        assert not semver.is_short_semver_version("01.2")

    def test_rejects_non_numeric_component(self):
        assert not semver.is_short_semver_version("1.x")

    def test_prerelease_and_build_metadata_ignored(self):
        assert semver.is_short_semver_version("18.1-beta.1")
        assert semver.is_short_semver_version("18.1+build.5")
        assert semver.is_short_semver_version("18.1_hBB3C188")


class TestIsExtendedSemverVersion:
    def test_matches_four_part_version(self):
        assert semver.is_extended_semver_version("0.5.9.1")
        assert semver.is_extended_semver_version("v0.5.9.1")

    def test_does_not_match_three_part_version(self):
        assert not semver.is_extended_semver_version("1.2.3")

    def test_rejects_leading_zeros(self):
        assert not semver.is_extended_semver_version("1.2.3.04")

    def test_rejects_non_numeric_component(self):
        assert not semver.is_extended_semver_version("1.2.3.x")

    def test_prerelease_and_build_metadata_ignored(self):
        assert semver.is_extended_semver_version("0.5.9.1-beta.1")
        assert semver.is_extended_semver_version("0.5.9.1+build.5")
        assert semver.is_extended_semver_version("0.5.9.1_hBB3C188")


class TestClassifyVersionSize:
    def test_small(self):
        assert semver.classify_version_size("1.2.3", "1.2.4") == "small"

    def test_medium(self):
        assert semver.classify_version_size("1.2.3", "1.3.0") == "medium"

    def test_large(self):
        assert semver.classify_version_size("1.2.3", "2.0.0") == "large"

    def test_medium_bump_resets_small_comparison(self):
        # Only the highest-order differing component should count.
        assert semver.classify_version_size("1.2.9", "1.3.0") == "medium"

    def test_large_bump_takes_precedence_over_medium_and_small(self):
        assert semver.classify_version_size("1.2.9", "2.0.1") == "large"

    def test_no_change_is_large(self):
        assert semver.classify_version_size("1.2.3", "1.2.3") == "large"

    def test_downgrade_is_large(self):
        assert semver.classify_version_size("1.2.3", "1.2.0") == "large"
        assert semver.classify_version_size("2.0.0", "1.9.9") == "large"

    def test_hue_underscore_build_suffix_compares_on_its_real_core(self):
        # A real Signify and Hue OTA firmware-version string, such as
        # "2.44.0_hBB3C188". Before "_" was recognised as build metadata,
        # neither side matched any shape, so this always fell back to "large",
        # even for an ordinary minor bump.
        assert semver.classify_version_size("2.44.0_hBB3C188", "2.46.0_h1A2B3C4") == "medium"
        assert semver.classify_version_size("2.44.0_hBB3C188", "2.44.1_h1A2B3C4") == "small"

    def test_non_semver_previous_is_large(self):
        assert semver.classify_version_size("not-a-version", "1.2.3") == "large"

    def test_non_semver_current_is_large(self):
        assert semver.classify_version_size("1.2.3", "not-a-version") == "large"

    def test_calendar_same_year_and_month_is_small(self):
        assert semver.classify_version_size("2026.7.1", "2026.7.2") == "small"

    def test_calendar_month_change_is_medium(self):
        assert semver.classify_version_size("2026.7.1", "2026.8.0") == "medium"

    def test_calendar_zero_padded_month_same_month_is_small(self):
        # Fell through to "large" before the zero-padded month fix, because HA
        # Core reports "2026.07.3", not "2026.7.3".
        assert semver.classify_version_size("2026.07.3", "2026.07.4") == "small"

    def test_calendar_year_rollover_is_medium_not_large(self):
        # A year rollover is just another month boundary in this release
        # cadence and no riskier than other monthly releases, so it is capped
        # at "medium" like any month-to-month jump, never "large".
        assert semver.classify_version_size("2026.12.3", "2027.1.0") == "medium"

    def test_calendar_downgrade_is_large(self):
        assert semver.classify_version_size("2026.8.0", "2026.7.1") == "large"

    def test_mixed_calendar_and_semver_is_large(self):
        # Genuinely ambiguous rather than a jump we can name; shouldn't
        # normally happen for one entity.
        assert semver.classify_version_size("1.2.3", "2026.7.1") == "large"
        assert semver.classify_version_size("2026.7.1", "1.2.3") == "large"

    def test_prerelease_of_new_large_is_still_large(self):
        assert semver.classify_version_size("1.2.3", "2.0.0-beta.1") == "large"

    def test_commit_hashes_on_both_sides_is_medium(self):
        assert semver.classify_version_size("4c6e21e", "a8b49eb") == "medium"

    def test_identical_commit_hashes_is_large(self):
        # No real jump to classify, same conservative treatment as an
        # identical semver/calendar re-announcement.
        assert semver.classify_version_size("4c6e21e", "4c6e21e") == "large"

    def test_mixed_commit_and_semver_is_large(self):
        assert semver.classify_version_size("4c6e21e", "1.2.3") == "large"
        assert semver.classify_version_size("1.2.3", "4c6e21e") == "large"

    def test_short_semver_minor_change_is_medium(self):
        # "18.0" -> "18.1" used to be "large" only for not being strict
        # three-part semver, although it is an ordered, clearly tracked jump.
        assert semver.classify_version_size("18.0", "18.1") == "medium"

    def test_short_semver_major_change_is_large(self):
        assert semver.classify_version_size("18.0", "19.0") == "large"

    def test_short_semver_downgrade_is_large(self):
        assert semver.classify_version_size("18.1", "18.0") == "large"

    def test_identical_short_semver_is_large(self):
        assert semver.classify_version_size("18.1", "18.1") == "large"

    def test_mixed_short_semver_and_full_semver_major_change_is_large(self):
        assert semver.classify_version_size("18.0", "1.2.3") == "large"
        assert semver.classify_version_size("1.2.3", "18.0") == "large"

    def test_mixed_short_semver_and_full_semver_minor_change_is_medium(self):
        # "0.36.2" -> "0.37" used to be "large" only because the two weren't
        # both short or both full semver, although the minor change (36 -> 37)
        # is ordinary once the missing patch in "0.37" is treated as 0.
        assert semver.classify_version_size("0.36.2", "0.37") == "medium"

    def test_mixed_short_semver_and_full_semver_patch_only_change_is_small(self):
        # The short side's implicit patch=0 still participates normally in
        # the small/medium/large tiering, not just major/minor.
        assert semver.classify_version_size("1.2", "1.2.3") == "small"

    def test_extended_semver_hotfix_only_change_is_small(self):
        # v0.5.8 -> v0.5.9.1 was "large" before a fourth component was
        # recognised.
        assert semver.classify_version_size("0.5.8", "0.5.9.1") == "small"
        assert semver.classify_version_size("0.5.9.1", "0.5.9.2") == "small"

    def test_extended_semver_minor_change_is_medium(self):
        assert semver.classify_version_size("0.5.9.1", "0.6.0.0") == "medium"

    def test_extended_semver_major_change_is_large(self):
        assert semver.classify_version_size("0.5.9.1", "1.0.0.0") == "large"

    def test_mixed_strict_semver_and_extended_semver_hotfix_only_change_is_small(self):
        # The plain side's implicit hotfix=0 still participates normally,
        # same reasoning as the short/full semver mix above.
        assert semver.classify_version_size("0.5.9", "0.5.9.1") == "small"

    def test_extended_semver_not_actually_newer_is_large(self):
        assert semver.classify_version_size("0.5.9.2", "0.5.9.1") == "large"
        assert semver.classify_version_size("0.5.9.1", "0.5.9.1") == "large"

    def test_prerelease_target_is_large_regardless_of_numeric_jump(self):
        # issue #19: a pre-release target is always "large", even though
        # the numeric jump alone (minor-only, here) would otherwise be
        # "medium".
        assert semver.classify_version_size("0.16.0", "0.18.0-beta.2") == "large"
        assert semver.classify_version_size("0.18.0", "0.18.1-rc.1") == "large"

    def test_known_prerelease_flag_is_large_even_without_a_string_hint(self):
        # The opportunistic, GitHub-flag-based signal: a plain tag with no
        # recognizable suffix at all, but the caller already happens to
        # know (from elsewhere) that this exact release was flagged
        # prerelease.
        assert semver.classify_version_size("1.0.0", "1.1.0") == "medium"
        assert semver.classify_version_size("1.0.0", "1.1.0", known_prerelease=True) == "large"


class TestIsPrereleaseVersion:
    def test_recognizes_the_known_keywords(self):
        for version in ("1.0.0-beta.1", "1.0.0-beta1", "1.0.0-RC1", "1.0.0-rc.2", "1.0.0-alpha", "1.0.0-dev.3", "1.0.0-pre.1", "1.0.0-preview.1", "1.0.0-nightly.20261125", "1.0.0-test.1"):
            assert semver.is_prerelease_version(version), version

    def test_recognizes_a_real_hacs_repo_using_test(self):
        # A real community-votes vote: PalmManiac/battery-smartflow-ai's
        # 6.0.10-test8 -> 6.0.11.
        assert semver.is_prerelease_version("6.0.10-test8")

    def test_a_plain_version_is_not_a_prerelease(self):
        assert not semver.is_prerelease_version("1.0.0")

    def test_an_unrecognized_suffix_is_not_a_prerelease(self):
        # A hyphen suffix some repos use for something that isn't actually
        # less-tested, not in the known-keyword list, so left alone.
        assert not semver.is_prerelease_version("1.0.0-hotfix.1")

    def test_a_word_merely_starting_with_a_keyword_is_not_a_prerelease(self):
        # Found by review: a plain prefix check against the keywords also
        # matched these, none of which are actual pre-releases.
        for version in ("1.0.0-premium.1", "1.0.0-development.2", "1.0.0-precompiled.1", "1.0.0-devkit.3", "1.0.0-testing.4", "1.0.0-tested.5"):
            assert not semver.is_prerelease_version(version), version

    def test_build_metadata_after_a_real_identifier_is_still_recognized(self):
        assert semver.is_prerelease_version("1.0.0-beta.1+build.5")

    def test_v_prefix_is_stripped_first(self):
        assert semver.is_prerelease_version("v1.0.0-beta.1")


class TestNonStringVersionInput:
    """Regression tests for HA-Update-Manager/ha-update-manager#1: an update
    entity can report installed_version or latest_version as a raw int (some
    devices and add-ons expose a bare numeric firmware or build number).
    That raised an unhandled AttributeError (str.strip() on a non-str) in
    coordinator.py's initial bulk scan (async_start), which took down the
    whole integration's async_setup_entry, not just that entity. Every
    non-string input must classify the same conservative way as any other
    unrecognised shape ("large") and never raise."""

    def test_classify_version_size_with_int_inputs(self):
        assert semver.classify_version_size(5, 6) == "large"

    def test_classify_version_size_with_one_int_one_str(self):
        assert semver.classify_version_size("1.2.3", 6) == "large"
        assert semver.classify_version_size(6, "1.2.3") == "large"

    def test_classify_version_size_with_identical_ints(self):
        assert semver.classify_version_size(5, 5) == "large"

    def test_strip_version_prefix_with_int(self):
        assert semver.strip_version_prefix(5) == "5"

    def test_is_git_commit_version_with_int(self):
        assert semver.is_git_commit_version(123456) is False


class TestHaCoreVersionSatisfies:
    def test_current_newer_than_required(self):
        assert semver.ha_core_version_satisfies("2026.11.0", "2026.10.0")

    def test_current_equal_to_required(self):
        assert semver.ha_core_version_satisfies("2026.11.0", "2026.11.0")

    def test_current_older_than_required(self):
        assert not semver.ha_core_version_satisfies("2026.10.4", "2026.11.0")

    def test_same_month_different_patch(self):
        assert semver.ha_core_version_satisfies("2026.11.2", "2026.11.0")
        assert not semver.ha_core_version_satisfies("2026.11.0", "2026.11.2")

    def test_unparseable_version_fails_open(self):
        assert semver.ha_core_version_satisfies("not-a-version", "2026.11.0")
        assert semver.ha_core_version_satisfies("2026.11.0", "not-a-version")


class TestSizeRank:
    def test_ordering(self):
        assert semver.size_rank("small") < semver.size_rank("medium") < semver.size_rank("large")

    def test_same_size_equal_rank(self):
        assert semver.size_rank("medium") == semver.size_rank("medium")


class TestIsNewPendingEpisode:
    def test_patch_level_follow_up_is_not_a_new_episode(self):
        # issue #17's own original scenario: 2.0.0 already pending, 2.0.1
        # supersedes it, should still read as the same pending upgrade.
        assert semver.is_new_pending_episode("2.0.0", "2.0.1") is False

    def test_chained_patch_level_follow_ups_are_never_a_new_episode(self):
        # An earlier version compared the step with the stored max_size's rank,
        # which was always true once max_size was "small" (the bottom of the
        # scale), reopening #17 for a chain of ordinary patches that never
        # escalates past small.
        assert semver.is_new_pending_episode("1.0.1", "1.0.2") is False

    def test_new_major_is_a_new_episode(self):
        # #17 follow-up: 11.0.0 and 12.0.0 both classify as "large" against the
        # same installed version, but 12.0.0 is a new release on top of 11.0.0,
        # not a patch.
        assert semver.is_new_pending_episode("11.0.0", "12.0.0") is True

    def test_minor_bump_is_not_a_new_episode(self):
        # #17 follow-up (Versatile Thermostat 12.0.0 -> 12.1.0 -> 12.1.1): an
        # ordinary medium step on top of an already large pending episode
        # shouldn't restart the full large wait. coordinator.py's separate
        # "overall jump grew past the max already reached" check catches a real
        # medium-sized escalation instead.
        assert semver.is_new_pending_episode("12.0.0", "12.1.0") is False

    def test_prerelease_target_is_always_a_new_episode(self):
        assert semver.is_new_pending_episode("1.2.3", "1.2.4", known_prerelease=True) is True
