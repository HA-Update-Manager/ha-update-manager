"""Pure logic for auto-install's "announce, don't just install" behaviour.
No `homeassistant` imports, following the same pure-logic-first pattern as
semver.py/staging.py
-- independently testable, and importable via the same importlib trick the
existing tests use, bypassing pytest-homeassistant-custom-component.

An update reaching "ready" (staging.py) with auto-install enabled for its
size (small/medium/large, see semver.py) doesn't get installed immediately:
it's announced first, with a fixed, cancellable wait before
install_manager.py actually calls `update.install`. This module only
decides *what should happen right now* for one entity; it owns no state
and does no I/O itself.
"""
from __future__ import annotations

from datetime import datetime, timedelta
from typing import TYPE_CHECKING, Literal, NamedTuple

if TYPE_CHECKING:
    # Only used in a type annotation; guarded so this module (like
    # staging.py/semver.py) can be loaded standalone via importlib for plain-
    # pytest testing, without needing package-relative imports to resolve.
    from .semver import Size

AnnouncementAction = Literal["none", "announce", "execute", "remove"]
AutoInstallReason = Literal["rules", "trusted_voter", "whitelist"]

# A flapping entity (removed and recreated, or anything else that clears
# `existing`) could otherwise be announced again every time it becomes
# eligible. An internal safety margin, not a setting.
RE_ANNOUNCE_COOLDOWN = timedelta(minutes=2)


class AutoInstallRules(NamedTuple):
    small_auto_install: bool
    medium_auto_install: bool
    large_auto_install: bool
    announce_wait: timedelta
    # None = feature off entirely (the default). Only ever consulted once
    # EVENT_ANNOUNCED has actually fired, same window a person gets to
    # cancel by hand. decide_action itself has no notion of this at all.
    ai_safety_check_entity_id: str | None = None


class AutoInstallContext(NamedTuple):
    """Why and when an auto-install was dispatched, carried through to the
    install log entry. Built in install_manager.py's _async_execute and
    passed through rollout_manager.py's queue for Zigbee-paced installs."""

    to_version: str
    reason: AutoInstallReason
    trusted_voter_usernames: list[str]  # only non-empty for that reason
    announced_at: datetime | None  # None only if somehow executed with no announcement on record


def size_auto_install_enabled(size: Size, rules: AutoInstallRules) -> bool:
    return {
        "small": rules.small_auto_install,
        "medium": rules.medium_auto_install,
        "large": rules.large_auto_install,
    }[size]


def effective_auto_install_state(
    *,
    status: str,
    size_enabled: bool,
    auto_install_excluded: bool,
    trusted_vote: str | None,
    community_problematic_count: int = 0,
    auto_install_whitelisted: bool = False,
    native_auto_update: bool = False,
) -> tuple[bool, bool, AutoInstallReason | None]:
    """(is_ready, auto_install_enabled, reason) after applying (a)
    auto_install_whitelisted, the "always auto-update" override, (b) the
    trusted voters' aggregated verdict for this exact version (see
    community_verdict.async_get_verdict), and (c) the crowd's problematic
    count.

    auto_install_excluded (Core, Supervisor, OS and anything the user
    excluded) and an explicit skip are hard gates: no override or trusted
    vote gets past them, because a direct user decision outranks an indirect
    setting. An entity is never both excluded and whitelisted.

    native_auto_update (HA's own per-entity "Auto update") is a hard gate
    too, because HA installs it itself and ours would race it. It never
    counts as manual action either. `installable` stays install_manager.py's
    separate gate.

    auto_install_whitelisted comes next and outranks trusted votes: it is a
    standing choice for this entity and installs as soon as something is
    available (#10), skipping size, votes and problematic count.

    Otherwise a trusted "healthy" vote overrides both the size toggle and
    the wait, even when others reported problems, because trusting someone
    should count for something.

    Without that override, any problematic vote at all blocks auto-install,
    with no quorum, since caution is the safe direction. A trusted voter's
    problematic vote is already part of that count. None of this changes how
    decide_action sequences announce and execute, except the whitelist (see
    its `instant`)."""
    is_ready = status == "ready"
    if auto_install_excluded or native_auto_update or status == "skipped":
        return is_ready, False, None
    if auto_install_whitelisted:
        return True, True, "whitelist"
    if trusted_vote == "healthy":
        return True, True, "trusted_voter"
    if community_blocks_auto_install(trusted_vote, community_problematic_count, auto_install_whitelisted):
        return is_ready, False, None
    return is_ready, size_enabled, ("rules" if size_enabled else None)


def community_blocks_auto_install(
    trusted_vote: str | None, community_problematic_count: int, auto_install_whitelisted: bool
) -> bool:
    """Whether the community alone would block auto-install for this
    version, with the same whitelist, trusted-healthy, problematic-count
    precedence as effective_auto_install_state. coordinator.py exposes it to
    the panel as held_back_by_community, so the panel doesn't duplicate the
    logic."""
    if auto_install_whitelisted:
        return False
    if trusted_vote == "healthy":
        return False
    return community_problematic_count > 0


def needs_manual_action(
    *,
    status: str,
    version_size: Size,
    auto_install_excluded: bool,
    trusted_vote: str | None,
    community_problematic_count: int,
    rules: AutoInstallRules,
    master_enabled: bool,
    auto_install_whitelisted: bool = False,
    native_auto_update: bool = False,
) -> bool:
    """True for a "ready" update that won't be auto-installed, so it waits
    for a manual Install. Used by install_manager.py's
    needs_manual_action_entity_ids, the NeedsManualAction sensor and the
    "needs manual install" notification.

    Reuses effective_auto_install_state plus the master pause switch: while
    paused every ready update needs manual action. Callers already pass only
    installable updates.

    native_auto_update returns False first, because HA is already installing
    it."""
    if native_auto_update:
        return False
    if status != "ready":
        return False
    size_enabled = size_auto_install_enabled(version_size, rules)
    _is_ready, auto_install_enabled, _reason = effective_auto_install_state(
        status=status,
        size_enabled=size_enabled,
        auto_install_excluded=auto_install_excluded,
        trusted_vote=trusted_vote,
        community_problematic_count=community_problematic_count,
        auto_install_whitelisted=auto_install_whitelisted,
    )
    return not (auto_install_enabled and master_enabled)


class PendingAnnouncement(NamedTuple):
    entity_id: str
    to_version: str
    announced_at: datetime
    execute_at: datetime


def decide_action(
    *,
    is_ready: bool,
    auto_install_enabled: bool,
    master_enabled: bool,
    installable: bool,
    existing: PendingAnnouncement | None,
    cancelled_to_version: str | None,
    # str | None, not plain str: a caller's own cache lookup can come back
    # empty (an entity postponed for a too-old HA Core version, then
    # dropped from the cache entirely, see install_manager.py's own
    # _async_evaluate_one), and this is only ever compared against for
    # equality below, never dereferenced as a real version string.
    current_to_version: str | None,
    now: datetime,
    announce_wait: timedelta,
    instant: bool = False,
    last_announced: tuple[str, datetime] | None = None,
) -> AnnouncementAction:
    """What should happen right now to this entity's pending-install
    announcement?

    - "announce": start a new cancellable countdown. - "execute": the
      countdown elapsed uncancelled, install now. - "remove": an
      announcement no longer applies (rule turned off, update changed or
      gone, or this version was cancelled), so clear it. - "none": nothing
      to do.

    The announcement only starts once staging reports "ready", so the total
    time is simply the wait plus the announce period, and a waiting update
    never shows a countdown.

    `instant` (only for a whitelisted entity) skips straight to "execute"
    once ready, with no announcement. A cancel for this exact version still
    wins, and an `existing` record from install_manager.py's failure backoff
    is still respected.

    `announce_wait <= timedelta(0)` also skips the announcement (#19), for
    users who want no cancel window at all.

    master_enabled is its own parameter: while paused an existing
    announcement is frozen ("none") rather than removed, so resuming
    continues the same countdown. A real change in auto_install_enabled
    still removes it.

    `last_announced` ((to_version, announced_at) of the latest announcement,
    kept by the caller after `existing` is cleared) prevents announcing the
    same version again within RE_ANNOUNCE_COOLDOWN. It only suppresses a
    fresh "announce"."""
    if not master_enabled:
        return "none"

    if not is_ready or not auto_install_enabled or not installable:
        return "remove" if existing is not None else "none"

    if cancelled_to_version is not None and cancelled_to_version == current_to_version:
        # The user cancelled this target version; stay quiet until a newer
        # version appears.
        return "remove" if existing is not None else "none"

    # An existing announcement governs even for an instant entity, because
    # install_manager.py's failure backoff writes one there. Checked before
    # instant, so a failed whitelisted entity respects its backoff.
    if existing is not None:
        if existing.to_version != current_to_version:
            # The pending update changed under the announcement (a newer
            # version appeared), so clear it; a fresh announce follows on the
            # next check.
            return "remove"
        return "execute" if now >= existing.execute_at else "none"

    if instant or announce_wait <= timedelta(0):
        return "execute"

    if (
        last_announced is not None
        and last_announced[0] == current_to_version
        and now - last_announced[1] < RE_ANNOUNCE_COOLDOWN
    ):
        return "none"

    return "announce"


def start_announcement(
    entity_id: str,
    to_version: str,
    anchor: datetime,
    announce_wait: timedelta,
) -> PendingAnnouncement:
    """A new countdown from `anchor`, the moment this version became ready
    (coordinator.py's ready_since). Only called when an announcement is
    created; install_manager.py updates an existing one's execute_at with
    `_replace`, so announced_at isn't re-anchored."""
    return PendingAnnouncement(
        entity_id=entity_id,
        to_version=to_version,
        announced_at=anchor,
        execute_at=anchor + announce_wait,
    )
