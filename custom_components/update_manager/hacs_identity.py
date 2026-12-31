"""Pure resolution of the community-votes category and path an update entity
belongs under (see resolve_identity), kept free of HA so it can be unit
tested.

GitHub accepts both `releases/tag/<tag>` and `releases/<tag>`, and
integrations set either in release_url, so extract_hacs_identity matches
both."""
from __future__ import annotations

import re
from typing import NamedTuple

from .semver import is_calendar_version, strip_version_prefix

_RELEASE_URL_RE = re.compile(r"^https://github\.com/([^/]+)/([^/]+)/releases/(?:tag/)?(.+)$")

# A blueprint's own source_url points at the file itself, not a release --
# github.com/<owner>/<repo>/blob/<branch>/<path/to/file.yaml>. The branch
# segment is matched but discarded: not part of the identity, and blueprint
# authors are free to point source_url at any branch.
_BLUEPRINT_URL_RE = re.compile(r"^https://github\.com/([^/]+)/([^/]+)/blob/[^/]+/(.+)$")


def extract_hacs_identity(release_url: str | None) -> tuple[str, str, str] | None:
    """(owner, repo, version) from a GitHub release URL, or None if
    release_url is missing or doesn't match that shape at all. release_url
    is an opaque attribute set by whatever integration backs an update
    entity, not guaranteed to look like a GitHub release URL at all, so a
    non-match is expected/normal, never an error.

    The version itself is normalized the same way semver.py already does
    (strip_version_prefix, shared rather than duplicated), so a release
    tagged "v1.2.3" and a human-typed "1.2.3" land on the exact same
    community-votes path either way. community-votes' own process-vote.yml
    normalizes the same way independently (a separate repo, can't literally
    share this code); keep both in sync if this rule ever changes."""
    if not release_url:
        return None
    match = _RELEASE_URL_RE.match(release_url)
    if not match:
        return None
    return match.group(1), match.group(2), strip_version_prefix(match.group(3))


def extract_blueprint_identity(source_url: str | None) -> tuple[str, str, str] | None:
    """(owner, repo, path-within-repo) from a blueprint's own source_url, or
    None if it's missing or doesn't match a github.com blob URL at all --
    not every blueprint author sets source_url (see
    device_identity.py's async_spook_blueprint_info), and nothing requires
    the ones that do to point at GitHub specifically."""
    if not source_url:
        return None
    match = _BLUEPRINT_URL_RE.match(source_url)
    if not match:
        return None
    return match.group(1), match.group(2), match.group(3)


# Core, Supervisor and OS have ordinary GitHub release URLs too, so without
# this fixed entity_id map they would match the generic HACS shape and land
# under votes/hacs/ instead of votes/home-assistant/<core|supervisor|os>/.
_HOME_ASSISTANT_COMPONENT_BY_ENTITY_ID = {
    "update.home_assistant_core_update": "core",
    "update.home_assistant_supervisor_update": "supervisor",
    "update.home_assistant_operating_system_update": "os",
}

# ESPHome's native release_url is always "https://esphome.io/changelog/" (with
# or without a version suffix), never a GitHub URL and never tied to the
# version in question, the same "always current" problem Core has. Matched by
# URL, because ESPHome device entity_ids are unpredictable.
_ESPHOME_CHANGELOG_URL_RE = re.compile(r"^https?://esphome\.io/changelog/")

# ESPHome's calendar versions ("2026.12.0", "2026.11.3", betas like
# "2026.12.0b5", never a "v"). Anything else is left alone rather than linking
# a tag that may not exist.
_ESPHOME_BETA_SUFFIX_RE = re.compile(r"b\d+$")


def _is_esphome_calendar_version(version: str) -> bool:
    """semver.py's is_calendar_version plus the optional beta suffix above:
    the suffix is stripped and the shared check decides."""
    return is_calendar_version(_ESPHOME_BETA_SUFFIX_RE.sub("", version))


def corrected_release_url(entity_id: str, native_release_url: str | None, latest_version: str) -> str | None:
    """The release_url a Core or ESPHome update should use. Both natively
    report a fixed URL for the current release, which is wrong for a History
    entry, and Core's isn't a GitHub URL at all.

    Built from each project's GitHub releases, which use the version
    verbatim as the tag for stable and beta alike. Dev builds aren't tagged,
    so they keep native_release_url.

    OS and Supervisor already have version-specific GitHub URLs, so they,
    and every other entity, pass native_release_url through."""
    to_version = strip_version_prefix(latest_version)
    if native_release_url and _ESPHOME_CHANGELOG_URL_RE.match(native_release_url) and _is_esphome_calendar_version(to_version):
        return f"https://github.com/esphome/esphome/releases/tag/{to_version}"
    if _HOME_ASSISTANT_COMPONENT_BY_ENTITY_ID.get(entity_id) != "core" or ".dev" in to_version:
        return native_release_url
    return f"https://github.com/home-assistant/core/releases/tag/{to_version}"


class ResolvedIdentity(NamedTuple):
    """Everything the read side (community_verdict.py, which needs
    to_version_path and from_version) and the write side (community_vote.py,
    which needs the individual fields) need, computed once. Exactly one of
    component, owner_repo, device_manufacturer with device_model, or
    app_slug is set.

    Manufacturer and model stay separate because a model can contain "/"
    (such as "Hue white and color ambiance E26/E27/E14"). Joining them for
    the storage path is safe; splitting them back wouldn't be.

    A vote belongs to the exact jump (from_version to to_version), because
    skipping several releases is a different risk than a single step.
    from_version is only a key inside the shared per-destination file, never
    part of the path."""

    category: str
    to_version: str
    from_version: str
    component: str | None = None
    owner_repo: str | None = None
    device_manufacturer: str | None = None
    device_model: str | None = None
    app_slug: str | None = None
    # "owner/repo/path/to/file.yaml": blueprint category only. Kept as one
    # joined string, not separate owner/repo/path fields, since nothing else
    # here needs owner/repo on its own for this category (unlike hacs, where
    # owner_repo alone is also used to build vote_issue_body.py's "Owner/
    # repo" field and release_url's own owner/repo).
    blueprint_identity: str | None = None
    # The release_url this owner_repo and to_version came from (hacs only), so
    # vote_issue_body.py can link the release. Callers resolve the URL for this
    # exact version first, so it is never for another version, only sometimes
    # missing.
    release_url: str | None = None

    @property
    def jump_key(self) -> str:
        """One key identifying this exact jump, used by my_votes.py's store.
        "::" can't occur in a path segment, so keys can't collide."""
        return f"{self.to_version_path}::{self.from_version}"

    @property
    def to_version_path(self) -> str:
        if self.category == "home-assistant":
            return f"home-assistant/{self.component}/{self.to_version}"
        if self.category == "hacs":
            return f"hacs/{self.owner_repo}/{self.to_version}"
        if self.category == "devices":
            return f"devices/{self.device_manufacturer}/{self.device_model}/{self.to_version}"
        if self.category == "blueprint":
            return f"blueprint/{self.blueprint_identity}/{self.to_version}"
        return f"apps/{self.app_slug}/{self.to_version}"


def resolve_identity(
    entity_id: str,
    release_url: str | None,
    latest_version: str,
    installed_version: str,
    *,
    is_hacs_entity: bool = False,
    device_manufacturer: str | None = None,
    device_model: str | None = None,
    app_slug: str | None = None,
    blueprint_source_url: str | None = None,
) -> ResolvedIdentity | None:
    """Which category this entity belongs under, plus its identity fields,
    or None if it can't be identified.

    Core, Supervisor and OS are checked first by fixed entity_id (see
    _HOME_ASSISTANT_COMPONENT_BY_ENTITY_ID) and use latest_version directly,
    so their release_url doesn't matter.

    installed_version is normalized like latest_version
    (strip_version_prefix), so a stray "v" doesn't split one jump into two.
    Callers filter out a missing installed_version first.

    is_hacs_entity, the device fields, app_slug and blueprint_source_url are
    resolved by device_identity.py, because they need hass.

    is_hacs_entity gates the HACS branch, because a GitHub release_url alone
    doesn't make an entity HACS-installed (ESPHome sets one too).

    Only vendor-issued firmware that is the same under any integration
    (Zigbee, Z-Wave) gets a manufacturer and model; device_identity.py keeps
    self-compiled firmware such as ESPHome out."""
    from_version = strip_version_prefix(installed_version)
    component = _HOME_ASSISTANT_COMPONENT_BY_ENTITY_ID.get(entity_id)
    if component is not None:
        to_version = strip_version_prefix(latest_version)
        # Core's native release_url always points at the latest release;
        # corrected_release_url knows which entities need fixing.
        return ResolvedIdentity(
            "home-assistant",
            to_version,
            from_version,
            component=component,
            release_url=corrected_release_url(entity_id, release_url, latest_version),
        )

    identity = extract_hacs_identity(release_url) if is_hacs_entity else None
    if identity is not None:
        owner, repo, _url_version = identity
        # latest_version, not the tag in release_url, because a HACS
        # release_url can point at the newest release while an older History
        # entry is resolved. release_url only supplies owner/repo, and is
        # stored for callers that matched it to this version.
        return ResolvedIdentity(
            "hacs",
            strip_version_prefix(latest_version),
            from_version,
            owner_repo=f"{owner}/{repo}",
            release_url=release_url,
        )

    blueprint_identity = extract_blueprint_identity(blueprint_source_url)
    if blueprint_identity is not None:
        owner, repo, path = blueprint_identity
        # Spook's own content-fingerprint versions (see
        # device_identity.py's async_spook_blueprint_info) are already bare
        # hex, never "v"-prefixed. strip_version_prefix is a no-op for
        # them, applied anyway for the same reason every other category
        # applies it: consistency, not because this category specifically
        # needs it.
        return ResolvedIdentity(
            "blueprint",
            strip_version_prefix(latest_version),
            from_version,
            blueprint_identity=f"{owner}/{repo}/{path}",
        )

    if device_manufacturer is not None and device_model is not None:
        return ResolvedIdentity(
            "devices",
            strip_version_prefix(latest_version),
            from_version,
            device_manufacturer=device_manufacturer,
            device_model=device_model,
        )

    if app_slug is not None:
        return ResolvedIdentity("apps", strip_version_prefix(latest_version), from_version, app_slug=app_slug)

    return None
