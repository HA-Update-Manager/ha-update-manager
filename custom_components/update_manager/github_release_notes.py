"""Pure, HA-independent GitHub release-URL parsing for the release-notes
fallback (direct user feedback, 2026-08-01: HACS's own update entities
regularly have nothing to show -- async_release_notes() returns None
whenever pending_restart is still true, or the installed version isn't in
HACS's own published_tags -- even though a real GitHub release with real
notes exists at release_url the whole time).

Split out from hacs_identity.py despite reusing the same URL shape (and its
own _RELEASE_URL_RE, imported below rather than redefined -- same regex,
one definition): that module's own extract_hacs_identity normalizes the
version (strips a "v" prefix, see semver.py) since it only needs the
version to build a community-votes path. This module needs the *exact*,
unmodified tag as it appears in the URL, since that's passed straight to
GitHub's own `/releases/tags/{tag}` API, which requires an exact match -- a
normalized tag would 404 against a repo that actually tags with a "v"
prefix.
"""
from __future__ import annotations

from datetime import date, datetime
from typing import Any

from .hacs_identity import _RELEASE_URL_RE
from .semver import is_calendar_version, strip_version_prefix


def parse_release_url(url: str | None) -> tuple[str, str, str] | None:
    """(owner, repo, tag) parsed straight from url, tag left exactly as
    written (no "v"-prefix stripping, unlike hacs_identity.py's own
    extract_hacs_identity). None if url is missing or doesn't match this
    shape at all -- release_url is an opaque attribute set by whatever
    entity happens to have one, not guaranteed to look like a GitHub release
    URL at all, so a non-match is expected/normal, never an error (same
    reasoning as extract_hacs_identity's own docstring)."""
    if not url:
        return None
    match = _RELEASE_URL_RE.match(url)
    if not match:
        return None
    return match.group(1), match.group(2), match.group(3)


def _find_release_index(releases: list[dict[str, Any]], version: str) -> int | None:
    """Index of the release whose own tag_name matches `version` once both
    are normalized (strip_version_prefix) -- shared by compile_release_range
    (needs the index, to slice the walk from there) and find_release_by_version
    (needs the release itself), so the matching rule only ever needs
    updating in one place, not two independently-written scans."""
    normalized = strip_version_prefix(version)
    return next(
        (i for i, release in enumerate(releases) if strip_version_prefix(release.get("tag_name", "")) == normalized),
        None,
    )


def calendar_dot_zero_versions_between(from_version: str, to_version: str) -> list[str]:
    """Every "{year}.{month}.0" version for every calendar month from
    from_version's own month through to_version's own month, inclusive --
    found live, 2026-12-17 (ESPHome, 2026.11.3 -> 2026.12.1): only 2026.12.1's
    own notes showed, not also 2026.12.0's own blog-substituted summary,
    because 2026.12.0 was simply missing from GitHub's own /releases listing
    for esphome/esphome -- the exact same "a genuine, published release can
    be completely absent from that listing endpoint" quirk already found and
    worked around for Home Assistant Core (see _async_ensure_releases_present's
    own docstring in websocket_api.py), just hitting an *intermediate*
    release this time (neither this jump's own from_version nor to_version,
    the only two versions that function already defends). select_release_range
    would otherwise silently skip straight over a release it never even
    receives, the same way it would for any other release genuinely missing
    from the fetched page.

    Deliberately over-inclusive rather than trying to compute exactly which
    months matter (from_version/to_version's own months included, even
    though those two are already covered some other way) -- callers already
    treat "ensure this version is present" as a no-op for a version that's
    either already there or doesn't exist as a real tag at all (see that
    same docstring), so a handful of extra, mostly-unneeded single-tag
    fetches is a fine trade for not having to special-case which end(s) of
    the range actually need it. Empty whenever either side isn't
    calendar-versioned at all (is_calendar_version), or (callers' own
    concern, not this function's) the jump doesn't actually span a month
    boundary worth checking."""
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
    """The raw release dicts compile_release_range below would compile,
    from target_tag down to (not including) from_version, in the exact
    order their bodies would be joined -- split out from
    compile_release_range so a caller needing to inspect/transform each
    release's own body before joining (websocket_api.py's own Core .0
    handling, which swaps a .0 release's body for its blog announcement's
    own short intro instead of GitHub's raw PR list, per-release, not
    something this pure/sync module can do itself since that needs a live
    fetch) doesn't have to reimplement this same selection/ordering/
    prerelease-skip/downgrade logic a second time. See compile_release_range's
    own docstring for the full reasoning behind every rule applied here --
    unchanged, just returning the releases themselves instead of their
    already-joined body text.

    None if target_tag isn't found in releases at all, same as
    compile_release_range. Unlike compile_release_range, still returns an
    empty list (never None) once target_tag is found but nothing in the
    selected window has a usable body -- the join-and-filter-empties step
    is compile_release_range's own job, not this one's."""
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
    """Every release's own body, from target_tag down to (not including)
    from_version, newest first, each under its own "## {tag_name}" heading --
    direct user feedback, 2026-08-01: skipping straight from an old
    installed version to a much newer one otherwise only ever shows the
    single newest release's own notes, silently missing whatever changed in
    every version in between (same gap HACS's own async_release_notes()
    already closes when it can, see custom_components/hacs/update.py's own
    "Compile release notes from installed version up to the latest" -- this
    is that same idea, for the cases where HACS itself can't, or for
    entities that never had this ability at all, like Home Assistant
    Supervisor's own update entity).

    `releases` is expected newest-first, GitHub's own default order for
    `GET /repos/{owner}/{repo}/releases`, not re-sorted here. Both
    target_tag and from_version are compared with a leading "v" stripped
    from either side (strip_version_prefix, same normalization semver.py
    already applies everywhere else in this project) -- release tags in the
    wild are inconsistent about this even within the same org (confirmed
    2026-07-31: home-assistant/core tags bare "2026.7.4", hassio-addons
    tags "v24.0.1"), and comparing raw strings would silently miss a real
    match.

    None if target_tag isn't found in releases at all (nothing to compile,
    caller falls back to fetching just the single target release instead);
    still returns whatever it has if from_version is never found before the
    list runs out (an old install predating what GitHub's own default
    per_page window returns, or from_version simply doesn't correspond to a
    real tag) -- better an incomplete-but-real range than nothing.

    Skipped releases flagged `prerelease` (GitHub's own field on every
    entry from GET /repos/{owner}/{repo}/releases) are left out of the
    walk entirely -- direct user feedback, 2026-08-01: a normal stable-to-
    stable jump otherwise dragged in every beta/rc changelog GitHub happened
    to tag in between, which is never what actually got installed along the
    way. target_tag itself is always included even if it's a prerelease --
    that's a real, deliberate jump to that exact beta/rc, not a skipped
    stepping stone, so it must never be filtered out.

    A downgrade (from_version newer than target_tag) shows target_tag, every
    real release in between, and from_version itself, oldest first -- the
    opposite reading order from a normal upgrade. Direct user feedback,
    2026-08-02 (two rounds): a real downgrade first exposed that this
    function's walk direction only makes sense "forward" (from a newer
    target_tag down through older, skipped releases, stopping once it
    reaches the older from_version it started from) -- for a downgrade,
    from_version sits *before* target_tag in this newest-first list, not
    after it, so the walk's own stop condition was never reached and it
    silently ran all the way to the very first release this repo ever
    tagged. That was first fixed by only ever compiling target_tag's own
    single release for a downgrade -- correct, but then reconsidered:
    a downgrade is really "what am I giving up by stepping back", which is
    exactly what the versions between target_tag and from_version (from_version
    included) describe, so it's more useful to show all of them, just read
    oldest-to-newest (you land on target_tag first, then read forward
    through what you're losing, ending on from_version, the version you were
    just on) instead of upgrade's newest-first order. Unlike a normal
    upgrade, from_version is deliberately *included* here (an upgrade
    excludes it, since that's what the reader already has installed and
    knows) -- for a downgrade it's the version being left behind, which is
    exactly the point of showing this at all.

    Detected by comparing each version's own index in `releases` (this
    project has no general version-number comparator, and doesn't need one
    here: GitHub's own newest-first order already encodes exactly the
    ordering this needs) -- if from_version's index is found and comes
    *before* target_tag's own, this is a downgrade. Both endpoints
    (target_tag and from_version) are always included even if flagged
    prerelease, same reasoning as target_tag's own rule for a normal
    upgrade below -- a real, deliberate jump to/from an exact beta/rc is
    never a skipped stepping stone; only releases strictly between the two
    endpoints are subject to the usual prerelease skip."""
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
    """Same "<br><small>{date}</small>" treatment as websocket_api.py's own
    identically-named helper (issue #37) -- not imported from there since
    that one calls dt_util.as_local, requiring a running hass this module's
    own docstring deliberately has none of. A plain UTC date instead of a
    localized one: a release's own calendar date almost never shifts across
    a timezone this small a difference could matter for, and there's no
    hass instance here to ask what the right local timezone even is. <br>
    (not a blank line before <small>) keeps the date inside the same
    heading element as the version itself -- a real paragraph break here
    left visible whitespace between them, direct user feedback once seen
    live."""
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
    """One running sentence combining a release's date and download count,
    e.g. "Released on 7 December 2026 and downloaded 1,234 times." -- direct
    user feedback: the earlier "07-12-2026  ↓ 1234" read as two loose
    fragments. Always English, also direct user feedback. Either half is
    dropped when its data is missing, the whole sentence ("") when both
    are. A count of 0 counts as missing: a release with no assets at all
    sums to 0 too, and "downloaded 0 times" would misstate it (same rule as
    the panel's own _applyReleaseNotesDownloads). Month spelled out by hand rather than strftime("%B"), which follows
    the host's own locale and could come out in another language."""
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
    """The download count of the one asset HACS itself would install from
    this release, or None when that asset can't be told apart -- direct user
    feedback on issue #37, 2026-12-30: summing every asset showed 7,412,658
    downloads for clock-weather-card v3.2.2, whose release ships its card
    (45,742 downloads, the real figure) plus 168 SVG icons that are each
    fetched about as often. HACS reports one asset's count too (repositories/
    base.py's _find_target_asset, plugin.py's update_filenames): the
    hacs.json "filename", else for a card "{repo}.js"/"-bundle.js"/".umd.js".

    Mirrors that without fetching hacs.json (a separate request per release,
    and the whole point of this line is to reuse what's already fetched):
    1. a card's own conventional file name, as above, "lovelace-" prefix
       stripped the way HACS does;
    2. else the one .zip asset, if there's exactly one (an integration's
       zip_release).
    Anything else gives None: no figure at all beats a misleading one. Not
    even a release's only asset is used as-is: ViewAssist_Companion_App's
    single asset is an Android .apk HACS never installs, and HACS itself
    shows no count for it either. A hacs.json "filename" that matches none of these
    therefore shows nothing, by design."""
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
    """The release whose own tag_name matches `version` once both are
    normalized (strip_version_prefix, same reasoning as compile_release_range
    above). None if not found -- version older than what the caller's own
    page/limit returned, or simply doesn't correspond to a real tag.

    Direct user feedback, 2026-08-01, on a real downgrade (2.0 -> 1.0): the
    entity's own release_url attribute reflects "latest available", not
    "what actually got installed" -- true for HACS specifically (its own
    release_url property is built from display_available_version, never
    installed_version, confirmed against its real source), and downgrades
    are a genuinely common flow here, not a rare edge case (the whole
    community-voting feature exists so people can downgrade after finding a
    problematic update). Used to find the *real* tag for whatever version
    was actually installed, so the release-notes fallback and the "Open
    release announcement" link stop describing a completely different,
    newer release than the one the user actually ended up on."""
    index = _find_release_index(releases, version)
    return releases[index] if index is not None else None
