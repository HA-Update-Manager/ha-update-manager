"""Tests for the pure, HA-independent changelog-trimming logic -- a
line-for-line port of update-manager-panel.js's own
_trimChangelogToVersion/_findChangelogHeadingIndex, so these cases mirror
the real, confirmed shapes that JS implementation was built against.
"""
from __future__ import annotations

import importlib.util
import sys
import types
from pathlib import Path

# changelog_trim.py does `from .semver import strip_version_prefix` (both
# pure, HA-independent modules, see each one's own docstring), so this needs
# the same minimal parent package registered in sys.modules as
# test_hacs_identity.py's own workaround, for that relative import to
# resolve.
_PKG_DIR = Path(__file__).resolve().parent.parent / "custom_components" / "update_manager"
_PKG_NAME = "update_manager_test_pkg_changelog_trim"
if _PKG_NAME not in sys.modules:
    _pkg = types.ModuleType(_PKG_NAME)
    _pkg.__path__ = [str(_PKG_DIR)]
    sys.modules[_PKG_NAME] = _pkg

_spec = importlib.util.spec_from_file_location(f"{_PKG_NAME}.changelog_trim", _PKG_DIR / "changelog_trim.py")
changelog_trim = importlib.util.module_from_spec(_spec)
sys.modules[_spec.name] = changelog_trim
_spec.loader.exec_module(changelog_trim)


class TestTrimChangelogToVersion:
    def test_returns_unchanged_when_no_notes_or_no_to_version(self):
        assert changelog_trim.trim_changelog_to_version(None, "1.0.0", "2.0.0") is None
        assert changelog_trim.trim_changelog_to_version("some text", "1.0.0", None) == "some text"

    def test_returns_unchanged_when_to_version_heading_not_found(self):
        notes = "## 1.0.0\n\nSome notes.\n"
        assert changelog_trim.trim_changelog_to_version(notes, "0.9.0", "2.0.0") == notes

    def test_basic_single_section(self):
        notes = "## 2.0.0\n\nNewest.\n\n## 1.0.0\n\nOlder.\n"
        result = changelog_trim.trim_changelog_to_version(notes, "1.0.0", "2.0.0")
        assert result == "## 2.0.0\n\nNewest.\n\n"

    def test_no_from_version_slices_to_end_of_file(self):
        notes = "## 2.0.0\n\nNewest.\n\n## 1.0.0\n\nOlder.\n"
        result = changelog_trim.trim_changelog_to_version(notes, None, "2.0.0")
        assert result == notes

    def test_from_version_not_found_slices_to_end_of_file(self):
        notes = "## 2.0.0\n\nNewest.\n\n## 1.0.0\n\nOlder.\n"
        result = changelog_trim.trim_changelog_to_version(notes, "0.5.0", "2.0.0")
        assert result == notes

    def test_matterbridge_style_heading_with_trailing_date(self):
        """Real confirmed shape: matterbridge-home-assistant-addon's own
        changelog headings read "## 2026.7.5 - 2026-07-31" -- a version
        with no "v" prefix, followed by a trailing date, not the entire
        rest of the line."""
        notes = (
            "## 2026.7.5 - 2026-07-31\n\nFixed a bug.\n\n"
            "## 2026.7.4 - 2026-07-20\n\nOlder fix.\n"
        )
        result = changelog_trim.trim_changelog_to_version(notes, "2026.7.4", "2026.7.5")
        assert result == "## 2026.7.5 - 2026-07-31\n\nFixed a bug.\n\n"

    def test_mealie_style_heading_with_v_prefix_and_parenthesized_date(self):
        """Real confirmed shape: alexbelgium's mealie add-on's own changelog
        headings read "## v3.22.0 (2026-08-01)" -- a "v" prefix plus a
        trailing date in parentheses."""
        notes = (
            "## v3.22.0 (2026-08-01)\n\nNew feature.\n\n"
            "## v3.21.0 (2026-07-15)\n\nOlder feature.\n"
        )
        result = changelog_trim.trim_changelog_to_version(notes, "v3.21.0", "v3.22.0")
        assert result == "## v3.22.0 (2026-08-01)\n\nNew feature.\n\n"

    def test_disambiguates_a_suffixed_version_from_its_own_prefix(self):
        """Real confirmed shape: alexbelgium's mealie add-on has both
        "## v3.17.0-1 (2026-05-10)" and, right below it (older),
        "## v3.17.0 (2026-05-09)". Searching for "v3.17.0" must not match
        inside "v3.17.0-1"'s own heading, which appears earlier (newer) in
        the text."""
        notes = (
            "## v3.17.0-1 (2026-05-10)\n\nPatch.\n\n"
            "## v3.17.0 (2026-05-09)\n\nRelease.\n\n"
            "## v3.16.0 (2026-04-01)\n\nOlder.\n"
        )
        result = changelog_trim.trim_changelog_to_version(notes, "v3.16.0", "v3.17.0")
        assert result == "## v3.17.0 (2026-05-09)\n\nRelease.\n\n"

    def test_v_prefixed_versions_still_match_headings_without_the_prefix(self):
        """Real confirmed shape, ha_washdata, 2026-12-16: the entity's own
        from/to version attributes carry a "v" prefix (matching its GitHub
        tag names), but its CHANGELOG.md headings don't. An unmatched
        to_version used to make trim_changelog_to_version return the whole
        file unchanged, instead of just the one version's own section."""
        notes = (
            "## 0.6.3 - 2026-12-15\n\nNewest.\n\n"
            "## 0.6.2 - 2026-11-27\n\nOlder.\n"
        )
        result = changelog_trim.trim_changelog_to_version(notes, "v0.6.2", "v0.6.3")
        assert result == "## 0.6.3 - 2026-12-15\n\nNewest.\n\n"

    def test_downgrade_shows_every_version_given_up_oldest_first(self):
        """A downgrade (from_version newer than to_version) shows every
        version between them, reordered oldest-first: you land on
        to_version first, then read forward through what you're losing,
        ending on from_version, the version you were just on."""
        notes = (
            "## 3.0.0\n\nNewest.\n\n"
            "## 2.0.0\n\nMiddle.\n\n"
            "## 1.0.0\n\nOldest.\n"
        )
        result = changelog_trim.trim_changelog_to_version(notes, "3.0.0", "1.0.0")
        assert result == "## 1.0.0\n\nOldest.\n## 2.0.0\n\nMiddle.\n\n## 3.0.0\n\nNewest.\n\n"

    def test_downgrade_keeps_each_versions_own_sub_headings_intact(self):
        """Found live, 2026-12-22: a Keep-a-Changelog-style file has its
        own "### Added"/"### Fixed" sub-headings nested inside each
        version's own "## x.y.z" section. A downgrade used to mistake the
        first sub-heading after to_version's own heading for the boundary
        of its section (any heading at all, regardless of depth, used to
        count), truncating to_version's own content there, and also split
        every version's own sub-headings into their own chunks before
        reversing, scrambling the reading order within a single version
        along with the real cross-version reordering this is supposed to
        do."""
        notes = (
            "## 3.0.0\n\n### Added\n\nThing A.\n\n### Fixed\n\nThing B.\n\n"
            "## 2.0.0\n\n### Fixed\n\nThing C.\n\n"
            "## 1.0.0\n\n### Added\n\nThing D.\n"
        )
        result = changelog_trim.trim_changelog_to_version(notes, "3.0.0", "1.0.0")
        assert result == (
            "## 1.0.0\n\n### Added\n\nThing D.\n"
            "## 2.0.0\n\n### Fixed\n\nThing C.\n\n"
            "## 3.0.0\n\n### Added\n\nThing A.\n\n### Fixed\n\nThing B.\n\n"
        )
