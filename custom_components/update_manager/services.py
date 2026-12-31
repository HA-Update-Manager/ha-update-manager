"""Real Home Assistant actions, so an automation can react to
EVENT_ANNOUNCED (for example by feeding the release notes to an LLM) without
the panel. Each takes a single entity_id, because they work on Update
Manager's per-entity bookkeeping and get_release_notes returns one set of
notes.

get_release_notes returns exactly what the update dialog's Release notes
section shows, following the same steps in the same order:
- The GitHub-compiled range (async_fetch_github_release_notes) when
  release_url points at a GitHub release. It is preferred because it always
  covers every release in the jump, while native notes can be incomplete
  (#24) or quirky.
- Otherwise the entity's native notes (UpdateEntityFeature.RELEASE_NOTES) or
  its release_summary.
- Still empty, a lookup in zigpy-ota's OTA index
  (zigbee_ota_release_notes.py).
- The result is trimmed to this jump (changelog_trim.py).
- One embedded upstream release reference is followed
  (embedded_upstream_release.py), for add-ons whose notes only point at
  their upstream project.
- The text is decorated (release_notes_decoration.py), each section against
  its own repo.
- Where a blog announcement exists (BLOG_ANNOUNCEMENT_FETCHERS), its link
  replaces the GitHub release link.

It also returns `messages` (_async_release_notes_messages): since HA Core
2026.12 an entity can attach warnings or info above its notes, translated
here the way Core does it."""
from __future__ import annotations

from contextlib import suppress

import voluptuous as vol
from homeassistant.components.update import DATA_COMPONENT, UpdateEntityFeature
from homeassistant.components.update import DOMAIN as UPDATE_DOMAIN
from homeassistant.const import ATTR_ENTITY_ID
from homeassistant.core import HomeAssistant, ServiceCall, ServiceResponse, SupportsResponse, callback
from homeassistant.exceptions import ServiceValidationError
from homeassistant.helpers import config_validation as cv
from homeassistant.helpers.service import async_set_service_schema
from homeassistant.helpers.translation import async_get_translations
from homeassistant.util import dt as dt_util

from .addon_upstream_repos import addon_upstream_repo, normalize_addon_version
from .blog_announcements import BLOG_ANNOUNCEMENT_FETCHERS
from .changelog_trim import trim_changelog_to_version
from .const import (
    ATTR_MESSAGE,
    ATTR_RELEASE_NOTES,
    ATTR_TO_VERSION,
    DOMAIN,
    MAX_CUSTOM_MESSAGE_LENGTH,
    SERVICE_CANCEL_SCHEDULED_INSTALL,
    SERVICE_GET_DETAILS,
    SERVICE_GET_RELEASE_NOTES,
    SERVICE_SET_CUSTOM_MESSAGE,
)
from .coordinator import home_assistant_component_for_entity
from .embedded_upstream_release import find_embedded_upstream_release, find_self_reference_repo
from .github_release_notes import parse_release_url
from .release_notes_decoration import decorate_release_notes, is_supervisor_no_changelog_placeholder
from .runtime_data import UpdateManagerData
from .runtime_data import get_data as _get_data
from .websocket_api import async_fetch_github_release_notes
from .zigbee import device_for_entity
from .zigbee_ota_index import async_get_zigbee_ota_index
from .zigbee_ota_release_notes import find_zigbee_ota_release_notes, parse_zigbee_ota_version

_SERVICE_SCHEMA = vol.Schema(
    {
        vol.Required(ATTR_ENTITY_ID): cv.entity_id,
        vol.Optional(ATTR_TO_VERSION): str,
    }
)

_CANCEL_SCHEDULED_INSTALL_SCHEMA = vol.Schema(
    {
        vol.Required(ATTR_ENTITY_ID): cv.entity_id,
    }
)

_SET_CUSTOM_MESSAGE_SCHEMA = vol.Schema(
    {
        vol.Required(ATTR_ENTITY_ID): cv.entity_id,
        # Optional with an empty-string default, not Required: the HA
        # service-call UI itself refuses to submit a required text field
        # left blank ("please enter a valid value"), which made clearing
        # a message (an empty value, see async_set_custom_message's own
        # docstring) impossible from that UI. Leaving the field out
        # entirely, in the UI or in a script/automation, now also clears
        # it the same way an explicit "" always did.
        # Capped at MAX_CUSTOM_MESSAGE_LENGTH (see const.py's own comment
        # on it): this is shown as its own block above the detail dialog's
        # timeline, not a scrolling area, so an unbounded message would
        # just push the real timeline further down the dialog.
        vol.Optional(ATTR_MESSAGE, default=""): vol.All(str, vol.Length(max=MAX_CUSTOM_MESSAGE_LENGTH)),
    }
)

_GET_DETAILS_SCHEMA = vol.Schema(
    {
        vol.Required(ATTR_ENTITY_ID): cv.entity_id,
        vol.Optional(ATTR_RELEASE_NOTES, default=False): cv.boolean,
    }
)

# Every field besides entity_id for the four services whose entity_id selector
# is replaced at runtime (see _async_sync_tracked_entity_selectors), because
# async_set_service_schema replaces the whole field set. Names and descriptions
# come from translations in the UI; only the selector shapes must be kept in
# sync with services.yaml by hand.
_TRACKED_SERVICE_EXTRA_FIELDS: dict[str, dict[str, dict]] = {
    SERVICE_GET_RELEASE_NOTES: {
        ATTR_TO_VERSION: {"required": False, "selector": {"text": {}}},
    },
    SERVICE_CANCEL_SCHEDULED_INSTALL: {},
    SERVICE_GET_DETAILS: {
        ATTR_RELEASE_NOTES: {"required": False, "selector": {"boolean": {}}},
    },
    SERVICE_SET_CUSTOM_MESSAGE: {
        ATTR_MESSAGE: {"required": False, "selector": {"text": {}}},
    },
}


def _entity_id_field(tracked_entity_ids: list[str]) -> dict:
    """entity_id's field, limited to update entities with a pending update
    in coordinator.cache, because the services reject anything else. Falls
    back to every update entity when nothing is tracked, rather than an
    empty picker."""
    if not tracked_entity_ids:
        return {"required": True, "selector": {"entity": {"filter": {"domain": UPDATE_DOMAIN}}}}
    return {"required": True, "selector": {"entity": {"include_entities": tracked_entity_ids}}}


@callback
def _async_sync_tracked_entity_selectors(hass: HomeAssistant, data: UpdateManagerData, last: list[str | None]) -> None:
    """Updates the four services' entity_id selector to coordinator.cache's
    current keys, as a coordinator listener plus one call at setup.

    last is a one-element list used as a box, so the schema (and HA's
    description cache) is only replaced when the list actually changed."""
    tracked_entity_ids = sorted(data.coordinator.cache)
    if tracked_entity_ids == last[0]:
        return
    last[0] = tracked_entity_ids
    entity_id_field = _entity_id_field(tracked_entity_ids)
    for service, extra_fields in _TRACKED_SERVICE_EXTRA_FIELDS.items():
        async_set_service_schema(hass, DOMAIN, service, {"fields": {ATTR_ENTITY_ID: entity_id_field, **extra_fields}})


@callback
def async_setup_services(hass: HomeAssistant) -> None:
    """Defines the service handlers and exposes _async_get_release_notes as
    UpdateManagerData.get_release_notes on every setup and reload, since
    runtime_data is rebuilt each time. Only the hass.services.async_register
    calls are skipped on a reload."""

    def _data_or_raise() -> UpdateManagerData:
        data = _get_data(hass)
        if not data:
            raise ServiceValidationError(translation_domain=DOMAIN, translation_key="not_set_up")
        return data

    def _cached_or_raise(data: UpdateManagerData, entity_id: str) -> dict:
        """coordinator.cache's entry for entity_id. Missing for anything
        that isn't a tracked update entity."""
        cached = data.coordinator.cache.get(entity_id)
        if cached is None:
            raise ServiceValidationError(
                translation_domain=DOMAIN,
                translation_key="unknown_update_entity",
                translation_placeholders={"entity_id": entity_id},
            )
        return cached

    async def _async_main_notes(entity_id: str) -> str | None:
        """An entity with UpdateEntityFeature.RELEASE_NOTES generates notes
        on demand (fetched straight from the entity, as update's
        websocket_release_notes does); others only have a release_summary
        attribute. The feature is read from the entity's state, like every
        other feature check here.

        Either can be empty (HACS returns None while a restart is pending or
        the installed version isn't in its published tags), so this is only
        the fallback after the GitHub range.

        Supervisor add-ons support RELEASE_NOTES, but can return
        Supervisor's "no changelog" placeholder, so both branches check for
        it."""
        state = hass.states.get(entity_id)
        supports_release_notes = bool(state) and bool(
            (state.attributes.get("supported_features") or 0) & UpdateEntityFeature.RELEASE_NOTES
        )
        if not supports_release_notes:
            release_summary = state.attributes.get("release_summary") if state else None
            if is_supervisor_no_changelog_placeholder(release_summary):
                return None
            return release_summary
        entity = hass.data.get(DATA_COMPONENT)
        entity = entity.get_entity(entity_id) if entity else None
        if entity is None or entity.available is False:
            return None
        try:
            notes = await entity.async_release_notes()
        # Third-party entity code must never crash this service.
        except Exception:  # noqa: BLE001
            return None
        return None if is_supervisor_no_changelog_placeholder(notes) else notes

    async def _async_release_notes_messages(entity_id: str) -> list[dict[str, str]]:
        """Mirrors update-manager-panel.js's own appendReleaseNotesSection
        (its own messages param, see _fetchNativeReleaseNotes's own
        comment for the HA 2026.12 feature this exists for at all): the
        same per-message warning/info/error that would show as its own
        ha-alert in the dialog, now also in this service's own response,
        same "exact match, not an approximation" reasoning as every other
        piece of this pipeline.

        A faithful port of homeassistant.components.update's own (private,
        never exported, confirmed against its real dev-branch source)
        _async_translate_release_notes_messages, built entirely out of its
        own public pieces (UpdateReleaseNotesMessage/Severity,
        async_get_translations, entity.release_notes_messages/has_update),
        nothing here reaches into anything actually private, that
        function just never got re-exported as a reusable one of its own.
        Same supports_release_notes gate as _async_main_notes above (this
        feature is never computed at all, Core-side, for an entity without
        it, see websocket_release_notes's own ERR_NOT_SUPPORTED branch),
        and the exact same "already installed, or no real update at all"
        live-entity gate Core's own websocket handler applies, both
        checked fresh here rather than threaded through from
        _async_main_notes, which has no reason to know this exists at
        all."""
        state = hass.states.get(entity_id)
        supports_release_notes = bool(state) and bool(
            (state.attributes.get("supported_features") or 0) & UpdateEntityFeature.RELEASE_NOTES
        )
        if not supports_release_notes:
            return []
        entity = hass.data.get(DATA_COMPONENT)
        entity = entity.get_entity(entity_id) if entity else None
        if entity is None or entity.available is False:
            return []
        if entity.latest_version == entity.installed_version or not entity.has_update:
            return []
        # getattr, because release_notes_messages only exists on UpdateEntity
        # since HA Core 2026.12; older entities have no such attribute.
        messages = getattr(entity, "release_notes_messages", None)
        if not messages:
            return []
        language = hass.config.language
        entity_component_translations = await async_get_translations(hass, language, "entity_component", {UPDATE_DOMAIN})
        entity_translations = await async_get_translations(
            hass,
            language,
            "entity",
            {message.translation_domain for message in messages if message.translation_domain != UPDATE_DOMAIN},
        )
        translated_messages: list[dict[str, str]] = []
        for message in messages:
            if message.translation_domain == UPDATE_DOMAIN:
                translation = entity_component_translations.get(
                    f"component.update.entity_component.release_notes_messages.{message.translation_key}"
                )
            else:
                translation = entity_translations.get(
                    f"component.{message.translation_domain}.entity.update."
                    f"release_notes_messages.{message.translation_key}"
                )
            if translation is None:
                continue
            if message.translation_placeholders is not None:
                with suppress(KeyError):
                    translation = translation.format(**message.translation_placeholders)
            translated_messages.append({"severity": message.severity, "message": translation})
        return translated_messages

    async def _async_with_upstream_addendum(
        notes: str | None,
        own_owner: str | None,
        own_repo: str | None,
        from_version: str | None,
        to_version: str | None,
        access_token: str | None,
    ) -> str | None:
        """Like the panel's _appendUpstreamReleaseNotes: finds exactly one
        embedded external GitHub release in the already trimmed, undecorated
        `notes` and appends its notes, labelled and decorated against its
        own repo. Never raises; returns `notes` unchanged when nothing
        usable is found."""
        if not notes:
            return notes
        found = find_embedded_upstream_release(notes, own_owner, own_repo, from_version)
        if found is None:
            return notes
        tag = found.tag or to_version
        if not tag:
            return notes
        upstream_url = f"https://github.com/{found.owner}/{found.repo}/releases/tag/{tag}"
        # No from_version, since this is a single release. to_version is passed
        # as `tag` so the listing path's find_release_by_version can match a
        # "v" prefix the entity doesn't report (go2rtc reports "1.11.0", the
        # tag is "v1.11.0"); an exact-match lookup would 404.
        result = await async_fetch_github_release_notes(hass, upstream_url, access_token, None, tag)
        if result is None:
            return notes
        _owner, _repo, upstream_notes, _corrected_url, _degraded = result
        if not upstream_notes:
            return notes
        upstream_notes = decorate_release_notes(upstream_notes, found.owner, found.repo)
        return f"{notes}\n\n---\n\n**{found.owner}/{found.repo}'s own release notes:**\n\n{upstream_notes}"

    async def _async_zigbee_ota_fallback(entity_id: str, from_version: str | None, to_version: str | None) -> str | None:
        """Last-resort fallback, matched against zigpy-ota's own native OTA
        index. See zigbee_ota_release_notes.py's own module docstring for
        the full reasoning (including why this is deliberately not gated
        on entity/integration type, and how a from_version/to_version
        range gets compiled). None for anything that isn't a genuine,
        unambiguous match, same graceful "nothing to add" treatment as
        every other fallback in this pipeline."""
        device = device_for_entity(hass, entity_id)
        if device is None:
            return None
        index = await async_get_zigbee_ota_index(hass)
        match = find_zigbee_ota_release_notes(
            index,
            device.manufacturer,
            device.model_id,
            parse_zigbee_ota_version(from_version),
            parse_zigbee_ota_version(to_version),
        )
        return match.release_notes if match else None

    async def _async_get_release_notes(entity_id: str, to_version: str | None) -> ServiceResponse:
        """Plain arguments rather than a ServiceCall, because three callers
        reach this pipeline differently: the registered service,
        _async_get_details with release_notes=True, and internal callers
        through UpdateManagerData.get_release_notes."""
        data = _data_or_raise()
        cached = _cached_or_raise(data, entity_id)
        release_url = cached.get("release_url")
        from_version = cached.get("installed_version")
        # Defaults to the entity's current latest_version (see const.py's
        # ATTR_TO_VERSION).
        to_version = to_version or cached["latest_version"]
        # Fast path: release_notes_prefetch.py already built this exact result
        # for this (from_version, to_version) in the background, so every step
        # below is skipped.
        cached_result = data.release_notes_cache.get_pending(entity_id, from_version, to_version)
        if cached_result is not None:
            return cached_result
        # Used for decoration (both here and in the upstream addendum) --
        # always this entity's own base, cached release_url, never a
        # GitHub-fallback's own corrected_url, exactly what the dialog's
        # own _decorateReleaseNotes(notes, releaseUrl) call does too (it
        # reads the same outer-scope, uncorrected releaseUrl regardless of
        # which of the three sources actually produced the notes).
        own = parse_release_url(release_url)
        own_owner, own_repo = (own[0], own[1]) if own else (None, None)
        # Needed by both the GitHub-compiled fallback below and the
        # upstream-release chase, so fetched once regardless of which path
        # actually ends up using it.
        access_token = await data.github_auth_manager.async_get_valid_access_token()

        owner: str | None = None
        repo: str | None = None
        corrected_url: str | None = None
        # True when GitHub applied but this attempt gave no complete answer (a
        # requested range that fell back to one release, or nothing).
        # release_notes_prefetch.py uses it to retry later. False when GitHub
        # never applied.
        degraded = False
        # Explicitly declared here too, same reasoning as owner/repo/
        # corrected_url above: without it, mypy infers notes' own type
        # from wherever it's first assigned below (the if-branch's own
        # narrowed str), not the wider str | None both branches, and the
        # rest of this function, actually need.
        notes: str | None = None
        # Prefer GitHub whenever release_url points at it: our compiled range
        # covers the whole jump, while native notes can be incomplete (#24) or
        # repeat their own headings. _async_main_notes is the fallback, the
        # same order as the panel.
        if own is not None:
            # The same installed_version to latest_version call the dialog
            # makes, so an automation gets the same text.
            #
            # The versions are normalized for known add-ons
            # (addon_upstream_repos.py), whose Docker tag suffix never matches
            # a GitHub tag; for everything else nothing changes. Computed here
            # because to_version can be a caller override.
            known_repo = addon_upstream_repo(hass, entity_id)
            github_from_version = normalize_addon_version(from_version) if known_repo else from_version
            github_to_version = normalize_addon_version(to_version) if known_repo else to_version
            result = await async_fetch_github_release_notes(
                hass, release_url, access_token, github_from_version, github_to_version
            )
            if result is not None:
                owner, repo, notes, corrected_url, degraded = result
            else:
                degraded = True
        if not notes:
            # owner, repo and corrected_url describe where `notes` came from,
            # so they are reset with it.
            owner, repo, corrected_url = None, None, None
            notes = await _async_main_notes(entity_id)
        if not notes:
            notes = await _async_zigbee_ota_fallback(entity_id, from_version, to_version)

        # Trim, follow an upstream release, decorate: the dialog's order,
        # working on the trimmed, undecorated text.
        notes = trim_changelog_to_version(notes, from_version, to_version)
        notes = await _async_with_upstream_addendum(notes, own_owner, own_repo, from_version, to_version, access_token)
        # find_self_reference_repo only as a fallback, own_owner/own_repo
        # above (from release_url) always preferred when they resolve --
        # see that function's own docstring for why (a Supervisor add-on's
        # own update entity never sets release_url at all).
        decorate_owner, decorate_repo = (own_owner, own_repo) if own_owner and own_repo else (
            find_self_reference_repo(notes, from_version) or (None, None)
        )
        notes = decorate_release_notes(notes, decorate_owner, decorate_repo)

        # The blog announcement link replaces the GitHub release link for any
        # project in BLOG_ANNOUNCEMENT_FETCHERS, through one generic lookup.
        # Keyed on the current latest_version, like the dialog.
        final_release_url = corrected_url or release_url
        # Core is recognised by home_assistant_component_for_entity rather than
        # owner/repo, because an older registry scheme may not give a reliable
        # pair from release_url. It resolves to the same pair for the lookup
        # below.
        if home_assistant_component_for_entity(hass, entity_id) == "core":
            announcement_owner, announcement_repo = "home-assistant", "core"
        else:
            announcement_owner, announcement_repo = own_owner, own_repo
        fetch_announcement = BLOG_ANNOUNCEMENT_FETCHERS.get((announcement_owner, announcement_repo))
        if fetch_announcement is not None:
            announcement = await fetch_announcement(hass, cached["latest_version"])
            if announcement and announcement.get("url"):
                final_release_url = announcement["url"]

        result = {
            "notes": notes,
            "messages": await _async_release_notes_messages(entity_id),
            "owner": owner,
            "repo": repo,
            "release_url": final_release_url,
            "from_version": from_version,
            "to_version": to_version,
            # See this function's own `degraded` comment above --
            # release_notes_prefetch.py's own cache reads this back to
            # decide whether this result is worth retrying later. Not
            # read by anything else: the live dialog/automation caller
            # just gets today's best-effort notes either way, same as
            # before this field existed.
            "degraded": degraded,
            # Lets release_notes_prefetch.py refresh an old result so its
            # download counts stay current.
            "fetched_at": dt_util.utcnow().isoformat(),
        }
        # Stored in the shared pending cache here too, so a dialog or
        # automation on a cache miss shares its result instead of throwing it
        # away. A to_version override for a historical jump doesn't overwrite
        # the slot.
        #
        # The entity is read fresh, because the coordinator replaces cache
        # entries on every recompute and `cached` may be outdated after the
        # awaits above.
        live_cached = data.coordinator.cache.get(entity_id)
        if live_cached is not None and to_version == live_cached.get("latest_version"):
            data.release_notes_cache.set_pending(entity_id, result)
        return result

    async def _async_cancel_scheduled_install(call: ServiceCall) -> None:
        """No to_version: a cancellation must match the current pending
        version exactly, so any other value would silently do nothing. The
        panel's Cancel button sends the current version too."""
        data = _data_or_raise()
        entity_id = call.data[ATTR_ENTITY_ID]
        to_version = _cached_or_raise(data, entity_id)["latest_version"]
        await data.install_manager.async_cancel(entity_id, to_version)

    async def _async_set_custom_message(call: ServiceCall) -> None:
        """No to_version field, same reasoning as cancel_scheduled_install's
        own above: always targets the entity's own current latest_version."""
        data = _data_or_raise()
        entity_id = call.data[ATTR_ENTITY_ID]
        to_version = _cached_or_raise(data, entity_id)["latest_version"]
        await data.install_manager.async_set_custom_message(entity_id, to_version, call.data[ATTR_MESSAGE])

    async def _async_get_details(call: ServiceCall) -> ServiceResponse:
        """The entity's status, timeline, community and AI-check picture in
        one call, with release notes only on request (release_notes=True)
        because that part is expensive. No to_version, because this only
        covers the current pending jump."""
        data = _data_or_raise()
        entity_id = call.data[ATTR_ENTITY_ID]
        # export_entry rather than the raw cache, so status and timing aren't
        # up to _RECHECK_INTERVAL stale, as in _handle_updates and diagnostics.
        cached = data.coordinator.export_entry(_cached_or_raise(data, entity_id), dt_util.utcnow())
        to_version = cached["latest_version"]

        pending = data.install_manager.pending_for(entity_id)
        auto_install_at = (
            pending.execute_at.isoformat() if pending is not None and pending.to_version == to_version else None
        )

        ai_check = data.install_manager.ai_check_result(entity_id, to_version)
        ai_safety_check = {"status": ai_check[0], "reason": ai_check[1]} if ai_check is not None else None

        community_verdict = cached.get("community_verdict")
        community_votes = (
            {
                "healthy_count": community_verdict.get("healthy_count", 0),
                "problematic_count": community_verdict.get("problematic_count", 0),
            }
            if community_verdict is not None
            else None
        )

        result: ServiceResponse = {
            "jump_from": cached.get("installed_version"),
            "jump_to": to_version,
            "jump_size": cached["version_size"],
            "status": cached["status"],
            # Orthogonal to status: some update entities (e.g. firmware
            # that must be flashed manually) only report that a newer
            # version exists, with no real install action at all.
            # auto_install stays null and cancel_scheduled_install is a
            # silent no-op for one of these (announcer.py gates auto-
            # install on this same flag), which a caller can't otherwise
            # tell apart from an ordinary pending update without reading
            # the raw entity's own supported_features itself.
            "installable": cached["installable"],
            "available": cached.get("available_since"),
            # ready_at (a projection while waiting) and ready_since (set once
            # ready) are never both set, so they are combined into one "ready"
            # moment.
            "ready": cached.get("ready_at") or cached.get("ready_since"),
            "auto_install": auto_install_at,
            "community_votes": community_votes,
            "ai_safety_check": ai_safety_check,
            "custom_message": data.install_manager.custom_message(entity_id, to_version),
        }
        if call.data[ATTR_RELEASE_NOTES]:
            # Same entity_id/to_version this function already resolved
            # above (to_version is already cached["latest_version"] by
            # this point, never None, so there's nothing left for
            # _async_get_release_notes's own fallback to resolve here).
            notes_result = await _async_get_release_notes(entity_id, to_version)
            # messages are included because an entity's warnings matter to
            # automations too. release_url is the destination version's release
            # page, as everywhere else.
            result["release_notes"] = {
                "notes": notes_result["notes"],
                "messages": notes_result["messages"],
                "release_url": notes_result["release_url"],
            }
        return result

    async def _async_get_release_notes_service(call: ServiceCall) -> ServiceResponse:
        """The registered get_release_notes entry point, adapting a
        ServiceCall to _async_get_release_notes. Internal callers use the
        plain function."""
        return await _async_get_release_notes(call.data[ATTR_ENTITY_ID], call.data.get(ATTR_TO_VERSION))

    if not hass.services.has_service(DOMAIN, SERVICE_GET_RELEASE_NOTES):
        hass.services.async_register(
            DOMAIN,
            SERVICE_GET_RELEASE_NOTES,
            _async_get_release_notes_service,
            schema=_SERVICE_SCHEMA,
            supports_response=SupportsResponse.ONLY,
        )
        hass.services.async_register(
            DOMAIN,
            SERVICE_CANCEL_SCHEDULED_INSTALL,
            _async_cancel_scheduled_install,
            schema=_CANCEL_SCHEDULED_INSTALL_SCHEMA,
        )
        hass.services.async_register(
            DOMAIN,
            SERVICE_GET_DETAILS,
            _async_get_details,
            schema=_GET_DETAILS_SCHEMA,
            supports_response=SupportsResponse.ONLY,
        )
        hass.services.async_register(
            DOMAIN,
            SERVICE_SET_CUSTOM_MESSAGE,
            _async_set_custom_message,
            schema=_SET_CUSTOM_MESSAGE_SCHEMA,
        )

    # Always reassigned, even on a reload's otherwise-skipped path above:
    # entry.runtime_data is a brand new UpdateManagerData instance on
    # every single async_setup_entry run (see this function's own
    # docstring), so the previous reload's reference would otherwise be
    # left dangling on an object nothing points to anymore.
    data = _get_data(hass)
    if data is not None:
        data.get_release_notes = _async_get_release_notes

        # The coordinator is new on every setup, so registering again on a
        # reload doesn't leak listeners.
        last_synced_entity_ids: list[str | None] = [None]
        _async_sync_tracked_entity_selectors(hass, data, last_synced_entity_ids)
        data.coordinator.async_add_listener(
            lambda: _async_sync_tracked_entity_selectors(hass, data, last_synced_entity_ids)
        )
