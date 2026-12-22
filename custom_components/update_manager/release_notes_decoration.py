"""Decorates raw release-notes markdown the same way
update-manager-panel.js's own _decorateReleaseNotes does: GitHub's own
renderer turns bare #1234 (issue/PR references) and @username mentions into
real links automatically, and recognizes gitmoji-style :shortcode: text as
an emoji, and strips a raw <img>'s own width/height attributes (GitHub's
own release editor writes these for a drag-and-dropped screenshot, but
ha-markdown's real CSS has no matching height: auto, distorting the image
once its width shrinks to fit a narrow dialog). ha-markdown (and, for this
project's own get_release_notes service, whatever reads the plain response
text) has no idea either of these repo-relative conventions exist and just
shows the literal text (or the GitHub-declared, wrong-once-scaled image
box) otherwise.

A faithful port of _linkifyGithubReferences/_replaceGithubEmojiShortcodes/
_GITHUB_EMOJI_SHORTCODES/_stripImageDimensions, kept pure and
HA-independent, same reasoning as changelog_trim.py, see that module's own
docstring.
"""
from __future__ import annotations

import re

# Not exhaustive (real gemoji has ~1800 entries, not worth bundling here) --
# covers home-assistant/supervisor's own full list, plus the standard
# gitmoji.dev set commit-convention release notes commonly use across many
# other repos too, plus release-drafter's own default "Thanks to our
# contributors" heading (":bow:", confirmed on a real music-assistant/server
# release). An unmapped shortcode is left exactly as written, same graceful
# "can't improve on it, don't break it" treatment as everything else in
# this fallback.
_GITHUB_EMOJI_SHORTCODES = {
    "boom": "\U0001f4a5", "sparkles": "✨", "bug": "\U0001f41b", "gem": "\U0001f48e",
    "package": "\U0001f4e6", "rocket": "\U0001f680", "rotating_light": "\U0001f6a8",
    "hammer_and_wrench": "\U0001f6e0️", "gear": "⚙️", "recycle": "♻️",
    "wastebasket": "\U0001f5d1️", "arrow_up": "⬆️", "arrow_down": "⬇️",
    "tada": "\U0001f389", "fire": "\U0001f525", "white_check_mark": "✅", "warning": "⚠️",
    "memo": "\U0001f4dd", "bulb": "\U0001f4a1", "zap": "⚡", "lock": "\U0001f512",
    "unlock": "\U0001f513", "construction": "\U0001f6a7", "wrench": "\U0001f527", "hammer": "\U0001f528",
    "art": "\U0001f3a8", "lipstick": "\U0001f484", "ambulance": "\U0001f691",
    "heavy_plus_sign": "➕", "heavy_minus_sign": "➖", "pushpin": "\U0001f4cc",
    "construction_worker": "\U0001f477", "chart_with_upwards_trend": "\U0001f4c8",
    "green_heart": "\U0001f49a", "closed_lock_with_key": "\U0001f510", "alien": "\U0001f47d",
    "truck": "\U0001f69a", "page_facing_up": "\U0001f4c4", "bento": "\U0001f371",
    "wheelchair": "♿", "speech_balloon": "\U0001f4ac", "card_file_box": "\U0001f5c3️",
    "loud_sound": "\U0001f50a", "mute": "\U0001f507", "busts_in_silhouette": "\U0001f465",
    "children_crossing": "\U0001f6b8", "building_construction": "\U0001f3d7️",
    "iphone": "\U0001f4f1", "egg": "\U0001f95a", "see_no_evil": "\U0001f648",
    "camera_flash": "\U0001f4f8", "alembic": "⚗️", "mag": "\U0001f50d",
    "label": "\U0001f3f7️", "seedling": "\U0001f331", "triangular_flag_on_post": "\U0001f6a9",
    "goal_net": "\U0001f945", "test_tube": "\U0001f9ea", "stethoscope": "\U0001fa7a", "x": "❌",
    "heavy_check_mark": "✔️", "100": "\U0001f4af", "star": "⭐", "star2": "\U0001f31f",
    "thumbsup": "\U0001f44d", "thumbsdown": "\U0001f44e", "eyes": "\U0001f440", "heart": "❤️",
    "bow": "\U0001f647",
}

_EMOJI_SHORTCODE_RE = re.compile(r":([a-z0-9_+-]+):")

# (?<![\w#[]) -- so this doesn't match in the middle of a longer token (a
# heading like "### 1234" or an already-composed "##1234"), nor inside an
# existing GitHub *reference*-style link definition
# ("[#177201]: https://.../pull/177201", a real shape Home Assistant
# Core's own release notes use) -- without excluding a preceding "[", the
# #1234 *inside* that reference label got linkified too, turning
# "[#177201]: url" into "[[#177201](.../issues/177201)]: url", no longer a
# link definition a markdown renderer recognizes at all.
_ISSUE_REF_RE = re.compile(r"(?<![\w#\[])#(\d+)\b")
# @username -- GitHub handles are alphanumeric/hyphen, 1-39 chars.
# Negative lookbehind on \w/@/./[ so this doesn't fire mid-email-address
# ("user@example.com") or inside an existing "[@username]" reference
# label. Optional trailing "[bot]" captured separately: GitHub's own
# auto-generated release notes ("bumped by @dependabot[bot] in #1234") are
# an extremely common shape. A bot's own real profile lives at
# github.com/apps/{name}, not github.com/{name} (that 404s for most bots).
_MENTION_RE = re.compile(r"(?<![\w@.\[])@([a-zA-Z0-9][a-zA-Z0-9-]{0,38})(\[bot\])?")

# A faithful port of update-manager-panel.js's own _stripImageDimensions.
# Confirmed live, 2026-11-27, against a real release (frenck/spook
# v5.12.0): GitHub's own release editor writes a raw <img width="1600"
# height="947" ...> tag for a drag-and-dropped screenshot. ha-markdown's
# own real CSS (confirmed against its actual source) only ever sets
# max-width: 100% on img, no height: auto alongside it. The width/height
# attributes pass through the sanitizer untouched and still map to a
# real, if low-priority, CSS width/height (the standard HTML
# "presentational hint" mechanism), so the browser shrinks the image's
# width to fit a narrow dialog while its height stays pinned at the
# attribute's own original, unscaled value, stretching/cropping it
# instead of scaling proportionally. Stripped here instead of patching
# ha-markdown's own shadow-DOM CSS (which outside CSS can't reach at all,
# confirmed): with no declared width/height left at all, the image falls
# back to its own real, correct intrinsic aspect ratio once loaded, and
# max-width alone already scales that down correctly.
#
# Only above _LARGE_ENOUGH_TO_SHRINK px (either dimension): confirmed
# live, 2026-11-27, stripping unconditionally broke a different, real
# case in that exact same release body. Its own row of small social-media
# icons (GitHub's own README-badge convention, <img width="18"
# height="18">) rendered unconstrained-huge once their only sizing hint
# was removed. A small image like that is never actually wide enough for
# max-width:100% to ever shrink it in the first place, so its declared
# size never mismatches anything, there's nothing to fix there, and it's
# the one sizing hint it has (an SVG icon often has no meaningful
# "natural" pixel size of its own to fall back on). 100 is comfortably
# above any real icon convention (GitHub's own badges top out well under
# that) and comfortably below any real screenshot's own typical width.
_IMG_TAG_RE = re.compile(r"<img\b[^>]*>", re.IGNORECASE)
_IMG_WIDTH_ATTR_RE = re.compile(r"""\swidth=["'](\d+)["']""", re.IGNORECASE)
_IMG_HEIGHT_ATTR_RE = re.compile(r"""\sheight=["'](\d+)["']""", re.IGNORECASE)
_IMG_DIMENSION_ATTR_RE = re.compile(r"""\s+(?:width|height)=["'][^"']*["']""", re.IGNORECASE)
_LARGE_ENOUGH_TO_SHRINK = 100


def strip_image_dimensions(text: str) -> str:
    def _strip_if_large(match: re.Match[str]) -> str:
        tag = match.group(0)
        width_match = _IMG_WIDTH_ATTR_RE.search(tag)
        height_match = _IMG_HEIGHT_ATTR_RE.search(tag)
        width = int(width_match.group(1)) if width_match else 0
        height = int(height_match.group(1)) if height_match else 0
        if width <= _LARGE_ENOUGH_TO_SHRINK and height <= _LARGE_ENOUGH_TO_SHRINK:
            return tag
        return _IMG_DIMENSION_ATTR_RE.sub("", tag)

    return _IMG_TAG_RE.sub(_strip_if_large, text)


def replace_github_emoji_shortcodes(text: str) -> str:
    return _EMOJI_SHORTCODE_RE.sub(lambda m: _GITHUB_EMOJI_SHORTCODES.get(m.group(1), m.group(0)), text)


def linkify_github_references(text: str, owner: str | None, repo: str | None) -> str:
    if not owner or not repo:
        return text
    text = _ISSUE_REF_RE.sub(lambda m: f"[#{m.group(1)}](https://github.com/{owner}/{repo}/issues/{m.group(1)})", text)

    def _mention_replacement(match: re.Match[str]) -> str:
        username, bot_suffix = match.group(1), match.group(2) or ""
        url = f"https://github.com/apps/{username}" if bot_suffix else f"https://github.com/{username}"
        return f"[@{username}{bot_suffix}]({url})"

    return _MENTION_RE.sub(_mention_replacement, text)


def decorate_release_notes(notes: str | None, owner: str | None, repo: str | None) -> str | None:
    """Applies both decorations in one place, same order as the dialog's
    own _decorateReleaseNotes: linkify first, then emoji shortcodes (doing
    it in the other order risks the emoji regex firing inside a URL a
    linkify pass just produced, though none of the mapped shortcodes
    happen to collide with real GitHub path segments today)."""
    if not notes:
        return notes
    return strip_image_dimensions(replace_github_emoji_shortcodes(linkify_github_references(notes, owner, repo)))


# home-assistant/supervisor's own REST layer (supervisor/api/store.py's
# apps_app_changelog), confirmed against its real source, 2026-12-08: an
# add-on with no changelog file gets this exact sentence back as an
# ordinary 200 response (their own code comment admits it's a workaround,
# "Frontend can't handle error response here, need to return 200 and error
# as text for now"), not an empty string or an error -- so every caller
# that only ever checked "is this non-empty" (services.py's own
# _async_main_notes, the only remaining caller that reads release_summary
# at all -- update-manager-panel.js's own equivalent branch was removed
# once "Open update" started handing off to HA's own native dialog
# instead of rendering release notes itself) took it at face value as a
# real changelog. The AI safety check then judged this content-free
# placeholder as if it were a real release, reported live (Scrypted,
# add-on slug varies per install so the slug itself is deliberately not
# matched, only the fixed wrapper text around it).
_SUPERVISOR_NO_CHANGELOG_RE = re.compile(r"^No changelog found for .+!$")


def is_supervisor_no_changelog_placeholder(text: str | None) -> bool:
    """True for Supervisor's own "no changelog" placeholder sentence (see
    the comment above) -- never a real changelog's own content, regardless
    of how non-empty it looks to a plain truthiness check."""
    return bool(text) and bool(_SUPERVISOR_NO_CHANGELOG_RE.match(text))
