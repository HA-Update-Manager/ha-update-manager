from homeassistant.core import HomeAssistant

DOMAIN = "update_manager"


def localized_strings(hass: HomeAssistant, strings_by_language: dict[str, dict[str, str]]) -> dict[str, str]:
    """hass.config.language with an English fallback, shared by the modules
    with notification strings. Lives here because rollout_manager.py can't
    import it from install_manager.py without a cycle."""
    return strings_by_language.get(hass.config.language, strings_by_language["en"])

# Events on hass.bus with domain-prefixed types, following the
# ha-parcel-integrations event contract
# (https://ha-parcel-integrations.github.io/contract/#events): one per real
# lifecycle moment (a countdown starting, an install landing or failing), with
# no overlapping events. Current counts and membership come from the status
# sensors.
EVENT_ANNOUNCED = f"{DOMAIN}_announced"
EVENT_INSTALLED = f"{DOMAIN}_installed"
EVENT_INSTALL_FAILED = f"{DOMAIN}_install_failed"

# Real Home Assistant actions registered by services.py, so an automation can
# react to EVENT_ANNOUNCED without the panel.
SERVICE_GET_RELEASE_NOTES = "get_release_notes"
SERVICE_CANCEL_SCHEDULED_INSTALL = "cancel_scheduled_install"
# Broader than get_release_notes: an entity's status/timeline/community/
# AI-check picture in one call, alongside (not replacing) get_release_notes.
# See services.py's own _async_get_details for the exact response shape.
SERVICE_GET_DETAILS = "get_details"
# "Bring your own check": an automation runs any check it likes on any update
# and sets a message shown in the dialog's timeline. The built-in AI check
# stays tied to the announce countdown, the only window it is guaranteed to
# have.
SERVICE_SET_CUSTOM_MESSAGE = "set_custom_message"
# `to_version` is only optional on get_release_notes, defaulting to the current
# latest_version. An explicit value isn't validated, so a caller can still
# fetch the notes for the jump an EVENT_ANNOUNCED described.
#
# get_details and cancel_scheduled_install take no to_version, because both
# only ever apply to the current pending jump.
ATTR_TO_VERSION = "to_version"
# get_details only: whether to also include the same (GitHub-rate-limited)
# compiled release notes get_release_notes returns. Opt-in, off by default,
# so a caller that only wants the status/timeline picture never pays for a
# GitHub round-trip it didn't ask for.
ATTR_RELEASE_NOTES = "release_notes"
# set_custom_message's own free-text field. The last call always wins;
# an empty message removes whatever was set before rather than storing
# empty text (install_manager.py's own async_set_custom_message).
ATTR_MESSAGE = "message"
# Shown as its own block above the dialog's timeline, so the length is capped
# in services.py's schema.
MAX_CUSTOM_MESSAGE_LENGTH = 500

# The master switch (on by default) pauses everything Update Manager does on
# its own (auto-install and the hide-postponed auto-skip) without touching
# other settings.
CONF_ENABLED = "enabled"

CONF_SMALL_WAIT_DAYS = "small_wait_days"
CONF_SMALL_AUTO_INSTALL = "small_auto_install"
CONF_MEDIUM_WAIT_DAYS = "medium_wait_days"
CONF_MEDIUM_AUTO_INSTALL = "medium_auto_install"
CONF_LARGE_WAIT_DAYS = "large_wait_days"
CONF_LARGE_AUTO_INSTALL = "large_auto_install"

# Two independent settings per size (small, medium, large, see semver.py): how
# long to wait, and whether Update Manager installs once the wait ends.
# Anything semver.py can't place counts as "large".
CONF_ANNOUNCE_HOURS = "announce_hours"
DEFAULT_ANNOUNCE_HOURS = 24

# Optional, off by default (None/absent = feature off entirely): the
# ai_task entity whose generate_data result gets to cancel an announced
# auto-install, same window a person has to cancel it by hand
# (CONF_ANNOUNCE_HOURS above), so this is never read on its own, only ever
# alongside that setting. Not in DEFAULT_WAIT_DAYS: that dict is
# specifically the wait/auto-install values a fresh config entry reads as,
# not a catch-all for every optional setting, so read with a plain
# .get(CONF_AI_SAFETY_CHECK_ENTITY_ID, None), same ad hoc default pattern
# the list-valued settings below already use.
CONF_AI_SAFETY_CHECK_ENTITY_ID = "ai_safety_check_entity_id"

# An optional, shared schedule of weekdays and times when an update may become
# ready (#4), applied after the wait (see postponement_schedule.py). 14 flat
# keys, like every other option. Empty means unrestricted, so no migration is
# needed; an empty time means any time that day.
#
# Generated from a day-name list, index 0 Monday to 6 Sunday like
# datetime.weekday(), since nothing refers to one day's key by name.
_READY_WEEKDAYS = ("monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday")
WEEKDAY_READY_OPTION_KEYS: tuple[tuple[str, str], ...] = tuple(
    (f"{day}_ready_enabled", f"{day}_ready_time") for day in _READY_WEEKDAYS
)

# User-picked exclusions on top of the hard Core, Supervisor and HAOS
# exclusion: still shown in Updates and History, just never auto-installed.
CONF_EXCLUDED_ENTITIES = "excluded_entities"

# The opposite override (#10): these entities skip the wait and the
# announcement and install as soon as an update is available, whatever the size
# rules and votes say. Only an exclusion or an explicit skip outranks it. An
# entity can't be in both lists; async_apply_options rejects that.
CONF_WHITELISTED_ENTITIES = "whitelisted_entities"

# On by default. See staging_skip.py for what it does.
CONF_HIDE_POSTPONED = "hide_postponed"

# Display filters for the panel's Updates tab only, read and written by the
# panel; they don't touch HA's update state or any rule. They mirror HA's own
# "Show skipped updates" menu item, as two toggles that are saved. Both default
# to shown.
CONF_SHOW_SKIPPED_UPDATES = "show_skipped_updates"
CONF_SHOW_NOT_INSTALLABLE_UPDATES = "show_not_installable_updates"

# GitHub usernames whose judgment outranks your own wait and auto-install rules
# for a jump. Empty by default; a list, so several people can be trusted. See
# announcer.py's effective_auto_install_state for disagreements.
CONF_TRUSTED_VOTERS = "trusted_voters"

# The wait and auto-install values a fresh config entry (options == {}) uses,
# and the Settings tab's pre-fill. The old presets are gone; only this set
# remains.
#
# auto_install defaults to False everywhere, because Update Manager calling
# update.install should never switch on silently.
DEFAULT_WAIT_DAYS: dict[str, int | bool] = {
    CONF_SMALL_WAIT_DAYS: 1,
    CONF_SMALL_AUTO_INSTALL: False,
    CONF_MEDIUM_WAIT_DAYS: 3,
    CONF_MEDIUM_AUTO_INSTALL: False,
    CONF_LARGE_WAIT_DAYS: 7,
    CONF_LARGE_AUTO_INSTALL: False,
    CONF_ANNOUNCE_HOURS: DEFAULT_ANNOUNCE_HOURS,
}

# Per-category Sidebar notification setting (Settings > Notifications).
# Activity logging always happens (see notification_dispatcher.py). The
# category names match the blueprint's notify_* inputs and the panel dialog.
CONF_NOTIFY_SCHEDULED_SIDEBAR = "notify_scheduled_sidebar"
CONF_NOTIFY_MANUAL_SIDEBAR = "notify_manual_sidebar"
CONF_NOTIFY_INSTALLED_SIDEBAR = "notify_installed_sidebar"
CONF_NOTIFY_FAILED_SIDEBAR = "notify_failed_sidebar"
CONF_NOTIFY_STUCK_SIDEBAR = "notify_stuck_sidebar"

# Per-category Phone push notification preference, same dialog, same
# categories, named "_phone" to match the panel's own "Phone" toggle label
# (see CONF_NOTIFY_*_SIDEBAR's own comment on keeping one vocabulary).
# Native replacement for the Notifications blueprint's own 5 notify_*
# inputs, during the transition announced for around February 2027 (see
# notification_dispatcher.py). Independent of notify_targets below: a
# category can be on here with notify_targets still empty, which simply
# means nothing to send to yet.
CONF_NOTIFY_SCHEDULED_PHONE = "notify_scheduled_phone"
CONF_NOTIFY_MANUAL_PHONE = "notify_manual_phone"
CONF_NOTIFY_INSTALLED_PHONE = "notify_installed_phone"
CONF_NOTIFY_FAILED_PHONE = "notify_failed_phone"
CONF_NOTIFY_STUCK_PHONE = "notify_stuck_phone"

# Who gets a Phone push: notify entities (such as "notify.mobile_app_iphone")
# or legacy notify service names (such as a notify group). See
# notify_phone.is_notify_entity. Empty by default, so nobody is notified until
# this is filled in.
CONF_NOTIFY_TARGETS = "notify_targets"

# Scheduled, Failed and Stuck default to Sidebar on, as their notifications
# already existed; Installed and Needs manual install default to off. Phone
# defaults to on for all five, like the blueprint's defaults.
DEFAULT_NOTIFY_SETTINGS: dict[str, bool] = {
    CONF_NOTIFY_SCHEDULED_SIDEBAR: True,
    CONF_NOTIFY_MANUAL_SIDEBAR: False,
    CONF_NOTIFY_INSTALLED_SIDEBAR: False,
    CONF_NOTIFY_FAILED_SIDEBAR: True,
    CONF_NOTIFY_STUCK_SIDEBAR: True,
    CONF_NOTIFY_SCHEDULED_PHONE: True,
    CONF_NOTIFY_MANUAL_PHONE: True,
    CONF_NOTIFY_INSTALLED_PHONE: True,
    CONF_NOTIFY_FAILED_PHONE: True,
    CONF_NOTIFY_STUCK_PHONE: True,
}

# Not part of DEFAULT_NOTIFY_SETTINGS: that dict is specifically the
# category booleans the save-settings schema builds itself from (see
# websocket_api.py), while this is a separate, list-valued setting read
# with its own ad hoc default, same pattern CONF_EXCLUDED_ENTITIES/
# CONF_WHITELISTED_ENTITIES already use for their own list-valued options.
DEFAULT_NOTIFY_TARGETS: list[str] = []

# websocket_api.py matches a user's own saved blueprint file against this
# to find out whether it's the one this project ships (a saved blueprint's
# own file path can't be assumed, see that handler's own comment), so the
# panel can point at a user's existing automation using it, or (once Phone
# support has fully replaced it, see notification_dispatcher.py's own
# docstring) warn that it's still around.
NOTIFICATIONS_BLUEPRINT_SOURCE_URL = (
    "https://github.com/HA-Update-Manager/ha-update-manager/blob/main/blueprints/automation/update_manager/notifications.yaml"
)
