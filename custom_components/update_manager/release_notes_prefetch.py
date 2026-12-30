"""Keeps release_notes_cache.py's own `pending` slots warm in the
background, so opening the pending-update dialog for an update that's been
sitting on the Updates tab for more than a moment never has to wait on a
live fetch at all.

Hooks coordinator.py's own async_add_listener (fired after every recompute),
same mechanism install_manager.py's own AI safety check already uses for the
identical "react to an entity's pending state just changing" need. Diffing
against coordinator.cache itself, rather than coordinator.py growing its own
"newly available" event: that cache is already the authoritative, debounced
answer to "is this entity currently pending, and for which version" (see its
own _CACHE_UNAVAILABLE_GRACE/incomplete-reading guards), so reusing it here
means never having to separately reason about an entity flapping in and out
on a transient blip.
"""
from __future__ import annotations

import asyncio
import logging
from datetime import datetime, timedelta
from typing import TYPE_CHECKING, Any, Callable

from homeassistant.core import HomeAssistant, callback
from homeassistant.util import dt as dt_util

from .release_notes_cache import ReleaseNotesCache
from .runtime_data import get_data

if TYPE_CHECKING:
    from .coordinator import UpdateManagerCoordinator

_LOGGER = logging.getLogger(__name__)

# A failed prefetch (GitHub rate-limited, a transient network error, ...)
# must not be retried again on the very next recompute -- found by
# /simplify's own efficiency review: _on_recompute's only guard against a
# repeat attempt was is_fetching, which a failed fetch's own `finally`
# clears right away, so a persistently-failing entity would otherwise be
# retried on every single recompute (a periodic tick, any relevant
# state_changed event, a settings save), hammering the same failing request.
# Same fixed-cooldown idea as install_manager.py's own _CHECK_INTERVAL, not
# that module's escalating _FAILURE_BACKOFF_SCHEDULE -- this is a best-effort
# UX optimization (a cache miss just means one live fetch instead of an
# instant one), not a consequential action worth an escalating retry policy.
_RETRY_COOLDOWN = timedelta(minutes=5)

# A successful, non-degraded cached result still gets re-fetched once it's
# older than this -- direct user feedback, 2026-12-27: the compiled notes
# now embed each release's own GitHub download count (issue #37), which
# keeps climbing for as long as that release exists, unlike the notes text
# itself (which is what this cache was originally built to never have to
# re-check). A whole day, not something tighter: the notes/date half of
# this result is genuinely immutable, so this exists only to keep the
# download count roughly current, not to track it in anything close to
# real time -- still far gentler on GitHub's rate limit than refetching on
# every recompute just to see whether a slow-moving number moved at all.
_DOWNLOAD_COUNT_REFRESH = timedelta(days=1)

# Same "stay gentle on a large instance" reasoning as coordinator.py's own
# _STARTUP_QUERY_STAGGER -- found by /simplify's own efficiency review,
# 2026-12-17: _on_recompute used to fire every qualifying entity's own
# GitHub fetch in the same synchronous pass with no spacing at all, so the
# very first post-startup recompute (which can find every pending update at
# once) fired a burst of N concurrent outbound GitHub requests. _on_recompute
# itself stays a synchronous @callback (it can't itself await a real-time
# sleep), so each entity's own _async_prefetch task is handed an increasing
# delay instead, staggering when its own fetch actually starts rather than
# when its task is merely created (free and instant either way).
_PREFETCH_STAGGER = 0.05

# Caps how many prefetches actually run at once, not just when each one
# starts -- found by code review, 2026-12-17: _PREFETCH_STAGGER only
# delays a task's own start time, but a real fetch (get_release_notes's
# own full GitHub-compile pipeline) easily outlasts the 0.05s gap between
# two consecutive starts, so a large batch still ends up mostly running
# concurrently despite the stagger. This is the actual guarantee; the
# stagger above still helps smooth out the very first instant.
# Named for the underlying resource, not this module's own use of it --
# found by /simplify, 2026-12-17: websocket_api.py's own backfill-missing-
# releases loop needed the exact same cap for the exact same reason (too
# many concurrent GitHub requests at once), and had its own unnamed,
# independently-chosen `Semaphore(5)` before it started importing this.
_MAX_CONCURRENT_GITHUB_FETCHES = 5


class ReleaseNotesPrefetcher:
    def __init__(self, hass: HomeAssistant, coordinator: "UpdateManagerCoordinator", cache: ReleaseNotesCache) -> None:
        self.hass = hass
        self._coordinator = coordinator
        self._cache = cache
        self._unsub: Callable[[], None] | None = None
        # entity_id -> when a failed prefetch may be retried again, see
        # _RETRY_COOLDOWN's own comment. Never persisted, same "lost on
        # restart, harmless" reasoning as the cache itself.
        self._retry_not_before: dict[str, datetime] = {}
        # See _MAX_CONCURRENT_GITHUB_FETCHES's own comment.
        self._semaphore = asyncio.Semaphore(_MAX_CONCURRENT_GITHUB_FETCHES)

    def async_start(self) -> None:
        self._unsub = self._coordinator.async_add_listener(self._on_recompute)

    def async_stop(self) -> None:
        if self._unsub is not None:
            self._unsub()
            self._unsub = None

    @staticmethod
    def _is_stale(result: dict[str, Any], now: datetime) -> bool:
        """True once `result` is older than _DOWNLOAD_COUNT_REFRESH. A
        missing/unparseable fetched_at (never expected once every writer
        sets it, see services.py's own get_release_notes) is treated as
        not stale rather than raising -- the same fail-open spirit as
        every other best-effort check in this file."""
        fetched_at = result.get("fetched_at")
        if not fetched_at:
            return False
        parsed = dt_util.parse_datetime(fetched_at)
        if parsed is None:
            return False
        return now - parsed >= _DOWNLOAD_COUNT_REFRESH

    @callback
    def _on_recompute(self) -> None:
        live_entity_ids = self._coordinator.cache.keys()
        for entity_id in self._cache.pending_entity_ids():
            if entity_id not in live_entity_ids:
                self._cache.evict_pending(entity_id)
                self._retry_not_before.pop(entity_id, None)
        now = dt_util.utcnow()
        # A linked GitHub account is what the download count is gated on
        # in the first place (websocket_api.py's own _release_meta_line,
        # issue #37) -- direct user feedback, 2026-12-27: an unlinked
        # instance never shows that number at all, so there's nothing for
        # this extra staleness-driven refetch to keep current for it
        # either, and it would only spend that instance's much tighter
        # unauthenticated GitHub rate limit (60/hour, shared with every
        # other GitHub call this integration makes) refreshing a number
        # nobody sees.
        data = get_data(self.hass)
        linked = data is not None and data.github_auth_manager.is_linked
        stagger_index = 0
        for entity_id, cached in self._coordinator.cache.items():
            from_version = cached.get("installed_version")
            to_version = cached.get("latest_version")
            pending_result = self._cache.get_pending(entity_id, from_version, to_version)
            # A degraded result (services.py's own get_release_notes,
            # see its own comment) only ever won this slot as a best-
            # effort stand-in for right now -- found live, 2026-12-17
            # (ESPHome, a GitHub listing hiccup): without this check, a
            # single transient hiccup at the exact moment an update first
            # became pending got cached here as if it were the final,
            # complete answer, with nothing left to ever retry it. A
            # non-degraded hit still skips entirely, same as before this
            # existed -- unless it's also gone stale (_is_stale, see
            # _DOWNLOAD_COUNT_REFRESH's own comment) on a linked instance:
            # a perfectly good result can still be worth refreshing
            # anyway, just far less urgently than a degraded one.
            stale = linked and self._is_stale(pending_result, now) if pending_result is not None else False
            if pending_result is not None and not pending_result.get("degraded") and not stale:
                continue
            if self._cache.is_fetching(entity_id):
                continue
            retry_not_before = self._retry_not_before.get(entity_id)
            if retry_not_before is not None and now < retry_not_before:
                continue
            self._cache.mark_fetching(entity_id)
            self.hass.async_create_task(self._async_prefetch(entity_id, to_version, stagger_index * _PREFETCH_STAGGER))
            stagger_index += 1

    async def _async_prefetch(self, entity_id: str, to_version: str | None, delay: float) -> None:
        try:
            # Straight to the same pipeline the get_release_notes service
            # itself calls (UpdateManagerData.get_release_notes, set once
            # by services.py's own async_setup_services) -- not hass.
            # services.async_call, which would make this routine, internal
            # prefetch look like outside use of a service that's actually
            # deprecated, see services.py's own module docstring and
            # runtime_data.py's own matching field comment.
            #
            # Inside this try, not before it -- found by review: a return
            # before the try/finally below would skip clear_fetching,
            # permanently stuck-marking this entity as still fetching
            # (_on_recompute's own is_fetching guard) for the rest of this
            # session, same failure mode the except clause below already
            # guards against for every other kind of failure here.
            data = get_data(self.hass)
            if data is None or data.get_release_notes is None:
                self._retry_not_before[entity_id] = dt_util.utcnow() + _RETRY_COOLDOWN
                return
            if delay:
                await asyncio.sleep(delay)
            async with self._semaphore:
                result = await data.get_release_notes(entity_id, to_version)
            if result is not None:
                # services.py's own _async_get_release_notes already wrote
                # this into the shared cache itself (found by /simplify,
                # 2026-12-17 -- see that function's own comment) whenever
                # to_version still matched the entity's current pending
                # jump by the time it ran; nothing left to do here except
                # this prefetcher's own retry-scheduling bookkeeping,
                # which only it needs.
                if result.get("degraded"):
                    self._retry_not_before[entity_id] = dt_util.utcnow() + _RETRY_COOLDOWN
                else:
                    self._retry_not_before.pop(entity_id, None)
        except Exception:
            _LOGGER.debug("Release notes prefetch failed for %s", entity_id, exc_info=True)
            self._retry_not_before[entity_id] = dt_util.utcnow() + _RETRY_COOLDOWN
        finally:
            self._cache.clear_fetching(entity_id)
