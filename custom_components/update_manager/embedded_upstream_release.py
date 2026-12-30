"""Finds the one external (not an entity's own repo) GitHub release
referenced inside a piece of release-notes text, and resolves it to a
fetchable release tag.

A faithful port of update-manager-panel.js's own
_findEmbeddedUpstreamRelease (see that function's own comment for the two
real confirmed examples this was built from: a Zigbee2MQTT add-on's own
release notes linking straight to Koenkk/zigbee2mqtt's exact release, and a
Mealie add-on's own release notes linking to mealie-recipes/mealie's
general releases page with no specific tag at all). Kept pure and
HA-independent, same reasoning as changelog_trim.py -- see that module's
own docstring.
"""
from __future__ import annotations

import re
from typing import NamedTuple

_LINK_RE = re.compile(r"https?://[^\s)]+")
_RELEASE_RE = re.compile(r"^https://github\.com/([^/]+)/([^/]+)/releases(?:/(?:tag/)?([^/]+))?")
# Also recognizes github.com/OWNER/REPO/blob/BRANCH/CHANGELOG.md, not just
# /releases/... -- a real matterbridge-home-assistant-addon example links a
# sub-dependency's own changelog this way. Carries no tag of its own (a
# blob link has no release tag in it at all).
_CHANGELOG_BLOB_RE = re.compile(r"^https://github\.com/([^/]+)/([^/]+)/blob/[^/]+/CHANGELOG\.md", re.IGNORECASE)


class EmbeddedUpstreamRelease(NamedTuple):
    owner: str
    repo: str
    # None whenever the embedded link names no specific tag at all (a bare
    # releases-listing link, or a CHANGELOG.md blob link) -- the caller's
    # own "current version being installed" is tried as a fallback tag
    # instead, since an add-on's own version number frequently *is* the
    # upstream tag verbatim.
    tag: str | None


def _strip_v_prefix(version: str) -> str:
    return re.sub(r"^[vV]", "", version, count=1)


# Wrapper firmware projects known to embed another project's firmware
# wholesale, confirmed case by case (not a general name-matching heuristic):
# QuinLED-Firmware's own release notes just say "WLED vX.Y.Z release for
# QuinLED boards", with no link at all to Aircoookie/WLED's own, far more
# detailed release notes for that same tag -- direct user feedback,
# 2026-12-26. Keyed by this entity's own (owner, repo), lowercase, so this
# can never fire for some other, unrelated repo that happens to mention
# "WLED" in passing; only ever a fallback once the link-based scan above
# finds nothing at all (a real link, if one existed, would always be a
# stronger, more specific signal than a bare name).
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
    """None whenever no such link is found, or more than one *distinct*
    repo is referenced -- several dependency bumps mentioned at once is a
    real, common shape too, and guessing which one is "the" upstream
    project among several would be exactly the kind of unreliable guess
    this whole feature otherwise avoids.

    own_owner/own_repo (this entity's own repo, parsed from its own
    release_url) are excluded so a repo's own release notes linking back
    to its own earlier release is never mistaken for "an upstream
    project". from_version (this entity's own previous version) catches
    the same self-reference a second way, for whenever own_owner/own_repo
    aren't even available to check against in the first place (a
    Supervisor add-on's own update entity never sets release_url at all).

    A link that matches neither GitHub shape (an upstream project's own
    changelog mirrored to a custom domain, say) still can't be resolved to
    a repo -- there's no reliable, general way to turn an arbitrary docs
    domain into "this is really this GitHub repo" without guessing. But it
    still counts as *a* distinct external reference here (keyed by its own
    URL, unresolved), so an entry mentioning both this kind of link and a
    real, resolvable GitHub one isn't mistaken for "exactly one" -- picking
    the resolvable one anyway would show the *wrong* (less relevant)
    project's notes with no indication anything was left out, worse than
    showing nothing."""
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
        # "latest" (github.com/owner/repo/releases/latest, a real, common
        # GitHub URL shape that always redirects to whatever's newest)
        # isn't a real tag at all -- treated the same as no tag.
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
