"""Pure parsing for Home Assistant Core's monthly release blog post
(home-assistant/home-assistant.io), used for the "Open release announcement"
link of a Core update, whose native release_url always points at the latest
release.

The caller fetches two files:

- source/changelogs/core-{major}.{minor}.markdown, one per month and shared
  by its patches, links the blog post, whose file name contains a publish
  date the version can't give.

- source/_posts/{date}-release-{major}{minor}.markdown is the post. Its
  frontmatter `description` is the intro, and a patch's "### {version} -
  {Month} {Day}" heading gives its anchor."""
from __future__ import annotations

import re

from .frontmatter_description import extract_description as _extract_frontmatter_description

_BLOG_URL_RE = re.compile(r"\((/blog/\d{4}/\d{2}/\d{2}/release-[a-z0-9]+/)\)")
_BLOG_PATH_RE = re.compile(r"^/blog/(\d{4})/(\d{2})/(\d{2})/([a-z0-9-]+)/$")


def major_minor(version: str) -> str:
    """"2026.7.3" becomes "2026.7". Callers strip any "v" prefix first
    (strip_version_prefix)."""
    parts = version.split(".")
    return ".".join(parts[:2]) if len(parts) >= 2 else version


def extract_blog_path(changelog_markdown: str) -> str | None:
    """The /blog/YYYY/MM/DD/release-XXXXX/ path linked from a Core changelog
    file, matched on the link itself because the surrounding text varies.
    None when not found; callers then use the GitHub release link."""
    match = _BLOG_URL_RE.search(changelog_markdown)
    return match.group(1) if match else None


def post_source_path(blog_path: str) -> str | None:
    """"/blog/2026/07/01/release-20267/" becomes
    "source/_posts/2026-07-01-release-20267.markdown". None when blog_path
    doesn't have that shape."""
    match = _BLOG_PATH_RE.match(blog_path)
    if match is None:
        return None
    year, month, day, slug = match.groups()
    return f"source/_posts/{year}-{month}-{day}-{slug}.markdown"


# The post's frontmatter `description`, a short summary written for this
# purpose, rather than its personal prose intro. Re-exported from
# frontmatter_description.py.
extract_description = _extract_frontmatter_description


def find_patch_heading(post_markdown: str, version: str) -> str | None:
    """The "### {version} - {Month} {Day}" heading for one patch in a post's
    "Patch releases" section (for example "2026.7.1 - July 3"). Returns the
    heading text for slugify_heading. None when there is no such heading;
    callers then link the post without an anchor."""
    escaped = re.escape(version)
    match = re.search(rf"^###\s+({escaped}\s*-\s*.+?)\s*$", post_markdown, re.MULTILINE)
    return match.group(1) if match else None


def slugify_heading(heading: str) -> str:
    """kramdown's heading anchor: lowercase, every "." removed and every
    space turned into "-", so "2026.7.1 - July 3" becomes "202671---july-3"."""
    return re.sub(r"[^a-z0-9\s-]", "", heading.lower()).replace(" ", "-")
