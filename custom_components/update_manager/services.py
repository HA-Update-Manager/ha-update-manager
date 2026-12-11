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
direct user feedback, 2026-09-29 ("het moet exact gelijk zijn aan wat we
tonen, want daar hebben we veel werk en optimalisaties in zitten"), after
two earlier passes each still missed a real piece of the dialog's own
pipeline. Mirrors every step, in the same order:
  1. Native entity notes if it supports UpdateEntityFeature.RELEASE_NOTES,
     else its plain release_summary attribute (_fetchNativeReleaseNotes/
     the dialog's own supportsReleaseNotes branch).
  2. Falls back to the GitHub-compiled range whenever step 1 has nothing
     (async_fetch_github_release_notes, already shared with
     websocket_api.py's own dialog-facing handler).
  2b. Still empty after that, one last lookup/range-compile against
      zigpy-ota's own native OTA index (zigbee_ota_release_notes.py, a
      port of the dialog's own final fallback call to
      update_manager/zigbee_ota_release_notes; see that module's own
      docstring for the matching rule, not gated on entity/integration
      type).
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
  6. For Home Assistant Core specifically, resolves the real blog
     announcement link (async_fetch_core_announcement, already shared with
     websocket_api.py's own dialog-facing handler) in place of the plain
     GitHub releases tag link, same as withCoreAnnouncement.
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
from homeassistant.helpers.translation import async_get_translations

from .addon_upstream_repos import addon_upstream_repo, normalize_addon_version
from .changelog_trim import trim_changelog_to_version
from .const import ATTR_TO_VERSION, DOMAIN, SERVICE_CANCEL_SCHEDULED_INSTALL, SERVICE_GET_RELEASE_NOTES
from .coordinator import home_assistant_component_for_entity
from .embedded_upstream_release import find_embedded_upstream_release, find_self_reference_repo
from .github_release_notes import parse_release_url
from .release_notes_decoration import decorate_release_notes, is_supervisor_no_changelog_placeholder
from .runtime_data import UpdateManagerData
from .runtime_data import get_data as _get_data
from .websocket_api import async_fetch_core_announcement, async_fetch_github_release_notes
from .zigbee import device_for_entity
from .zigbee_ota_index import async_get_zigbee_ota_index
from .zigbee_ota_release_notes import find_zigbee_ota_release_notes, parse_zigbee_ota_version

_SERVICE_SCHEMA = vol.Schema(
    {
        vol.Required(ATTR_ENTITY_ID): cv.entity_id,
        vol.Optional(ATTR_TO_VERSION): str,
    }
)


@callback
def async_setup_services(hass: HomeAssistant) -> None:
    """Idempotent, same guard other single-instance setup helpers in this
    project already use -- harmless if async_setup_entry ever runs more
    than once for this integration's own lifetime (a reload does not
    re-run this module's import, so re-registering the exact same service
    callback again would otherwise be silently redundant, not broken, but
    there's no reason to)."""
    if hass.services.has_service(DOMAIN, SERVICE_GET_RELEASE_NOTES):
        return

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
        """Mirrors update-manager-panel.js's own supportsReleaseNotes
        branch exactly: an entity that declares UpdateEntityFeature.
        RELEASE_NOTES generates notes on demand (fetched here straight off
        the entity itself -- homeassistant/components/update/__init__.py's
        own websocket_release_notes, called directly instead of through a
        websocket round-trip to ourselves); one that doesn't just exposes
        a plain release_summary attribute instead. Checked off the
        entity's own *state* attribute (matching how every other feature
        check in this project already reads supported_features, and
        exactly what the dialog itself branches on), not the live entity
        object's own property -- the two should always agree, but the
        state is what the dialog's own branching decision is actually
        keyed off.

        Neither is guaranteed to actually have anything (confirmed live:
        HACS's own async_release_notes() returns None whenever
        pending_restart is still true, or the installed version isn't in
        its own published_tags), so the caller falls back to the
        GitHub-compiled range whenever this comes back empty either way.
        Found live, 2026-09-27: skipping the RELEASE_NOTES branch entirely
        returned nothing at all for a Supervisor add-on, which (like every
        add-on) never sets release_url either, so the GitHub-only fallback
        had nothing to work with even though the entity's own real release
        notes were right there.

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
        # No from_version/to_version here -- a single release's own body,
        # never a compiled range, same as the dialog's own call.
        result = await async_fetch_github_release_notes(hass, upstream_url, access_token, None, None)
        if result is None:
            return notes
        _owner, _repo, upstream_notes, _corrected_url = result
        if not upstream_notes:
            return notes
        upstream_notes = decorate_release_notes(upstream_notes, found.owner, found.repo)
        return f"{notes}\n\n---\n\n**{found.owner}/{found.repo}'s own release notes:**\n\n{upstream_notes}"

    async def _async_zigbee_ota_fallback(entity_id: str, from_version: str | None, to_version: str | None) -> str | None:
        """Mirrors update-manager-panel.js's own final release-notes
        fallback call (update_manager/zigbee_ota_release_notes) -- matched
        against zigpy-ota's own native OTA index. See that websocket
        handler's own docstring, and zigbee_ota_release_notes.py's own
        module docstring, for the full reasoning (including why this is
        deliberately not gated on entity/integration type, and how a
        from_version/to_version range gets compiled). None for anything
        that isn't a genuine, unambiguous match, same graceful "nothing to
        add" treatment as every other fallback in this pipeline."""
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

    async def _async_get_release_notes(call: ServiceCall) -> ServiceResponse:
        data = _data_or_raise()
        entity_id = call.data[ATTR_ENTITY_ID]
        cached = _cached_or_raise(data, entity_id)
        release_url = cached.get("release_url")
        from_version = cached.get("installed_version")
        # Defaults to the entity's own current latest_version, not a
        # required field -- see const.py's own ATTR_TO_VERSION comment for
        # why.
        to_version = call.data.get(ATTR_TO_VERSION) or cached["latest_version"]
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
        # Explicitly declared here too, same reasoning as owner/repo/
        # corrected_url above: without it, mypy infers notes' own type
        # from wherever it's first assigned below (the if-branch's own
        # narrowed str), not the wider str | None both branches, and the
        # rest of this function, actually need.
        notes: str | None = None
        main_notes = await _async_main_notes(entity_id)
        if main_notes:
            notes = main_notes
        else:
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
            owner, repo, notes, corrected_url = (None, None, None, None) if result is None else result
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

        # For Home Assistant Core specifically, the real blog announcement
        # link takes over from the plain GitHub releases tag link, same as
        # withCoreAnnouncement -- home_assistant_component_for_entity, not
        # a hardcoded entity_id, so this still matches on an instance whose
        # registry is still carrying an older unique_id/entity_id scheme
        # (see that function's own drift comment). Keyed on this entity's
        # own current latest_version, not `to_version` -- the dialog's own
        # call does the exact same thing, even when a caller here asks
        # about a specific, different to_version explicitly.
        final_release_url = corrected_url or release_url
        if home_assistant_component_for_entity(hass, entity_id) == "core":
            announcement = await async_fetch_core_announcement(hass, cached["latest_version"])
            if announcement and announcement.get("url"):
                final_release_url = announcement["url"]

        return {
            "notes": notes,
            "messages": await _async_release_notes_messages(entity_id),
            "owner": owner,
            "repo": repo,
            "release_url": final_release_url,
            "from_version": from_version,
            "to_version": to_version,
        }

    async def _async_cancel_scheduled_install(call: ServiceCall) -> None:
        data = _data_or_raise()
        entity_id = call.data[ATTR_ENTITY_ID]
        to_version = call.data.get(ATTR_TO_VERSION)
        if to_version is None:
            to_version = _cached_or_raise(data, entity_id)["latest_version"]
        await data.install_manager.async_cancel(entity_id, to_version)

    hass.services.async_register(
        DOMAIN,
        SERVICE_GET_RELEASE_NOTES,
        _async_get_release_notes,
        schema=_SERVICE_SCHEMA,
        supports_response=SupportsResponse.ONLY,
    )
    hass.services.async_register(
        DOMAIN, SERVICE_CANCEL_SCHEDULED_INSTALL, _async_cancel_scheduled_install, schema=_SERVICE_SCHEMA
    )
