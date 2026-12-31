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

# (?<![\w#[]) skips matches inside a longer token ("### 1234", "##1234") and
# inside a reference-style link label ("[#177201]: https://.../pull/177201"),
# which linkifying would break.
_ISSUE_REF_RE = re.compile(r"(?<![\w#\[])#(\d+)\b")
# @username: GitHub handles are alphanumeric or hyphen, 1 to 39 characters. The
# lookbehind skips email addresses and "[@username]" labels. A trailing "[bot]"
# is captured separately because a bot's profile is github.com/apps/{name}.
_MENTION_RE = re.compile(r"(?<![\w@.\[])@([a-zA-Z0-9][a-zA-Z0-9-]{0,38})(\[bot\])?")

# A port of the panel's _stripImageDimensions. GitHub writes width and height
# on a pasted screenshot, and ha-markdown only sets max-width, so a narrow
# dialog squashes the image. Without the attributes the browser keeps the
# natural aspect ratio.
#
# Only images above _LARGE_ENOUGH_TO_SHRINK px are touched, because small icons
# (such as 18 px social badges) need their size and are never shrunk anyway.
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


# Supervisor returns this sentence with a 200 when an add-on has no changelog
# (supervisor/api/store.py), so it looks like real notes to a plain truthiness
# check. Only the fixed text around the slug is matched, since the slug varies
# per install.
_SUPERVISOR_NO_CHANGELOG_RE = re.compile(r"^No changelog found for .+!$")


def is_supervisor_no_changelog_placeholder(text: str | None) -> bool:
    """True for Supervisor's "no changelog" placeholder sentence."""
    return bool(text) and bool(_SUPERVISOR_NO_CHANGELOG_RE.match(text))
