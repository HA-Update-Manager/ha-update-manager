"""Parses the quoted `description:` field from a blog post's YAML
frontmatter, shared by core_blog_notes.py and esphome_blog_notes.py."""
from __future__ import annotations

import re

_DESCRIPTION_RE = re.compile(r'^description:\s*"((?:[^"\\]|\\.)*)"\s*$', re.MULTILINE)


def extract_description(post_markdown: str) -> str | None:
    """The post's frontmatter `description`, or None if missing."""
    match = _DESCRIPTION_RE.search(post_markdown)
    return match.group(1) if match else None
