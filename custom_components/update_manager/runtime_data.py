"""The single dataclass entry.runtime_data holds for this integration's one
config entry (config_flow enforces single-instance, see websocket_api.py's
own docstring) -- replaces hass.data[DOMAIN], closing quality_scale.yaml's
own runtime-data gap. A separate module, not defined in __init__.py itself:
every platform (sensor.py/switch.py/diagnostics.py) and websocket_api.py all
need this same type for their own annotations, and __init__.py already
imports from websocket_api, so defining it there would be circular.
"""
from __future__ import annotations

from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from typing import TypeAlias

from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant, ServiceResponse

from .community_verdict import CommunityVerdictManager
from .const import DOMAIN
from .coordinator import UpdateManagerCoordinator
from .firmware_version_registry import FirmwareVersionManager
from .github_auth import GitHubAuthManager
from .install_log import InstallLog
from .install_manager import InstallManager
from .my_votes import MyVotesManager
from .notification_dispatcher import NotificationDispatcher
from .release_notes_cache import ReleaseNotesCache
from .rollout_manager import RolloutManager
from .staging_skip import StagingSkipManager
from .voter_stats import VoterStatsManager


@dataclass
class UpdateManagerData:
    coordinator: UpdateManagerCoordinator
    install_log: InstallLog
    install_manager: InstallManager
    staging_skip_manager: StagingSkipManager
    rollout_manager: RolloutManager
    community_verdict_manager: CommunityVerdictManager
    release_notes_cache: ReleaseNotesCache
    github_auth_manager: GitHubAuthManager
    my_votes_manager: MyVotesManager
    firmware_version_manager: FirmwareVersionManager
    voter_stats_manager: VoterStatsManager
    # Settings > Notifications' Activity and Phone halves (see
    # notification_dispatcher.py's own docstring) -- needed here so
    # websocket_api.py's own async_apply_options can sync a settings save
    # to it the same way it already does for install_manager/rollout_
    # manager's own Sidebar halves.
    notification_dispatcher: NotificationDispatcher
    # manifest.json's own version (str(Integration.version)), fetched once in
    # __init__.py's async_setup_entry -- device.py's own device_info reads
    # this for the device info page's own "Software version" (sw_version),
    # direct user feedback, 2026-08-07, noting the integration's own version
    # was missing from that page. Not re-fetched on every device_info() call
    # (unlike panel.py's own always-fresh read, see that function's own
    # docstring for why *it* deliberately doesn't cache): device_info() is
    # a plain sync function, called from several entities' own __init__
    # (sensor.py/switch.py), not just this async setup -- caching once here
    # keeps it sync-callable everywhere without threading an async fetch
    # through every entity constructor, and a version only actually changes
    # across a reload/restart anyway, exactly when this cache is rebuilt.
    integration_version: str
    # Set once, synchronously, by services.py's own async_setup_services
    # (always just after this dataclass itself is constructed, see
    # __init__.py's own ordering) -- lets this integration's own internal
    # callers (ai_safety_check.py/install_log.py/release_notes_prefetch.py)
    # reach the exact same get_release_notes pipeline the registered,
    # deprecated service itself uses, directly, without going through
    # hass.services.async_call (which would make their own routine
    # background work look like outside use of a service that's actually
    # meant to be migrated away from). None only ever so briefly, between
    # this object's own construction and that assignment, in the same
    # synchronous span of async_setup_entry -- never actually None by the
    # time anything else could call it.
    get_release_notes: Callable[[str, str | None], Awaitable[ServiceResponse]] | None = None


# Explicit TypeAlias, not a bare assignment. Without it, homeassistant
# not being locally installable (see quality_scale.yaml's own
# test-coverage comment) means ConfigEntry itself resolves to Any, and
# mypy won't otherwise treat a subscript of an unresolved base as a real
# type alias usable in annotations elsewhere.
UpdateManagerConfigEntry: TypeAlias = ConfigEntry[UpdateManagerData]


def get_entry(hass: HomeAssistant) -> UpdateManagerConfigEntry | None:
    """The one entry this single-instance integration ever has (config_flow
    enforces this), or None before setup has run. Shared by every websocket
    handler in websocket_api.py and by repairs.py's own fix-flow -- found by
    review, 2026-08-08: repairs.py had grown its own second, independent
    copy of this exact hass.config_entries.async_entries(DOMAIN) lookup,
    which websocket_api.py's own docstring already noted once being worth
    centralizing for exactly this reason."""
    entries = hass.config_entries.async_entries(DOMAIN)
    return entries[0] if entries else None


def get_data(hass: HomeAssistant) -> UpdateManagerData | None:
    """entry.runtime_data for the one entry above, or None before setup has
    run. Uses getattr because ConfigEntry.runtime_data is not defined until
    async_setup_entry assigns it (accessing it earlier raises
    AttributeError, e.g. from a retroactive-install task fired during
    coordinator.async_start())."""
    entry = get_entry(hass)
    return getattr(entry, "runtime_data", None) if entry else None
