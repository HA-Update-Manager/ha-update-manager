"""Per-project "Open release announcement" overrides: Core and ESPHome
publish a blog post that explains a monthly .0 release far better than
GitHub's raw release body. This fetches that post (and for Core the anchor
for a patch release).

Lives in its own module so websocket_api.py and services.py can both import
it."""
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
    """Plain unauthenticated GET of a public file, None on anything but a
    200. The panel caches each result per version."""
    try:
        async with async_get_clientsession(hass).get(url, timeout=10) as response:
            if response.status != 200:
                return None
            return await response.text()
    except Exception:
        return None


async def async_fetch_core_announcement(hass: HomeAssistant, latest_version: str) -> dict[str, str | None] | None:
    """{"url": ..., "intro": ...} for a Core update's release announcement
    (see core_blog_notes.py for the two-file fetch). Past .0 the url gets a
    patch anchor (for example "#202671---july-3"). The intro is only set for
    a .0 release, because a patch section repeats the GitHub notes.

    None on any failure; callers then fall back to the GitHub release link."""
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
    """{"url": ..., "intro": ...} for an ESPHome update's release
    announcement (see esphome_blog_notes.py). Only a .0 release has a blog
    post; a patch, like any failure, gives None and callers fall back to the
    GitHub release link. ESPHome has a changelog file per patch, so no
    anchor is needed."""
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


# Looked up by (owner, repo) wherever release notes are built, so another
# project only needs an entry here.
BLOG_ANNOUNCEMENT_FETCHERS: dict[tuple[str, str], Callable[[HomeAssistant, str], Awaitable[dict[str, str | None] | None]]] = {
    ("home-assistant", "core"): async_fetch_core_announcement,
    ("esphome", "esphome"): async_fetch_esphome_announcement,
}
