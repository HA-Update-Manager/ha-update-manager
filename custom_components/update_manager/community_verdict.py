"""Reads, never writes, the community verdict for an update entity from
https://github.com/HA-Update-Manager/community-votes.

Identity resolution lives in hacs_identity.py's resolve_identity and
device_identity.py's resolve_full_identity.

The cache is time-based, because a version's vote count can keep changing
while it is pending.

A vote belongs to an exact jump (from_version to to_version).
community-votes stores every jump to one to_version in one file
(votes/<category>/.../<to_version>.json, {"jumps": {"<from_version>":
{"votes": {...}, "verdict": {...}}}}), so every read goes through one fetch,
_fetch_to_version_json, followed by pure extraction."""
from __future__ import annotations

import logging
from datetime import timedelta
from typing import Any

from homeassistant.core import HomeAssistant

# async_fetch_verdict_uncached's empty result, (verdict, other_jumps,
# trusted_vote, trusted_voters_matched, problematic_reasons, my_reason,
# my_live_verdict, fetch_ok), shared with websocket_api.py so the two can't
# drift.
#
# fetch_ok is False because this is also returned on a fetch failure, where a
# missing vote must not count as confirmed gone. A successful empty fetch
# builds its own tuple with fetch_ok=True.
EMPTY_VERDICT_RESULT: tuple[Any, ...] = (None, [], None, [], [], None, None, False)
from homeassistant.helpers.storage import Store
from homeassistant.util import dt as dt_util

from .community_verdict_payload import (
    my_problematic_reason_from_payload,
    my_vote_from_payload,
    other_jumps_from_payload,
    problematic_reasons_from_payload,
    trusted_vote_from_payload,
    verdict_from_payload,
)
from .cache_freshness import is_cache_fresh
from .community_votes_api import async_fetch_public_json
from .const import DOMAIN
from .device_identity import resolve_full_identity
from .entity_rename import relabel_key
from .hacs_identity import ResolvedIdentity

_LOGGER = logging.getLogger(__name__)

STORAGE_VERSION = 1
STORAGE_KEY = f"{DOMAIN}_community_verdict"

VOTES_REPO_RAW_BASE = "https://raw.githubusercontent.com/HA-Update-Manager/community-votes/main"

# Applies to every outcome (found, not-yet-rated, or unidentifiable) so a
# fresh vote or an updated count is noticed within an hour without refetching
# on every single ~15-minute coordinator refresh tick either.
_REFRESH_INTERVAL = timedelta(hours=1)


async def _fetch_to_version_json(hass: HomeAssistant, to_version_path: str) -> dict[str, Any] | None:
    """The whole payload for a destination version: every rated jump and
    every voter's entry. The other functions extract from it with
    community_verdict_payload.py.

    A "hacs" path first tries community-votes' coming "marketplace" category
    and falls back to "hacs" on a 404, so the planned migration needs no new
    release here."""
    if to_version_path.startswith("hacs/"):
        marketplace_path = "marketplace/" + to_version_path[len("hacs/") :]
        marketplace_payload = await async_fetch_public_json(hass, f"{VOTES_REPO_RAW_BASE}/votes/{marketplace_path}.json")
        if marketplace_payload is not None:
            return marketplace_payload
    return await async_fetch_public_json(hass, f"{VOTES_REPO_RAW_BASE}/votes/{to_version_path}.json")


async def async_fetch_vote_for_jump_key(
    hass: HomeAssistant, to_version_path: str, from_version: str, username: str
) -> str | None:
    """my_vote_from_payload by to_version_path and from_version, for
    reconciling every remembered vote from the refresh button, where only
    the jump_key is known. Raises on a fetch failure, so the caller can tell
    "couldn't check" from "no vote"."""
    payload = await _fetch_to_version_json(hass, to_version_path)
    return my_vote_from_payload(payload, from_version, username)


async def async_fetch_my_vote(hass: HomeAssistant, identity: ResolvedIdentity, username: str) -> str | None:
    """Your own vote for this exact identity and jump, from community-votes
    itself, so votes cast before my_votes.py existed show too. None on a 404
    or any failure, since it is only an enrichment."""
    try:
        return await async_fetch_vote_for_jump_key(hass, identity.to_version_path, identity.from_version, username)
    except Exception:
        _LOGGER.debug("Couldn't fetch %s's own vote for %s", username, identity.to_version_path, exc_info=True)
        return None


class CommunityVerdictManager:
    def __init__(self, hass: HomeAssistant) -> None:
        self.hass = hass
        self._store: Store[dict[str, dict[str, Any]]] = Store(hass, STORAGE_VERSION, STORAGE_KEY)
        # entity_id -> {"to_version", "from_version", "verdict",
        # "trusted_vote", "trusted_voters_matched", "fetched_at"}.
        # Re-fetched whenever latest_version OR installed_version changes
        # (same as available_since) OR the cached record is simply older
        # than _REFRESH_INTERVAL, whichever comes first.
        self._cache: dict[str, dict[str, Any]] = {}
        # Empty by default (see const.py's CONF_TRUSTED_VOTERS); a list, so
        # several people can be trusted.
        self._trusted_voters: list[str] = []

    async def async_load(self) -> None:
        self._cache = await self._store.async_load() or {}

    def set_trusted_voters(self, usernames: list[str]) -> None:
        self._trusted_voters = usernames

    @property
    def trusted_voters(self) -> list[str]:
        """The configured trusted voters, kept here as the single source."""
        return list(self._trusted_voters)

    def _cached_record(self, entity_id: str, to_version: str, from_version: str) -> dict[str, Any] | None:
        """The cached record for entity_id, or None when never looked up or
        for a different jump, so an old jump's data is never applied to a
        new one."""
        record = self._cache.get(entity_id)
        if not record or record.get("to_version") != to_version or record.get("from_version") != from_version:
            return None
        return record

    def peek_cached_verdict(self, entity_id: str, to_version: str, from_version: str) -> dict[str, Any] | None:
        """No fetch: the last known verdict for this entity's exact jump, or
        None. The coordinator uses this immediately and refreshes in the
        background, because the verdict never gates staging."""
        record = self._cached_record(entity_id, to_version, from_version)
        return record.get("verdict") if record else None

    def peek_cached_trusted_vote(
        self, entity_id: str, to_version: str, from_version: str
    ) -> tuple[str | None, list[str]]:
        """Same reasoning/shape as peek_cached_verdict, for the trusted-
        voters' own already-aggregated verdict instead: (verdict, which
        usernames' votes produced it). (None, []) if never looked up, no
        trusted voter is configured at all, or the cached record is for a
        different jump than requested."""
        record = self._cached_record(entity_id, to_version, from_version)
        if not record:
            return None, []
        return record.get("trusted_vote"), record.get("trusted_voters_matched", [])

    def _fresh_cached(self, entity_id: str, to_version: str, from_version: str) -> tuple[bool, Any]:
        record = self._cached_record(entity_id, to_version, from_version)
        if record is None or not is_cache_fresh(record.get("fetched_at"), _REFRESH_INTERVAL):
            return False, None
        return True, record.get("verdict")

    async def _async_remember(
        self,
        entity_id: str,
        to_version: str,
        from_version: str,
        verdict: dict[str, Any] | None,
        trusted_vote: str | None = None,
        trusted_voters_matched: list[str] | None = None,
    ) -> None:
        self._cache[entity_id] = {
            "to_version": to_version,
            "from_version": from_version,
            "verdict": verdict,
            "trusted_vote": trusted_vote,
            "trusted_voters_matched": trusted_voters_matched or [],
            "fetched_at": dt_util.utcnow().isoformat(),
        }
        # A delayed save is enough: a lost write only costs one refetch.
        self._store.async_delay_save(lambda: self._cache, 1.0)

    def async_rename_entity(self, old_entity_id: str, new_entity_id: str) -> None:
        """Moves this entity's cached verdict after a registry rename,
        synchronously from the listener (see staging_skip.py's
        async_rename_entity, #28). The save is still delayed."""
        if relabel_key(self._cache, old_entity_id, new_entity_id) is None:
            return
        self._store.async_delay_save(lambda: self._cache, 1.0)

    async def async_get_verdict(
        self,
        entity_id: str,
        release_url: str | None,
        latest_version: str,
        installed_version: str | None,
        *,
        force: bool = False,
    ) -> dict[str, Any] | None:
        # No installed_version yet: there is no jump to identify.
        if installed_version is None:
            return None

        # force=True always fetches live, for the panel's refresh button.
        if not force:
            is_fresh, cached_verdict = self._fresh_cached(entity_id, latest_version, installed_version)
            if is_fresh:
                return cached_verdict

        identity = await resolve_full_identity(self.hass, entity_id, release_url, latest_version, installed_version)
        if identity is None:
            await self._async_remember(entity_id, latest_version, installed_version, None)
            return None

        try:
            payload = await _fetch_to_version_json(self.hass, identity.to_version_path)
        except Exception:
            # Transient (timeout, 5xx, DNS hiccup): logged, not surfaced as a
            # visible error. Falls back to whatever was last known for this
            # entity (even a stale record, so a badge doesn't flash on and
            # off just because one fetch hiccupped) instead of blanking it.
            _LOGGER.debug("Couldn't fetch community verdict for %s", entity_id, exc_info=True)
            record = self._cached_record(entity_id, identity.to_version, identity.from_version)
            return record.get("verdict") if record else None

        # One fetch gives both the aggregate verdict and the trusted-voter
        # check.
        verdict = verdict_from_payload(payload, identity.from_version)
        trusted_vote, trusted_voters_matched = trusted_vote_from_payload(
            payload, identity.from_version, self._trusted_voters
        )
        await self._async_remember(
            entity_id, identity.to_version, identity.from_version, verdict, trusted_vote, trusted_voters_matched
        )
        return verdict


async def async_fetch_verdict_uncached(
    hass: HomeAssistant,
    identity: ResolvedIdentity,
    trusted_voters: list[str] | None = None,
    username: str | None = None,
) -> tuple[
    dict[str, Any] | None,
    list[dict[str, Any]],
    str | None,
    list[str],
    list[dict[str, Any]],
    dict[str, Any] | None,
    str | None,
    bool,
]:
    """An uncached lookup for an already resolved identity, which may not be
    the entity's current pending jump (for example a History entry). It
    bypasses the per-entity cache so a historical lookup can't overwrite the
    badge's entry. A rare, user-initiated call, so no caching.

    Returns (my jump's verdict, other jumps to the same destination, trusted
    vote, trusted voters matched, other problematic voters' reasons, my
    problematic reason, my live verdict, whether the fetch succeeded), all
    from one fetch. my_live_verdict and fetch_ok let the verdict_for_version
    handler check my_votes.py's record against live data.

    `username` is used to exclude your own entry, find my_reason directly
    and check my_live_verdict. Both trusted_voters and username are
    optional."""
    try:
        payload = await _fetch_to_version_json(hass, identity.to_version_path)
    except Exception:
        _LOGGER.debug("Couldn't fetch community verdict for %s", identity.to_version_path, exc_info=True)
        return EMPTY_VERDICT_RESULT
    trusted_vote, trusted_voters_matched = trusted_vote_from_payload(
        payload, identity.from_version, trusted_voters or []
    )
    # The caller is left out of trusted_voters_matched so the dialog doesn't
    # name them twice; my_verdict already shows their vote. coordinator.py's
    # quorum still counts it.
    if username and username in trusted_voters_matched:
        trusted_voters_matched = [voter for voter in trusted_voters_matched if voter != username]
    return (
        verdict_from_payload(payload, identity.from_version),
        other_jumps_from_payload(payload, identity.from_version),
        trusted_vote,
        trusted_voters_matched,
        problematic_reasons_from_payload(payload, identity.from_version, exclude_username=username),
        my_problematic_reason_from_payload(payload, identity.from_version, username),
        my_vote_from_payload(payload, identity.from_version, username) if username else None,
        True,
    )
