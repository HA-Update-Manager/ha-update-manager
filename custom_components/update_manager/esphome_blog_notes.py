"""Pure, HA-independent parsing for ESPHome's own monthly release-notes blog
post (esphome/esphome.io), used for a `.0` release's own announcement intro
-- mirrors core_blog_notes.py's own approach for Home Assistant Core's blog,
see that module's own docstring for the underlying reasoning (why a short,
human-written intro beats GitHub's own raw PR-list body for a monthly
release, confirmed worth doing for Core by direct user feedback, 2026-08-08;
confirmed the identical "changelog links to a blog post with a real,
release-specific `description`" structure exists for ESPHome too, 2026-12-17,
direct user feedback after noticing ESPHome's own "Open release announcement"
link only ever points at a bare changelog page with nothing useful on it).

Two source files, both in esphome/esphome.io (an Astro/Starlight site, not
Jekyll like home-assistant.io -- confirmed live, 2026-12-17, not assumed from
core_blog_notes.py's own Jekyll-specific file layout):
- src/content/docs/changelog/{version}.mdx: one per release (including every
  patch, not just the monthly `.0` -- unlike Core, whose changelog file is
  shared by a whole month's patches). Its own intro line links to that
  release's own blog post, confirmed present on 2026.10.0/2026.11.0/2026.12.0
  alike, but only the monthly `.0`'s own blog post has a real writeup (a
  patch release just restates "no blog post, see the full list below" --
  find_blog_path returns None for one of those, same as a patch keeping its
  own real GitHub body unchanged in websocket_api.py).
- src/content/docs/blog/{year}/{month}/{day}/{slug}.mdx: the actual blog
  post, once its path is known from the changelog link above -- its exact
  publish day isn't derivable from the version alone (confirmed live,
  2026-12-17: 2026.11's post landed on the 18th, 2026.12's on the 16th), so
  this is read off the changelog's own link, never guessed. Its own
  frontmatter `description` field is the intro text -- confirmed a genuine,
  release-specific summary (not a generic placeholder) across 3 consecutive
  monthly releases, 2026.10/2026.11/2026.12.

Confirmed live, 2026-12-17, for 2026.10.0 through 2026.12.0 -- not assumed
from a single example, same discipline core_blog_notes.py's own docstring
already holds itself to.
"""
from __future__ import annotations

import re

from .frontmatter_description import extract_description as _extract_frontmatter_description

_BLOG_LINK_RE = re.compile(r"\]\((/blog/\d{4}/\d{2}/\d{2}/[a-z0-9-]+/)\)")


def extract_blog_path(changelog_markdown: str) -> str | None:
    """The /blog/YYYY/MM/DD/slug/ path linked from an ESPHome changelog
    file's own intro line (src/content/docs/changelog/{version}.mdx),
    confirmed stable across 2026.10.0, 2026.11.0, 2026.12.0: "Read the
    ESPHome {version} release notes [on the blog](/blog/...) for the
    release overview..." -- regardless of the exact surrounding wording,
    the link markup itself is what's matched. None if no such link is
    found at all (a patch release's own changelog file has no blog post of
    its own to link to) -- callers fall back to that release's own raw
    GitHub body unchanged, never show a broken/guessed URL."""
    match = _BLOG_LINK_RE.search(changelog_markdown)
    return match.group(1) if match else None


def blog_source_path(blog_path: str) -> str:
    """"/blog/2026/12/16/esphome-2026-12/" ->
    "src/content/docs/blog/2026/12/16/esphome-2026-12.mdx" -- the blog
    path itself (extract_blog_path's own return value) already carries
    the post's real publish date, which the version string alone never
    could (confirmed live: 2026.11's post published the 18th, 2026.12's
    the 16th, two different days of the month)."""
    return f"src/content/docs{blog_path.rstrip('/')}.mdx"


def extract_description(post_markdown: str) -> str | None:
    """The blog post's own frontmatter `description` field -- a short,
    on-topic, release-specific summary written by ESPHome's own team,
    confirmed present and double-quoted across 2026.10/2026.11/2026.12's
    own posts, each naming that release's actual headline changes (not a
    generic placeholder, unlike the changelog file's own frontmatter
    `description`, which is just "Changelog for ESPHome {version}." on
    every single release -- that one is never used for this). The actual
    parsing is shared with core_blog_notes.py's own identical need
    (frontmatter_description.py), this wrapper stays so callers keep
    importing it from the project this docstring's own evidence is about."""
    return _extract_frontmatter_description(post_markdown)
