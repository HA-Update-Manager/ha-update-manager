"""Version-size classification: how large is the jump between two versions,
small, medium or large?

Kept free of homeassistant imports so it can be unit tested."""
from __future__ import annotations

import re
from typing import Literal, NamedTuple

# Generic sizes rather than semver terms, so semver, calendar versions and
# commit hashes can each map onto them. There is no "unknown": anything that
# can't be placed (an unrecognised shape, a downgrade, an identical version) is
# "large", the conservative default.
Size = Literal["small", "medium", "large"]

_SIZE_RANK: dict[Size, int] = {"small": 0, "medium": 1, "large": 2}


def size_rank(size: Size) -> int:
    """A comparable order for Size, so coordinator.py can tell whether a
    jump is now bigger than anything seen since the last install (#17)."""
    return _SIZE_RANK[size]


def is_new_pending_episode(stored_version: str, new_version: str, *, known_prerelease: bool = False) -> bool:
    """True if the step from `stored_version` (the previous pending target,
    not the installed version) to `new_version` is itself "large", which
    earns a fresh wait (for example two unrelated major releases). Smaller
    escalations are handled by coordinator.py's own check, because comparing
    ranks here brought back the original #17 problem."""
    step_size = classify_version_size(stored_version, new_version, known_prerelease=known_prerelease)
    return step_size == "large"

# Strict semver: major.minor.patch as plain non-negative integers without
# leading zeros, with an optional pre-release (-foo.1) or build suffix
# (+build.5, or "_" as Hue firmware uses, for example "2.44.0_hBB3C188"). The
# suffix is ignored for size, so a pre-release of a new major is still "large".
_SEMVER_RE = re.compile(
    r"^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)"
    r"(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?"
    r"(?:[+_][0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$"
)

# Calendar versioning such as "2026.7.1", recognised by shape. It also matches
# _SEMVER_RE but a new year isn't a breaking change, so it gets its own
# category. The month may be zero-padded ("07").
_CALENDAR_VERSION_RE = re.compile(r"^20\d{2}\.(?:0[1-9]|[1-9]|1[0-2])\.\d+$")

# A short or full git commit hash, for example HACS tracking a repository by
# commit. 6 to 40 characters, because git lengthens abbreviations as needed,
# with at least one a-f letter so a numeric build counter doesn't match.
_GIT_COMMIT_RE = re.compile(r"^(?=.*[a-fA-F])[0-9a-fA-F]{6,40}$")

# Exactly major.minor, for projects that only report two numbers (for example
# "18.0" to "18.1").
_SHORT_SEMVER_RE = re.compile(
    r"^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)"
    r"(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?"
    r"(?:[+_][0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$"
)

# major.minor.patch.hotfix, a fourth number some projects use for a hotfix (for
# example "0.5.9.1"), unlike a build-metadata suffix.
_EXTENDED_SEMVER_RE = re.compile(
    r"^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)"
    r"(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?"
    r"(?:[+_][0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$"
)


# A pre-release target counts as "large" however small the jump looks, because
# it hasn't had a release's exposure. Only known words match, since a suffix
# like "-hotfix.1" isn't less tested.
_PRERELEASE_KEYWORDS = frozenset({"alpha", "beta", "rc", "dev", "pre", "preview", "nightly", "test"})

# "test" is included because a real HACS repository uses it ("6.0.10-test8").
# The exact match below means "-testing8" doesn't count, just as "premium"
# doesn't match "pre".

# Found by review: a plain str.startswith(_PRERELEASE_KEYWORDS) check
# against the identifier also matched ordinary words that merely begin with
# one of these short keywords ("premium", "development", "precompiled",
# "devkit"), none of which are actually pre-releases. is_prerelease_version
# below instead matches this against only the identifier's own leading run
# of letters, exactly, once any trailing digits (the common "beta1"/"rc2"
# counter suffix) are stripped off first.
_LEADING_LETTERS_RE = re.compile(r"^[a-z]+")


def is_prerelease_version(version: str) -> bool:
    """True if version's own semver pre-release identifier (the segment
    right after the first "-", before any "+build" metadata, and only its
    first dot-separated part) has a leading run of letters that is, exactly,
    case-insensitively, one of _PRERELEASE_KEYWORDS: "beta.2"/"beta1"/"RC1"
    all match, but "hotfix.1" (not a known keyword at all) and
    "premium.1"/"devkit.3" (only sharing a prefix with one) don't.
    Only catches what the version string itself hints at; a GitHub release
    flagged prerelease with no such hint in its tag at all is invisible to
    this, see classify_version_size's own known_prerelease parameter for
    the other, opportunistic way that gets caught."""
    candidate = strip_version_prefix(str(version))
    _, _, suffix = candidate.partition("-")
    if not suffix:
        return False
    identifier = suffix.split("+", 1)[0].split(".", 1)[0].lower()
    match = _LEADING_LETTERS_RE.match(identifier)
    return match is not None and match.group(0) in _PRERELEASE_KEYWORDS


class ParsedVersion(NamedTuple):
    major: int
    minor: int
    patch: int
    # Only ever non-zero for an extended, four-component semver version
    # (is_extended_semver_version, e.g. the "1" in "0.5.9.1"). Defaults to
    # 0 so every other parser here keeps constructing a plain 3-arg
    # ParsedVersion unchanged, and still compares/orders exactly like a
    # plain 3-tuple did before this field existed.
    hotfix: int = 0


_V_PREFIX_RE = re.compile(r"^[vV](\d.*)$")


def strip_version_prefix(version: str) -> str:
    """Trims whitespace and a leading "v"/"V" immediately before a digit
    (e.g. "v1.2.3"), shared by every shape check/parser below so a version
    only ever needs to be normalized once, the same way regardless of which
    scheme it turns out to match. Only a v/V directly before a digit counts
    as a version-tag prefix, not e.g. a real version that happens to start
    with a word beginning in v (a "v"-then-non-digit fails every shape
    regex below either way, so this was always behaviorally equivalent for
    every call site here; made explicit so hacs_identity.py's own,
    previously-duplicated version of this same rule can reuse it directly
    instead of drifting out of sync)."""
    candidate = str(version).strip()
    match = _V_PREFIX_RE.match(candidate)
    return match.group(1) if match else candidate


_BUILD_METADATA_SPLIT_RE = re.compile(r"[+_]")


def _strip_build_metadata(core: str) -> str:
    """The numeric core with any build-metadata suffix (after a "+" or,
    same treatment, a "_", see _SEMVER_RE's own comment on why) cut off.
    Shared by every parser below so the "+"/"_" equivalence only needs to
    be expressed once."""
    return _BUILD_METADATA_SPLIT_RE.split(core, maxsplit=1)[0]


def parse_semver(version: str) -> ParsedVersion | None:
    """The major.minor.patch core of a strict semver version, ignoring any
    suffix. None, never a guess, for anything else, including calendar
    versions (see is_calendar_version)."""
    candidate = strip_version_prefix(version)
    if not _SEMVER_RE.match(candidate):
        return None
    core = _strip_build_metadata(candidate.split("-", 1)[0])
    major, minor, patch = (int(part) for part in core.split("."))
    return ParsedVersion(major, minor, patch)


def is_calendar_version(version: str) -> bool:
    """True for calendar-shaped YYYY.M.P versions such as "2026.7.1",
    checked separately from parse_semver because a calendar version is also
    valid semver; this is what keeps it from being treated as one."""
    return bool(_CALENDAR_VERSION_RE.match(strip_version_prefix(version)))


def is_git_commit_version(version: str) -> bool:
    """True for something shaped like a git commit hash (e.g. HACS tracking
    a repo by commit rather than a release tag)."""
    return bool(_GIT_COMMIT_RE.match(str(version).strip()))


def is_short_semver_version(version: str) -> bool:
    """True for a two-part major.minor version such as "18.1". The "$"
    anchor means a three-part version never matches."""
    return bool(_SHORT_SEMVER_RE.match(strip_version_prefix(version)))


def is_extended_semver_version(version: str) -> bool:
    """True for a four-component major.minor.patch.hotfix version, e.g.
    "0.5.9.1", checked independently of parse_semver, same reasoning as
    is_short_semver_version above. The trailing "$" anchor means a version
    with only three components (plain strict semver) never matches this
    too, same non-ambiguity between the two shapes."""
    return bool(_EXTENDED_SEMVER_RE.match(strip_version_prefix(version)))


def _parse_calendar(version: str) -> ParsedVersion:
    """Parses a calendar version into parse_semver's shape, so the
    comparison below can be reused. Assumes is_calendar_version already
    matched."""
    candidate = strip_version_prefix(version)
    year, month, patch = (int(part) for part in candidate.split("."))
    return ParsedVersion(year, month, patch)


def _parse_short_semver(version: str) -> ParsedVersion:
    """Parses a major.minor version into parse_semver's shape with patch 0.
    Assumes is_short_semver_version already matched."""
    candidate = strip_version_prefix(version)
    core = _strip_build_metadata(candidate.split("-", 1)[0])
    major, minor = (int(part) for part in core.split("."))
    return ParsedVersion(major, minor, 0)


def _parse_semver_or_short(version: str) -> ParsedVersion | None:
    """Strict semver, else the two-part form with patch 0, else None, so a
    mixed pair such as "0.36.2" to "0.37" compares like any other."""
    parsed = parse_semver(version)
    if parsed is not None:
        return parsed
    return _parse_short_semver(version) if is_short_semver_version(version) else None


def _parse_major_minor_patch_hotfix(version: str) -> ParsedVersion | None:
    """(major, minor, patch, hotfix) for short semver/strict semver (via
    _parse_semver_or_short above, hotfix implicitly 0 same as ParsedVersion's
    own default) or extended semver (is_extended_semver_version, the real
    fourth component), as one shared ParsedVersion so classify_version_size's
    own comparison below never needs to know how many trailing components
    either side actually had, the same "a missing component defaults to 0"
    reasoning _parse_semver_or_short already applies between short and
    strict semver. None for anything matching none of these three shapes."""
    normal = _parse_semver_or_short(version)
    if normal is not None:
        return normal
    if not is_extended_semver_version(version):
        return None
    candidate = strip_version_prefix(version)
    core = _strip_build_metadata(candidate.split("-", 1)[0])
    major, minor, patch, hotfix = (int(part) for part in core.split("."))
    return ParsedVersion(major, minor, patch, hotfix)


def classify_version_size(previous: str, current: str, *, known_prerelease: bool = False) -> Size:
    """Classify how big a change the jump from `previous` to `current` is.

    A pre-release `current` is always "large". It is recognised from the
    string (is_prerelease_version) or from `known_prerelease`, which
    coordinator.py passes from GitHub's prerelease flag. A pre-release with
    neither signal is classified by its numbers.

    When both sides use calendar versioning, a new month is "medium" and a
    patch is "small", but never "large": a new year is just another month in
    HA's release cadence.

    A commit hash on both sides is "medium": there is no order to tell from,
    but tracking by commit is deliberate.

    Two-part versions, mixed two- and three-part pairs (see
    _parse_semver_or_short) and four-part hotfix versions compare like
    semver: a major change is "large", a minor change "medium", anything
    below "small".

    Everything else is "large": an unrecognised side, only one side calendar
    or hash, identical versions, or a `current` that isn't newer (a rollback
    or re-announce)."""
    previous = str(previous)
    current = str(current)
    if known_prerelease or is_prerelease_version(current):
        return "large"
    prev_is_calendar = is_calendar_version(previous)
    curr_is_calendar = is_calendar_version(current)
    if prev_is_calendar and curr_is_calendar:
        prev = _parse_calendar(previous)
        curr = _parse_calendar(current)
        if curr <= prev:
            return "large"
        if curr.major != prev.major or curr.minor != prev.minor:
            return "medium"
        return "small"
    if prev_is_calendar or curr_is_calendar:
        return "large"

    prev_is_commit = is_git_commit_version(previous)
    curr_is_commit = is_git_commit_version(current)
    if prev_is_commit and curr_is_commit:
        return "large" if current == previous else "medium"
    if prev_is_commit or curr_is_commit:
        return "large"

    # Not reusing prev/curr from the calendar branch above: mypy infers a
    # variable's type from wherever it's first assigned in the function,
    # and that branch's own _parse_calendar always returns a real,
    # non-optional ParsedVersion, a different shape than
    # _parse_major_minor_patch_hotfix's own Optional return here.
    prev_hotfix = _parse_major_minor_patch_hotfix(previous)
    curr_hotfix = _parse_major_minor_patch_hotfix(current)
    if prev_hotfix is None or curr_hotfix is None:
        return "large"
    if curr_hotfix <= prev_hotfix:
        return "large"
    if curr_hotfix.major != prev_hotfix.major:
        return "large"
    if curr_hotfix.minor != prev_hotfix.minor:
        return "medium"
    return "small"


def ha_core_version_satisfies(current: str, required: str) -> bool:
    """True if `current` (Home Assistant Core's own running version,
    always calendar-style) is the same as or newer than `required` (a
    minimum HA version a repository's manifest demands, both HACS and
    its Marketplace successor only ever express this as a plain HA release
    version, see install_manager.py's own _postponed). True on anything
    that doesn't parse as a calendar version on either side: this is only
    ever used to decide whether a *known*-insufficient version has become
    sufficient without re-attempting a real install, never to block one
    that might otherwise be fine, so failing open (try again, worst case
    one wasted attempt re-confirms the same postponed state) beats failing
    closed (stuck postponed forever on a version string that doesn't
    parse)."""
    if not is_calendar_version(current) or not is_calendar_version(required):
        return True
    return _parse_calendar(current) >= _parse_calendar(required)


# HACS (a plain HacsException message wrapped in HomeAssistantError) and
# Marketplace (a MarketplaceError with translation_key) both raise this when a
# release needs a newer HA Core. Marketplace's translation_key is checked
# first; the regex is only for HACS, whose message is its own generated text.
_MARKETPLACE_MIN_HA_VERSION_KEY = "requires_newer_home_assistant"
_HACS_MIN_HA_VERSION_RE = re.compile(r"requires Home Assistant ([\d.]+) or newer", re.IGNORECASE)


def min_ha_version_required(exception: BaseException) -> str | None:
    """The minimum HA Core version a failed install's exception asks for, or
    None when the failure was about something else, or when
    ha_core_version_satisfies couldn't compare the version (such as
    "2026.11"). Such a version would never count as satisfied and cause
    endless retries, so the normal failure backoff handles it instead.

    Shared by the auto-install, manual-install and queued-install paths. A
    plain function so rollout_manager.py can use it without importing
    install_manager.py, which imports rollout_manager.py."""
    if getattr(exception, "translation_key", None) == _MARKETPLACE_MIN_HA_VERSION_KEY:
        placeholders = getattr(exception, "translation_placeholders", None) or {}
        version = placeholders.get("version")
    else:
        match = _HACS_MIN_HA_VERSION_RE.search(str(exception))
        version = match.group(1) if match else None
    return version if version and is_calendar_version(version) else None


# Marketplace's own one-time, per-admin "first-run warning" gate: until any
# admin opens its panel and accepts it, update.install fails with this
# translation_key for every context-less call (ours included), regardless
# of which update it's for. No min-version-style structured detail to
# extract here, just a reason to label this specific failure with a
# clearer message than the generic one.
_MARKETPLACE_WARNING_NOT_ACCEPTED_KEY = "warning_not_accepted"


def failure_reason_for(exception: BaseException) -> str | None:
    """The labelled reason for a failed install's "Failed updates"
    notification, or None for the generic case. Lives here for the same
    reason as min_ha_version_required: all three install paths share it, and
    rollout_manager.py can't import install_manager.py."""
    key = getattr(exception, "translation_key", None)
    return key if key == _MARKETPLACE_WARNING_NOT_ACCEPTED_KEY else None
