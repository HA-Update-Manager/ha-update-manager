"""The dataclass stored in entry.runtime_data for this single-instance
integration. Its own module because every platform and websocket_api.py need
the type, and defining it in __init__.py would be circular."""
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
    # Settings > Notifications' Activity and Phone halves, synced by
    # async_apply_options like the Sidebar halves.
    notification_dispatcher: NotificationDispatcher
    # manifest.json's version, read once in async_setup_entry for the device
    # page's sw_version. Cached because device_info() is sync and the version
    # only changes on a reload.
    integration_version: str
    # Set by services.py's async_setup_services right after construction, so
    # internal callers reach the get_release_notes pipeline without calling the
    # deprecated service.
    get_release_notes: Callable[[str, str | None], Awaitable[ServiceResponse]] | None = None


# Explicit TypeAlias, not a bare assignment. Without it, homeassistant
# not being locally installable (see quality_scale.yaml's own
# test-coverage comment) means ConfigEntry itself resolves to Any, and
# mypy won't otherwise treat a subscript of an unresolved base as a real
# type alias usable in annotations elsewhere.
UpdateManagerConfigEntry: TypeAlias = ConfigEntry[UpdateManagerData]


def get_entry(hass: HomeAssistant) -> UpdateManagerConfigEntry | None:
    """The integration's only config entry, or None before setup. Shared by
    the websocket handlers and repairs.py."""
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
