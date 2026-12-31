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

# A failed prefetch waits this long before retrying, so a failing request isn't
# repeated on every recompute. A fixed cooldown is enough for a best-effort
# cache.
_RETRY_COOLDOWN = timedelta(minutes=5)

# A good cached result is still refetched after a day, so the download
# count in the notes stays roughly current without hitting GitHub's rate
# limit on every recompute.
_DOWNLOAD_COUNT_REFRESH = timedelta(days=1)

# Spaces out the start of each entity's prefetch, so the first recompute after
# startup doesn't fire every GitHub request at once.
_PREFETCH_STAGGER = 0.05

# Caps how many GitHub fetches run at once; the stagger alone only spaces their
# starts. Also used by websocket_api.py's release backfill.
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
        missing or unparseable fetched_at counts as fresh."""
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
        # Download counts are only shown with a linked GitHub account, so
        # an unlinked instance skips the refresh and saves its much smaller
        # rate limit.
        data = get_data(self.hass)
        linked = data is not None and data.github_auth_manager.is_linked
        stagger_index = 0
        for entity_id, cached in self._coordinator.cache.items():
            from_version = cached.get("installed_version")
            to_version = cached.get("latest_version")
            pending_result = self._cache.get_pending(entity_id, from_version, to_version)
            # A degraded result is only a stand-in, so it is fetched again;
            # otherwise one hiccup would be cached for good. A good result is
            # skipped unless it is stale on a linked instance
            # (_DOWNLOAD_COUNT_REFRESH).
            stale = linked and self._is_stale(pending_result, now) if pending_result is not None else False
            if pending_result is not None and not pending_result.get("degraded") and not stale:
                continue
            if self._cache.is_fetching(entity_id):
                continue
            retry_not_before = self._retry_not_before.get(entity_id)
            if retry_not_before is not None and now < retry_not_before:
                continue
            self._cache.mark_fetching(entity_id)
            self.hass.async_create_task(
                self._async_prefetch(entity_id, to_version, stagger_index * _PREFETCH_STAGGER, pending_result)
            )
            stagger_index += 1

    async def _async_prefetch(
        self, entity_id: str, to_version: str | None, delay: float, previous: dict[str, Any] | None = None
    ) -> None:
        """previous is the stale or degraded result being replaced. It is
        evicted right before the fetch, because get_release_notes would
        otherwise return it from its cache fast path, and put back if the
        fetch doesn't produce a better one."""
        try:
            # Calls the get_release_notes pipeline directly rather than the
            # deprecated service. Inside the try, so the finally always clears
            # the fetching flag.
            data = get_data(self.hass)
            if data is None or data.get_release_notes is None:
                self._retry_not_before[entity_id] = dt_util.utcnow() + _RETRY_COOLDOWN
                return
            if delay:
                await asyncio.sleep(delay)
            async with self._semaphore:
                if previous is not None:
                    self._cache.evict_pending(entity_id)
                try:
                    result = await data.get_release_notes(entity_id, to_version)
                finally:
                    if previous is not None and not previous.get("degraded"):
                        current = self._cache.peek_pending(entity_id)
                        if current is None or (current.get("degraded") and (current.get("from_version"), current.get("to_version")) == (previous.get("from_version"), previous.get("to_version"))):
                            self._cache.set_pending(entity_id, previous)
            if result is not None:
                # services.py's _async_get_release_notes already stored the
                # result in the shared cache; only the retry bookkeeping is
                # left.
                if result.get("degraded"):
                    self._retry_not_before[entity_id] = dt_util.utcnow() + _RETRY_COOLDOWN
                else:
                    self._retry_not_before.pop(entity_id, None)
        except Exception:
            _LOGGER.debug("Release notes prefetch failed for %s", entity_id, exc_info=True)
            self._retry_not_before[entity_id] = dt_util.utcnow() + _RETRY_COOLDOWN
        finally:
            self._cache.clear_fetching(entity_id)
