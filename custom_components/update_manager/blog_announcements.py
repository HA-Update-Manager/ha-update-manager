"""Per-project "Open release announcement" link overrides -- home-assistant/
core and esphome/esphome both publish a real release-announcement blog post
that explains a monthly .0 release far better than GitHub's own raw PR-list
release body does; this fetches that post (and, for Core, the right anchor
into it for a patch release) instead of trusting the generic GitHub link.

Split out of websocket_api.py and services.py's own identical private copy
of BLOG_ANNOUNCEMENT_FETCHERS -- found by /simplify, 2026-12-17: neither of
those two modules is really this dict's own home (one is the frontend-facing
websocket layer, the other the automation-services layer), and services.py
importing a leading-underscore "private" name out of websocket_api.py was
itself a sign the dict belonged somewhere neutral both could import from
instead.
"""
from __future__ import annotations

from typing import Awaitable, Callable

from homeassistant.core import HomeAssistant
from homeassistant.helpers.aiohttp_client import async_get_clientsession

from .core_blog_notes import (
    extract_blog_path,
    extract_description,
    find_patch_heading,
    major_minor as core_major_minor,
    post_source_path,
    slugify_heading,
)
from .esphome_blog_notes import (
    blog_source_path as esphome_blog_source_path,
    extract_blog_path as extract_esphome_blog_path,
    extract_description as extract_esphome_description,
)
from .semver import strip_version_prefix


async def _async_fetch_text(hass: HomeAssistant, url: str) -> str | None:
    """Plain GET, text body, None on anything but a clean 200 -- shared by
    both fetches async_fetch_core_announcement and async_fetch_esphome_
    announcement below each need. No authentication: every file this is
    ever called with lives in a public repo (home-assistant/home-
    assistant.io, esphome/esphome.io), no rate-limit-sensitive volume
    expected here (the frontend caches every result, per exact version, in
    its own existing _releaseNotesCache -- see _fetchBlogAnnouncement's own
    comment)."""
    try:
        async with async_get_clientsession(hass).get(url, timeout=10) as response:
            if response.status != 200:
                return None
            return await response.text()
    except Exception:
        return None


async def async_fetch_core_announcement(hass: HomeAssistant, latest_version: str) -> dict[str, str | None] | None:
    """{"url": ..., "intro": ...} for a Core update's own "Open release
    announcement" link -- see core_blog_notes.py's own module docstring for
    the two-file fetch this does (home-assistant/home-assistant.io's own
    changelog file, then the blog post it points at). url always has a
    patch-specific anchor appended once past .0 (e.g. "#202671---july-3"
    for 2026.7.1); intro is the blog's own frontmatter description, only
    for a genuine .0 release -- a patch's own "Patch releases" section is
    just a bare bug-fix list, the same content the GitHub release notes
    fetch above already shows, so there's nothing extra worth surfacing
    from the blog post itself for a patch, it would just duplicate that.

    None on any failure (network error, unexpected status, expected content
    not found in either file) -- callers fall back to the plain GitHub
    releases tag link (corrected_release_url) instead, never show a
    broken/guessed URL."""
    version = strip_version_prefix(latest_version)
    changelog_url = (
        "https://raw.githubusercontent.com/home-assistant/home-assistant.io/current/"
        f"source/changelogs/core-{core_major_minor(version)}.markdown"
    )
    changelog_markdown = await _async_fetch_text(hass, changelog_url)
    if changelog_markdown is None:
        return None
    blog_path = extract_blog_path(changelog_markdown)
    if blog_path is None:
        return None

    is_dot_zero = version.endswith(".0")
    intro: str | None = None
    anchor: str | None = None
    post_path = post_source_path(blog_path)
    if post_path is not None:
        post_url = f"https://raw.githubusercontent.com/home-assistant/home-assistant.io/current/{post_path}"
        post_markdown = await _async_fetch_text(hass, post_url)
        if post_markdown is not None:
            if is_dot_zero:
                intro = extract_description(post_markdown)
            else:
                heading = find_patch_heading(post_markdown, version)
                if heading is not None:
                    anchor = slugify_heading(heading)

    url = f"https://www.home-assistant.io{blog_path}"
    if anchor:
        url = f"{url}#{anchor}"
    return {"url": url, "intro": intro}


async def async_fetch_esphome_announcement(hass: HomeAssistant, latest_version: str) -> dict[str, str | None] | None:
    """{"url": ..., "intro": ...} for an ESPHome update's own "Open release
    announcement" link override -- see esphome_blog_notes.py's own module
    docstring for the two-file fetch this does (esphome/esphome.io's own
    changelog file, then the blog post it links to). Only ever meaningful
    for a genuine monthly ".0" release: a patch release's own changelog
    file links no blog post at all (extract_blog_path returns None, unlike
    Core's own changelog file, which is shared by a whole month's patches
    and always has the link) -- None for those, same as any other fetch
    failure, callers fall back to the plain GitHub releases tag link
    (hacs_identity.py's own corrected_release_url) instead.

    No patch-anchor concept here (unlike async_fetch_core_announcement's
    own anchor handling): ESPHome has its own separate changelog file per
    patch release, so there's never a reason to link into the *middle* of
    a monthly blog post the way a Core patch does -- every ESPHome version
    this function is ever called for is itself the exact ".0" the matched
    blog post is entirely about.

    None on any failure (network error, unexpected status, expected
    content not found in either file) -- callers fall back to the plain
    GitHub releases tag link instead, never show a broken/guessed URL."""
    version = strip_version_prefix(latest_version)
    changelog_url = (
        "https://raw.githubusercontent.com/esphome/esphome.io/current/"
        f"src/content/docs/changelog/{version}.mdx"
    )
    changelog_markdown = await _async_fetch_text(hass, changelog_url)
    if changelog_markdown is None:
        return None
    blog_path = extract_esphome_blog_path(changelog_markdown)
    if blog_path is None:
        return None
    post_url = f"https://raw.githubusercontent.com/esphome/esphome.io/current/{esphome_blog_source_path(blog_path)}"
    post_markdown = await _async_fetch_text(hass, post_url)
    intro = extract_esphome_description(post_markdown) if post_markdown is not None else None
    return {"url": f"https://esphome.io{blog_path}", "intro": intro}


# Looked up by (owner, repo) from websocket_api.py's own _async_blog_aware_
# section/_handle_blog_announcement, and services.py's own
# _async_get_release_notes -- a dict, not a bool threaded through every
# caller, so a third project needing this same treatment is one entry here,
# not a new websocket handler/JS method pair too.
BLOG_ANNOUNCEMENT_FETCHERS: dict[tuple[str, str], Callable[[HomeAssistant, str], Awaitable[dict[str, str | None] | None]]] = {
    ("home-assistant", "core"): async_fetch_core_announcement,
    ("esphome", "esphome"): async_fetch_esphome_announcement,
}
