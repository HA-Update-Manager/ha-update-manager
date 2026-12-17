"""Shared, pure parsing for one piece core_blog_notes.py and
esphome_blog_notes.py both need identically: a Jekyll/Astro blog post's own
quoted YAML frontmatter `description:` field -- found by /simplify, 2026-12-17:
both modules had their own byte-for-byte copy of this (same regex, same
2-line function), the one piece that's genuinely identical between the two
sites despite everything else (changelog/blog file layout, publish-date
discovery) differing because the underlying static-site generators do.
"""
from __future__ import annotations

import re

_DESCRIPTION_RE = re.compile(r'^description:\s*"((?:[^"\\]|\\.)*)"\s*$', re.MULTILINE)


def extract_description(post_markdown: str) -> str | None:
    """The blog post's own frontmatter `description` field -- see each
    caller's own docstring for why this field specifically (not the post's
    prose intro) is the right text to show. None if missing entirely."""
    match = _DESCRIPTION_RE.search(post_markdown)
    return match.group(1) if match else None
