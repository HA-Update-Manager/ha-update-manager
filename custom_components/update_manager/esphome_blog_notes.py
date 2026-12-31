"""Parses ESPHome's monthly release blog post (esphome/esphome.io) for a
`.0` release's announcement intro, like core_blog_notes.py does for Core.

Two files are read:

- src/content/docs/changelog/{version}.mdx exists for every release. A `.0`
  changelog links to its blog post; a patch release has none, and keeps its
  GitHub body.

- src/content/docs/blog/{year}/{month}/{day}/{slug}.mdx is the post itself.
  Its publish day can't be derived from the version, so the path comes from
  the changelog link. Its frontmatter `description` is the intro."""
from __future__ import annotations

import re

from .frontmatter_description import extract_description as _extract_frontmatter_description

_BLOG_LINK_RE = re.compile(r"\]\((/blog/\d{4}/\d{2}/\d{2}/[a-z0-9-]+/)\)")


def extract_blog_path(changelog_markdown: str) -> str | None:
    """The /blog/YYYY/MM/DD/slug/ path linked from a changelog file, or None
    when there is no such link (a patch release). Callers then keep the
    GitHub body."""
    match = _BLOG_LINK_RE.search(changelog_markdown)
    return match.group(1) if match else None


def blog_source_path(blog_path: str) -> str:
    """"/blog/2026/12/16/esphome-2026-12/" becomes
    "src/content/docs/blog/2026/12/16/esphome-2026-12.mdx"."""
    return f"src/content/docs{blog_path.rstrip('/')}.mdx"


# The blog post's frontmatter `description`, a short release summary (not the
# changelog file's own description). Re-exported as is, see core_blog_notes.py.
extract_description = _extract_frontmatter_description
