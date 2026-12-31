"""Remembers locally which community-votes jumps this instance has voted on,
and how. The aggregate isn't broken down by voter and lags behind a new
vote, so the verdict_for_version handler uses this to say "you and N
others"."""
from __future__ import annotations

from datetime import timedelta
from typing import Any, Literal

from homeassistant.core import HomeAssistant
from homeassistant.helpers.storage import Store
from homeassistant.util import dt as dt_util

from .const import DOMAIN
from .vote_freshness import is_vote_stale, stale_jump_keys

STORAGE_VERSION = 1
STORAGE_KEY = f"{DOMAIN}_my_votes"

Verdict = Literal["healthy", "problematic"]


class MyVotesManager:
    def __init__(self, hass: HomeAssistant) -> None:
        self.hass = hass
        self._store: Store[dict[str, dict[str, Any]]] = Store(hass, STORAGE_VERSION, STORAGE_KEY)
        # jump_key -> {"verdict": ..., "voted_at": <ISO timestamp>}. Keyed by
        # ResolvedIdentity.jump_key; an older key format simply misses once and
        # is refetched.
        #
        # voted_at tells a vote cast moments ago (not yet in the live data)
        # apart from one that has since been deleted on community-votes; only
        # the latter is ever forgotten.
        self._votes: dict[str, dict[str, Any]] = {}

    async def async_load(self) -> None:
        # Migrates old plain-verdict entries to the current shape once on load,
        # so every read can rely on it. A migrated entry has no voted_at and is
        # checked against live data on the next refresh.
        raw = await self._store.async_load() or {}
        self._votes = {
            jump_key: entry if isinstance(entry, dict) else {"verdict": entry, "voted_at": None}
            for jump_key, entry in raw.items()
        }

    def my_verdict(self, jump_key: str) -> Verdict | None:
        entry = self._votes.get(jump_key)
        return entry["verdict"] if entry else None

    def stale_jump_keys(self, grace_period: timedelta) -> list[str]:
        """Every remembered vote old enough to check against live data. A
        copy, not a live view, since the caller forgets some of them after
        an await."""
        return stale_jump_keys(self._votes, dt_util.utcnow(), grace_period)

    def is_stale(self, jump_key: str, grace_period: timedelta) -> bool:
        """True if this jump_key has a remembered vote old enough to check
        against live data (see vote_freshness.is_vote_stale). False when
        nothing is remembered."""
        entry = self._votes.get(jump_key)
        if entry is None:
            return False
        return is_vote_stale(entry.get("voted_at"), dt_util.utcnow(), grace_period)

    async def async_remember(self, jump_key: str, verdict: Verdict) -> None:
        self._votes[jump_key] = {"verdict": verdict, "voted_at": dt_util.utcnow().isoformat()}
        await self._store.async_save(self._votes)

    async def async_forget(self, jump_key: str) -> None:
        """Forgets a vote live data no longer confirms, so the panel offers
        the vote controls again."""
        if jump_key in self._votes:
            del self._votes[jump_key]
            await self._store.async_save(self._votes)

    async def async_forget_many(self, jump_keys: list[str]) -> None:
        """Like async_forget for each key, but with one save for the whole
        batch. No save when none of the keys are present."""
        removed_any = False
        for jump_key in jump_keys:
            if jump_key in self._votes:
                del self._votes[jump_key]
                removed_any = True
        if removed_any:
            await self._store.async_save(self._votes)
