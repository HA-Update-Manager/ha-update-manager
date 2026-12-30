"""Real Home Assistant services (Developer Tools > Actions), not just the
websocket commands the panel itself calls -- see const.py's own
SERVICE_GET_RELEASE_NOTES/SERVICE_CANCEL_SCHEDULED_INSTALL comment for why
these exist at all: they let an automation react to EVENT_ANNOUNCED on its
own (e.g. feeding the release notes to a locally-run LLM) without needing
this project's own panel involved at all.

Both take a single entity_id, not a target selector matching several --
unlike the update.* entities' own services, these operate on Update
Manager's own per-entity bookkeeping for one specific entity at a time, and
get_release_notes' own response is inherently single-entity shaped (one set
of notes), so there's no sensible multi-entity behavior to define.

get_release_notes is built to return exactly what the update-detail
dialog's own Release notes section shows, not an approximation of it --
that dialog's own pipeline already carries real work and optimizations
this service must not silently diverge from, confirmed live, 2026-09-29,
after two earlier passes each still missed a real piece of it. Mirrors
every step, in the same order:
  1. The GitHub-compiled range (async_fetch_github_release_notes, already
     shared with websocket_api.py's own dialog-facing handler) whenever
     release_url actually points to a real GitHub release -- preferred
     over native since 2026-12-16: it always covers every release between
     installed and latest correctly, where a native entity's own notes
     can be incomplete (issue #24) or have their own third-party quirks
     (ha_washdata).
  2. Falls back to native entity notes if it supports
     UpdateEntityFeature.RELEASE_NOTES, else its plain release_summary
     attribute (_fetchNativeReleaseNotes/the dialog's own
     supportsReleaseNotes branch), whenever step 1 has nothing (no
     release_url, not a GitHub one, a private/deleted repo, rate-limited, ...).
  2b. Still empty after that, one last lookup/range-compile against
      zigpy-ota's own native OTA index (zigbee_ota_release_notes.py; see
      that module's own docstring for the matching rule, not gated on
      entity/integration type).
  3. Trims whichever of the two actually produced something down to just
     this jump (changelog_trim.py, a port of _trimChangelogToVersion).
  4. Chases exactly one embedded external upstream release reference, if
     any (embedded_upstream_release.py, a port of
     _findEmbeddedUpstreamRelease/_appendUpstreamReleaseNotes -- an add-on
     whose own notes are just a one-line "bumped to X" pointing at a real
     upstream project like Zigbee2MQTT or Mealie).
  5. Decorates the result (release_notes_decoration.py, a port of
     _decorateReleaseNotes: linkifies #1234/@username references, expands
     :shortcode: emoji), each section decorated against its own repo.
  6. For whichever project has one (BLOG_ANNOUNCEMENT_FETCHERS, already
     shared with websocket_api.py's own dialog-facing handler), resolves
     the real blog announcement link in place of the plain GitHub
     releases tag link, same as withCoreAnnouncement.
An automation gets the identical text (and link) a person would see there,
not a separately-maintained approximation of it.

Also returns `messages` (_async_release_notes_messages), same reasoning:
HA Core 2026.12 lets an entity attach its own warning/info/error message
above its release notes (e.g. "do not unplug the device while updating"),
which the dialog now shows as its own ha-alert per message (see
update-manager-panel.js's own _fetchNativeReleaseNotes comment), an
automation gets those too, translated the same way Core's own (private,
ported here from its real source) release-notes-messages translation does.
"""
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

# Every field besides entity_id, for each of the four services below whose
# entity_id selector gets replaced at runtime (see
# _async_sync_tracked_entity_selectors). Mirrors services.yaml's own fields
# for these exactly (minus entity_id itself) -- kept here, not read back out
# of services.yaml, since async_set_service_schema always replaces a
# service's entire field set, so every field has to be supplied again on
# every call, not just entity_id. Names/descriptions are never actually
# shown from here: ha-service-control.ts looks up
# component.update_manager.services.<service>.fields.<field>.description
# via translations first (strings.json/translations/*.json, unchanged by
# any of this), and only falls back to a field's own "description" if that
# lookup finds nothing -- confirmed against home-assistant/frontend's own
# source. Only the selector shape actually reaches the UI unconditionally,
# so that's the only part that has to stay in sync with services.yaml by
# hand when one of these fields ever changes.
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
    """entity_id's own field definition, restricted to exactly the update
    entities coordinator.cache currently has a pending update for (the
    same set _cached_or_raise's own lookup already gates every one of
    these four services on) -- direct user feedback, 2026-12-22: picking
    from every update.* entity in the house, most of which have nothing
    pending at all, made the entity picker far less useful than it could
    be, and any of the four services reject an untracked entity_id outright
    anyway, so the picker should only ever offer one that would actually
    work. Falls back to the original, unrestricted domain filter whenever
    nothing is currently tracked at all, rather than showing an empty,
    unexplained picker with no valid choice in it."""
    if not tracked_entity_ids:
        return {"required": True, "selector": {"entity": {"filter": {"domain": UPDATE_DOMAIN}}}}
    return {"required": True, "selector": {"entity": {"include_entities": tracked_entity_ids}}}


@callback
def _async_sync_tracked_entity_selectors(hass: HomeAssistant, data: UpdateManagerData, last: list[str | None]) -> None:
    """Refreshes all four services' entity_id selector to match
    coordinator.cache's current keys -- registered below as a coordinator
    listener (fired after every recompute, same hook install_manager.py/
    release_notes_prefetch.py already use for their own per-entity diffing),
    plus one immediate call at setup so the picker is already right before
    the first recompute ever happens.

    last is a single-element list used as a mutable box, not a plain
    variable: this function is a plain, module-level callback (not a
    closure), so it has nothing of its own to hold state in between calls,
    and comparing against the previous list is what keeps this from calling
    async_set_service_schema (and invalidating HA's own all-descriptions
    cache) on every single recompute even when nothing actually changed."""
    tracked_entity_ids = sorted(data.coordinator.cache)
    if tracked_entity_ids == last[0]:
        return
    last[0] = tracked_entity_ids
    entity_id_field = _entity_id_field(tracked_entity_ids)
    for service, extra_fields in _TRACKED_SERVICE_EXTRA_FIELDS.items():
        async_set_service_schema(hass, DOMAIN, service, {"fields": {ATTR_ENTITY_ID: entity_id_field, **extra_fields}})


@callback
def async_setup_services(hass: HomeAssistant) -> None:
    """Always (re)defines this module's own service handlers and makes
    _async_get_release_notes directly reachable via
    UpdateManagerData.get_release_notes (set at the bottom of this
    function) -- that part runs every single time async_setup_entry does,
    first setup and every reload alike, since entry.runtime_data is itself
    freshly rebuilt on every one of those too (see __init__.py's own
    entry.runtime_data = UpdateManagerData(...) call, always just before
    this function runs, so _get_data(hass) below always resolves).

    Only the actual hass.services.async_register calls themselves are
    skipped on a reload (checked right before them, not here): a reload
    doesn't re-run this module's import, so re-registering the exact same
    callback again would be silently redundant, not broken, but there's
    no reason to."""

    def _data_or_raise() -> UpdateManagerData:
        data = _get_data(hass)
        if not data:
            raise ServiceValidationError(translation_domain=DOMAIN, translation_key="not_set_up")
        return data

    def _cached_or_raise(data: UpdateManagerData, entity_id: str) -> dict:
        """coordinator.cache's own entry for entity_id -- the same one the
        panel itself reads installed_version/latest_version/release_url
        from. Missing for anything that isn't a currently tracked update
        entity (a typo, an excluded entity, or one from another domain
        entirely)."""
        cached = data.coordinator.cache.get(entity_id)
        if cached is None:
            raise ServiceValidationError(
                translation_domain=DOMAIN,
                translation_key="unknown_update_entity",
                translation_placeholders={"entity_id": entity_id},
            )
        return cached

    async def _async_main_notes(entity_id: str) -> str | None:
        """Backend-only now: an entity that declares UpdateEntityFeature.
        RELEASE_NOTES generates notes on demand (fetched here straight off
        the entity itself -- homeassistant/components/update/__init__.py's
        own websocket_release_notes, called directly instead of through a
        websocket round-trip to ourselves); one that doesn't just exposes
        a plain release_summary attribute instead. update-manager-panel.js
        used to branch on this exact same RELEASE_NOTES/release_summary
        split itself (a "supportsReleaseNotes" check), but no longer reads
        either directly at all since "Open update" started handing off to
        HA's own native more-info-update dialog instead of rendering
        release notes itself -- this is the only place that distinction
        still matters. Checked off the entity's own *state* attribute
        (matching how every other feature check in this project already
        reads supported_features), not the live entity object's own
        property -- the two should always agree, but the state is what
        this project already keys every other such check off.

        Neither is guaranteed to actually have anything (confirmed live:
        HACS's own async_release_notes() returns None whenever
        pending_restart is still true, or the installed version isn't in
        its own published_tags) -- this is now only ever the caller's own
        fallback, tried once the GitHub-compiled range has nothing (no
        release_url, not a GitHub one, or that attempt itself came back
        empty), not the first thing tried. Found live, 2026-09-27: skipping
        the RELEASE_NOTES branch entirely returned nothing at all for a
        Supervisor add-on, which (like every add-on) never sets release_url
        either, so the GitHub-only fallback had nothing to work with even
        though the entity's own real release notes were right there.

        A Supervisor add-on's own update entity does support RELEASE_NOTES
        (confirmed live against hassio's own update.py, 2026-12-08 --
        corrects an earlier, 2026-08-01 comment here claiming it supported
        neither this nor release_summary at all, no longer accurate),
        taking the RELEASE_NOTES branch below, not the release_summary one
        -- but its own async_release_notes() can itself return Supervisor's
        "no changelog" placeholder (is_supervisor_no_changelog_placeholder's
        own comment) as if it were real content, so that same check applies
        to both branches here, not just release_summary."""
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
        # Third-party entity code (whatever integration provides
        # update.<x>) -- never let it crash this service, same "don't let
        # this crash the service" reasoning update-manager-panel.js's own
        # try/except already applies to the exact same call.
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
        # getattr, not a plain attribute read: release_notes_messages is
        # itself only a real UpdateEntity property since HA Core 2026.12
        # (see this method's own docstring), so an older Core's real entity
        # object has no such attribute at all, confirmed live, 2026-11-27
        # ("'RepositoryUpdateEntity' object has no attribute
        # 'release_notes_messages'"), not merely an always-empty one. Falls
        # through to the exact same "nothing to show" path below either way.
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
        """Mirrors update-manager-panel.js's own _appendUpstreamReleaseNotes:
        looks for exactly one embedded external GitHub release reference
        in `notes` (already trimmed to this jump by the caller, same order
        the dialog itself scans in, and not yet decorated -- matching the
        dialog's own undecorated `notes`/`finalNotes` variable at that
        point), and appends its own notes, labeled and decorated against
        its own repo, when found. Never raises, never removes anything --
        same "nothing to add" graceful no-op as every other release-notes
        enrichment in this project, returns `notes` completely unchanged
        on any failure (no link found, ambiguous, unfetchable, or
        empty)."""
        if not notes:
            return notes
        found = find_embedded_upstream_release(notes, own_owner, own_repo, from_version)
        if found is None:
            return notes
        tag = found.tag or to_version
        if not tag:
            return notes
        upstream_url = f"https://github.com/{found.owner}/{found.repo}/releases/tag/{tag}"
        # from_version deliberately left out -- a single release's own body,
        # never a compiled range, same as the dialog's own call. to_version
        # passed as `tag` itself, though, not left out too: found by live
        # report, 2026-12-17 (go2rtc) -- whenever found.tag is None (a bare
        # releases-listing link, no specific tag named at all), `tag` above
        # is our own to_version string verbatim, which the add-on/entity
        # side has no reason to format the same way the upstream project's
        # own real GitHub tag does (go2rtc's own update entity reports
        # "1.11.0", upstream's real tag is "v1.11.0") -- passing None, None
        # here used to go straight to GitHub's own exact-match single-tag
        # endpoint with that unmatched literal string, a silent 404, nothing
        # ever appended. Passing it as to_version instead routes through
        # this same function's own from_version-or-to_version listing path
        # (websocket_api.py), whose find_release_by_version already strips
        # either side's "v" prefix before comparing -- the same tolerance
        # the rest of this pipeline already has, just missing here. A no-op
        # whenever found.tag was already a real, verbatim-correct tag (the
        # z2m add-on case this function was originally built from): that
        # string already matches GitHub's own listing directly either way.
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
        """Plain args, not a ServiceCall -- this is the one real pipeline
        (see this module's own docstring), called from three different
        places that each shape the request differently: the registered
        get_release_notes service itself (_async_get_release_notes_service
        below, adapting a real ServiceCall), _async_get_details's own
        release_notes=True path (already has both values resolved
        locally), and now this integration's own internal callers
        (ai_safety_check.py/install_log.py/release_notes_prefetch.py, via
        UpdateManagerData.get_release_notes, set once below) -- none of
        which should have to construct a fake ServiceCall just to reach
        this."""
        data = _data_or_raise()
        cached = _cached_or_raise(data, entity_id)
        release_url = cached.get("release_url")
        from_version = cached.get("installed_version")
        # Defaults to the entity's own current latest_version, not a
        # required field -- see const.py's own ATTR_TO_VERSION comment for
        # why.
        to_version = to_version or cached["latest_version"]
        # Fast path: release_notes_prefetch.py already ran this exact call,
        # in the background, the moment this entity's pending update first
        # showed up with this exact (from_version, to_version) pair -- see
        # that module's own docstring. A hit here skips every fetch/trim/
        # decorate step below entirely, not just the network round-trip,
        # since this *is* a previous call's own already-fully-built result.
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
        # True whenever GitHub was the applicable source (own is not None)
        # but this call's own attempt didn't manage to produce a complete,
        # confident answer (a from_version-requested range that fell back
        # to a single release, or nothing at all) -- see
        # async_fetch_github_release_notes's own degraded comment.
        # release_notes_prefetch.py reads this back off the response below
        # to retry such a result later instead of caching it as final.
        # Stays False whenever GitHub was never applicable to begin with
        # (own is None): there would be nothing different to retry for.
        degraded = False
        # Explicitly declared here too, same reasoning as owner/repo/
        # corrected_url above: without it, mypy infers notes' own type
        # from wherever it's first assigned below (the if-branch's own
        # narrowed str), not the wider str | None both branches, and the
        # rest of this function, actually need.
        notes: str | None = None
        # Prefer GitHub whenever release_url actually points to one (`own`,
        # computed above): our own compiled range (compile_release_range)
        # always covers every release between installed and latest
        # correctly, while a native entity's own notes (HACS, Supervisor,
        # ...) are third-party and can be incomplete (issue #24: HACS only
        # ever returns the single latest release once installed falls out
        # of its own published_tags) or quirky in their own right
        # (ha_washdata, 2026-12-16: a compiled release's own body restating
        # its own version as its own internal heading). _async_main_notes
        # is now only ever a fallback for whenever GitHub has nothing at
        # all (no release_url, a private/deleted repo, rate-limited, ...),
        # matching the exact same priority flip made to
        # update-manager-panel.js's own supportsReleaseNotes branch -- see
        # this function's own module docstring for why the two must agree.
        if own is not None:
            # Exactly the same call, with the exact same installed_version
            # -> latest_version range, the update-detail dialog's own
            # release-notes fallback already makes (see
            # update-manager-panel.js's own _fetchGithubReleaseNotesFallback
            # callers) -- an automation gets the identical, already-compiled
            # text a person would see there, not a separately-maintained
            # copy of that logic.
            #
            # Normalized, not the raw from_version/to_version: for a known
            # add-on (addon_upstream_repos.py's own table, release_url above
            # is already that same add-on's corrected tag URL) GitHub's own
            # fetched releases list is keyed by its real tags, never the
            # add-on's own Docker-image-tag suffix -- the raw strings would
            # never match anything in that list at all. A no-op for
            # anything not in that table (normalize_addon_version returns
            # None/the string unchanged), so no behavior change elsewhere.
            # Computed fresh here, not read off cached's own
            # installed_version_display/latest_version_display: to_version
            # specifically can be a caller-supplied override (this
            # function's own ATTR_TO_VERSION handling above), not always
            # cached["latest_version"], so those cached fields (computed
            # against the *cached* latest_version) could disagree.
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
            # owner/repo/corrected_url only ever describe where `notes`
            # itself actually came from -- reset alongside it so a GitHub
            # attempt that resolved to nothing doesn't leave stale,
            # unrelated owner/repo behind once native ends up providing the
            # real content instead.
            owner, repo, corrected_url = None, None, None
            notes = await _async_main_notes(entity_id)
        if not notes:
            notes = await _async_zigbee_ota_fallback(entity_id, from_version, to_version)

        # Trim -> chase an embedded upstream release -> decorate, same
        # order and same "operates on the undecorated, already-trimmed
        # text" reasoning as the dialog's own pipeline -- see each
        # function's own docstring.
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

        # The real blog announcement link takes over from the plain GitHub
        # releases tag link, for whichever project BLOG_ANNOUNCEMENT_FETCHERS
        # (websocket_api.py) already knows how to fetch one for -- one
        # generic dispatch, not this service's own separate if/elif
        # hand-naming each fetcher, found by code review, 2026-12-17: a
        # third project only needing one new row in that dict would
        # otherwise still need a second, independent edit here too, with
        # nothing to catch the two silently drifting apart. Keyed on this
        # entity's own current latest_version, not `to_version` -- the
        # dialog's own call does the exact same thing, even when a caller
        # here asks about a specific, different to_version explicitly.
        final_release_url = corrected_url or release_url
        # Home Assistant Core specifically is matched by
        # home_assistant_component_for_entity, not own_owner/own_repo --
        # an instance whose registry still carries an older unique_id/
        # entity_id scheme (see that function's own drift comment) can't
        # be trusted to have parsed a reliable ("home-assistant", "core")
        # pair from its own release_url the way ESPHome's own entities
        # always can (there's no fixed, finite set of ESPHome entity_ids/
        # unique_ids to hardcode the way Core/Supervisor/OS have, every
        # instance has a different, unpredictable number of them -- see
        # hacs_identity.py's own _ESPHOME_CHANGELOG_URL_RE comment).
        # Resolves to the same canonical pair either way, feeding the one
        # dict lookup below exactly like any other project already does.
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
            # Same "read back by release_notes_prefetch.py's own cache,
            # nothing else cares" reasoning as degraded above -- direct
            # user feedback, 2026-12-27: the compiled notes now embed each
            # release's own GitHub download count (issue #37's own
            # date-under-heading, extended once a download count joined
            # it), which keeps climbing for as long as that release
            # exists, unlike the notes text itself. Lets the prefetcher
            # treat an otherwise-perfectly-fine cached result as worth
            # refreshing anyway once it's old enough for that number to
            # plausibly have moved, without needing a live fetch on every
            # single recompute just to find out it hadn't.
            "fetched_at": dt_util.utcnow().isoformat(),
        }
        # Written back into the shared pending cache by this one, canonical
        # pipeline itself, not only by release_notes_prefetch.py's own
        # background prefetch -- found by /simplify, 2026-12-17:
        # release_notes_prefetch.py was previously the only writer at all,
        # even though a live dialog open or an automation's direct call,
        # on a cache miss (the prefetch hasn't run yet, is in its own
        # retry cooldown, or a large instance's prefetch queue hasn't
        # reached this entity yet), does this exact same full fetch and
        # then threw the result away instead of sharing it with whoever
        # asks next. Guarded against this call's own to_version override
        # (install_log.py's own retroactive backfill, for a historical
        # jump) overwriting this single per-entity slot with a result for
        # a jump that isn't the entity's actual current pending one.
        #
        # Re-read fresh here, not the `cached` snapshot captured at the top
        # of this function -- found by /code-review, 2026-12-17:
        # coordinator.py never mutates its own cache[entity_id] dict in
        # place, it replaces the whole entry with a new one on every
        # recompute (coordinator.py's own self.cache[entity_id] = {...}),
        # so `cached` can already be stale by the time this long,
        # multi-await pipeline above finally finishes -- a superseded or
        # since-installed entity's own now-live state (or outright absence,
        # handled by skipping the write entirely below) is what actually
        # has to gate this, not what was true when this call started.
        live_cached = data.coordinator.cache.get(entity_id)
        if live_cached is not None and to_version == live_cached.get("latest_version"):
            data.release_notes_cache.set_pending(entity_id, result)
        return result

    async def _async_cancel_scheduled_install(call: ServiceCall) -> None:
        """No to_version field -- removed, direct user feedback,
        2026-12-21: install_manager.py's own _entry_for_version matches
        self._cancelled by an exact to_version equality check, so passing
        anything other than the entity's own current latest_version was
        never anything but a silent no-op (never matches the real,
        current pending jump decide_action actually checks against) --
        unlike get_details's own to_version, this one didn't even raise on
        a mismatch, making it a footgun rather than a real choice. The
        panel's own Cancel button (websocket_api.py's cancel_
        pending_install) already always sends the entity's own current
        to_version for this same reason."""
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
        """Broader than get_release_notes: an entity's own status/timeline/
        community/AI-check picture in one call, release notes only on
        request (release_notes=True) since that part alone is the
        expensive, GitHub-rate-limited path. No to_version field at all --
        unlike get_release_notes/cancel_scheduled_install, this only ever
        answers about the entity's own current pending jump, not an
        arbitrary historical one (that's install_log.py's own territory),
        so there was never a real choice to make here: an explicit
        to_version could only ever match cached["latest_version"] anyway
        (anything else raised), making it pure redundancy for every
        caller -- removed instead of kept as a no-op assertion, direct
        user feedback, 2026-12-21."""
        data = _data_or_raise()
        entity_id = call.data[ATTR_ENTITY_ID]
        # export_entry, not the raw cache entry directly: status/
        # available_since/ready_at can otherwise be up to _RECHECK_INTERVAL
        # (15 minutes) stale, purely from time passing with no state_changed
        # event to trigger a recompute -- the exact same reason
        # websocket_api.py's own _handle_updates and diagnostics.py both
        # already go through this, not the bare cache (see status_now's own
        # docstring). version_size/installed_version/community_verdict
        # aren't time-sensitive the same way, safe to read off either.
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
            # coordinator.py's own ready_at and ready_since are
            # complementary, never both set at once (confirmed by reading
            # _resolve_ready_since/_cache_timing_fields): ready_at is a
            # future projection, only set while still "waiting"; ready_since
            # is the stable "since when" instant, only set once genuinely
            # "ready". Combined into one "ready" moment here -- direct user
            # feedback, 2026-12-21: simpler for a caller than two fields
            # with opposite null-logic for what's conceptually one instant.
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
            # messages too, not just notes: an entity's own warning/info/
            # error message (e.g. "do not unplug while updating", see this
            # module's own docstring) matters just as much to an automation
            # as the notes text itself. release_url is the destination
            # version's own release page, same meaning everywhere else in
            # this codebase (the dialog, History) regardless of how many
            # versions this jump actually skips -- notes already covers the
            # full compiled range on its own, release_url is just where to
            # read more. owner/repo stay left out, still not asked for.
            result["release_notes"] = {
                "notes": notes_result["notes"],
                "messages": notes_result["messages"],
                "release_url": notes_result["release_url"],
            }
        return result

    async def _async_get_release_notes_service(call: ServiceCall) -> ServiceResponse:
        """The actual registered get_release_notes entry point -- adapts
        a real ServiceCall into _async_get_release_notes's own plain
        args. Internal callers (UpdateManagerData.get_release_notes, set
        below) go straight to that plain-arg function instead, skipping
        this adapter entirely, not because it would behave any
        differently, but because this is the one place meant for an
        actual, external caller of the service."""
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

        # A fresh UpdateManagerCoordinator per async_setup_entry run (see
        # this dataclass's own docstring), so registering again here on
        # every reload doesn't leak listeners on some older coordinator
        # instance -- the previous one, and everything that ever
        # subscribed to it, goes away with it.
        last_synced_entity_ids: list[str | None] = [None]
        _async_sync_tracked_entity_selectors(hass, data, last_synced_entity_ids)
        data.coordinator.async_add_listener(
            lambda: _async_sync_tracked_entity_selectors(hass, data, last_synced_entity_ids)
        )
