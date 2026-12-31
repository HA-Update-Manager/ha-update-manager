"""Pure GitHub release-URL parsing for the release-notes fallback. HACS
often has nothing to show (async_release_notes() returns None while a
restart is pending, or when the installed version isn't in its published
tags), even though a real release exists at release_url.

Reuses hacs_identity.py's _RELEASE_URL_RE but keeps the tag exactly as
written, because GitHub's /releases/tags/{tag} needs an exact match and a
stripped "v" would 404."""
from __future__ import annotations

from datetime import date, datetime
from typing import Any

from .hacs_identity import _RELEASE_URL_RE
from .semver import is_calendar_version, strip_version_prefix


def parse_release_url(url: str | None) -> tuple[str, str, str] | None:
    """(owner, repo, tag) from url, with the tag as written. None when url
    is missing or isn't a GitHub release URL, which is normal for many
    entities."""
    if not url:
        return None
    match = _RELEASE_URL_RE.match(url)
    if not match:
        return None
    return match.group(1), match.group(2), match.group(3)


def _find_release_index(releases: list[dict[str, Any]], version: str) -> int | None:
    """Index of the release whose tag_name matches `version` after
    strip_version_prefix. Shared by compile_release_range and
    find_release_by_version so the rule lives in one place."""
    normalized = strip_version_prefix(version)
    return next(
        (i for i, release in enumerate(releases) if strip_version_prefix(release.get("tag_name", "")) == normalized),
        None,
    )


def calendar_dot_zero_versions_between(from_version: str, to_version: str) -> list[str]:
    """Every "{year}.{month}.0" from from_version's month through
    to_version's month. GitHub's /releases listing sometimes leaves out a
    real release (seen for Core and ESPHome), and select_release_range would
    silently skip it, so callers make sure these are present.

    Deliberately over-inclusive: ensuring a version that's already there, or
    doesn't exist, is a no-op. Empty when either side isn't
    calendar-versioned."""
    if not is_calendar_version(from_version) or not is_calendar_version(to_version):
        return []
    from_year, from_month, _ = (int(part) for part in strip_version_prefix(from_version).split("."))
    to_year, to_month, _ = (int(part) for part in strip_version_prefix(to_version).split("."))
    from_ordinal = from_year * 12 + (from_month - 1)
    to_ordinal = to_year * 12 + (to_month - 1)
    versions = []
    for ordinal in range(from_ordinal, to_ordinal + 1):
        year, month = divmod(ordinal, 12)
        versions.append(f"{year}.{month + 1}.0")
    return versions


def select_release_range(
    releases: list[dict[str, Any]], from_version: str, target_tag: str
) -> list[dict[str, Any]] | None:
    """The release dicts compile_release_range would join, in the same
    order, for callers that need to change a body first (such as swapping a
    Core .0 body for its blog intro). Same rules as compile_release_range.

    None when target_tag isn't found. An empty list when nothing in the
    window has a body."""
    start_index = _find_release_index(releases, target_tag)
    if start_index is None:
        return None
    from_index = _find_release_index(releases, from_version)
    if from_index is not None and from_index < start_index:
        window = list(reversed(releases[from_index : start_index + 1]))
        last = len(window) - 1
        return [release for offset, release in enumerate(window) if not (0 < offset < last and release.get("prerelease"))]
    normalized_from = strip_version_prefix(from_version)
    selected = []
    for offset, release in enumerate(releases[start_index:]):
        if strip_version_prefix(release.get("tag_name", "")) == normalized_from:
            break
        if offset > 0 and release.get("prerelease"):
            continue
        selected.append(release)
    return selected


def compile_release_range(
    releases: list[dict[str, Any]], from_version: str, target_tag: str
) -> str | None:
    """Every release body from target_tag down to (not including)
    from_version, newest first, each under its own "## {tag_name}" heading,
    so a jump over several versions shows all of them, as HACS does when it
    can.

    `releases` must be newest first, as GitHub returns them. Tags are
    compared after strip_version_prefix, because projects differ on the "v"
    prefix.

    None when target_tag isn't found. If from_version is never reached,
    whatever was found is returned, since a partial real range beats
    nothing.

    Releases flagged `prerelease` between the two endpoints are skipped,
    since they weren't installed along the way. target_tag is always
    included, even when it is a prerelease.

    A downgrade (from_version newer than target_tag) shows target_tag, every
    release in between and from_version itself, oldest first, so it reads as
    what you give up. It is detected by comparing indices in the
    newest-first list, so no version comparator is needed. Both endpoints
    are kept even as prereleases."""
    selected = select_release_range(releases, from_version, target_tag)
    if selected is None:
        return None
    sections = [
        f"## {release.get('tag_name')}{_release_date_line(release.get('published_at'))}\n\n{release.get('body')}"
        for release in selected
        if release.get("body")
    ]
    return "\n\n".join(sections) if sections else None


def _release_date_line(published_at: str | None) -> str:
    """Date line for compile_release_range, in UTC since there is no hass
    here to ask for the local timezone."""
    if not published_at:
        return ""
    try:
        parsed = datetime.fromisoformat(published_at.replace("Z", "+00:00"))
    except ValueError:
        return ""
    return f"<br><small>{parsed.strftime('%d-%m-%Y')}</small>"


_MONTHS = (
    "January", "February", "March", "April", "May", "June",
    "July", "August", "September", "October", "November", "December",
)


def release_meta_sentence(released_on: date | None, downloads: int | None) -> str:
    """One English sentence with a release's date and download count, for
    example "Released on 7 December 2026 and downloaded 1,234 times."

    Either half is left out when unknown, and a count of 0 counts as
    unknown. Months are spelled out by hand because strftime("%B") follows
    the host locale."""
    date_text = f"{released_on.day} {_MONTHS[released_on.month - 1]} {released_on.year}" if released_on else None
    count_text = None
    if downloads:
        count_text = "once" if downloads == 1 else f"{downloads:,} times"
    if date_text and count_text:
        return f"Released on {date_text} and downloaded {count_text}."
    if date_text:
        return f"Released on {date_text}."
    if count_text:
        return f"Downloaded {count_text}."
    return ""


def release_download_count(release: dict[str, Any], repo: str) -> int | None:
    """The download count of the asset HACS installs from this release, or
    None when that asset can't be told apart.

    Summing every asset overcounts: a card release that also ships icons
    counts every icon fetch. This mirrors HACS's own choice without
    fetching hacs.json: the card's conventional file name ("lovelace-"
    stripped), else a single .zip asset. Anything else gives None, because
    no figure beats a wrong one."""
    assets = [a for a in (release.get("assets") or []) if isinstance(a, dict) and a.get("name")]
    if not assets:
        return None
    by_name = {a["name"].lower(): a for a in assets}
    base = repo.lower()
    candidates = [f"{base}.js", f"{base.removeprefix('lovelace-')}.js", f"{base}-bundle.js", f"{base}.umd.js"]
    for name in candidates:
        if name in by_name:
            return by_name[name].get("download_count")
    zips = [a for a in assets if a["name"].lower().endswith(".zip")]
    if len(zips) == 1:
        return zips[0].get("download_count")
    return None


def find_release_by_version(releases: list[dict[str, Any]], version: str) -> dict[str, Any] | None:
    """The release whose tag_name matches `version` after
    strip_version_prefix, or None.

    An entity's release_url points at the latest available version, not the
    installed one (HACS builds it from display_available_version). This
    finds the real tag of the installed version, so after a downgrade the
    notes and link describe the right release."""
    index = _find_release_index(releases, version)
    return releases[index] if index is not None else None
