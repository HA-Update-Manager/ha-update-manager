"""Opt-in: while an update is still "waiting" (staging.py's status), mark it
skipped with HA's own `update.skip`. An entity whose skipped_version equals
latest_version reports "off", so it drops out of HA's sidebar count and
every native "updates available" surface. It is un-skipped
(`update.clear_skipped`) once it becomes "ready".

HA's skipped_version doesn't remember why it was set, so blindly un-skipping
would also clear a skip the user set. Every skip this module makes is
therefore recorded in its own store first, and it only ever touches an
entity and version it recorded itself."""
from __future__ import annotations

import asyncio
import logging
from collections.abc import Callable

from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.storage import Store

from .const import DOMAIN
from .coordinator import UpdateManagerCoordinator, _migrate_entity_id_keys_to_unique_id, has_native_auto_update
from .rollout_manager import RolloutManager

_LOGGER = logging.getLogger(__name__)

STORAGE_VERSION = 1
STORAGE_KEY = f"{DOMAIN}_staging_skip"

_USER_CLEARED_STORAGE_VERSION = 1
_USER_CLEARED_STORAGE_KEY = f"{DOMAIN}_staging_skip_user_cleared"

# HA's update/entity.py (async_skip) raises these two translation_keys in the
# "update" domain when the entity's state already moved on, which isn't a real
# failure (see _async_skip).
_BENIGN_SKIP_RACE_KEYS = frozenset({"no_update_available_to_skip", "unknown_version_to_skip"})


def _is_benign_skip_race(exception: BaseException) -> bool:
    return (
        getattr(exception, "translation_domain", None) == "update"
        and getattr(exception, "translation_key", None) in _BENIGN_SKIP_RACE_KEYS
    )


class StagingSkipManager:
    def __init__(self, hass: HomeAssistant, coordinator: UpdateManagerCoordinator, rollout_manager: RolloutManager) -> None:
        self.hass = hass
        self._coordinator = coordinator
        # A device waiting its turn in a Zigbee rollout queue (see
        # rollout_manager.py) is the same kind of "not actually actionable
        # right now" state this whole module already hides for a plain
        # "waiting" update, see _async_evaluate_one's own use of this.
        self._rollout_manager = rollout_manager
        self._store: Store[dict[str, str]] = Store(hass, STORAGE_VERSION, STORAGE_KEY)
        # Keyed by unique_id (see _stable_key), like coordinator.py's stores,
        # so a rename never loses our skip; old entity_id keys are migrated in
        # async_load. The value is the to_version we skipped it for.
        self._skipped: dict[str, str] = {}
        # Keyed by unique_id. The value is the latest_version for which a
        # genuine external clear was confirmed (through _pending_clears), so
        # that version is never auto-skipped again; otherwise the next pass
        # would undo the user's choice. Persisted so a restart can't re-skip
        # it, and ignored once latest_version moves on.
        self._user_cleared_store: Store[dict[str, str]] = Store(
            hass, _USER_CLEARED_STORAGE_VERSION, _USER_CLEARED_STORAGE_KEY
        )
        self._user_cleared: dict[str, str] = {}
        # Keyed by unique_id, not persisted. The version _async_evaluate_one
        # suspects was un-skipped by someone else, waiting for a second pass to
        # confirm.
        self._pending_clears: dict[str, str] = {}
        # unique_ids already warned about auto_update=True (see
        # _async_evaluate_one), logged once per entity so the missing effect
        # isn't unexplained.
        self._auto_update_warned: set[str] = set()
        self._enabled = False
        self._unsub_listener: Callable[[], None] | None = None
        self._unsub_rollout_listener: Callable[[], None] | None = None
        # Serializes every pass over self._skipped. Each auto-skip triggers a
        # recompute and another pass, so overlapping passes could see our
        # record before the skip landed in HA state, take it for a user clear
        # and delete it; the skip then counted as the user's for good. The lock
        # makes every pass see the previous one's finished result.
        self._lock = asyncio.Lock()

    async def async_load(self) -> None:
        # _migrate_entity_id_keys_to_unique_id (shared with coordinator.py)
        # re-keys anything still stored by entity_id; safe on every load.
        self._skipped = _migrate_entity_id_keys_to_unique_id(self.hass, await self._store.async_load() or {})
        self._user_cleared = _migrate_entity_id_keys_to_unique_id(
            self.hass, await self._user_cleared_store.async_load() or {}
        )
        # id(self) and id(self._skipped) tell a second instance (such as a
        # leftover config entry) apart from a bug. Kept at DEBUG.
        _LOGGER.debug(
            "Update Manager: [instance %s, dict %s] loaded %d own-skip record(s): %r",
            id(self),
            id(self._skipped),
            len(self._skipped),
            self._skipped,
        )

    @property
    def _active(self) -> bool:
        # Both this module's hide_postponed setting and the master pause switch
        # (self._coordinator.master_enabled) must be on before anything is
        # skipped or un-skipped.
        return self._enabled and self._coordinator.master_enabled

    def async_start(self, enabled: bool) -> None:
        self._enabled = enabled
        self._unsub_listener = self._coordinator.async_add_listener(self._on_recompute)
        # Leaving the rollout queue or tier wait doesn't change the staging
        # status, so rollout_manager.py's changes are subscribed to as well;
        # otherwise a cancelled queue entry stayed skipped until an unrelated
        # recompute.
        self._unsub_rollout_listener = self._rollout_manager.async_add_change_listener(self._on_recompute)
        # coordinator.py's initial scan fires no listeners, so evaluate once at
        # startup instead of waiting for the next state change or recheck.
        self.hass.async_create_task(self._async_evaluate_all())

    @callback
    def async_stop(self) -> None:
        if self._unsub_listener is not None:
            self._unsub_listener()
            self._unsub_listener = None
        if self._unsub_rollout_listener is not None:
            self._unsub_rollout_listener()
            self._unsub_rollout_listener = None

    def _stable_key(self, entity_id: str) -> str:
        """The key the stores use, mirroring
        UpdateManagerCoordinator._stable_key: unique_id survives an
        entity_id rename, so nothing needs relabelling. Not shared, since it
        is a two-line lookup."""
        entry = er.async_get(self.hass).async_get(entity_id)
        return entry.unique_id if entry is not None and entry.unique_id else entity_id

    def _entity_id_by_unique_id(self) -> dict[str, str]:
        """unique_id -> current entity_id for every registered "update"
        entity, because the stores are keyed by unique_id while service
        calls and hass.states need the entity_id. The registry has no helper
        for this, so it scans; built on demand because it is cheap and never
        stale."""
        registry = er.async_get(self.hass)
        return {entry.unique_id: entry.entity_id for entry in registry.entities.values() if entry.domain == "update" and entry.unique_id}

    def is_own_skip(self, entity_id: str, version: str) -> bool:
        """Read by coordinator.py (set_own_skip_checker) to tell our own
        skip, made only to hide a postponed update, from a real user skip,
        so ours shows as "postponed"."""
        recorded = self._skipped.get(self._stable_key(entity_id))
        result = recorded == version
        if not result:
            # A real skip not recognised as ours shows as Skipped instead of
            # Postponed. Kept at DEBUG.
            _LOGGER.debug(
                "Update Manager: [instance %s, dict %s] %s has skipped_version == %s but no matching record "
                "(recorded=%r, current full dict=%r) -- showing as Skipped instead of Postponed",
                id(self),
                id(self._skipped),
                entity_id,
                version,
                recorded,
                self._skipped,
            )
        return result

    async def async_forget(self, entity_id: str) -> None:
        """Drops any record this module holds for entity_id. The panel's
        Skip handler calls this before update.skip, because when we had
        already skipped it the call changes nothing, and is_own_skip would
        keep it "postponed" instead of the user's "Skipped"."""
        key = self._stable_key(entity_id)
        self._pending_clears.pop(key, None)
        if self._skipped.pop(key, None) is not None:
            await self._store.async_save(self._skipped)

    # No async_rename_entity (#28): every store is keyed by unique_id, which a
    # rename doesn't change.

    async def async_update_enabled(self, enabled: bool) -> None:
        """Applies a newly saved setting in place. Turning it off un-skips
        everything we skipped right away; turning it on evaluates right away
        instead of waiting for the next recompute.

        Awaited by the save_settings handler, because the panel reloads
        Updates and History right after and would otherwise see in-flight
        skips."""
        was_active = self._active
        self._enabled = enabled
        await self._async_apply_active_transition(was_active)

    async def async_set_master_enabled(self, enabled: bool) -> None:
        """The global pause switch (CONF_ENABLED), separate from
        hide_postponed and applied the same way: turning it off un-skips
        everything we skipped. The flag lives on the coordinator (see
        set_master_enabled)."""
        was_active = self._active
        self._coordinator.set_master_enabled(enabled)
        await self._async_apply_active_transition(was_active)

    async def _async_apply_active_transition(self, was_active: bool) -> None:
        is_active = self._active
        if was_active and not is_active:
            await self._async_clear_all()
        elif is_active and not was_active:
            await self._async_evaluate_all()

    @callback
    def _on_recompute(self) -> None:
        # Fired synchronously by the coordinator after every recompute (a
        # state_changed, the periodic recheck, or a settings save) --
        # schedule the actual (async, calls real services) evaluation
        # rather than doing it inline here.
        self.hass.async_create_task(self._async_evaluate_all())

    async def _async_clear_all(self) -> None:
        # Serialized against other passes, but concurrent within this call,
        # because sequential blocking calls were slow with many skipped
        # entities.
        async with self._lock:
            entity_id_by_key = self._entity_id_by_unique_id()
            items = list(self._skipped.items())

            async def _clear_one(key: str, to_version: str) -> bool:
                entity_id = entity_id_by_key.get(key)
                if entity_id is None:
                    # No "update" entity with this unique_id exists anymore, so
                    # there is nothing to un-skip.
                    return True
                return await self._async_unskip(entity_id, to_version)

            results = await asyncio.gather(*(_clear_one(key, to_version) for key, to_version in items))
            # Only drop records _async_unskip actually confirms cleared --
            # a transient clear_skipped failure for one entity in the batch
            # must not lose track of it (see _async_unskip's own return
            # value).
            for (key, _to_version), succeeded in zip(items, results):
                if succeeded:
                    self._skipped.pop(key, None)
            await self._store.async_save(self._skipped)

    async def _async_evaluate_all(self) -> None:
        if not self._active:
            return
        # Serialized against every other pass (see self._lock).
        async with self._lock:
            entity_id_by_key = self._entity_id_by_unique_id()
            # Every tracked entity plus the current entity_id for every
            # unique_id we still hold a record for, resolved through the
            # registry so an entity that hasn't reported in after a restart
            # isn't taken for removed. Concurrent within this call.
            entity_ids = set(self._coordinator.cache) | {
                entity_id_by_key[key] for key in self._skipped if key in entity_id_by_key
            }
            results = await asyncio.gather(*(self._async_evaluate_one(entity_id) for entity_id in entity_ids))
            dirty = any(results)

            # A record whose unique_id matches no registered "update" entity is
            # for something permanently gone, which _async_evaluate_one can't
            # see without an entity_id, so it is pruned here.
            for key in list(self._skipped):
                if key not in entity_id_by_key:
                    del self._skipped[key]
                    self._pending_clears.pop(key, None)
                    dirty = True

            if dirty:
                await self._store.async_save(self._skipped)

    async def _async_evaluate_one(self, entity_id: str) -> bool:
        key = self._stable_key(entity_id)
        cached = self._coordinator.cache.get(entity_id)
        recorded = self._skipped.get(key)

        if cached is None:
            # After a restart an MQTT-backed entity (such as Zigbee2MQTT's) can
            # take minutes to report in, and without a cache entry it looks the
            # same as a removed one. Only an entity missing from the entity
            # registry is really gone; hass.states is also empty for one that
            # simply hasn't reported yet. Only then is the record dropped.
            registry = er.async_get(self.hass)
            if recorded is not None and registry.async_get(entity_id) is None:
                del self._skipped[key]
                self._pending_clears.pop(key, None)
                return True
            return False

        state = self.hass.states.get(entity_id)
        skipped_version = state.attributes.get("skipped_version") if state else None
        latest_version = cached["latest_version"]

        # A "ready" entity can still not actually be actionable right now if
        # it's waiting its turn behind a sibling device in a Zigbee rollout
        # queue, treated the same as a plain "waiting" status below, same
        # hide-until-actionable reasoning, same hide_postponed setting.
        if cached["status"] == "waiting" or self._rollout_manager.is_queued(entity_id):
            if recorded == latest_version:
                if skipped_version == latest_version:
                    # Still as we left it, and no longer a suspected external
                    # clear.
                    self._pending_clears.pop(key, None)
                    return False
                # A "waiting" cache entry doesn't mean the entity has restored
                # all its state: after a restart skipped_version can arrive
                # moments after the versions. A single mismatch is therefore
                # only acted on if it is still there on a later pass, which
                # still catches a real external clear within moments.
                if self._pending_clears.get(key) == latest_version:
                    del self._pending_clears[key]
                    del self._skipped[key]
                    # A confirmed external clear: remember it so the check
                    # below doesn't re-skip this version (see
                    # self._user_cleared), and save immediately so a restart
                    # can't lose it.
                    self._user_cleared[key] = latest_version
                    await self._user_cleared_store.async_save(self._user_cleared)
                    return True
                self._pending_clears[key] = latest_version
                return False
            if skipped_version == latest_version:
                # Already skipped, but not by us (no matching record) --
                # someone else's skip, not ours to manage either way.
                return False
            if self._user_cleared.get(key) == latest_version:
                # The user already cleared our skip for this exact version, so
                # it isn't reapplied.
                return False
            if state is not None and has_native_auto_update(state):
                # HA's update.skip always rejects an entity with
                # auto_update=True, so the call can never succeed and would be
                # retried on every recompute. hide_postponed simply can't hide
                # such an entity from HA's count; postponement, waits,
                # schedules and auto-install still apply.
                if key not in self._auto_update_warned:
                    self._auto_update_warned.add(key)
                    _LOGGER.warning(
                        "Update Manager: %s has auto_update enabled, so its own integration "
                        "manages installs automatically -- 'hide postponed updates' can't hide "
                        "it from Home Assistant's own update count while postponed (postponement "
                        "itself still applies normally)",
                        entity_id,
                    )
                return False
            await self._async_skip(entity_id, latest_version)
            return True

        # No longer "waiting": if we skipped it, un-skip it. Our record is only
        # dropped when _async_unskip confirms it is safe, so a failed clear
        # doesn't lose track of a hidden update.
        if recorded is not None:
            # An own skip whose wait has ended is un-skipped here. Kept at
            # DEBUG.
            _LOGGER.debug(
                "Update Manager: %s no longer 'waiting' (status=%r, recorded=%r) -- un-skipping",
                entity_id,
                cached["status"],
                recorded,
            )
            if await self._async_unskip(entity_id, recorded):
                self._skipped.pop(key, None)
                return True
            return False
        return False

    async def _async_skip(self, entity_id: str, to_version: str) -> None:
        # Recorded before the service call: async_skip() fires the state change
        # that coordinator.py checks as a separate task, which can run before
        # this coroutine resumes, and would then take our skip for the user's.
        # Rolled back below only if the call really didn't take effect.
        key = self._stable_key(entity_id)
        self._skipped[key] = to_version
        try:
            await self.hass.services.async_call("update", "skip", {"entity_id": entity_id}, blocking=True)
        except Exception as exception:
            if _is_benign_skip_race(exception):
                # HA's async_skip raises these two translation_keys when
                # installed_version already caught up with latest_version or
                # latest_version briefly vanished, usually because an instant
                # install got there first. Not an error on our side; the state
                # check below handles it.
                _LOGGER.debug("Update Manager's skip for %s raced with a state change: %s", entity_id, exception)
            else:
                _LOGGER.exception("Update Manager couldn't skip %s", entity_id)
            # An exception doesn't mean nothing happened: an integration can
            # set skipped_version and then raise. So the real state decides
            # whether the record is kept, as in _async_unskip.
            state = self.hass.states.get(entity_id)
            if not (state is not None and state.attributes.get("skipped_version") == to_version):
                self._skipped.pop(key, None)
        # Saved immediately rather than in the batched end-of-pass save,
        # because the skip itself survives a restart and a lost record would
        # turn it into a "Skipped" update. Skips are rare, so the extra writes
        # are cheap.
        await self._store.async_save(self._skipped)
        # Kept at DEBUG for the same reasoning async_load's own comment gives.
        _LOGGER.debug(
            "Update Manager: [instance %s] skipped %s for %s, record now %r, saved",
            id(self),
            entity_id,
            to_version,
            self._skipped.get(key),
        )

    async def _async_unskip(self, entity_id: str, to_version: str) -> bool:
        """Whether our record for this entity and version can be dropped:
        True when there is nothing left to do or clear_skipped worked, False
        when the call failed and skipped_version is still ours."""
        state = self.hass.states.get(entity_id)
        # Only clear it while it is still the version we skipped; once the
        # version has moved on, HA has already cleared skipped_version.
        if state is None or state.attributes.get("skipped_version") != to_version:
            return True
        try:
            await self.hass.services.async_call("update", "clear_skipped", {"entity_id": entity_id}, blocking=True)
        except Exception:
            _LOGGER.exception("Update Manager couldn't un-skip %s", entity_id)
            return False
        # blocking=True only waits for the handler, not for skipped_version to
        # change, and MQTT-backed entities update it a moment later. So success
        # is only reported once the real state confirms it; at worst the record
        # survives one extra pass.
        after = self.hass.states.get(entity_id)
        cleared = after is None or after.attributes.get("skipped_version") != to_version
        if not cleared:
            # The expected propagation lag, not a bug. Kept at DEBUG.
            _LOGGER.debug(
                "Update Manager: clear_skipped(%s) returned but skipped_version is still %r -- "
                "keeping our own record instead of trusting the call",
                entity_id,
                to_version,
            )
        return cleared
