"""Finds the one external GitHub release referenced in a piece of
release-notes text and resolves it to a fetchable tag.

A port of the panel's _findEmbeddedUpstreamRelease (for example a
Zigbee2MQTT add-on linking Koenkk/zigbee2mqtt's release). Kept free of HA,
like changelog_trim.py."""
from __future__ import annotations

import re
from typing import NamedTuple

_LINK_RE = re.compile(r"https?://[^\s)]+")
_RELEASE_RE = re.compile(r"^https://github\.com/([^/]+)/([^/]+)/releases(?:/(?:tag/)?([^/]+))?")
# Also matches github.com/OWNER/REPO/blob/BRANCH/CHANGELOG.md, which carries no
# tag.
_CHANGELOG_BLOB_RE = re.compile(r"^https://github\.com/([^/]+)/([^/]+)/blob/[^/]+/CHANGELOG\.md", re.IGNORECASE)


class EmbeddedUpstreamRelease(NamedTuple):
    owner: str
    repo: str
    # None when the link names no tag (a releases listing or a CHANGELOG.md
    # link); the caller then tries the installed version, which is often the
    # upstream tag.
    tag: str | None


def _strip_v_prefix(version: str) -> str:
    return re.sub(r"^[vV]", "", version, count=1)


# Firmware projects that wrap another project's firmware without linking it,
# such as QuinLED-Firmware for WLED. Keyed by the entity's own (owner, repo)
# and only used when the link scan finds nothing.
_KNOWN_WRAPPED_UPSTREAM: dict[tuple[str, str], tuple[str, str]] = {
    ("intermittech", "quinled-firmware"): ("Aircoookie", "WLED"),
}


def _find_known_wrapped_upstream(notes: str, own_owner: str | None, own_repo: str | None) -> EmbeddedUpstreamRelease | None:
    if not own_owner or not own_repo:
        return None
    upstream = _KNOWN_WRAPPED_UPSTREAM.get((own_owner.lower(), own_repo.lower()))
    if upstream is None:
        return None
    owner, repo = upstream
    # Still requires the upstream project's own bare name to actually
    # appear in this particular release's own notes, as cheap insurance
    # against a future release from this same wrapper repo that, for
    # whatever reason, isn't really a rebuild of the upstream project at
    # that version (a QuinLED-Firmware-side-only hotfix release, say) --
    # not because the mapping above is itself in doubt.
    if not re.search(rf"\b{re.escape(repo)}\b", notes, re.IGNORECASE):
        return None
    return EmbeddedUpstreamRelease(owner=owner, repo=repo, tag=None)


def find_embedded_upstream_release(
    notes: str | None, own_owner: str | None, own_repo: str | None, from_version: str | None
) -> EmbeddedUpstreamRelease | None:
    """None when no link is found or more than one distinct repo is
    referenced, because guessing among several would be unreliable.

    The entity's own repo (own_owner/own_repo, or from_version when there is
    no release_url) is excluded so a link back to its own earlier release
    doesn't count.

    A link on another domain can't be resolved to a repo, but it still
    counts as a distinct reference, so a mixed entry isn't treated as having
    exactly one."""
    if not notes:
        return None
    normalized_from_version = _strip_v_prefix(from_version).lower() if from_version else None
    seen: dict[str, EmbeddedUpstreamRelease | None] = {}
    for match in _LINK_RE.finditer(notes):
        url = match.group(0)
        release_match = _RELEASE_RE.match(url)
        blob_match = None if release_match else _CHANGELOG_BLOB_RE.match(url)
        if release_match is None and blob_match is None:
            seen.setdefault(url, None)
            continue
        m = release_match or blob_match
        # Provably true (the early continue above already ruled out both
        # being None), just not something mypy's own flow analysis follows
        # across that earlier compound condition.
        assert m is not None
        owner, repo = m.group(1), m.group(2)
        tag = m.group(3) if release_match else None
        if own_owner and own_repo and owner.lower() == own_owner.lower() and repo.lower() == own_repo.lower():
            continue
        # A link whose own tag is exactly this entity's own previous
        # version (from_version) is a "Changes since {from_version}"
        # self-reference to this same entity's own prior release, not a
        # genuine external upstream project.
        if tag and normalized_from_version and _strip_v_prefix(tag).lower() == normalized_from_version:
            continue
        key = f"{owner.lower()}/{repo.lower()}"
        # "latest" (releases/latest) isn't a real tag, so it counts as no tag.
        normalized_tag = tag if tag and tag.lower() != "latest" else None
        seen.setdefault(key, EmbeddedUpstreamRelease(owner=owner, repo=repo, tag=normalized_tag))
    if not seen:
        # No link-based candidate at all, not even an ambiguous one --
        # only here does the curated wrapper-repo fallback above get a
        # chance, never when the scan above found something (even
        # something ambiguous): a real link is always a stronger signal
        # than a bare name, and an already-ambiguous result shouldn't get
        # a third guess stacked on top of the two it already couldn't
        # choose between.
        return _find_known_wrapped_upstream(notes, own_owner, own_repo)
    if len(seen) != 1:
        return None
    return next(iter(seen.values()))


def find_self_reference_repo(notes: str | None, from_version: str | None) -> tuple[str, str] | None:
    """This entity's own (owner, repo), found from a self-reference link
    embedded in its own release notes (a "Changes since
    [X](.../releases/tag/X)" link tagged with from_version), the exact
    same self-reference find_embedded_upstream_release above already
    recognizes and excludes, reused here as a genuine, positive result
    instead. Only a fallback for when release_url itself doesn't resolve
    an owner/repo at all: a Supervisor add-on's own update entity never
    sets release_url (confirmed against
    homeassistant/components/hassio/update.py's own
    SupervisorAddonUpdateEntity), so #1234/@username references in its own
    release notes never became clickable links even though a working
    markdown link to that exact repo already sits right there in the same
    text. A real release_url is always preferred over this when one
    exists. See services.py's own call site.

    Mirrored, not shared, in update-manager-panel.js's own
    _findSelfReferenceRepo. Keep both in sync by hand."""
    if not notes or not from_version:
        return None
    normalized_from_version = _strip_v_prefix(from_version).lower()
    for match in _LINK_RE.finditer(notes):
        release_match = _RELEASE_RE.match(match.group(0))
        if not release_match or not release_match.group(3):
            continue
        owner, repo, tag = release_match.group(1), release_match.group(2), release_match.group(3)
        if _strip_v_prefix(tag).lower() == normalized_from_version:
            return owner, repo
    return None
