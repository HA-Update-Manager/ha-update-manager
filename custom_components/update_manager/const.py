from homeassistant.core import HomeAssistant

DOMAIN = "update_manager"


def localized_strings(hass: HomeAssistant, strings_by_language: dict[str, dict[str, str]]) -> dict[str, str]:
    """hass.config.language, falling back to English -- shared by every
    module with its own per-language notification-string dict
    (install_manager.py, rollout_manager.py) instead of each keeping an
    identical private copy. Lives here (a plain, dependency-free module)
    rather than in either of those two directly: install_manager.py
    imports RolloutManager from rollout_manager.py, so rollout_manager.py
    importing this pure helper back from install_manager.py would be a
    circular import -- found by code review, 2026-08-10."""
    return strings_by_language.get(hass.config.language, strings_by_language["en"])

# Fired on hass.bus, domain-prefixed event_types (same convention as
# ha-parcel-integrations' own event contract, checked directly against
# https://ha-parcel-integrations.github.io/contract/#events while designing
# this): one event per genuine, discrete lifecycle moment an automation
# could reasonably want to react to, not a general "something changed"
# firehose. Deliberately no overlapping/duplicate events for the same fact
# -- an install either failed or succeeded, never both, so there's no
# EVENT_INSTALL_FAILED *and* a generic EVENT_STATUS_CHANGED also firing for
# the same transition. Per-status counts/membership (which updates are
# Ready/Postponed/etc. right now) are already covered by sensor.py's own 5
# status sensors and their attributes -- these events are only for the
# moments in between: a countdown starting, an install actually landing, or
# failing.
EVENT_ANNOUNCED = f"{DOMAIN}_announced"
EVENT_INSTALLED = f"{DOMAIN}_installed"
EVENT_INSTALL_FAILED = f"{DOMAIN}_install_failed"

# Real Home Assistant services (Developer Tools > Actions), not just
# websocket commands the panel itself calls -- registered by services.py so
# an automation can react to EVENT_ANNOUNCED on its own (e.g. running its
# own analysis of the release notes) without needing this project's own
# panel open at all.
SERVICE_GET_RELEASE_NOTES = "get_release_notes"
SERVICE_CANCEL_SCHEDULED_INSTALL = "cancel_scheduled_install"
# Broader than get_release_notes: an entity's status/timeline/community/
# AI-check picture in one call, alongside (not replacing) get_release_notes.
# See services.py's own _async_get_details for the exact response shape.
SERVICE_GET_DETAILS = "get_details"
# "Bring your own check" -- an automation runs whatever check it wants
# (an ai_task call or otherwise) for any update, manual or auto-installed,
# and sets a free-text message that shows up in the detail dialog's own
# timeline. Deliberately generic, not a second built-in AI check: the
# built-in one stays tied to the announce countdown on purpose (that
# timing is the only guarantee it has time to run before an auto-install
# fires), so a looser, user-defined check belongs here instead of trying
# to widen that one's own scope.
SERVICE_SET_CUSTOM_MESSAGE = "set_custom_message"
# `to_version` is optional on get_release_notes only: without it, the
# entity's own current latest_version is used, on the theory that "the
# jump currently pending" is what a caller almost always means -- direct
# user feedback, 2026-09-27. Here an explicit value is a genuine choice:
# get_release_notes never validates it against latest_version at all, so
# a caller after the exact jump EVENT_ANNOUNCED itself described, even if
# a newer one has since become available, can still pass that event's own
# to_version explicitly and get real, meaningful notes back for it.
#
# get_details and cancel_scheduled_install both have no to_version field
# at all (the latter removed the same day get_details's own was, direct
# user feedback, 2026-12-21): get_details only ever answered about the
# entity's own current pending jump anyway (an explicit value there could
# only ever match latest_version, everything else raised). cancel_
# scheduled_install's own install_manager.py:_entry_for_version matches
# a cancellation by an exact to_version equality check against the
# entity's current pending jump, so passing anything else was never
# anything but a silent no-op -- worse than get_details's own case, since
# nothing here even raised on the mismatch.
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
# This field is shown as its own block above the detail dialog's timeline
# (update-manager-panel.js's own custom_message block), not in a scrolling
# area -- a long message would just push the real timeline further down
# the dialog, direct user feedback, 2026-12-22. Enforced in services.py's
# own schema, not here.
MAX_CUSTOM_MESSAGE_LENGTH = 500

# The master switch (default on): pauses every autonomous action Update
# Manager itself takes -- auto-install (announcing/executing) and the
# hide-postponed auto-skip -- without touching any of the other settings
# that decide *what* would happen once unpaused. Not part of any profile
# preset, same reasoning as CONF_EXCLUDED_ENTITIES/CONF_HIDE_POSTPONED: a
# behavior toggle, not a wait/auto-install tuning value.
CONF_ENABLED = "enabled"

CONF_SMALL_WAIT_DAYS = "small_wait_days"
CONF_SMALL_AUTO_INSTALL = "small_auto_install"
CONF_MEDIUM_WAIT_DAYS = "medium_wait_days"
CONF_MEDIUM_AUTO_INSTALL = "medium_auto_install"
CONF_LARGE_WAIT_DAYS = "large_wait_days"
CONF_LARGE_AUTO_INSTALL = "large_auto_install"

# Two independent settings per size (small/medium/large, see semver.py), not
# three mutually exclusive choices: how long to wait (a traffic light, not
# a judgment call), and whether Update
# Manager presses install itself once that wait elapses, or you do. An
# earlier "always needs a manual look" third option, and a separate
# "unknown version type" category, were both removed the same day: neither
# was really about judging anything, and semver.py's own size
# classification already folds "we can't confidently place this" into
# "large" -- a conservative default wait covers it, no separate settings
# category needed.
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

# Optional, shared (not per-size) schedule of allowed weekdays/times an
# update is permitted to become "ready" on -- issue #4, layered on top of the
# wait/auto-install settings above, not a replacement for them (see
# postponement_schedule.py's own docstring for how the two compose). 14 flat
# keys, not one nested-dict-valued option: every existing option here is a
# scalar or flat list, this stays consistent rather than introducing the only
# nested value in the whole schema. Absent/False/empty for every day (the
# default) means "unrestricted", byte-for-byte identical to not having this
# feature at all -- no migration needed, unlike CONF_EXCLUDED_ENTITIES's own
# real, non-empty seeded defaults. "" / absent for a day's own time means
# "any time that day".
#
# Generated from a plain day-name list rather than 14 individually spelled-
# out CONF_* constants -- nothing outside this tuple ever references a single
# day's own key by name (coordinator.py/websocket_api.py both only ever
# iterate the whole tuple), so naming each one individually was pure
# ceremony. Index 0 = Monday .. 6 = Sunday, matching datetime.weekday() and
# PostponementSchedule.days directly -- coordinator.py's own
# schedule_from_options iterates this instead of repeating the 7-day
# enabled/time pair by hand.
_READY_WEEKDAYS = ("monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday")
WEEKDAY_READY_OPTION_KEYS: tuple[tuple[str, str], ...] = tuple(
    (f"{day}_ready_enabled", f"{day}_ready_time") for day in _READY_WEEKDAYS
)

# User-picked, on top of coordinator.py's own hard, non-configurable
# Core/Supervisor/HAOS exclusion -- entities here are still shown normally
# in Updates/History (a real size/status, real history), install_manager.py
# just never auto-installs them, same as the hard exclusion. A plain list of
# entity_ids, not part of any profile preset: this is a per-instance choice
# about *which* entities, not a wait/auto-install tuning value.
CONF_EXCLUDED_ENTITIES = "excluded_entities"

# The opposite standing override, added 2026-10-10 (direct user feedback,
# answers issue #10's own "instant-install allow list" request): an entity
# here skips both the staging wait and the announce-then-wait countdown
# entirely (see announcer.py's own effective_auto_install_state/
# decide_action) and installs the moment it's actually available, size
# rules and community votes included -- the strongest, most explicit signal
# this project has, only a hard exclusion (CONF_EXCLUDED_ENTITIES above) or
# an explicit user skip outranks it. An entity can't be in both lists at
# once (see websocket_api.py's own async_apply_options validation) --
# "never" and "always" contradicting each other has no sensible resolution,
# so it's rejected outright rather than silently picking a winner.
CONF_WHITELISTED_ENTITIES = "whitelisted_entities"

# On by default (changed 2026-07-21, direct user feedback), opt-out rather
# than opt-in. Not part of any profile preset (same reasoning as
# CONF_EXCLUDED_ENTITIES above: a behavior toggle, not a wait/auto-install
# tuning value). See staging_skip.py for what it actually does.
CONF_HIDE_POSTPONED = "hide_postponed"

# Purely a display filter for the panel's own Updates tab, unlike
# CONF_HIDE_POSTPONED above: neither of these touches Home Assistant's own
# update state/count or any staging rule, they only decide whether the
# panel's own "Skipped"/"Not installable" groups get shown at all -- no
# Python code anywhere else ever reads them, both are read/written by the
# panel JS alone (see update-manager-panel.js's own groupUpdates). Mirrors
# Home Assistant's own native /config/system/updates page (ha-config-
# section-updates.ts's own "Show skipped updates" overflow-menu item),
# deliberately following the same pattern/interaction/placement HA itself
# uses, as two independent toggles rather than HA's own single shared one,
# and saved (unlike HA's own page, whose own toggle resets on every visit)
# so the choice sticks across sessions.
# Default True (shown) for both: matches what every existing install
# already sees today, so nothing changes for anyone until they actually
# open the panel's own Updates-tab menu and turn one off.
CONF_SHOW_SKIPPED_UPDATES = "show_skipped_updates"
CONF_SHOW_NOT_INSTALLABLE_UPDATES = "show_not_installable_updates"

# A plain list of GitHub usernames, empty by default: lets someone say they
# trust a specific person's judgment more than their own general wait/
# auto-install rules for a given jump, not part of any profile preset, same
# reasoning as
# CONF_EXCLUDED_ENTITIES: a per-instance choice about *who*, not a
# wait/auto-install tuning value. Direct user feedback, 2026-07-23: a list,
# not a single username -- more than one person's judgement can be trusted
# at once. See announcer.py's own effective_auto_install_state for how
# disagreement among them is resolved.
CONF_TRUSTED_VOTERS = "trusted_voters"

# The wait/auto-install values a freshly-created config entry (options == {})
# reads as, before anyone's ever opened the Settings tab and saved anything
# of their own -- not a distinct, still-selectable "profile": this used to
# be one of three (conservative/balanced/free), but the picker itself was
# removed from the panel a while back, leaving only this one set of numbers
# actually read anywhere (rules_from_options' own fallback, and the
# Settings tab's own pre-fill for a not-yet-saved field). Found live,
# 2026-07-27, direct user feedback: there were no profiles left to preset
# for -- the old conservative/free presets and the "profile" vocabulary
# around them were dead code, not a real, current feature.
#
# auto_install defaults to False everywhere: auto-install is a large enough
# step up in consequence (Update Manager actually calling update.install)
# that it should never switch on silently; a user has to opt in per size
# by hand.
DEFAULT_WAIT_DAYS: dict[str, int | bool] = {
    CONF_SMALL_WAIT_DAYS: 1,
    CONF_SMALL_AUTO_INSTALL: False,
    CONF_MEDIUM_WAIT_DAYS: 3,
    CONF_MEDIUM_AUTO_INSTALL: False,
    CONF_LARGE_WAIT_DAYS: 7,
    CONF_LARGE_AUTO_INSTALL: False,
    CONF_ANNOUNCE_HOURS: DEFAULT_ANNOUNCE_HOURS,
}

# Per-category sidebar persistent notification preference (Settings >
# Notifications dialog). Activity logging isn't configurable at all (see
# notification_dispatcher.py): it's a passive, historical record with no
# interruption, so it always happens, unconditionally, for every category.
# "scheduled"/"manual"/"installed"/"failed"/"stuck" match the blueprint's own
# notify_* input names (minus the notify_ prefix and "_action"/"_failed"
# suffixes) and the panel dialog's own category keys -- one vocabulary across
# all three surfaces, not three slightly different ones.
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

# Who gets notified when a Phone toggle above is on: a list of notify
# *entities* (e.g. "notify.mobile_app_iphone") or bare legacy notify
# *service* names (e.g. "family_notifications" from a `notify: - platform:
# group`, which has no entity at all) -- see notification_dispatcher.py's
# own is_notify_entity for how the two are told apart and dispatched.
# Empty by default: nobody gets a Phone push until this is filled in, no
# matter which categories above are already on.
CONF_NOTIFY_TARGETS = "notify_targets"

# Scheduled/Failed/Stuck default to sidebar-on, matching what the existing
# "Scheduled updates"/"Failed updates"/"Updates that didn't finish" persistent
# notifications already did before this setting existed -- nothing changes
# for anyone until they open this dialog themselves. Installed/Needs-manual-
# install default to sidebar-off: neither had a persistent notification
# before this feature, so "off" is the one choice that changes nothing for
# an existing install. Phone defaults to on for all five, matching the
# Notifications blueprint's own "default: true" on every one of its
# notify_* inputs -- this is a straight native port of that existing
# behavior, not a new design choice, so nothing changes for anyone who
# fills in notify_targets expecting the blueprint's own defaults.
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
