"""Trims a changelog file down to the sections for one version jump, by
markdown heading.

A line-for-line port of the panel's _trimChangelogToVersion,
_findChangelogHeadingIndex and _splitIntoHeadingSections, so the
get_release_notes service returns the same text the dialog shows. Kept free
of HA so it can be unit tested.

Needed because add-ons and similar sources return their entire changelog
file, with heading shapes HA's own first-heading regex doesn't recognize."""
from __future__ import annotations

import re

from .semver import strip_version_prefix

def _heading_level(text: str, index: int) -> int:
    """The number of leading '#' characters of the heading line at index, so
    sections are only split at a version heading's own depth."""
    level = 0
    while index + level < len(text) and text[index + level] == "#":
        level += 1
    return level


def _next_heading_re(level: int) -> re.Pattern[str]:
    """Matches a heading at depth <= level, so a version's "### Added"
    sub-heading doesn't end a "## 1.2.3" section."""
    return re.compile(rf"^#{{1,{level}}}[ \t]", re.MULTILINE)


def _find_changelog_heading_index(text: str, version: str | None) -> int | None:
    """The index of a heading line that contains `version`, such as "##
    2026.7.5 - 2026-07-31" or "## v3.22.0 (2026-08-01)". A lookahead that
    rejects a following ".", "-" or digit, rather than a word boundary,
    keeps "v3.17.0" from matching "v3.17.0-1". None when no heading mentions
    the version.

    A leading "v" is stripped from `version` and optional in the heading,
    because an entity and its changelog often disagree on it."""
    if not version:
        return None
    escaped = re.escape(strip_version_prefix(version))
    match = re.search(rf"^#{{1,6}}[ \t].*\b[vV]?{escaped}(?![.\-\d])", text, re.MULTILINE)
    return match.start() if match else None


def _split_into_heading_sections(text: str, level: int) -> list[str]:
    """Splits changelog text into one chunk per heading at depth <= level,
    each running to the next such heading. Used to reorder a downgrade
    oldest first without changing any text; deeper sub-headings stay inside
    their version's chunk."""
    heading_re = re.compile(rf"^#{{1,{level}}}[ \t].*$", re.MULTILINE)
    indices = [m.start() for m in heading_re.finditer(text)]
    if not indices:
        return [text]
    return [text[start : indices[i + 1] if i + 1 < len(indices) else len(text)] for i, start in enumerate(indices)]


def trim_changelog_to_version(notes: str | None, from_version: str | None, to_version: str | None) -> str | None:
    """Trims release notes to the section for to_version, stopping before
    from_version's heading when found, like compile_release_range does for
    GitHub releases. Returns `notes` unchanged when to_version's heading
    isn't found, so applying it to every source is always safe."""
    if not notes or not to_version:
        return notes
    start_index = _find_changelog_heading_index(notes, to_version)
    if start_index is None:
        return notes
    after_start_line = notes.find("\n", start_index)
    search_from = len(notes) if after_start_line == -1 else after_start_line + 1
    # In a downgrade from_version's heading comes before to_version's in the
    # newest-first text. The block between them is split into sections and
    # reversed, so it reads oldest first.
    from_heading_index = _find_changelog_heading_index(notes[:start_index], from_version) if from_version else None
    if from_heading_index is not None:
        level = _heading_level(notes, from_heading_index)
        next_heading = _next_heading_re(level).search(notes[search_from:])
        block_end = search_from + next_heading.start() if next_heading else len(notes)
        return "".join(reversed(_split_into_heading_sections(notes[from_heading_index:block_end], level)))
    if not from_version:
        return notes[start_index:]
    # Searched only after to_version's own heading line, so a substring match
    # there can't cut the result to nothing.
    relative_end_index = _find_changelog_heading_index(notes[search_from:], from_version)
    return notes[start_index:] if relative_end_index is None else notes[start_index : search_from + relative_end_index]
