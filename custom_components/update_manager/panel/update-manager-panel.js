/**
 * Update Manager: HA sidebar panel
 *
 * Registered by panel.py through panel_custom and served as a plain ES module
 * without a build step, like this project family's Lovelace cards: one file,
 * HTMLElement plus shadow DOM, no bundler or npm dependency. HA's own frontend
 * components are used directly through document.createElement and property
 * assignment, because they are already registered globally when a panel loads:
 * hass-tabs-subpage for the page chrome (with real per-tab URLs, like
 * /config/devices and HACS) and ha-form for settings.
 *
 * The Updates and History tabs read websocket_api.py's update_manager/updates
 * and update_manager/install_log; Settings uses update_manager/get_settings
 * and update_manager/save_settings instead of the old config flow options
 * step.
 *
 * Auto-install never installs the instant an update is eligible:
 * install_manager.py announces it first with a cancellable countdown, and this
 * panel shows that countdown and its Cancel button. Not a Repair issue,
 * because nothing needs fixing.
 */

// Real HA sub-routes: each tab gets its own URL under the panel's path (such
// as /update-manager/history) through hass-tabs-subpage, so the back button,
// direct links and refresh behave like any other HA settings page.
//
// tabs[].path must be the full absolute path, because hass-tabs-subpage
// matches it against route.prefix + route.path and uses it as the tab's href
// (see hass-tabs-subpage.ts); a relative path sent tabs to the site root.
const PANEL_PATH = "/update-manager";
// HA Core's fixed update entity_id, the same one hacs_identity.py's
// _HOME_ASSISTANT_COMPONENT_BY_ENTITY_ID uses (kept in sync by hand).
const CORE_UPDATE_ENTITY_ID = "update.home_assistant_core_update";
// _updateAllInGroup's own send-order rank (see that method's own comment
// for the full reasoning): 0 for an ordinary "safe"-tier update, 1 for
// Core itself, 2 for anything with device_class "firmware".
function coreDispatchRank(hass, entityId) {
  if (entityId === CORE_UPDATE_ENTITY_ID) return 1;
  const state = hass.states[entityId];
  return state && state.attributes && state.attributes.device_class === "firmware" ? 2 : 0;
}
// Raw MDI SVG path data, not an icon name, because hass-tabs-subpage renders
// tabs through ha-svg-icon (.path=), unlike <ha-icon icon="mdi:...">. Copied
// from @mdi/js (mdiUpdate, mdiHistory, mdiCog), because importing it would
// need a build step. home-assistant-js-websocket's
// Connection.sendMessagePromise (behind hass.callWS) rejects with
// ERR_CONNECTION_LOST (lib/errors.ts) when the connection drops mid-command,
// wrapped as {type: "result", success: false, error: {code: 3, message:
// "Connection lost"}}. Checked like the library's isConnectionLost(): the bare
// number or an object whose .error.code matches.
const WS_ERR_CONNECTION_LOST = 3;

function isConnectionLostError(err) {
  return err === WS_ERR_CONNECTION_LOST || (err && err.error && err.error.code === WS_ERR_CONNECTION_LOST);
}
// A sentinel object, not a string: _loadAll's catch can't look up translated
// text yet (this._tr may be null before _translationsReady resolves, see get
// _tr), so _renderContent resolves it later. An object can never collide with
// a real err.message.
const LOAD_ERROR_CONNECTION_LOST = Symbol("connection_lost");
// Without this, an error without a usable message (a plain object like {code,
// message: ""}) showed as "[object Object]"; JSON.stringify at least shows its
// shape.
function describeLoadError(err) {
  if (err && typeof err.message === "string" && err.message) return err.message;
  if (err && typeof err.code === "string" && err.code) return err.code;
  if (typeof err === "string" && err) return err;
  // JSON.stringify(undefined) returns undefined, not a string, which the `if
  // (this._loadError)` check would treat as no error and hide the banner.
  try {
    const json = JSON.stringify(err);
    if (json !== undefined) return json;
  } catch {
    // Falls through to String(err) below, same as a plain JSON.stringify
    // failure (e.g. a circular reference) already did.
  }
  return String(err);
}

const ICON_UPDATE =
  "M21,10.12H14.22L16.96,7.3C14.23,4.6 9.81,4.5 7.08,7.2C4.35,9.91 4.35,14.28 7.08,17C9.81,19.7 14.23,19.7 16.96,17C18.32,15.65 19,14.08 19,12.1H21C21,14.08 20.12,16.65 18.36,18.39C14.85,21.87 9.15,21.87 5.64,18.39C2.14,14.92 2.11,9.28 5.62,5.81C9.13,2.34 14.76,2.34 18.27,5.81L21,3V10.12M12.5,8V12.25L16,14.33L15.28,15.54L11,13V8H12.5Z";
const ICON_HISTORY =
  "M13.5,8H12V13L16.28,15.54L17,14.33L13.5,12.25V8M13,3A9,9 0 0,0 4,12H1L4.96,16.03L9,12H6A7,7 0 0,1 13,5A7,7 0 0,1 20,12A7,7 0 0,1 13,19C11.07,19 9.32,18.21 8.06,16.94L6.64,18.36C8.27,20 10.5,21 13,21A9,9 0 0,0 22,12A9,9 0 0,0 13,3";
const ICON_COG =
  "M12,15.5A3.5,3.5 0 0,1 8.5,12A3.5,3.5 0 0,1 12,8.5A3.5,3.5 0 0,1 15.5,12A3.5,3.5 0 0,1 12,15.5M19.43,12.97C19.47,12.65 19.5,12.33 19.5,12C19.5,11.67 19.47,11.34 19.43,11L21.54,9.37C21.73,9.22 21.78,8.95 21.66,8.73L19.66,5.27C19.54,5.05 19.27,4.96 19.05,5.05L16.56,6.05C16.04,5.66 15.5,5.32 14.87,5.07L14.5,2.42C14.46,2.18 14.25,2 14,2H10C9.75,2 9.54,2.18 9.5,2.42L9.13,5.07C8.5,5.32 7.96,5.66 7.44,6.05L4.95,5.05C4.73,4.96 4.46,5.05 4.34,5.27L2.34,8.73C2.21,8.95 2.27,9.22 2.46,9.37L4.57,11C4.53,11.34 4.5,11.67 4.5,12C4.5,12.33 4.53,12.65 4.57,12.97L2.46,14.63C2.27,14.78 2.21,15.05 2.34,15.27L4.34,18.73C4.46,18.95 4.73,19.03 4.95,18.95L7.44,17.94C7.96,18.34 8.5,18.68 9.13,18.93L9.5,21.58C9.54,21.82 9.75,22 10,22H14C14.25,22 14.46,21.82 14.5,21.58L14.87,18.93C15.5,18.67 16.04,18.34 16.56,17.94L19.05,18.95C19.27,19.03 19.54,18.95 19.66,18.73L21.66,15.27C21.78,15.05 21.73,14.78 21.54,14.63L19.43,12.97Z";
// From @mdi/js (mdiAutoDownload, mdiClockOutline), like the tab icons, used on
// the timer pill (see timerBadge). mdiAutoDownload rather than mdiDownload,
// because this icon always means Update Manager's own auto-install.
const ICON_AUTO_DOWNLOAD =
  "M22 17V19H11V17H22M19 4.5V9.5H22L16.5 15L11 9.5H14V4.5H19M10.7 15H8.8L8.1 13H4.9L4.2 15H2.3L5.5 6H7.5L10.7 15M7.65 11.65L6.5 8L5.35 11.65H7.65Z";
// A Marketplace repository's own real download count (see
// _resolveMarketplaceInfo), distinct from ICON_AUTO_DOWNLOAD above, which
// means Update Manager's own auto-install. Verified against
// Templarian/MaterialDesign's own download.svg, the same mdiDownload path
// ha-marketplace-repository-dashboard.ts renders for this stat.
const ICON_DOWNLOAD = "M5,20H19V18H5M19,9H15V3H9V9H5L12,16L19,9Z";
const ICON_CLOCK_OUTLINE =
  "M12,20A8,8 0 0,0 20,12A8,8 0 0,0 12,4A8,8 0 0,0 4,12A8,8 0 0,0 12,20M12,2A10,10 0 0,1 22,12A10,10 0 0,1 12,22C6.47,22 2,17.5 2,12A10,10 0 0,1 12,2M12.5,7V12.25L17,14.92L16.25,16.15L11,13V7H12.5Z";
// "Postponed" (an update blocked on a newer HA Core version, not a plain
// staging wait) gets its own icon, deliberately distinct from
// ICON_CLOCK_OUTLINE above ("waiting"): a paused symbol reads as
// "stopped until something changes", not "counting down on its own".
// (mdi:timer-sand-paused was tried first, but that icon is genuinely
// drawn sideways by MDI itself, its pinch point is centered on the
// x-axis, unlike mdi:timer-sand/timer-sand-complete's own upright,
// y-centered one, which read as a rendering bug, not a deliberate
// "sand can't flow lying down" metaphor, at this badge's small size.)
const ICON_PAUSE_CIRCLE_OUTLINE =
  "M13,16V8H15V16H13M9,16V8H11V16H9M12,2A10,10 0 0,1 22,12A10,10 0 0,1 12,22A10,10 0 0,1 2,12A10,10 0 0,1 12,2M12,4A8,8 0 0,0 4,12A8,8 0 0,0 12,20A8,8 0 0,0 20,12A8,8 0 0,0 12,4Z";
// mdiChevronDown: the history dialog's expand chevron (see _openDetailDialog),
// rotated with .open, instead of ha-expansion-panel's own chevron, whose row
// looked different from the ha-list-item-button rows next to it. Every history
// entry expands the same way.
const ICON_CHEVRON_DOWN = "M7.41,8.58L12,13.17L16.59,8.58L18,10L12,16L6,10L7.41,8.58Z";
// mdiThumbUp and mdiAlert for the community-verdict badge (see verdictBadge):
// thumb-up for no problematic reports, alert for one or more.
const ICON_THUMB_UP =
  "M23 10a2 2 0 0 0-2-2h-6.32l.96-4.57c.02-.1.03-.21.03-.32c0-.41-.17-.79-.44-1.06L14.17 1L7.59 7.58C7.22 7.95 7 8.45 7 9v10a2 2 0 0 0 2 2h9c.83 0 1.54-.5 1.84-1.22l3.02-7.05c.09-.23.14-.47.14-.73zM1 21h4V9H1z";
const ICON_ALERT = "M13 14h-2V9h2m0 9h-2v-2h2M1 21h22L12 2z";
// mdiDeleteOutline from @mdi/js: the remove button of a postponement schedule
// row (see _buildPostponementCard), the same trash icon as the Trusted voters
// field (ha-input-multi) for the same "remove this item" action.
const ICON_DELETE_OUTLINE =
  "M6,19A2,2 0 0,0 8,21H16A2,2 0 0,0 18,19V7H6V19M8,9H16V19H8V9M15.5,4L14.5,3H9.5L8.5,4H5V6H19V4H15.5Z";
// mdiWrench from @mdi/js: the "stuck, needs your attention" icon. Not
// ICON_ALERT (a problematic community verdict) or a warning triangle, because
// nothing is broken; it is just taking long, which HA's Repairs page also
// shows with a wrench.
const ICON_WRENCH =
  "M22.7,19L13.6,9.9C14.5,7.6 14,4.9 12.1,3C10.1,1 7.1,0.6 4.7,1.7L9,6L6,9L1.6,4.7C0.4,7.1 0.9,10.1 2.9,12.1C4.8,14 7.5,14.5 9.8,13.6L18.9,22.7C19.3,23.1 19.9,23.1 20.3,22.7L22.6,20.4C23.1,20 23.1,19.3 22.7,19Z";
// mdiCheckCircleOutline from @mdi/js: the fixed icon of the timeline's "Ready
// to update" step in every state (see _buildTimeline); only its colour
// changes, because no two visible steps may share an icon.
const ICON_CHECK_CIRCLE =
  "M12 2C6.5 2 2 6.5 2 12S6.5 22 12 22 22 17.5 22 12 17.5 2 12 2M12 20C7.59 20 4 16.41 4 12S7.59 4 12 4 20 7.59 20 12 16.41 20 12 20M16.59 7.58L10 14.17L7.41 11.59L6 13L10 17L18 9L16.59 7.58Z";
// mdiCancel from @mdi/js: the timeline's "Skipped" version of the Ready to
// update step (see _buildTimeline), meaning the jump was declined. Not
// ICON_ALERT (a problem) or ICON_DELETE_OUTLINE (removing a list row).
const ICON_CANCEL =
  "M12 2C17.5 2 22 6.5 22 12S17.5 22 12 22 2 17.5 2 12 6.5 2 12 2M12 4C10.1 4 8.4 4.6 7.1 5.7L18.3 16.9C19.3 15.5 20 13.8 20 12C20 7.6 16.4 4 12 4M16.9 18.3L5.7 7.1C4.6 8.4 4 10.1 4 12C4 16.4 7.6 20 12 20C13.9 20 15.6 19.4 16.9 18.3Z";
// mdi:information-outline, verified against Templarian/MaterialDesign-SVG's
// own real source (not guessed), the AI safety check's own "why" button
// next to a "Passed" timeline detail, see _openAiCheckReasonModal.
const ICON_INFO =
  "M11,9H13V7H11M12,20C7.59,20 4,16.41 4,12C4,7.59 7.59,4 12,4C16.41,4 20,7.59 20,12C20,16.41 16.41,20 12,20M12,2A10,10 0 0,0 2,12A10,10 0 0,0 12,22A10,10 0 0,0 22,12A10,10 0 0,0 12,2M11,17H13V11H11V17Z";
// mdi:message-text-outline from MaterialDesign-SVG: set_custom_message's text
// block on the timeline (see _buildTimeline). Not ICON_INFO, because this is
// the fact itself, not an explanation; the outline variant matches the
// timeline's other thin icons.
const ICON_MESSAGE_TEXT =
  "M20,2A2,2 0 0,1 22,4V16A2,2 0 0,1 20,18H6L2,22V4C2,2.89 2.9,2 4,2H20M4,4V17.17L5.17,16H20V4H4M6,7H18V9H6V7M6,11H15V13H6V11Z";

// How long a plain, ungated entity must be seen installing before
// _buildUpdatesList moves it into the "Installing" section, so a sub-second
// install (such as a custom card) doesn't flash the section. Re-checked on the
// next hass push rather than on a timer (see this._installingSince).
const INSTALLING_PROMOTE_DELAY_MS = 1000;

// How long an entity keeps counting as installing after in_progress was last
// seen true, because a sleepy Zigbee device's in_progress turns false between
// wake cycles mid-install (the same as rollout_manager.py's _FRONT_GRACE,
// whose value this mirrors). Without it, a render during such a gap,
// especially after a manual refresh, dropped the entity from the Installing
// section. It only bridges a single false reading, not every long sleep.
const INSTALLING_FLICKER_GRACE_MS = 60000;

// How long an entity keeps its spot in the Installing section after it was
// last shown there (queued, tier-waiting or installing), because whatever
// blocked it can release it a few seconds before in_progress turns true, and
// it would otherwise vanish in between. Shorter than
// INSTALLING_FLICKER_GRACE_MS, because it only bridges that one gap. See
// _buildUpdatesList's installingSectionLastSeenAt, and
// _optimisticallyAdvanceRolloutQueue for the more precise Zigbee queue fix.
const INSTALLING_SECTION_GRACE_MS = 15000;

// How long _stateWithRememberedPercentage keeps showing the last real
// update_percentage after a push reports null while the entity is installing.
// Only bridges a one-off render race; kept short, because an entity can
// legitimately clear the percentage for a long "preparing" phase (HA's
// more-info-update.ts then shows an indeterminate spinner), and a stuck ring
// would mislead.
const REMEMBERED_PERCENTAGE_GRACE_MS = 5000;

// The Updates tab's vote nudge (_buildUpdatesEmptyState): at most this many
// install_log entries are probed through verdict_for_version, stopping at the
// first identifiable one not yet voted on, so a long history can't cause a
// burst of websocket calls.
const VOTE_NUDGE_SCAN_LIMIT = 10;

// How many more "earlier" History entries each "show older history" click
// reveals; not a backend page size. this._installLog can hold hundreds of
// entries, and rebuilding a row for each one on every tab switch was slow, so
// "earlier" starts hidden (see this._historyRenderLimit) and is revealed in
// steps.
const HISTORY_RENDER_PAGE_SIZE = 50;

// Milliseconds between each staggered device-identity and
// community-identifiable warm call in _loadAll, to stay gentle like the
// backend's staggers.
const WARM_STAGGER_MS = 20;

// Module-level, not on the instance: HA's panel loader doesn't keep the same
// UpdateManagerPanel instance across navigation (set hass's `first =
// !this._hass` branch runs _initialLoad() again), and a module value lasts as
// long as the script is loaded, like this._releaseNotesCache. _loadAll() only
// resets it when install_log's newest entry changed, because
// _checkForNewUpdateEntities calls it for any update entity change in the
// house. undefined (not resolved yet) or a real {type: ...} object once known,
// one sentinel instead of a separate boolean to keep in sync.
let _voteNudgeOutcome;
// A second qualifying candidate, resolved together with the shown one
// (_voteNudgeOutcome), so it is promoted instantly after a vote instead of a
// new scan with a loader (see _advanceVoteNudge).
let _voteNudgePrefetched = null;
// Every entity_id this session already resolved (shown, prefetched or voted),
// so a background refill (_scanVoteNudgeCandidates) never probes it again and
// VOTE_NUDGE_SCAN_LIMIT's probes go to untried candidates.
let _voteNudgeSeenEntityIds = new Set();
// The same as _voteNudgeSeenEntityIds, keyed by device identity (manufacturer
// and model, through _deviceIdentityPromise) plus the destination version, so
// several identical Zigbee devices making the same jump are only asked about
// once. Not just (from_version, to_version), because two different products
// can share a version jump. This is the identity hacs_identity.py's
// ResolvedIdentity uses for a "devices" vote, resolved client-side instead of
// waiting for the vote to propagate.
let _voteNudgeSeenJumps = new Set();
// The comparison baseline for the reset above must be module-level too,
// because a fresh instance's this._installLog starts undefined and would make
// every first _loadAll() look like a change, discarding a still valid cache on
// every panel visit.
let _lastKnownNewestInstall;

// The one place that decides "problematic means the alert icon, otherwise
// thumb-up".
function verdictIcon(isProblematic) {
  return isProblematic ? ICON_ALERT : ICON_THUMB_UP;
}

// TRANSLATIONS lives in translations.js, loaded dynamically rather than with a
// static `import`, which would bypass panel.py's _panel_js_cache_key cache
// busting (see _loadTranslations).
//
// It reuses this module's own ?v= query string (from import.meta.url), and
// _panel_js_cache_key hashes both files, so translations.js is cache-busted
// together with this file.
function _loadTranslations() {
  const panelUrl = new URL(import.meta.url);
  const translationsUrl = new URL(`translations.js${panelUrl.search}`, panelUrl);
  return import(translationsUrl.href).then((module) => module.TRANSLATIONS);
}
const _translationsPromise = _loadTranslations();
// Seconds per unit, in the same order as tr.units, kept separate from the
// translated words.
const _UNIT_SECONDS = [365 * 24 * 3600, 30 * 24 * 3600, 7 * 24 * 3600, 24 * 3600, 3600, 60];

const TAB_DEFS = [
  { tab: "updates", relativePath: "/updates", path: `${PANEL_PATH}/updates`, iconPath: ICON_UPDATE, nameKey: "tab_updates" },
  { tab: "history", relativePath: "/history", path: `${PANEL_PATH}/history`, iconPath: ICON_HISTORY, nameKey: "tab_history" },
  { tab: "settings", relativePath: "/settings", path: `${PANEL_PATH}/settings`, iconPath: ICON_COG, nameKey: "tab_settings" },
];

function tabForPath(relativePath) {
  const match = TAB_DEFS.find(
    (t) => relativePath === t.relativePath || relativePath.startsWith(`${t.relativePath}/`)
  );
  return match ? match.tab : "updates";
}

// Native ha-form throughout, so settings look like standard HA. Postponement's
// wait_days and Auto-update's auto_install each get one visible field per size
// rather than an expandable section, because a click to reveal a single
// control costs more than it saves.
const SIZES = ["small", "medium", "large"];

// The 5 Settings > Notifications subsections, in the blueprint's input order
// (notifications.yaml): the two "ready, not acted on" categories first, then
// the three outcomes after an attempt.
const NOTIFICATION_CATEGORIES = [
  {
    labelKey: "notifications_category_scheduled",
    descKey: "notifications_category_scheduled_desc",
    sidebarKey: "notify_scheduled_sidebar",
    phoneKey: "notify_scheduled_phone",
  },
  {
    labelKey: "notifications_category_manual",
    descKey: "notifications_category_manual_desc",
    sidebarKey: "notify_manual_sidebar",
    phoneKey: "notify_manual_phone",
  },
  {
    labelKey: "notifications_category_installed",
    descKey: "notifications_category_installed_desc",
    sidebarKey: "notify_installed_sidebar",
    phoneKey: "notify_installed_phone",
  },
  {
    labelKey: "notifications_category_failed",
    descKey: "notifications_category_failed_desc",
    sidebarKey: "notify_failed_sidebar",
    phoneKey: "notify_failed_phone",
  },
  {
    labelKey: "notifications_category_stuck",
    descKey: "notifications_category_stuck_desc",
    sidebarKey: "notify_stuck_sidebar",
    phoneKey: "notify_stuck_phone",
  },
];

// Monday to Sunday, matching const.py's WEEKDAY_READY_OPTION_KEYS (and
// datetime.weekday() on the backend); the schedule's per-day rows are built
// from this like the per-size sections from SIZES.
const WEEKDAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];

// The vote_reason_* keys, one shared source (see _buildVoteControls). Journey
// A (pending update) offers a filtered, reordered subset with breaking change
// first, because a known breaking change is why that journey exists. Journey B
// (History, installed) offers all five in community-votes' vote.yml order.
const _VOTE_REASON_LABEL_KEYS = {
  "broken functionality": "vote_reason_broken",
  "requires a newer HA version": "vote_reason_requires_newer",
  "is a dev/pre-release build": "vote_reason_dev_build",
  "breaking change": "vote_reason_breaking_change",
  other: "vote_reason_other",
};
const _JOURNEY_B_REASON_ORDER = [
  "broken functionality",
  "requires a newer HA version",
  "is a dev/pre-release build",
  "breaking change",
  "other",
];
const _JOURNEY_A_REASON_ORDER = ["breaking change", "requires a newer HA version", "is a dev/pre-release build"];

// HA never cleans up stored config entry options, so fields from older designs
// can linger. The known-field list comes from SIZES itself, and both load and
// save filter through it, so stale keys are no longer sent.
function knownSettingsFields() {
  const names = [
    "enabled",
    "announce_hours",
    "ai_safety_check_entity_id",
    "excluded_entities",
    "whitelisted_entities",
    "hide_postponed",
    "show_skipped_updates",
    "show_not_installable_updates",
    "trusted_voters",
    "notify_targets",
  ];
  for (const size of SIZES) {
    names.push(`${size}_wait_days`, `${size}_auto_install`);
  }
  for (const day of WEEKDAYS) {
    names.push(`${day}_ready_enabled`, `${day}_ready_time`);
  }
  for (const category of NOTIFICATION_CATEGORIES) {
    names.push(category.sidebarKey, category.phoneKey);
  }
  return names;
}

// Fields that must always be a real array: ha-form's multiple selector emits
// null once the last chip is removed, and save_settings requires a list.
// Coerced here, the one place every field passes through before saving. Blank
// entries (a trusted-voter row cleared instead of removed, see _openListModal)
// are dropped here too, only at save time, so a freshly added empty row in
// ha-input-multi isn't deleted before the user types.
const LIST_SETTINGS_FIELDS = new Set(["excluded_entities", "whitelisted_entities", "trusted_voters", "notify_targets"]);

// trusted_voters only accepts a bare GitHub username at the websocket API
// level. This tolerates a few of the forms someone pasting a profile link
// would actually type (a full https URL, with or without "www.", a bare
// "github.com/...", a leading "/" or "@"), stripping down to just the
// username either way. Only applied at save time (pickKnownSettings
// below), not to the live widget's own value, same as
// LIST_SETTINGS_FIELDS' own blank-entry filtering above.
function _normalizeTrustedVoterUsername(raw) {
  const trimmed = String(raw || "").trim();
  if (!trimmed) return trimmed;
  const stripped = trimmed.replace(/^https?:\/\//i, "").replace(/^(?:www\.)?github\.com\//i, "").replace(/^\//, "").replace(/^@/, "");
  return stripped.split("/")[0] || trimmed;
}

// Ported from home-assistant/frontend's copyToClipboard
// (src/common/util/copy-clipboard.ts): navigator.clipboard only exists in a
// secure context, which plain-HTTP HA on a local network isn't, so the hidden
// textarea plus execCommand("copy") fallback is used. Appended to
// document.body rather than this shadowRoot, where execCommand silently
// returned false; nothing here traps focus, so the document-level approach is
// the reliable one.
async function _copyTextToClipboard(text) {
  if (navigator.clipboard) {
    try {
      await navigator.clipboard.writeText(text);
      return;
    } catch (err) {
      // Logged (not the only diagnostic, see _copySettingsToClipboard's
      // own catch too), then falls through to the textarea fallback
      // below: whether the Clipboard API even existed is one thing,
      // whether it rejected and why is a separate, worth-seeing fact,
      // especially for telling a missing secure context apart from a
      // genuine permission denial.
      console.error("Update Manager: navigator.clipboard.writeText failed, trying the execCommand fallback", err);
    }
  }
  const el = document.createElement("textarea");
  el.value = text;
  el.setAttribute("readonly", "");
  el.style.position = "fixed";
  el.style.top = "0";
  el.style.left = "0";
  el.style.opacity = "0";
  document.body.appendChild(el);
  el.select();
  // execCommand's own return value, not assumed true, same reasoning as
  // this function's own comment above.
  const copied = document.execCommand("copy");
  document.body.removeChild(el);
  if (!copied) throw new Error("execCommand('copy') returned false");
}

function pickKnownSettings(data) {
  const known = knownSettingsFields();
  const result = {};
  for (const key of known) {
    if (!(key in data)) continue;
    if (!LIST_SETTINGS_FIELDS.has(key)) {
      result[key] = data[key];
      continue;
    }
    const values = data[key] || [];
    result[key] = (key === "trusted_voters" ? values.map(_normalizeTrustedVoterUsername) : values.map((v) => String(v || "").trim())).filter(Boolean);
  }
  return result;
}

// Statuses sort green, orange, red (safest first). Within "ready", oldest
// available first; within "waiting", soonest to turn green first, because age
// means nothing there (a large update 59 days into a 60-day wait isn't closer
// than a medium one 12 hours from ready).
const STATUS_SORT_PRIORITY = { ready: 0, waiting: 1, skipped: 2 };

// One shared fallback for an unknown or future status, used by every lookup on
// u.status (sort priority, grouping). "waiting", because an unknown status
// should stay visible, and that bucket best fits "not yet actionable" without
// inventing urgency.
const _FALLBACK_STATUS = "waiting";

// Compared tier by tier rather than as one packed number, because "ready"
// needs two different secondary orders (see below), and available_since and
// execute_at are different units.
function compareUpdates(a, b, settings) {
  const priorityOf = (u) => STATUS_SORT_PRIORITY[u.status] ?? STATUS_SORT_PRIORITY[_FALLBACK_STATUS];
  const pa = priorityOf(a);
  const pb = priorityOf(b);
  if (pa !== pb) return pa - pb;

  // Within "ready", an entity counting down to a scheduled auto-install
  // (pending_install, including a failure retry, see install_manager.py's
  // handle_install_failure) sorts soonest execute_at first, ahead of ready
  // entities with nothing scheduled, which keep the oldest-available order
  // below.
  if (a.status === "ready" && b.status === "ready") {
    const aScheduled = a.pending_install != null;
    const bScheduled = b.pending_install != null;
    if (aScheduled !== bScheduled) return aScheduled ? -1 : 1;
    if (aScheduled) {
      return new Date(a.pending_install.execute_at).getTime() - new Date(b.pending_install.execute_at).getTime();
    }
  }

  // Within "waiting", an update blocked on a too-old HA Core sorts below
  // ordinary waits, because nothing counts down for it (see timerBadge's
  // icon-only pill).
  if (a.status === "waiting" && b.status === "waiting") {
    const aBlocked = !!a.postponed_min_ha_version;
    const bBlocked = !!b.postponed_min_ha_version;
    if (aBlocked !== bBlocked) return aBlocked ? 1 : -1;
  }

  const availableSinceSec = (u) => (u.available_since ? Math.floor(new Date(u.available_since).getTime() / 1000) : 0);
  // The number the badge shows, not always remaining_seconds, because the
  // badge counts down to projectedAutoInstallTime (remaining_seconds +
  // announce_hours) when auto-install is projected.
  const waitingSeconds = (u) => {
    const projected = u.status === "waiting" ? projectedAutoInstallTime(u, settings) : null;
    return projected ? Math.round((new Date(projected).getTime() - Date.now()) / 1000) : u.remaining_seconds;
  };
  const secondaryOf = (u) => {
    const w = u.status === "waiting" ? waitingSeconds(u) : null;
    return w != null ? w : availableSinceSec(u);
  };
  return secondaryOf(a) - secondaryOf(b);
}

// Mirrors announcer.py's effective_auto_install_state: a trusted "healthy"
// vote overrides a community block; otherwise any problematic vote means no
// auto-install. Shared by autoInstallEnabledFor and _openDetailDialog's
// heldBackByCommunity, so the list row and the dialog agree. Same precedence
// as announcer.py's community_blocks_auto_install (whitelist, then trusted
// healthy, then problematic count). Most callers read coordinator.py's
// held_back_by_community field instead; this stays for _openDetailDialog's
// optimistic heldBackByCommunity right after a vote, before the backend
// catches up.
function communityBlocksAutoInstall(trustedVote, problematicCount, whitelisted) {
  if (whitelisted) return false;
  if (trustedVote === "healthy") return false;
  return (problematicCount || 0) > 0;
}

// Will this update ever auto-install as configured? Installable, not excluded,
// and the size's *_auto_install setting on. `settings` is the saved settings
// (this._settings), not the form being edited, because that is what
// install_manager.py acts on.
function autoInstallEnabledFor(u, settings) {
  // settings.enabled (the master pause switch, CONF_ENABLED) works like every
  // size's auto_install being off, as in install_manager.py's
  // _async_evaluate_one, so nothing promises an automatic update while paused.
  if (!settings || settings.enabled === false || !u.installable || u.auto_install_excluded || u.native_auto_update) return false;
  // Whitelisted bypasses the size toggle entirely too, same as server-side.
  if (u.auto_install_whitelisted) return true;
  // No override in play here (unlike _openDetailDialog's own
  // heldBackByCommunity below), so the backend's own already-computed
  // field, not a recomputation of it.
  if (u.held_back_by_community) return false;
  return !!settings[`${u.version_size}_auto_install`];
}

// When auto-install would happen for a "waiting" update whose size has
// auto-install on, before any announcement exists. announcer.py's
// decide_action is sequential: the announcement only starts once "ready", so
// the install time is remaining_seconds plus the full announce_hours. The
// waiting phase is shown as the first part of the same countdown. Returns an
// ISO string (like pending_install.execute_at) for relativeTime, or null when
// not projected. auto_install_cancelled (see install_manager.py's
// is_cancelled) also suppresses it, so a cancelled projection disappears right
// after clicking Cancel.
function projectedAutoInstallTime(u, settings) {
  if (u.status !== "waiting" || u.remaining_seconds == null) return null;
  if (u.auto_install_cancelled) return null;
  if (!autoInstallEnabledFor(u, settings) || settings.announce_hours == null) return null;
  return new Date(new Date(u.ready_at).getTime() + settings.announce_hours * 3600 * 1000).toISOString();
}

// "Ready" covers two cases: nothing planned (you install it yourself) or an
// auto-install counting down. status_pending_install shows the difference
// here. Plain labels without numbers; the "when" is in the timer pill (see
// timerBadge).
function statusText(tr, u, settings, hass) {
  // Overrides every other status: while an install runs, an earlier "waiting"
  // or "skipped" no longer describes what is happening.
  if (updateIsInstalling(entityState(hass, u.entity_id))) return tr.status_installing;
  // Checked before the regular status branches below, same reasoning as
  // updateIsInstalling above: an install that already failed once on a
  // too-old HA Core no longer reads as a plain "ready"/"pending_install"
  // update.
  if (u.postponed_min_ha_version) {
    // Doesn't return early, so the auto_install_excluded suffix below still
    // applies to an entity excluded after it was postponed.
    let text = tr.status_postponed(u.postponed_min_ha_version);
    if (u.auto_install_excluded) text += tr.always_manual_suffix;
    return text;
  }
  let text;
  // status is checked before pending_install: decide_action only announces
  // once "ready", never while "waiting", so the two can't overlap and the text
  // can follow status.
  //
  // An absolute clock time (absoluteWhen) rather than a relative countdown,
  // which read as vague. "Will update automatically" is used for both
  // projected and announced installs.
  //
  // absoluteWhen's result is never capitalised (see absoluteWhen), because it
  // sits mid-sentence here.
  if (u.status === "waiting") {
    const projected = projectedAutoInstallTime(u, settings);
    if (projected) {
      text = tr.status_pending_install(absoluteWhen(tr, projected, hass));
    } else if (u.remaining_seconds != null) {
      text = tr.status_waiting_manual(absoluteWhen(tr, u.ready_at, hass));
    } else {
      text = tr.status_waiting_soon;
    }
  } else if (u.pending_install) {
    text = tr.status_pending_install(absoluteWhen(tr, u.pending_install.execute_at, hass));
  } else {
    text = tr[`status_${u.status}`] || u.status;
  }
  if (u.auto_install_excluded) text += tr.always_manual_suffix;
  return text;
}

// The Updates row's trailing pill (see _buildListRow): an auto-download icon
// and clock time for anything that will auto-install (announced or projected,
// see projectedAutoInstallTime), a clock icon and time until ready for
// anything that needs a manual click. The same status-first order and absolute
// times as statusText. Standalone, so absoluteWhen's result is capitalised
// here, the one place where that is correct.
function timerBadge(tr, u, settings, hass, narrow) {
  // The same override as statusText: while an install runs, the row's spinner
  // (see installingIndicatorNode, _buildListRow) replaces the countdown pill.
  if (updateIsInstalling(entityState(hass, u.entity_id))) return { installing: true };
  // Icon-only, no time, same pattern History's own auto-install badge
  // already uses for an icon-only pill (see _buildTimerPill's own
  // docstring): there's no countdown to show, Home Assistant's own "Auto
  // update" toggle installs this on a schedule this panel doesn't control
  // or know. Checked before postponed_min_ha_version/status below since
  // none of those are ever actually reachable for this entity anyway (see
  // effective_auto_install_state's own native_auto_update gate), but
  // explicit here rather than relying on that.
  if (u.native_auto_update) return { icon: ICON_AUTO_DOWNLOAD, title: tr.dialog_timeline_native_auto_update };
  if (u.postponed_min_ha_version) {
    return { icon: ICON_PAUSE_CIRCLE_OUTLINE, text: tr.timer_postponed(u.postponed_min_ha_version) };
  }
  if (u.status === "waiting") {
    const projected = projectedAutoInstallTime(u, settings);
    if (projected) return { icon: ICON_AUTO_DOWNLOAD, text: capitalize(absoluteWhen(tr, projected, hass, true, narrow)) };
    if (u.remaining_seconds != null) {
      return { icon: ICON_CLOCK_OUTLINE, text: capitalize(absoluteWhen(tr, u.ready_at, hass, true, narrow)) };
    }
    return { icon: ICON_CLOCK_OUTLINE, text: tr.relative_soon };
  }
  if (u.pending_install) {
    return {
      icon: ICON_AUTO_DOWNLOAD,
      text: capitalize(absoluteWhen(tr, u.pending_install.execute_at, hass, true, narrow)),
    };
  }
  return null;
}

// The aggregate sentence for a healthy and problematic count, showing both
// numbers when mixed instead of dropping the smaller one. No "you" or
// trusted-voter attribution, because the remaining callers (verdictBadge's
// tooltip, the other-jumps rows) are always about a different jump than the
// dialog's own; see communityVerdictLines for the attributed version.
function aggregatePlainVerdictText(tr, healthyCount, problematicCount) {
  if (healthyCount > 0 && problematicCount > 0) return tr.community_verdict_mixed(healthyCount, problematicCount);
  if (problematicCount > 0) return tr.community_verdict_problematic(problematicCount);
  if (healthyCount > 0) return tr.community_verdict_healthy(healthyCount);
  return null;
}

// One sentence for one verdict direction: named actors (you, trusted voters)
// first, everyone else as "N others", and "others" only when someone in this
// direction is named; otherwise it is "3 people" (aggregatePlainVerdictText).
// Returns null when the direction has no votes.
function communityDirectionSentence(tr, direction, count, myVerdict, trustedVote, trustedVotersMatched) {
  if (count <= 0) return null;
  const named = [];
  if (myVerdict === direction) named.push(tr.community_you_label);
  if (trustedVote === direction) {
    for (const username of trustedVotersMatched || []) named.push(`@${username}`);
  }
  if (named.length === 0) {
    return direction === "healthy" ? tr.community_verdict_healthy(count) : tr.community_verdict_problematic(count);
  }
  const remaining = Math.max(0, count - named.length);
  const items = remaining > 0 ? [...named, tr.community_n_others(remaining)] : named;
  const names = oxfordJoin(tr, items);
  // count is passed too, because Dutch conjugates the verb by number ("meldde"
  // or "meldden"), which the joined names can't tell; English ignores it.
  return direction === "healthy" ? tr.community_verdict_named_healthy(names, count) : tr.community_verdict_named_problematic(names, count);
}

// Both directions, healthy first: the shared source for every
// community-verdict surface (the timeline's Ready to update and Skipped steps,
// _buildCommunitySection's History card), so both directions always render
// independently, whichever one a trusted voter picked.
function communityVerdictLines(tr, healthyCount, problematicCount, myVerdict, trustedVote, trustedVotersMatched) {
  const lines = [];
  const healthyText = communityDirectionSentence(tr, "healthy", healthyCount, myVerdict, trustedVote, trustedVotersMatched);
  if (healthyText) lines.push({ direction: "healthy", icon: verdictIcon(false), text: healthyText });
  const problematicText = communityDirectionSentence(tr, "problematic", problematicCount, myVerdict, trustedVote, trustedVotersMatched);
  if (problematicText) lines.push({ direction: "problematic", icon: verdictIcon(true), text: problematicText });
  return lines;
}

// problematic_reasons is capped server-side (MAX_PROBLEMATIC_REASONS,
// community_verdict_payload.py), most recent first, so the uncapped
// problematicCount minus the listed reasons is how many are hidden. My own
// reason is excluded on both sides (exclude_username), so this holds whether
// or not I voted. Shared by the timeline and _buildCommunitySection.
function hiddenProblematicReasonsCount(problematicCount, myVerdict, reasons) {
  const othersTotal = Math.max(0, problematicCount - (myVerdict === "problematic" ? 1 : 0));
  return Math.max(0, othersTotal - reasons.length);
}

// Adjusts healthy_count and problematic_count for a vote cast in this session,
// relative to oldVerdict. Shared by both onVoted closures (_openDetailDialog's
// addReportControls and _buildCommunitySection), and never goes below zero if
// the server's counts and oldVerdict are briefly out of step.
function optimisticVoteCounts(counts, oldVerdict, newVerdict) {
  const adjust = (direction, count) =>
    Math.max(0, count - (oldVerdict === direction ? 1 : 0) + (newVerdict === direction ? 1 : 0));
  return {
    healthy_count: adjust("healthy", counts.healthy_count),
    problematic_count: adjust("problematic", counts.problematic_count),
  };
}

// What a community-verdict block shows: the healthy and problematic sentences,
// your reason under a problematic vote, other problematic voters' reasons
// (flagged trusted or not) and how many more exist. Shared by the timeline's
// addCommunityDetail and _buildCommunitySection's renderInfo; it decides what
// to show, and each caller renders it with its own DOM helpers.
function communityDetailPlan(tr, counts, myVerdict, myReason, trustedVote, trustedVotersMatched, problematicReasons) {
  const reasons = problematicReasons || [];
  const trustedUsernames = trustedVotersMatched || [];
  // Trusted voters first, everyone else after: a trusted voter's reason comes
  // right after yours (handled by each caller), not buried by more recent
  // votes. Array.prototype.sort is stable, so each group keeps the server's
  // most-recent-first order (see problematic_reasons_from_payload).
  const mappedReasons = reasons
    .map((reason) => ({ reason, trusted: trustedUsernames.includes(reason.username) }))
    .sort((a, b) => Number(b.trusted) - Number(a.trusted));
  return {
    lines: communityVerdictLines(tr, counts.healthy_count, counts.problematic_count, myVerdict, trustedVote, trustedVotersMatched),
    myReason: myReason || null,
    reasons: mappedReasons,
    hiddenCount: hiddenProblematicReasonsCount(counts.problematic_count, myVerdict, reasons),
  };
}

// The shared "icon plus one line of text" row for every fact in the Community
// section's infoGroup (the aggregate row, the trusted-vote row, each
// other-jump row). `title` (the disclaimer tooltip) is optional; only the
// aggregate row uses it.
function buildVerdictLineRow(iconPath, text, title) {
  const row = document.createElement("div");
  row.className = "dialog-community-verdict-line";
  if (title) row.title = title;
  const icon = document.createElement("ha-svg-icon");
  icon.path = iconPath;
  const span = document.createElement("span");
  span.textContent = text;
  row.appendChild(icon);
  row.appendChild(span);
  return row;
}

// The same icon and text pairing as the community verdict badge elsewhere
// (verdictIcon, verdictBadge, buildVerdictLineRow), so the timeline's
// community line visibly matches that badge. --mdc-icon-size (16px) and
// .step-detail's font and colour still apply; only the icon and gap are added.
// The text sits in its own .step-detail-icon-content wrapper, so a caller can
// append more block content (buildReasonList) that stacks under the text,
// aligned with it. That is why the wrapper is returned, not `detail`. variant
// (optional, "healthy" or "problematic") tints the icon with the same success
// and warning tokens as verdictBadge's pill (see .verdict-icon-healthy and
// -problematic), because colour is what ties the two together. title
// (optional): a hover disclaimer, like buildVerdictLineRow's `title`.
// Module-level rather than inside the timeline, because the History tab's
// Community section (_buildCommunitySection's renderInfo) uses it too and has
// no `step`; any element works.
function addDetailWithIcon(content, iconPath, text, variant = null, title = null) {
  const detail = document.createElement("div");
  detail.className = "step-detail step-detail-icon";
  if (title) detail.title = title;
  const icon = document.createElement("ha-svg-icon");
  icon.path = iconPath;
  if (variant) icon.classList.add(`verdict-icon-${variant}`);
  detail.appendChild(icon);
  const wrapper = document.createElement("div");
  wrapper.className = "step-detail-icon-content";
  const span = document.createElement("span");
  span.textContent = text;
  wrapper.appendChild(span);
  detail.appendChild(wrapper);
  content.appendChild(detail);
  return wrapper;
}

// Renders a communityDetailPlan's plan.lines into `container`: one
// addDetailWithIcon row per line, a trailing colon instead of the
// translation's period when a reason list follows, and one <ul> of reasons
// under a problematic line that has any (yours first, no separate heading);
// see communityDetailPlan. Shared by the timeline's addCommunityDetail and the
// History card's renderInfo. title (optional) is passed to addDetailWithIcon's
// tooltip. Returns { problematicWrapper, myReasonEl }, both null without a
// problematic line: the line's wrapper (where addReportControls attaches its
// form) and the <li> with your own reason (its viewEl). Only the timeline's
// addCommunityDetail uses them.
function renderCommunityVerdictLines(container, tr, plan, title = null) {
  let problematicWrapper = null;
  let myReasonEl = null;
  for (const line of plan.lines) {
    const hasReasonList = line.direction === "problematic" && (plan.myReason || plan.reasons.length > 0);
    const wrapper = addDetailWithIcon(
      container, line.icon, hasReasonList ? line.text.replace(/\.$/, ":") : line.text, line.direction, title
    );
    if (line.direction === "problematic") problematicWrapper = wrapper;
    if (!hasReasonList) continue;
    const list = buildReasonList(tr, plan.reasons);
    if (plan.myReason) {
      myReasonEl = document.createElement("li");
      myReasonEl.textContent = reasonLineText(tr, plan.myReason, false);
      appendReasonLink(myReasonEl, plan.myReason);
      list.insertBefore(myReasonEl, list.firstChild);
    }
    wrapper.appendChild(list);
    if (plan.hiddenCount > 0) {
      const more = document.createElement("p");
      more.className = "hint";
      more.textContent = tr.community_problematic_reasons_more(plan.hiddenCount);
      wrapper.appendChild(more);
    }
  }
  return { problematicWrapper, myReasonEl };
}

// The combined "Category: notes" line every reason display shows, prefixed for
// trusted voters like the "Trusted vote: @name..." line. Shared by
// buildReasonItem's icon row and buildReasonList's plain <li>. `trusted` marks
// a reason from a configured trusted voter (checked against
// trusted_voters_matched, no extra fetch).
function reasonLineText(tr, reason, trusted) {
  const baseLabel = (reason.reason_category && tr[_VOTE_REASON_LABEL_KEYS[reason.reason_category]]) || tr.vote_reason_other;
  const categoryLabel = trusted ? `${tr.community_trusted_voter_label}: ${baseLabel}` : baseLabel;
  return reason.notes ? `${categoryLabel}: ${reason.notes}` : categoryLabel;
}

// reason.link's own optional line, appended to container. Shared by
// buildReasonItem and buildReasonList below, same reasoning as
// reasonLineText above.
function appendReasonLink(container, reason) {
  if (!reason.link) return;
  const linkRow = document.createElement("p");
  linkRow.className = "hint";
  // reason.link is copied verbatim from a community-votes vote issue by
  // process-vote.yml, so anyone who can open an issue there controls it.
  // Rendering it as an anchor regardless of scheme allowed javascript: links,
  // so it is only a link when it parses as http(s) and plain text otherwise.
  let isWebUrl = false;
  try {
    isWebUrl = ["http:", "https:"].includes(new URL(reason.link).protocol);
  } catch {
    isWebUrl = false;
  }
  if (isWebUrl) {
    const link = document.createElement("a");
    link.href = reason.link;
    link.target = "_blank";
    link.rel = "noreferrer";
    link.textContent = reason.link;
    linkRow.appendChild(link);
  } else {
    linkRow.textContent = reason.link;
  }
  container.appendChild(linkRow);
}

// One problematic vote's reason (category, notes, link) as a grouped block
// with an alert icon. Shared by the History tab's "Reported reasons" list and
// the echo of your own reason after voting (_buildVoteControls' showConfirmed
// and _buildProblematicForm). The timeline's list of several reasons uses
// buildReasonList instead, because a <ul> has its own bullets and repeating
// the icon on every line looked odd.
function buildReasonItem(tr, reason, { trusted } = {}) {
  const item = document.createElement("div");
  item.className = "community-reason-item";
  item.appendChild(buildVerdictLineRow(ICON_ALERT, reasonLineText(tr, reason, trusted)));
  appendReasonLink(item, reason);
  return item;
}

// A real <ul> of plain "Category: notes" bullets, one <li> per reason, no
// icon on any of them. The timeline's own equivalent of buildReasonItem
// above, built for exactly the case that one doesn't fit: several reasons
// (yours, then everyone else's, see communityDetailPlan's own ordering)
// listed together under one colon-ended sentence (addCommunityDetail's
// own hasReasonList). items: [{ reason, trusted }], already in display
// order.
function buildReasonList(tr, items) {
  const list = document.createElement("ul");
  list.className = "community-reason-list";
  for (const { reason, trusted } of items) {
    const li = document.createElement("li");
    li.textContent = reasonLineText(tr, reason, trusted);
    appendReasonLink(li, reason);
    list.appendChild(li);
  }
  return list;
}

// A second pill (see _buildListRow's verdictBadgeInfo), read from
// community_verdict.py's community-votes lookup
// (https://github.com/HA-Update-Manager/community-votes). No badge when null
// (not identified or no votes), because a neutral pill on every row would be
// clutter. The pill shows one number (problematic leads), and the tooltip
// shows both counts when mixed (aggregatePlainVerdictText).
function verdictBadge(tr, verdict) {
  if (!verdict || (verdict.healthy_count === 0 && verdict.problematic_count === 0)) return null;
  const title = aggregatePlainVerdictText(tr, verdict.healthy_count, verdict.problematic_count);
  const isProblematic = verdict.problematic_count > 0;
  return {
    icon: verdictIcon(isProblematic),
    text: String(isProblematic ? verdict.problematic_count : verdict.healthy_count),
    title,
    // _buildTimerPill's own two colored variants, matching a filled
    // button's real success/warning tokens (contributors.home-assistant.
    // io/design/components/button/#color). The one place in this panel a
    // timer-pill-shaped badge carries a judgment (healthy vs. problematic)
    // rather than a neutral fact, so it's the one place that earns color
    // instead of this pill's usual neutral default.
    variant: isProblematic ? "problematic" : "healthy",
  };
}

// The shared .dialog-rows/.row/.key/.value fact-list building block --
// used both by the pending-update section's own installed/latest version +
// impact rows and by the History facts block. A pair whose value is
// null/undefined is skipped entirely rather than shown as "unknown" (found
// by review: the two call sites used to hand-roll this same loop, one of
// them additionally skipping null values, the other not needing to).
function buildKeyValueRows(pairs) {
  const rows = document.createElement("div");
  rows.className = "dialog-rows";
  pairs.forEach(([key, value]) => {
    if (!value) return;
    const row = document.createElement("div");
    row.className = "row";
    const k = document.createElement("div");
    k.className = "key";
    k.textContent = key;
    const v = document.createElement("div");
    v.className = "value";
    v.textContent = value;
    row.appendChild(k);
    row.appendChild(v);
    rows.appendChild(row);
  });
  return rows;
}

// A link-only row like more-info-update.ts's release_url row (a .row with a
// .key holding an <a>, no .value), shared by the pending-update dialog's
// Release notes section and History's per-entry one, so the link sits under
// the "Release notes" heading even without notes. null without a releaseUrl,
// and callers then skip it. "16784654 → 16786436", or "16784654 (1.93.7) →
// 16786436 (1.164.2)" once a real firmware version is known for either side
// (crowd-sourced, see firmware_version_registry.py), the same parenthetical
// idiom as "(skipped)". The size badge next to it (_buildTimeline) uses square
// brackets, so two round parentheticals don't sit side by side. Missing
// fromReal or toReal falls back to plain "from → to".
function formatVersionJump(from, to, fromReal, toReal) {
  // Attached per side rather than as one "(from → to)" suffix, which read as
  // "16784654 → 16786436 (1.122.2 → ?)" when only one side was known. Each
  // side shows only its own real version, and never a bare "?".
  const fromText = fromReal ? `${from} (${fromReal})` : from;
  const toText = toReal ? `${to} (${toReal})` : to;
  return `${fromText} → ${toText}`;
}

// Mirrors semver.py's own is_prerelease_version, keep both in sync by hand
// whenever either changes, same "mirrored, not shared" reasoning
// _trimChangelogToVersion's own comment gives for its own Python mirror.
// Used to gate the pending update's own download-count display below:
// Marketplace's download count is the repository's all-time total, close
// enough to honest for an ordinary release but obviously wrong right next
// to a pre-release that was, by definition, just published and has
// nowhere near that many of its own downloads yet.
const _PRERELEASE_KEYWORDS = new Set(["alpha", "beta", "rc", "dev", "pre", "preview", "nightly", "test"]);
function _isPrereleaseVersion(version) {
  if (version == null) return false;
  const stripped = _stripVersionPrefix(version);
  const dashIndex = stripped.indexOf("-");
  if (dashIndex === -1) return false;
  const suffix = stripped.slice(dashIndex + 1);
  if (!suffix) return false;
  const identifier = suffix.split("+")[0].split(".")[0].toLowerCase();
  const match = /^[a-z]+/.exec(identifier);
  return !!match && _PRERELEASE_KEYWORDS.has(match[0]);
}

// Mirrors blog_announcements.py's own BLOG_ANNOUNCEMENT_FETCHERS dict keys --
// this side only needs to know which (owner, repo) pairs are worth asking
// about at all (see _fetchBlogAnnouncement's own comment for why), not how
// to fetch for them, so a Set of keys is enough.
const _BLOG_ANNOUNCEMENT_PROJECTS = new Set(["home-assistant/core", "esphome/esphome"]);

function buildReleaseUrlLinkRow(tr, releaseUrl) {
  if (!releaseUrl) return null;
  const row = document.createElement("div");
  row.className = "row";
  const k = document.createElement("div");
  k.className = "key";
  const link = document.createElement("a");
  link.href = releaseUrl;
  link.target = "_blank";
  link.rel = "noreferrer";
  link.textContent = tr.dialog_release_announcement;
  k.appendChild(link);
  row.appendChild(k);
  return row;
}

// The "hr, Release notes heading, optional markdown, release link" block,
// shared by the pending-update dialog's Release notes section and History's
// per-entry version (both the synchronous entry.release_notes path and the
// async GitHub fallback). `before` is the node to insert ahead of; null
// appends (Node.insertBefore(x, null) behaves like appendChild). notes may be
// empty, because releaseUrl alone justifies the section; callers never call
// this when both are empty.
//
// fromVersion and toVersion, when given, trim `notes` to the section for
// toVersion first, because some add-ons' changelog-based notes contain their
// whole history (see _trimChangelogToVersion, which can't make a correct
// result worse).
//
// linkUrl, when given, is used for the link row instead of releaseUrl, so a
// GitHub fallback that corrected the notes for a downgrade (see
// _fetchGithubReleaseNotesFallback) can correct the link too. releaseUrl is
// still used for decoration (owner and repo for #issue and @mention links),
// which is the same repo either way.
//
// downloads, when given (Marketplace's download count, see
// _resolveMarketplaceInfo), turns the heading into "Release notes vX.X.X (⬇
// N)" with the version, an mdi:download icon (ICON_DOWNLOAD) and the count.
// Without it the heading stays plain, with the version once toVersion is
// known. Callers check !_isPrereleaseVersion themselves before passing a
// value.
//
// skipLeadingHr defaults to false. Only the pending-update dialog's
// appendReleaseNotesSection passes true, because the timeline box above
// already draws that boundary.
function insertReleaseNotesSection(container, before, tr, notes, releaseUrl, fromVersion, toVersion, linkUrl, downloads, skipLeadingHr) {
  if (!skipLeadingHr) container.insertBefore(document.createElement("hr"), before);
  const heading = document.createElement("h3");
  heading.className = "release-notes-heading";
  const headingText = document.createElement("span");
  // Shown exactly as given, without adding or stripping "v", because not every
  // version is a GitHub tag: Spook's blueprint entities use a content
  // fingerprint ("08b93043"), which became "v08b93043".
  const versionText = toVersion != null ? String(toVersion) : toVersion;
  // Computed once and reused for the heading and the body, so the heading also
  // knows whether the result spans more than one version.
  const trimmedNotes = notes ? _trimChangelogToVersion(notes, fromVersion, toVersion) : notes;
  // fromVersion required here, not just toVersion: without a known
  // fromVersion, _trimChangelogToVersion's own "show everything from
  // toVersion's heading to the end of the file" fallback kicks in (see
  // its own comment), which can span the repo's *entire* history and
  // would make nearly every such case misreport as a multi-version jump.
  const spansMultipleVersions = !!(fromVersion && trimmedNotes && _countVersionHeadingSections(trimmedNotes) > 1);
  headingText.textContent = !versionText
    ? tr.dialog_release_notes_heading
    : spansMultipleVersions
      ? tr.dialog_release_notes_heading_jump(formatVersionJump(fromVersion, toVersion, null, null))
      : tr.dialog_release_notes_heading_version(versionText);
  heading.appendChild(headingText);
  _applyReleaseNotesDownloads(heading, downloads);
  container.insertBefore(heading, before);
  let markdown = null;
  if (notes) {
    markdown = document.createElement("ha-markdown");
    markdown.content = _decorateReleaseNotes(trimmedNotes, releaseUrl, fromVersion);
    container.insertBefore(markdown, before);
    _tightenReleaseMetaSpacing(markdown);
  }
  const linkRow = buildReleaseUrlLinkRow(tr, linkUrl || releaseUrl);
  if (linkRow) container.insertBefore(linkRow, before);
  return heading;
}

// A download count of exactly 0 is left out (not worth the clutter for a
// brand-new/unpopular repo); calling this twice for the same heading
// (insertReleaseNotesSection's own initial build, then again once a
// still-resolving downloads count comes in, see _openDetailDialog's own
// marketplaceInfo comment) is harmless (querySelector guard below).
function _applyReleaseNotesDownloads(heading, downloads) {
  if (!downloads || heading.querySelector(".release-notes-downloads")) return;
  // One single span, not loose text/icon siblings directly on `heading`
  // itself. .release-notes-heading's own flex layout (gap, centered
  // items) is built for a small set of real flex items, not a mix of
  // elements and bare text nodes, which wouldn't pick up that gap or
  // align to the same baseline as the icon between them.
  const downloadCount = document.createElement("span");
  downloadCount.className = "release-notes-downloads";
  downloadCount.append("(");
  const dlIcon = document.createElement("ha-svg-icon");
  dlIcon.path = ICON_DOWNLOAD;
  downloadCount.appendChild(dlIcon);
  downloadCount.append(`${downloads})`);
  heading.appendChild(downloadCount);
}

// Shrinks the gap between a version heading and the grey meta line under
// it (websocket_api.py's _release_meta_line). The markdown can't carry a
// style past HA's sanitizer, so one rule goes into the ha-markdown shadow
// root; if ha-markdown changes, it simply stops matching.
let _releaseMetaSheet = null;
function _tightenReleaseMetaSpacing(markdown) {
  customElements
    .whenDefined("ha-markdown")
    .then(() => markdown.updateComplete)
    .then(() => {
      const root = markdown.shadowRoot;
      if (!root || !("adoptedStyleSheets" in root)) return;
      if (!_releaseMetaSheet) {
        _releaseMetaSheet = new CSSStyleSheet();
        _releaseMetaSheet.replaceSync(
          ':is(h1, h2, h3, h4, h5, h6):has(+ div > font[color="gray"][size="1"]) { margin-bottom: 0.2em; }'
        );
      }
      if (!root.adoptedStyleSheets.includes(_releaseMetaSheet)) {
        root.adoptedStyleSheets = [...root.adoptedStyleSheets, _releaseMetaSheet];
      }
    })
    .catch(() => {});
}

// A small centred spinner where release notes will appear once their possibly
// slow fetch resolves, the way HA's more-info-update.ts does it
// (_renderLoader, _markdownLoading): a small, stable space reserved while
// loading, instead of a gap appearing when content lands. Callers remove it as
// soon as their fetch resolves, whatever it found.
function buildReleaseNotesLoader() {
  const wrap = document.createElement("div");
  wrap.className = "release-notes-loader";
  const spinner = document.createElement("ha-spinner");
  spinner.size = "small";
  wrap.appendChild(spinner);
  return wrap;
}

// Matches ha-config-section-updates.ts: an outlined ha-card with a plain
// .no-updates div. Only the History tab's empty state (_buildHistoryList) uses
// it now; the Updates tab has its own empty states (see
// _buildUpdatesEmptyState).
function buildEmptyStateCard(text) {
  const card = document.createElement("ha-card");
  card.outlined = true;
  const empty = document.createElement("div");
  empty.className = "no-updates";
  empty.textContent = text;
  card.appendChild(empty);
  return card;
}

// "X", "X and Y", "X, Y and Z": an "and" join for already formatted display
// strings (see communityDirectionSentence, which mixes "You", "@name" and "N
// others"). Uses `tr.list_and`, because the text is language-specific.
function oxfordJoin(tr, items) {
  if (items.length <= 1) return items[0] || "";
  return `${items.slice(0, -1).join(", ")} ${tr.list_and} ${items[items.length - 1]}`;
}

// "@a", "@a and @b", "@a, @b and @c", wherever several trusted usernames can
// be named at once (the History facts block, the auto-install pill's tooltip,
// the pending-update "held back" alert).
function joinUsernames(tr, usernames) {
  return oxfordJoin(tr, usernames.map((u) => `@${u}`));
}

// One install_log entry's "how was this installed" sentence, shared by the
// History facts block (always shown) and the card's auto-install pill tooltip
// (only when entry.auto_installed). `auto_install_reason` and
// `trusted_voter_usernames` are empty for a manual install and for entries
// logged before trusted voters existed (see install_log.py); the final
// `dialog_history_auto` fallback covers the latter.
function installMethodText(tr, entry) {
  if (!entry.auto_installed) {
    // install_method is absent on older entries, which stay "Manual".
    // "external" only means no update.install call was observed, not where the
    // install happened (a device updating itself and a blueprint reimport look
    // the same), so it is shown as null (skipped by buildKeyValueRows, like
    // every unknown fact) rather than asserting a method.
    return entry.install_method === "external" ? null : tr.dialog_history_method_manual;
  }
  if (entry.auto_install_reason === "trusted_voter") {
    return tr.dialog_history_method_trusted(joinUsernames(tr, entry.trusted_voter_usernames || []));
  }
  if (entry.auto_install_reason === "rules") return tr.dialog_history_method_rules;
  if (entry.auto_install_reason === "whitelist") return tr.dialog_history_method_whitelist;
  return tr.dialog_history_auto;
}

// Grouped by status rather than by integration, because status is what you act
// on: Ready first, then Postponed, like the status sort.
//
// Two categories are taken out of that bucketing and shown last, in HA's own
// order (ha-config-section-updates.ts): "Skipped", then "Not installable".
// Like _filterSkippedUpdateEntities there, which also requires
// supportsFeature(entity, UpdateEntityFeature.INSTALL), an entity that is both
// counts only as "Not installable". "Skipped" is a real user skip;
// staging_skip.py's own skips read as "waiting" (see coordinator.py's
// is_own_skip). showSkipped and showNotInstallable (both true by default) are
// the Updates tab's overflow menu checkboxes (see _ensureShell), stored in
// this._formData.show_skipped_updates and .show_not_installable_updates: two
// independent saved toggles where HA has one shared toggle. They only drop a
// group from the returned list and never reclassify entities. Shared with
// _syncOverflowMenu, so the rule for what counts as skipped or not installable
// lives in one place.
function isNotInstallableUpdate(u) {
  return !u.installable;
}
function isSkippedUpdate(u) {
  return u.installable && u.status === "skipped";
}
// A "ready" update whose auto-install found it needs a newer HA Core (see
// install_manager.py's self._postponed) isn't proceeding, which is what the
// "waiting" ("Postponed") bucket means. coordinator.py already reports it as
// "waiting" (see self._is_postponed), so u.status alone is enough. statusText
// and timerBadge still give it its own text and icon
// (postponed_min_ha_version).
function groupUpdates(tr, updates, showSkipped = true, showNotInstallable = true) {
  const notInstallable = updates.filter(isNotInstallableUpdate);
  const skipped = updates.filter(isSkippedUpdate);
  const installable = updates.filter((u) => u.installable && u.status !== "skipped");

  const byStatus = { ready: [], waiting: [] };
  installable.forEach((u) => {
    (byStatus[u.status] || byStatus[_FALLBACK_STATUS]).push(u);
  });

  const groups = [];
  if (byStatus.ready.length) groups.push({ key: "ready", title: tr.group_ready, entities: byStatus.ready });
  if (byStatus.waiting.length) groups.push({ key: "waiting", title: tr.group_waiting, entities: byStatus.waiting });
  if (showSkipped && skipped.length) {
    groups.push({ key: "skipped", title: tr.group_skipped(skipped.length), entities: skipped });
  }
  if (showNotInstallable && notInstallable.length) {
    groups.push({ key: "not_installable", title: tr.group_not_installable(notInstallable.length), entities: notInstallable });
  }
  return groups;
}

// Shared by relativeTime below: picks the largest unit
// (years..seconds, via _UNIT_SECONDS) that `abs` (already-non-negative
// seconds) amounts to at least 1 of, and returns its {value, unit word}.
// Null once `abs` doesn't even reach the smallest unit (e.g. "just now").
function _breakdown(tr, abs) {
  for (let i = 0; i < _UNIT_SECONDS.length; i++) {
    const value = Math.floor(abs / _UNIT_SECONDS[i]);
    if (value >= 1) {
      const [singular, plural] = tr.units[i];
      return { value, unit: value === 1 ? singular : plural };
    }
  }
  return null;
}

// HA's own relative time (ha-relative-time) updates live but needs a Lit
// template, and this project has no build step or Lit, so the age relative to
// now ("3 days ago") is computed once per render.
function relativeTime(tr, iso) {
  if (!iso) return tr.dash;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const diffSec = Math.round((Date.now() - date.getTime()) / 1000);
  const future = diffSec < 0;
  const broken = _breakdown(tr, Math.abs(diffSec));
  if (!broken) return future ? tr.relative_soon : tr.relative_just_now;
  return future ? tr.relative_future(broken.value, broken.unit) : tr.relative_ago(broken.value, broken.unit);
}

// "Today 11:24", "Tomorrow 11:24", "Monday 11:24": an absolute clock time
// instead of a relative countdown, which read as vague; a real time lets you
// plan around it. Falls back to a short date once the day alone is no longer
// unambiguous.
function capitalize(s) {
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : s;
}

// hass.locale.time_format is a separate HA profile setting (language, system,
// am_pm, 24), not implied by the language. Detected like HA's useAmPm()
// (src/common/datetime/use_am_pm.ts): a fixed 22:00 timestamp renders with
// "10" when the convention is 12-hour.
function useAmPm(hass) {
  const timeFormat = hass && hass.locale && hass.locale.time_format;
  if (timeFormat === "am_pm") return true;
  if (timeFormat === "24") return false;
  const testLanguage = timeFormat === "language" && hass && hass.language ? hass.language : undefined;
  return new Date(2023, 0, 1, 22, 0, 0).toLocaleString(testLanguage).includes("10");
}

// Not capitalised, because most callers embed it mid-sentence ("Ready to
// update {when}"); the Updates list's standalone pill capitalises it itself.
// `compact` shortens things for the Updates list's timer pill (timerBadge, the
// only caller passing it), which has no room to spare next to the title. The
// dialog's sentence and the History rows leave it off. `narrow`, HA's
// narrow-viewport signal (see this panel's `narrow` setter), only matters
// together with `compact`: on a wide viewport the pill can spell out the day;
// on a narrow one every day from 1 to 6 days away gets a short weekday
// ("Sun"). Midnight of d's calendar day as a timestamp, shared by
// absoluteWhen's day difference and daysSince.
const startOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();

function absoluteWhen(tr, iso, hass, compact, narrow) {
  if (!iso) return tr.dash;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  // tr.locale rather than undefined, because undefined uses the browser's
  // locale, which can differ from hass.language and mix languages.
  const locale = tr.locale;
  // Exactly midnight almost always means no time was set ("any time that day",
  // see postponement_schedule.py's DayRule.time being None), so the time is
  // dropped (null) instead of an ambiguous "00:00"; every when_* string
  // handles a null time.
  const isMidnight = date.getHours() === 0 && date.getMinutes() === 0;
  const time = isMidnight
    ? null
    : date.toLocaleTimeString(locale, { hour: "numeric", minute: "2-digit", hour12: useAmPm(hass) });
  const now = new Date();
  const dayDiff = Math.round((startOfDay(date) - startOfDay(now)) / 86400000);
  if (dayDiff === 0) {
    // A day difference of 0 with a future timestamp is always later today, so
    // "today" adds nothing.
    if (compact) return time || tr.when_today(null);
    return tr.when_today(time);
  }
  if (dayDiff === 1) {
    // Mobile only (see this function's own docstring): the target's own
    // clock time has already passed today's, so that same clock time
    // already happened and naturally reads as its next occurrence,
    // tomorrow. Desktop always takes the tr.when_tomorrow(time) fallback
    // below instead, room to spare.
    if (compact && narrow && time && date.getHours() * 60 + date.getMinutes() <= now.getHours() * 60 + now.getMinutes()) {
      return time;
    }
    // On a narrow screen the pill uses the same short weekday as for 2 to 6
    // days instead of spelling out "Tomorrow"; desktop still spells it out.
    if (compact && narrow) {
      const weekday = date.toLocaleDateString(locale, { weekday: "short" });
      return tr.when_weekday(weekday, time);
    }
    return tr.when_tomorrow(time);
  }
  // Past dates (available_since, ready_since, announced_at) also reach this
  // function, so yesterday reads as yesterday rather than a date.
  if (dayDiff === -1) return tr.when_yesterday(time);
  if (Math.abs(dayDiff) > 1 && Math.abs(dayDiff) < 7) {
    // Mobile pill: a weekday abbreviation ("Sun") instead of the full name
    // ("Sunday"), same room-to-spare reasoning as dayDiff === 1 above.
    const weekday = date.toLocaleDateString(locale, { weekday: compact && narrow ? "short" : "long" });
    return tr.when_weekday(weekday, time);
  }
  return tr.when_date(date.toLocaleDateString(locale, { day: "numeric", month: "short" }), time);
}

// Groups install-log entries (newest first) into calendar-relative History
// sections: Today, Yesterday, This week, This month, Earlier. Only non-empty
// sections are returned, in that order. Calendar days between `installedAt`
// and today, shared by historySections' bucketing and the vote nudge's 30-day
// cutoff (see _scanVoteNudgeCandidates), so the "This month" boundary also
// decides whether asking for a vote still makes sense. An unparseable or
// future timestamp counts as 0.
function daysSince(installedAt) {
  const date = new Date(installedAt);
  return Number.isNaN(date.getTime()) ? 0 : Math.round((startOfDay(new Date()) - startOfDay(date)) / 86400000);
}

function historySections(tr, entries) {
  // `key` (language-independent, unlike `label`) lets a caller single out
  // "today" specifically: see _buildHistoryList, which only shows a
  // relative time in each entry's own subtitle for that one section; every
  // other section's heading already says roughly when, so repeating it
  // (in every single row under "Yesterday"/"This week"/...) was redundant.
  const buckets = [
    { key: "today", label: tr.history_section_today, items: [] },
    { key: "yesterday", label: tr.history_section_yesterday, items: [] },
    { key: "week", label: tr.history_section_this_week, items: [] },
    { key: "month", label: tr.history_section_this_month, items: [] },
    { key: "earlier", label: tr.history_section_earlier, items: [] },
  ];
  for (const entry of entries) {
    const dayDiff = daysSince(entry.installed_at);
    if (dayDiff <= 0) buckets[0].items.push(entry);
    else if (dayDiff === 1) buckets[1].items.push(entry);
    else if (dayDiff < 7) buckets[2].items.push(entry);
    else if (dayDiff < 30) buckets[3].items.push(entry);
    else buckets[4].items.push(entry);
  }
  return buckets.filter((bucket) => bucket.items.length);
}

// HACS's update entities (HacsRepositoryUpdateEntity.entity_picture) hardcode
// the legacy brands.home-assistant.io CDN instead of the local Brands Proxy
// API (/api/brands/integration/<domain>/icon.png, HA 2026.3+), which reads a
// custom integration's bundled brand/icon.png. The central repo no longer
// accepts new custom integrations, so newer integrations never get an icon
// there, in our lists or in HA's own dialog. The proxy falls back to the same
// central asset, so rewriting to it is always safe. ?placeholder=no (as HA's
// SupervisorCoreUpdateEntity uses) returns a real 404 instead of a generic
// placeholder, so state-badge falls back to the domain icon.
const _HACS_BRANDS_ICON_RE = /^https:\/\/brands\.home-assistant\.io\/_\/([a-z0-9_]+)\/icon\.png$/;

// Not an official HACS or Marketplace convention: both only set entity_picture
// for integration repos and return None for a plugin or card. This project's
// optional convention: a plugin repo can ship brand/icon.png at its root, like
// an integration but without custom_components/. Integration repos never need
// this, because HA's backend already serves custom_components/{domain}/brand/
// through /api/brands/integration/{domain}/... (and /marketplace/ for one not
// yet installed), so this is root-only. Checked with a HEAD request first,
// because state-badge.ts has no onerror fallback and a 404 shows an empty
// badge, worse than the domain icon. Cached for the page's lifetime, success
// or not, so re-renders don't repeat the request.
//
// The dark variant is checked first when hass.themes.darkMode is on, using the
// same dark_icon.png naming (with fallback to the plain file) that a custom
// integration's brand/ folder uses since HA 2026.3. Each variant has its own
// cache entry.
const _brandIconCache = new Map();
function _fallbackBrandIconUrl(owner, repo, dark) {
  const file = dark ? "dark_icon.png" : "icon.png";
  const key = `${owner}/${repo}/${file}`;
  const cached = _brandIconCache.get(key);
  if (cached) return cached;
  if (!_brandIconCache.has(key)) {
    _brandIconCache.set(key, false);
    const url = `https://raw.githubusercontent.com/${owner}/${repo}/HEAD/brand/${file}`;
    fetch(url, { method: "HEAD" })
      .then((response) => {
        if (response.ok) _brandIconCache.set(key, url);
      })
      .catch(() => {});
  }
  // Not yet resolved (or confirmed missing): nothing to show yet, same as
  // no fallback existing at all. A successful check lands in the cache for
  // whichever later render happens to come next, no forced refresh of its
  // own needed, this panel already re-renders often enough on its own.
  return null;
}

// The dialog's header card (_openDetailDialog) shows a wider brand logo
// instead of the square icon when one exists. Only used when there is no
// entity_picture at all (a plugin or card repo, see _fallbackBrandIconUrl).
// For an integration (entity_picture shaped /api/brands/.../icon.png) the
// caller swaps to logo.png in the same URL instead, relying on HA's
// server-side fallback to icon.png and state-badge's signed URL. This
// raw.githubusercontent.com fetch has neither, so it needs an existence check
// like _fallbackBrandIconUrl. onResolved re-renders the dialog once the check
// resolves, because the header is built only once.
const _brandLogoCache = new Map();
// Every render waiting on the same in-flight key is notified, not just the
// first: another async check in the dialog can rebuild it while this fetch is
// pending, and the first render's callback is then stale (isDialogStale()), so
// only a reopen showed the logo. The same pending list as _makeCachedResolver,
// inlined because a network error here stays cached as "no logo" for the
// page's lifetime.
const _brandLogoPending = new Map();
function _fallbackBrandLogoUrl(owner, repo, dark, onResolved) {
  const file = dark ? "dark_logo.png" : "logo.png";
  const key = `${owner}/${repo}/${file}`;
  const cached = _brandLogoCache.get(key);
  if (cached) return cached;
  if (_brandLogoCache.has(key)) {
    if (onResolved && _brandLogoPending.has(key)) _brandLogoPending.get(key).push(onResolved);
    return null;
  }
  _brandLogoCache.set(key, false);
  _brandLogoPending.set(key, onResolved ? [onResolved] : []);
  const url = `https://raw.githubusercontent.com/${owner}/${repo}/HEAD/brand/${file}`;
  fetch(url, { method: "HEAD" })
    .then((response) => {
      const waiting = _brandLogoPending.get(key) || [];
      _brandLogoPending.delete(key);
      if (response.ok) {
        _brandLogoCache.set(key, url);
        waiting.forEach((cb) => cb(url));
      }
    })
    .catch(() => {
      _brandLogoPending.delete(key);
    });
  return null;
}

// The header's /api/brands/... case (an integration with entity_picture),
// unlike _fallbackBrandLogoUrl: an existence check can't tell a real logo from
// HA's server-side fallback, which serves icon.png's content for a missing
// logo.png with the same 200 OK (IMAGE_FALLBACKS). So the image is loaded and
// its dimensions compared: home-assistant/brands requires a 1:1 icon and
// prefers a landscape logo. The threshold is > 1.3 rather than !=, so a brand
// that reuses its square icon as logo keeps the square treatment.
//
// The check's <img> load needs a signed token, because this route only accepts
// a Bearer header (impossible for an <img>) or a query-string token, not
// cookies. It comes from the same "brands/access_token" WS command HA's
// frontend uses (brands-url.ts's fetchBrandsAccessToken), cached module-wide
// because it rotates every 30 minutes. The returned logoUrl stays unsigned,
// because state-badge adds its own fresh token when rendering.
let _brandsTokenPromise = null;
function _fetchBrandsToken(hass) {
  if (!_brandsTokenPromise) {
    _brandsTokenPromise = hass
      .callWS({ type: "brands/access_token" })
      .then((result) => result.token)
      .catch(() => null);
  }
  return _brandsTokenPromise;
}
const _brandApiLogoCache = new Map();
// The same lost-callback risk and pending-list fix as _fallbackBrandLogoUrl's
// _brandLogoPending.
const _brandApiLogoPending = new Map();
function _resolveBrandApiLogo(hass, iconUrl, onResolved) {
  const url = iconUrl.replace("icon.png", "logo.png");
  const cached = _brandApiLogoCache.get(url);
  if (cached) return cached;
  if (_brandApiLogoCache.has(url)) {
    if (onResolved && _brandApiLogoPending.has(url)) _brandApiLogoPending.get(url).push(onResolved);
    return null;
  }
  _brandApiLogoCache.set(url, false);
  _brandApiLogoPending.set(url, onResolved ? [onResolved] : []);
  _fetchBrandsToken(hass).then((token) => {
    const img = new Image();
    img.onload = () => {
      const waiting = _brandApiLogoPending.get(url) || [];
      _brandApiLogoPending.delete(url);
      if (img.naturalWidth / img.naturalHeight > 1.3) {
        _brandApiLogoCache.set(url, url);
        waiting.forEach((cb) => cb(url));
      }
    };
    img.onerror = () => {
      _brandApiLogoPending.delete(url);
    };
    img.src = token ? `${url}?token=${token}` : url;
  });
  return null;
}

// A Supervisor add-on's update entity ("Apps" in this panel) has yet another
// entity_picture shape: /api/hassio/addons/{slug}/icon (hassio/update.py's
// AddonUpdateEntity.entity_picture), and add-ons can ship a logo.png too. No
// token needed: Supervisor's proxy (hassio/http.py's NO_AUTH_PATHS,
// "(store/)?addons/[^/]+/(logo|icon)") serves both without authentication. The
// same dimension check is used, because it is unknown whether Supervisor also
// falls back to the icon when the logo is missing.
const _addonLogoCache = new Map();
// The same lost-callback risk and pending-list fix as _fallbackBrandLogoUrl's
// _brandLogoPending.
const _addonLogoPending = new Map();
function _resolveAddonLogo(iconUrl, onResolved) {
  const url = iconUrl.replace(/\/icon$/, "/logo");
  const cached = _addonLogoCache.get(url);
  if (cached) return cached;
  if (_addonLogoCache.has(url)) {
    if (onResolved && _addonLogoPending.has(url)) _addonLogoPending.get(url).push(onResolved);
    return null;
  }
  _addonLogoCache.set(url, false);
  _addonLogoPending.set(url, onResolved ? [onResolved] : []);
  const img = new Image();
  img.onload = () => {
    const waiting = _addonLogoPending.get(url) || [];
    _addonLogoPending.delete(url);
    if (img.naturalWidth / img.naturalHeight > 1.3) {
      _addonLogoCache.set(url, url);
      waiting.forEach((cb) => cb(url));
    }
  };
  img.onerror = () => {
    _addonLogoPending.delete(url);
  };
  img.src = url;
  return null;
}

// Whether entityId's install just failed, per
// sensor.update_manager_failed_installs (install_manager.py's self._failed,
// also read by the blueprint's failed_changed trigger). entityState uses it to
// correct an upstream bug: HACS and Marketplace update entities set
// in_progress and the percentage through a dispatcher signal during the
// download, without a try/finally that resets them when the install raises,
// and HA's own fallback (UpdateEntity.async_install_with_progress's finally)
// only runs for entities without UpdateEntityFeature.PROGRESS, which both
// declare. Without this, a failed install kept showing "Installing" forever.
function _justFailed(hass, entityId) {
  const sensor = hass && hass.states && hass.states["sensor.update_manager_failed_installs"];
  const entities = sensor && sensor.attributes && sensor.attributes.entities;
  return Array.isArray(entities) && entities.some((e) => e.entity_id === entityId);
}

// The device's own name (name_by_user, otherwise its name), as
// computeDeviceName does (src/common/entity/compute_device_name.ts), instead
// of guessing from friendly_name. HA's current naming model composes the
// displayed name from device and entity names at render time; friendly_name is
// the older frozen string kept for backward compatibility. When a device has a
// single update entity, its name is right. When several update entities share
// one device (such as Pi-hole's Core, FTL and Web), the entity's own name is
// used instead, with a trailing "Update" or "Update available" stripped, or
// unstripped if nothing would be left. undefined when the entity has no
// device; callers then fall back to the friendly_name guess. Memoized per
// hass.entities object (a new object only when the registry changes), because
// scanning every entity in the instance on each call cost O(total entities x
// update entities) per Updates render.
let _siblingUpdateCountCache = null;

function _siblingUpdateCountMap(hassEntities) {
  if (_siblingUpdateCountCache && _siblingUpdateCountCache.entities === hassEntities) {
    return _siblingUpdateCountCache.counts;
  }
  const counts = new Map();
  for (const id of Object.keys(hassEntities)) {
    if (!id.startsWith("update.")) continue;
    const deviceId = hassEntities[id].device_id;
    if (!deviceId) continue;
    counts.set(deviceId, (counts.get(deviceId) || 0) + 1);
  }
  _siblingUpdateCountCache = { entities: hassEntities, counts };
  return counts;
}

function _deviceName(hass, entityId) {
  const deviceId = hass && hass.entities && hass.entities[entityId] && hass.entities[entityId].device_id;
  const device = deviceId && hass.devices && hass.devices[deviceId];
  const name = device && (device.name_by_user || device.name);
  if (typeof name !== "string" || !name.trim()) return undefined;
  const siblingUpdateCount = _siblingUpdateCountMap(hass.entities).get(deviceId) || 0;
  if (siblingUpdateCount <= 1) return name.trim();
  const rawName = hass.states && hass.states[entityId] && hass.states[entityId].attributes.friendly_name;
  const stripped = typeof rawName === "string" ? rawName.replace(/\s+update(\s+available)?$/i, "").trim() : "";
  return stripped || name.trim();
}

function entityState(hass, entityId) {
  const rawState = hass && hass.states && hass.states[entityId];
  // Every caller of entityState reads in_progress through this same patched
  // copy (see _justFailed's own comment) rather than needing its own check,
  // this project's own established pattern for correcting a live
  // entity's state before anything else reads it, same as the
  // entity_picture patching right below already does.
  const inProgressFixed =
    rawState && rawState.attributes && rawState.attributes.in_progress && _justFailed(hass, entityId)
      ? { ...rawState, attributes: { ...rawState.attributes, in_progress: false, update_percentage: null } }
      : rawState;
  // friendly_name is patched to the device name here too (see _deviceName),
  // because the dialog's state-info (state-info.ts) always takes its name from
  // stateObj.attributes.friendly_name, and would otherwise disagree with the
  // dialog's title. Falls back to stripping a trailing "Update" only when
  // there is no device.
  const rawName = inProgressFixed && inProgressFixed.attributes && inProgressFixed.attributes.friendly_name;
  const fixedName =
    _deviceName(hass, entityId) || (typeof rawName === "string" ? rawName.replace(/\s+update$/i, "") : rawName);
  const state =
    fixedName && fixedName !== rawName
      ? { ...inProgressFixed, attributes: { ...inProgressFixed.attributes, friendly_name: fixedName } }
      : inProgressFixed;
  const picture = state && state.attributes && state.attributes.entity_picture;
  if (!picture) {
    const parsed = _parseGithubReleaseUrl(state && state.attributes && state.attributes.release_url);
    const dark = Boolean(hass && hass.themes && hass.themes.darkMode);
    const darkFallback = parsed && dark && _fallbackBrandIconUrl(parsed.owner, parsed.repo, true);
    const fallback = darkFallback || (parsed && _fallbackBrandIconUrl(parsed.owner, parsed.repo, false));
    if (!fallback) return state;
    return { ...state, attributes: { ...state.attributes, entity_picture: fallback } };
  }
  const match = typeof picture === "string" && _HACS_BRANDS_ICON_RE.exec(picture);
  if (!match) return state;
  return {
    ...state,
    attributes: { ...state.attributes, entity_picture: `/api/brands/integration/${match[1]}/icon.png?placeholder=no` },
  };
}

// The same three helpers more-info-update.ts uses from data/update.ts, so the
// dialog's install progress button and bar behave the same.
// UpdateEntityFeature.PROGRESS = 4 (homeassistant/components/update/const.py).
function latestVersionIsSkipped(state) {
  return !!(state && state.attributes.latest_version && state.attributes.skipped_version === state.attributes.latest_version);
}
function updateButtonIsDisabled(state) {
  return !!(state && state.state === "off" && !latestVersionIsSkipped(state));
}
function updateIsInstalling(state) {
  return !!(state && state.attributes && state.attributes.in_progress);
}

// The one fact _checkForNewUpdateEntities actually needs to notice changing
// for a given update.* entity: whether it currently claims an update is
// available at all, and if so, to which version. Shared by that method and
// _loadAll's own snapshot so both always agree on what "changed" means.
function updateEntitySignature(state) {
  return state.state + '|' + (state.attributes.latest_version || '');
}

// The Updates row's trailing indicator while installing (see _buildListRow): a
// percentage ring once the entity reports one above zero, otherwise a plain
// spinner, replacing the timer pill and chevron like HA's own row does. Unlike
// ha-config-updates.ts's _renderUpdateProgress, which shows a ring as soon as
// update_percentage is non-null (including 0), because a ring frozen at 0%
// looks like nothing is happening. shouldShowProgressRing holds this rule,
// shared with _patchListRowProgress. A small self-built SVG ring, not HA's
// ha-progress-ring, because that element is only loaded by a few specific
// pages (Settings > Updates, config flow progress, zwave_js dialogs) and an
// external panel can't force it to load;
// customElements.get('ha-progress-ring') returned undefined. ha-spinner is
// always loaded, this ring always exists.
//
// The details follow the real sources: ha-progress-ring.ts ("small" = 28px,
// --track-width 4px, --track-color and --indicator-color falling back to
// --divider-color and --primary-color) on top of @home-assistant/webawesome's
// wa-progress-ring (its radius, circumference and offset math, a round line
// cap only on the indicator, a 0.35s stroke-dashoffset transition, and the
// ring rotated -90deg to start at 12 o'clock).
const PROGRESS_RING_SIZE = 28;
const PROGRESS_RING_STROKE = 4;
const PROGRESS_RING_RADIUS = PROGRESS_RING_SIZE / 2 - PROGRESS_RING_STROKE / 2;
const PROGRESS_RING_CIRCUMFERENCE = 2 * Math.PI * PROGRESS_RING_RADIUS;
const SVG_NS = "http://www.w3.org/2000/svg";

function _progressRingOffset(percentage) {
  const clamped = Math.max(0, Math.min(100, percentage));
  return PROGRESS_RING_CIRCUMFERENCE - (clamped / 100) * PROGRESS_RING_CIRCUMFERENCE;
}

function buildProgressRing(percentage, label) {
  const center = PROGRESS_RING_SIZE / 2;
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("width", PROGRESS_RING_SIZE);
  svg.setAttribute("height", PROGRESS_RING_SIZE);
  svg.setAttribute("viewBox", `0 0 ${PROGRESS_RING_SIZE} ${PROGRESS_RING_SIZE}`);
  svg.classList.add("progress-ring");
  svg.style.rotate = "-90deg";
  svg.style.transformOrigin = "50% 50%";
  svg.setAttribute("role", "progressbar");
  svg.setAttribute("aria-label", label);
  svg.setAttribute("aria-valuemin", "0");
  svg.setAttribute("aria-valuemax", "100");
  const track = document.createElementNS(SVG_NS, "circle");
  track.setAttribute("cx", center);
  track.setAttribute("cy", center);
  track.setAttribute("r", PROGRESS_RING_RADIUS);
  track.setAttribute("fill", "none");
  track.setAttribute("stroke", "var(--divider-color)");
  track.setAttribute("stroke-width", PROGRESS_RING_STROKE);
  svg.appendChild(track);
  const indicator = document.createElementNS(SVG_NS, "circle");
  indicator.setAttribute("cx", center);
  indicator.setAttribute("cy", center);
  indicator.setAttribute("r", PROGRESS_RING_RADIUS);
  indicator.setAttribute("fill", "none");
  indicator.setAttribute("stroke", "var(--primary-color)");
  indicator.setAttribute("stroke-width", PROGRESS_RING_STROKE);
  indicator.setAttribute("stroke-linecap", "round");
  indicator.setAttribute("stroke-dasharray", `${PROGRESS_RING_CIRCUMFERENCE} ${PROGRESS_RING_CIRCUMFERENCE}`);
  indicator.style.transitionProperty = "stroke-dashoffset";
  indicator.style.transitionDuration = "0.35s";
  indicator.classList.add("progress-ring-indicator");
  svg.appendChild(indicator);
  svg.setAttribute("aria-valuenow", percentage);
  indicator.setAttribute("stroke-dashoffset", _progressRingOffset(percentage));
  return svg;
}

// Live value update for an already-built ring (see buildProgressRing) --
// _patchListRowProgress's own cheaper alternative to tearing the whole
// node down and rebuilding it on every single percentage tick, same
// reasoning that method's own docstring already gives. The CSS transition
// set up on the indicator itself (see buildProgressRing) is what actually
// animates the change smoothly, this just sets the new target.
function setProgressRingValue(svgEl, percentage) {
  svgEl.setAttribute("aria-valuenow", percentage);
  svgEl.querySelector(".progress-ring-indicator").setAttribute("stroke-dashoffset", _progressRingOffset(percentage));
}

function isProgressRingNode(node) {
  return !!(node && node.classList && node.classList.contains("progress-ring"));
}

function shouldShowProgressRing(state) {
  return !!(state && state.attributes.update_percentage > 0);
}
function installingIndicatorNode(state, tr) {
  if (shouldShowProgressRing(state)) {
    return buildProgressRing(state.attributes.update_percentage, tr.status_installing);
  }
  const spinner = document.createElement("ha-spinner");
  spinner.size = "small";
  spinner.ariaLabel = tr.status_installing;
  return spinner;
}

// Most update entities' friendly_name ends in "Update" ("Matter Server
// Update"), which is redundant on a page about updates. The stripping happens
// in entityState (see there), so everything reading a state through it agrees
// with this.
function friendlyEntityName(hass, entityId) {
  const state = entityState(hass, entityId);
  return (state && state.attributes && state.attributes.friendly_name) || entityId;
}

// Whether entityId is HA's Backup Manager state sensor, which
// rollout_manager.py's _backup_in_progress_entity can return as the blocking
// entity during a backup. Then a "waiting for X" badge can show
// waiting_for_backup_text instead of "Waiting for Backup Manager state to
// finish". Matched by hass.entities[id].platform ("backup"), which several
// backup sensors share, but only this one is ever returned as a blocking
// entity, so that is exact (unique_id isn't available in the frontend).
function isBackupManagerEntity(hass, entityId) {
  return !!(hass.entities && hass.entities[entityId] && hass.entities[entityId].platform === "backup");
}

// Shared by the Installing section's stuck row and the dialog's stuck alert:
// "3h 40m", at least 1 minute, never "0m".
function formatStuckDuration(tr, since) {
  const totalMinutes = Math.max(1, Math.round((Date.now() - since.getTime()) / 60000));
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return hours > 0 ? tr.duration_hours_minutes(hours, minutes) : tr.duration_minutes(minutes);
}

// Matches ha-config-updates.ts's supporting text: the device's area name
// (through the device registry's area_id), excluding "service" devices without
// a physical location, like that component.
function deviceAreaName(hass, entityId) {
  const entity = hass && hass.entities && hass.entities[entityId];
  const device = entity && entity.device_id && hass.devices && hass.devices[entity.device_id];
  if (!device || device.entry_type === "service") return null;
  const area = device.area_id && hass.areas && hass.areas[device.area_id];
  return (area && area.name) || null;
}

function escapeHtml(value) {
  const div = document.createElement("div");
  div.textContent = value == null ? "" : String(value);
  return div.innerHTML;
}

// Shared by every ha-progress-button click handler (cancel, skip, install,
// save): puts the button in its progress state, awaits the action, then
// reports success or error through the button's API.
//
// progress is always reset in `finally`, because actionSuccess() and
// actionError() only show a 2-second checkmark or alert and never touch
// `progress`, which drives ha-button's spinner (`.loading=${this.progress}`).
// A vote button that stays in place otherwise kept spinning after the
// checkmark faded.
async function _runProgressAction(btn, fn) {
  btn.progress = true;
  try {
    await fn();
    btn.actionSuccess();
  } catch (err) {
    btn.actionError();
  } finally {
    btn.progress = false;
  }
}

// GitHub's markdown renderer turns `:shortcode:` text into emoji; ha-markdown
// doesn't and shows `:boom:` literally. home-assistant/supervisor's
// release-drafter.yml uses this for every section header (":boom: Breaking
// Changes", ":sparkles: New Features"). Not exhaustive (gemoji has about 1800
// entries, too many for a no-build file): covers supervisor's list plus the
// common gitmoji.dev set. Unknown shortcodes stay as written.
//
// Mirrored, not shared, in release_notes_decoration.py's
// _GITHUB_EMOJI_SHORTCODES, used by the get_release_notes service so
// automations get the same text. Keep both in sync by hand.
const _GITHUB_EMOJI_SHORTCODES = {
  boom: "💥", sparkles: "✨", bug: "🐛", gem: "💎", package: "📦", rocket: "🚀",
  rotating_light: "🚨", hammer_and_wrench: "🛠️", gear: "⚙️", recycle: "♻️",
  wastebasket: "🗑️", arrow_up: "⬆️", arrow_down: "⬇️", tada: "🎉", fire: "🔥",
  white_check_mark: "✅", warning: "⚠️", memo: "📝", bulb: "💡", zap: "⚡",
  lock: "🔒", unlock: "🔓", construction: "🚧", wrench: "🔧", hammer: "🔨",
  art: "🎨", lipstick: "💄", ambulance: "🚑", heavy_plus_sign: "➕",
  heavy_minus_sign: "➖", pushpin: "📌", construction_worker: "👷",
  chart_with_upwards_trend: "📈", green_heart: "💚", closed_lock_with_key: "🔐",
  alien: "👽", truck: "🚚", page_facing_up: "📄", bento: "🍱", wheelchair: "♿",
  speech_balloon: "💬", card_file_box: "🗃️", loud_sound: "🔊", mute: "🔇",
  busts_in_silhouette: "👥", children_crossing: "🚸", building_construction: "🏗️",
  iphone: "📱", egg: "🥚", see_no_evil: "🙈", camera_flash: "📸", alembic: "⚗️",
  mag: "🔍", label: "🏷️", seedling: "🌱", triangular_flag_on_post: "🚩",
  goal_net: "🥅", test_tube: "🧪", stethoscope: "🩺", x: "❌",
  heavy_check_mark: "✔️", "100": "💯", star: "⭐", star2: "🌟",
  thumbsup: "👍", thumbsdown: "👎", eyes: "👀", heart: "❤️",
  // release-drafter's default template uses this shortcode for its "Thanks to
  // our contributors" section.
  bow: "🙇",
};

function _replaceGithubEmojiShortcodes(text) {
  return text.replace(/:([a-z0-9_+-]+):/g, (match, name) => _GITHUB_EMOJI_SHORTCODES[name] || match);
}

// GitHub turns bare #1234 references and @username mentions into links;
// ha-markdown shows the literal text, like the emoji shortcodes. Needs owner
// and repo (returned with the notes by update_manager/github_release_notes,
// see websocket_api.py), because #1234 only means something relative to the
// repo; GitHub's /issues/{n} URL also resolves for PRs.
//
// #1234 uses a negative lookbehind on word characters and #, so it doesn't
// match inside a longer token such as "### 1234" or "##1234". It also excludes
// "[", because Core's release notes use GitHub's reference-style links
// ("([@shtefko] - [#177201])" with a "[#177201]: https://..." definition
// below). Linkifying inside the label broke those definitions, so they
// rendered as a wall of link text under the notes.
//
// This regex and _GITHUB_MENTION_RE are mirrored, not shared, in
// release_notes_decoration.py; keep both in sync by hand.
const _GITHUB_ISSUE_REF_RE = /(?<![\w#[])#(\d+)\b/g;
// @username: GitHub handles are letters, digits and hyphens, 1 to 39
// characters. A negative lookbehind on word characters, @, . and [ prevents
// matches inside an email address ("user@example.com") or an existing
// "[@username]" label, like _GITHUB_ISSUE_REF_RE. An optional trailing "[bot]"
// is captured separately, because auto-generated release notes ("bumped by
// @dependabot[bot] in #1234") are very common and a bot's profile lives at
// github.com/apps/{name}; otherwise "[bot]" dangled after the link.
const _GITHUB_MENTION_RE = /(?<![\w@.[])@([a-zA-Z0-9][a-zA-Z0-9-]{0,38})(\[bot\])?/g;

function _linkifyGithubReferences(text, owner, repo) {
  if (!owner || !repo) return text;
  return text
    .replace(_GITHUB_ISSUE_REF_RE, (match, number) => `[#${number}](https://github.com/${owner}/${repo}/issues/${number})`)
    .replace(_GITHUB_MENTION_RE, (match, username, botSuffix) => {
      const url = botSuffix ? `https://github.com/apps/${username}` : `https://github.com/${username}`;
      return `[@${username}${botSuffix || ""}](${url})`;
    });
}

// The same shape as github_release_notes.py's _RELEASE_URL_RE (mirrored, not
// shared). Only used to recover owner and repo for _linkifyGithubReferences
// for notes that don't come through _fetchGithubReleaseNotesFallback: HA's
// native update/release_notes and History's frozen entry.release_notes are
// often real GitHub markdown too (HACS's compiled notes) and otherwise got no
// decoration.
function _parseGithubReleaseUrl(url) {
  const match = url && /^https:\/\/github\.com\/([^/]+)\/([^/]+)\/releases\//.exec(url);
  return match ? { owner: match[1], repo: match[2] } : null;
}

// The dialog's "Marketplace, Visit, Repository, Issues" menu
// (_openDetailDialog), built from data the panel already has.
//
// configuration: a device's configuration_url, which HA's device page turns
// into a "Visit" action (ha-config-device-page.ts: mdiCog,
// ui.panel.config.devices.open_configuration_url). A homeassistant:// deep
// link is converted to an in-app path like the frontend's sanitizeLinkUrl and
// homeAssistantUrlToPath (src/common/url/sanitize-http-url.ts); anything else
// stays an external URL (such as an ESPHome device's web server). Only HACS's
// and Marketplace's exact shape ("homeassistant://hacs/repository/{id}",
// "homeassistant://marketplace/repository/{id}") is labelled "Marketplace",
// because other homeassistant:// links open an App's page or ESPHome's Device
// Builder. Every other configuration_url gets HA's plain "Visit".
//
// repository and issues: from _parseGithubReleaseUrl, null when releaseUrl
// isn't a GitHub URL.
const _MARKETPLACE_CONFIG_URL_RE = /^homeassistant:\/\/(?:hacs|marketplace)\/repository\/.+/;

function _repoMenuLinks(hass, entityId, releaseUrl) {
  const deviceId = hass.entities && hass.entities[entityId] && hass.entities[entityId].device_id;
  const configUrl = deviceId && hass.devices && hass.devices[deviceId] && hass.devices[deviceId].configuration_url;
  let configuration = null;
  if (configUrl) {
    const isMarketplace = _MARKETPLACE_CONFIG_URL_RE.test(configUrl);
    const isInApp = configUrl.startsWith("homeassistant://");
    configuration = {
      href: isInApp ? `/${configUrl.slice("homeassistant://".length)}` : configUrl,
      inApp: isInApp,
      marketplace: isMarketplace,
    };
  }
  const parsed = _parseGithubReleaseUrl(releaseUrl);
  return {
    configuration,
    repository: parsed ? `https://github.com/${parsed.owner}/${parsed.repo}` : null,
    issues: parsed ? `https://github.com/${parsed.owner}/${parsed.repo}/issues` : null,
  };
}

// Marketplace's own real community stats (downloads/open issues) for a
// repository. Confirmed against its real frontend source
// (src/data/marketplace/repository.ts): two plain hass.callWS commands,
// no core-only restriction, reachable from this custom panel like any
// built-in one. "marketplace/repositories/list" alone already carries
// `downloads` for every repo in one call; `issues` only comes from the
// second, per-repo "marketplace/repository/info" call (needs that first
// call's own `id`). Two separate caches: the list only needs fetching
// once per session, while the per-repo info call is worth skipping for a
// repository nobody's opened the menu/release-notes section for.
let _marketplaceRepoListPromise = null;
function _fetchMarketplaceRepoList(hass) {
  if (!_marketplaceRepoListPromise) {
    _marketplaceRepoListPromise = hass.callWS({ type: "marketplace/repositories/list" }).catch(() => []);
  }
  return _marketplaceRepoListPromise;
}

// Shared cache-and-callback skeleton for a resolver that returns what is known
// synchronously (undefined while resolving), settles once a fetch resolves,
// and queues every caller's onResolved for the same key until then. Used by
// _resolveMarketplaceInfo, _resolveSpookBlueprintInfo and
// _resolveDeviceIdentity.
//
// pending queues every caller's onResolved for a key until its fetch settles,
// then fires them together, so a second call from a newer render isn't dropped
// while the first fetch is still in flight.
//
// fetch(hass, key) resolves to the final value (null for a confirmed "nothing
// to find"). A transient failure is never cached, so a one-off error doesn't
// hide the result for the rest of the session. fireOnNull: whether onResolved
// also fires for a confirmed null; most callers skip re-rendering then, but
// _resolveDeviceIdentity's vote-nudge caller needs a definite answer.
function _makeCachedResolver({ cache, pending, fetch, fireOnNull = false }) {
  return function resolve(hass, key, onResolved) {
    if (cache.has(key)) return cache.get(key);
    if (pending.has(key)) {
      if (onResolved) pending.get(key).push(onResolved);
      return undefined;
    }
    pending.set(key, onResolved ? [onResolved] : []);
    const settle = (value) => {
      cache.set(key, value);
      const waiting = pending.get(key) || [];
      pending.delete(key);
      if (value || fireOnNull) waiting.forEach((cb) => cb(value));
    };
    fetch(hass, key)
      .then(settle)
      .catch(() => pending.delete(key));
    return undefined;
  };
}

// { downloads, issues }, or null once confirmed there's genuinely nothing to find
// (no Marketplace integration on this instance at all, or this exact
// owner/repo isn't a known Marketplace repository, a legacy-HACS-
// custom-repo install for instance).
const _marketplaceInfoCache = new Map();
const _marketplaceInfoPending = new Map();
const _resolveMarketplaceInfoCached = _makeCachedResolver({
  cache: _marketplaceInfoCache,
  pending: _marketplaceInfoPending,
  fetch: (hass, key) =>
    _fetchMarketplaceRepoList(hass).then((list) => {
      const match = (list || []).find((r) => r.full_name && r.full_name.toLowerCase() === key);
      if (!match) return null;
      return hass
        .callWS({ type: "marketplace/repository/info", repository_id: match.id })
        .then((info) => ({ downloads: info.downloads, issues: info.issues }));
    }),
});
function _resolveMarketplaceInfo(hass, owner, repo, onResolved) {
  return _resolveMarketplaceInfoCached(hass, `${owner}/${repo}`.toLowerCase(), onResolved);
}

// Spook's blueprint-update entities (https://spook.boo/blueprint/) have an
// empty release_url, so repoLinks finds nothing and the header menu doesn't
// render. Every Spook entity's entity_picture falls back to Spook's brand icon
// unless overridden, a free synchronous hint to check before asking the
// backend.
const _SPOOK_BRAND_ICON_RE = /\/brands\/integration\/spook\//;
function _looksLikeSpookEntity(hass, entityId) {
  const state = hass.states && hass.states[entityId];
  const picture = state && state.attributes && state.attributes.entity_picture;
  return Boolean(picture && _SPOOK_BRAND_ICON_RE.test(picture));
}

// Only the backend can actually confirm *and* resolve this (see
// device_identity.py's own async_spook_blueprint_info). entity_registry's
// own unique_id isn't exposed to the frontend at all, and both the
// blueprint file on disk and automations_with_blueprint/
// scripts_with_blueprint's own live count are only reachable server-side.
// Settles straight to null, synchronously, without ever calling the
// backend, for the overwhelming majority of entities that don't even pass
// _looksLikeSpookEntity above.
const _spookBlueprintInfoCache = new Map();
const _spookBlueprintInfoPending = new Map();
const _resolveSpookBlueprintInfoCached = _makeCachedResolver({
  cache: _spookBlueprintInfoCache,
  pending: _spookBlueprintInfoPending,
  fetch: (hass, entityId) =>
    hass
      .callWS({ type: "update_manager/spook_blueprint_source", entity_id: entityId })
      .then((result) => (result && result.list_url ? result : null)),
});
function _resolveSpookBlueprintInfo(hass, entityId, onResolved) {
  if (_spookBlueprintInfoCache.has(entityId)) return _spookBlueprintInfoCache.get(entityId);
  if (!_looksLikeSpookEntity(hass, entityId)) {
    // Not cached, unlike a confirmed backend answer (_makeCachedResolver):
    // this is a cheap read of live state, and hass.states[entityId] can be
    // briefly stale or absent around an install's reload, which shouldn't mark
    // the entity "not Spook" for the whole session.
    return null;
  }
  return _resolveSpookBlueprintInfoCached(hass, entityId, onResolved);
}

// hass.entities[entityId].device_id is a free synchronous pre-filter: without
// a device there is no manufacturer or model to find (see device_identity.py's
// resolve_device_manufacturer_model), so most entities settle to null without
// a backend call. Cached, unlike _looksLikeSpookEntity, because device_id is
// stable.
const _deviceIdentityCache = new Map();
const _deviceIdentityPending = new Map();
const _resolveDeviceIdentityCached = _makeCachedResolver({
  cache: _deviceIdentityCache,
  pending: _deviceIdentityPending,
  fetch: (hass, entityId) =>
    hass
      .callWS({ type: "update_manager/device_identity", entity_id: entityId })
      .then((result) => (result && result.manufacturer && result.model ? result : null)),
  // Fires for null too, because _deviceIdentityPromise (the vote nudge's scan)
  // needs a definite answer either way. For the dialog header caller, a
  // rebuild after a null result just redraws the same content.
  fireOnNull: true,
});
function _resolveDeviceIdentity(hass, entityId, onResolved) {
  if (_deviceIdentityCache.has(entityId)) return _deviceIdentityCache.get(entityId);
  const deviceId = hass.entities && hass.entities[entityId] && hass.entities[entityId].device_id;
  if (!deviceId) {
    _deviceIdentityCache.set(entityId, null);
    return null;
  }
  return _resolveDeviceIdentityCached(hass, entityId, onResolved);
}

// A promise wrapper around _resolveDeviceIdentity for a caller that must await
// a definite answer, null included: the vote nudge's scan
// (_scanVoteNudgeCandidates) uses it to tell different products (a Hue E27 and
// a Hue GU10 bulb) from identical models. This is the same local
// device_identity lookup as the dialog header, unrelated to the slow
// propagation of community votes.
function _deviceIdentityPromise(hass, entityId) {
  return new Promise((resolve) => {
    const result = _resolveDeviceIdentity(hass, entityId, resolve);
    if (result !== undefined) resolve(result);
  });
}

// { healthy_count, problematic_count, trusted_vote, trusted_voters_matched,
// other_jumps, problematic_reasons, my_verdict, my_reason, identifiable: true
// }, or null (nothing to show): update_manager/verdict_for_version's response
// shaped for applyLiveVerdict (see _openDetailDialog). Not cached like
// _resolveDeviceIdentity and _resolveMarketplaceInfo, because a vote can
// change between two dialog opens, and the backend handler is always fresh on
// purpose (see websocket_api.py's _handle_verdict_for_version); caching here
// would undo that.
async function _fetchCommunityVerdict(hass, entityId, version) {
  let result;
  try {
    result = await hass.callWS({ type: "update_manager/verdict_for_version", entity_id: entityId, version });
  } catch {
    return null;
  }
  if (!result || !result.identifiable) return null;
  const counts = result.verdict || { healthy_count: 0, problematic_count: 0 };
  return {
    healthy_count: counts.healthy_count,
    problematic_count: counts.problematic_count,
    trusted_vote: result.trusted_vote,
    trusted_voters_matched: result.trusted_voters_matched,
    other_jumps: result.other_jumps || [],
    problematic_reasons: result.problematic_reasons || [],
    my_verdict: result.my_verdict,
    my_reason: result.my_reason,
    identifiable: true,
  };
}

// entity_id::version -> whether this jump has a resolvable community-votes
// identity. Unlike the rest of _fetchCommunityVerdict's response, this is a
// structural fact about release_url and device identity (websocket_api.py's
// _resolve_identity_for_version) that never changes for a fixed pair, so
// caching it can't show a stale vote. Warmed like device identity (see
// _loadAll), so the timeline's "Report a known issue" button (gated on this,
// see communityIdentifiable in _openDetailDialog) exists on the first render
// instead of popping in. Built on _makeCachedResolver, so two warm calls for
// the same pair before the first settles share one fetch.
const _communityIdentifiableCache = new Map();
const _communityIdentifiablePending = new Map();
const _resolveCommunityIdentifiableCached = _makeCachedResolver({
  cache: _communityIdentifiableCache,
  pending: _communityIdentifiablePending,
  fetch: (hass, key) => {
    const [entityId, version] = key.split("::");
    return _fetchCommunityVerdict(hass, entityId, version).then((live) => !!(live && live.identifiable));
  },
  fireOnNull: true,
});
function _warmCommunityIdentifiable(hass, entityId, version) {
  _resolveCommunityIdentifiableCached(hass, `${entityId}::${version}`);
}

// The dialog header's own manufacturer/model line, between the name and
// the status badge (_buildDialogHeaderShell's own identityEl), only
// for a genuine, vendor-issued Zigbee device (identity, from
// _resolveDeviceIdentity, is already null for anything else). Never
// repeats what the name already says: a name like "Sonoff BASICR3"
// already states manufacturer and model itself, so showing "Sonoff
// BASICR3" again right underneath would just be noise. When there's
// nothing left to say but a Zigbee2MQTT link still applies, that link
// itself becomes the line instead of disappearing outright, labeled
// "Zigbee2MQTT" rather than repeating the device's own already-shown
// manufacturer/model. Null only when there's genuinely nothing to show
// at all (name already says it, and no Zigbee2MQTT link either).
function _buildDeviceIdentityLine(friendlyName, identity) {
  if (!identity) return null;
  const { manufacturer, model, zigbee2mqtt_url: z2mUrl } = identity;
  const haystack = (friendlyName || "").toLowerCase();
  const alreadyNamed = haystack.includes(manufacturer.toLowerCase()) || haystack.includes(model.toLowerCase());
  let text;
  if (!alreadyNamed) {
    text = `${manufacturer} ${model}`;
  } else if (z2mUrl) {
    text = "Zigbee2MQTT";
  } else {
    return null;
  }
  const el = document.createElement(z2mUrl ? "a" : "div");
  el.className = "dialog-header-identity";
  if (z2mUrl) {
    el.href = z2mUrl;
    el.target = "_blank";
    el.rel = "noopener";
    el.classList.add("dialog-header-identity-link");
  }
  el.textContent = text;
  return el;
}

// Applies both decorations in one place, used by every release-notes path
// through insertReleaseNotesSection, so notes are decorated exactly once
// whichever source (HA's native call, the GitHub fallback, History's snapshot)
// produced them. Decorating in two places risked double decoration: re-running
// the linkify regex on `[#1234](url)` matches the #1234 inside the brackets
// again and breaks the link. fromVersion (optional, only a fallback when
// releaseUrl doesn't resolve): Supervisor add-on update entities never set
// release_url (hassio/update.py's SupervisorAddonUpdateEntity), so #1234 and
// @username in their notes never became links. _findSelfReferenceRepo finds
// the repo from a self-reference link in the notes themselves, the same
// self-reference _findEmbeddedUpstreamRelease already recognises and excludes.
function _decorateReleaseNotes(notes, releaseUrl, fromVersion) {
  if (!notes) return notes;
  const parsed = _parseGithubReleaseUrl(releaseUrl) || _findSelfReferenceRepo(notes, fromVersion);
  const linkified = parsed ? _linkifyGithubReferences(notes, parsed.owner, parsed.repo) : notes;
  return _stripImageDimensions(_replaceGithubEmojiShortcodes(linkified));
}

// GitHub's release editor writes a raw <img width="1600" height="947" ...> for
// a pasted screenshot. ha-markdown only sets `max-width: 100%` on img, without
// `height: auto`, and the width and height attributes still act as
// presentational CSS hints, so in a narrow dialog the width shrinks while the
// height stays at its original value and the image is stretched. They are
// stripped here because outside CSS can't reach ha-markdown's shadow DOM; the
// image then keeps its intrinsic aspect ratio and max-width scales it
// correctly. Mirrored, not shared, in release_notes_decoration.py's
// strip_image_dimensions (used by get_release_notes and History's snapshot);
// keep both in sync by hand.
//
// Only above _LARGE_ENOUGH_TO_SHRINK px in either dimension: small images such
// as a row of 18px social icons (<img width="18" height="18">) became huge
// once their only sizing hint was removed. They are never wide enough for
// max-width to shrink, so their declared size never conflicts, and an SVG icon
// may have no useful natural size. 100 is well above icon conventions and well
// below screenshot widths.
const _LARGE_ENOUGH_TO_SHRINK = 100;
function _stripImageDimensions(notes) {
  if (!notes) return notes;
  return notes.replace(/<img\b[^>]*>/gi, (tag) => {
    const widthMatch = /\swidth=["'](\d+)["']/i.exec(tag);
    const heightMatch = /\sheight=["'](\d+)["']/i.exec(tag);
    const width = widthMatch ? parseInt(widthMatch[1], 10) : 0;
    const height = heightMatch ? parseInt(heightMatch[1], 10) : 0;
    if (width <= _LARGE_ENOUGH_TO_SHRINK && height <= _LARGE_ENOUGH_TO_SHRINK) return tag;
    return tag.replace(/\s+(?:width|height)=["'][^"']*["']/gi, "");
  });
}

// See _decorateReleaseNotes's own top comment for why this exists. Reuses
// the exact same self-reference shape _findEmbeddedUpstreamRelease
// already recognizes (a release-tag link whose own tag matches
// fromVersion) as a genuine, positive match instead of something to
// exclude while searching for a different, external project. Mirrored,
// not shared, in release_notes_decoration.py's own find_self_reference_repo,
// used by the get_release_notes service. Keep both in sync by hand.
function _findSelfReferenceRepo(notes, fromVersion) {
  if (!notes || !fromVersion) return null;
  const normalizedFromVersion = fromVersion.replace(/^v/i, "").toLowerCase();
  const linkRe = /https?:\/\/[^\s)]+/g;
  const releaseRe = /^https:\/\/github\.com\/([^/]+)\/([^/]+)\/releases\/(?:tag\/)?([^/]+)/;
  let match;
  while ((match = linkRe.exec(notes)) !== null) {
    const releaseMatch = releaseRe.exec(match[0]);
    if (!releaseMatch) continue;
    const [, owner, repo, tag] = releaseMatch;
    if (tag.replace(/^v/i, "").toLowerCase() === normalizedFromVersion) return { owner, repo };
  }
  return null;
}

// Finds the one external GitHub release reference embedded in `notes`, if
// there is exactly one distinct one. Examples: a Zigbee2MQTT add-on's notes
// link to Koenkk/zigbee2mqtt's release ("Updated Zigbee2MQTT to version
// [2.13.0](.../Koenkk/zigbee2mqtt/releases/tag/2.13.0)"), and a Mealie
// add-on's notes link to mealie-recipes/mealie's releases page with no tag
// ("changelog : https://github.com/mealie-recipes/mealie/releases"). Bare URLs
// count, not only `[text](url)` links. `ownOwner` and `ownRepo` (parsed from
// this entity's releaseUrl) are excluded so links back to its own releases are
// never taken for an upstream project; `fromVersion` catches the same
// self-reference when owner and repo aren't available (Supervisor add-ons
// never set release_url, see the inline check). null when no link is found or
// several distinct repos are referenced, because picking one of several
// dependency bumps would be a guess.
//
// Also recognises `github.com/OWNER/REPO/blob/BRANCH/CHANGELOG.md`, not only
// `/releases/...`, as in matterbridge-home-assistant-addon ("Updated
// matterbridge-hass to
// [1.4.0](.../matterbridge-hass/blob/main/CHANGELOG.md#140-...)"). A blob link
// has no tag, so the caller's knownVersion fallback applies.
//
// A link to neither GitHub shape (such as matterbridge's
// `matterbridge.io/CHANGELOG.html#...` mirror) can't be resolved to a repo
// without guessing, and a per-domain mapping is the kind of vendor registry
// this project avoids. It still counts as a distinct external reference (keyed
// by its URL), so an entry with both such a link and a real GitHub one isn't
// treated as "exactly one", which would show the less relevant project's
// notes.
//
// Mirrored, not shared, in embedded_upstream_release.py's
// find_embedded_upstream_release (used by get_release_notes); keep both in
// sync by hand. Its tests cover the real cases mentioned here. Wrapper
// firmware projects known to embed another project's firmware, confirmed one
// by one rather than by name matching: QuinLED-Firmware's notes only say "WLED
// vX.Y.Z release for QuinLED boards", without linking Aircoookie/WLED's
// detailed notes for that tag. Keyed by this entity's lowercase (owner, repo),
// so an unrelated repo mentioning "WLED" never triggers it, and only used when
// the link scan finds nothing, because a real link is a stronger signal.
// Mirrored in embedded_upstream_release.py's _KNOWN_WRAPPED_UPSTREAM; keep
// both in sync by hand.
const _KNOWN_WRAPPED_UPSTREAM = {
  "intermittech/quinled-firmware": { owner: "Aircoookie", repo: "WLED" },
};

function _findKnownWrappedUpstream(notes, ownOwner, ownRepo) {
  if (!ownOwner || !ownRepo) return null;
  const upstream = _KNOWN_WRAPPED_UPSTREAM[`${ownOwner.toLowerCase()}/${ownRepo.toLowerCase()}`];
  if (!upstream) return null;
  // Still requires the upstream project's name to appear in this release's
  // notes, as cheap insurance against a future release of the wrapper that
  // isn't a rebuild of that upstream version.
  const nameRe = new RegExp(`\\b${upstream.repo.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i");
  if (!nameRe.test(notes)) return null;
  return { owner: upstream.owner, repo: upstream.repo, tag: null };
}

function _findEmbeddedUpstreamRelease(notes, ownOwner, ownRepo, fromVersion) {
  if (!notes) return null;
  const linkRe = /https?:\/\/[^\s)]+/g;
  const releaseRe = /^https:\/\/github\.com\/([^/]+)\/([^/]+)\/releases(?:\/(?:tag\/)?([^/]+))?/;
  const changelogBlobRe = /^https:\/\/github\.com\/([^/]+)\/([^/]+)\/blob\/[^/]+\/CHANGELOG\.md/i;
  // "vX" and "X" count as the same tag, like semver.py's strip_version_prefix
  // (mirrored, not shared).
  const normalizedFromVersion = fromVersion ? fromVersion.replace(/^v/i, "").toLowerCase() : null;
  const seen = new Map();
  let match;
  while ((match = linkRe.exec(notes)) !== null) {
    const url = match[0];
    const releaseMatch = releaseRe.exec(url);
    const blobMatch = !releaseMatch && changelogBlobRe.exec(url);
    if (!releaseMatch && !blobMatch) {
      if (!seen.has(url)) seen.set(url, null);
      continue;
    }
    const [, owner, repo, tag] = releaseMatch || blobMatch;
    if (ownOwner && ownRepo && owner.toLowerCase() === ownOwner.toLowerCase() && repo.toLowerCase() === ownRepo.toLowerCase()) {
      continue;
    }
    // A link whose tag is exactly this entity's previous version (fromVersion)
    // is a "Changes since {fromVersion}" link to its own prior release, not an
    // upstream project (as in music-assistant/server 2.9.13: "_Changes since
    // [2.9.12](.../music-assistant/server/releases/tag/2.9.12)_"). This
    // catches it when ownOwner and ownRepo are unavailable, because Supervisor
    // add-ons never set release_url. A real external project would have to tag
    // its release with this entity's previous version number by coincidence.
    if (tag && normalizedFromVersion && tag.replace(/^v/i, "").toLowerCase() === normalizedFromVersion) {
      continue;
    }
    const key = `${owner.toLowerCase()}/${repo.toLowerCase()}`;
    // "latest" (github.com/owner/repo/releases/latest, which redirects to the
    // newest release) isn't a real tag, so it is treated as no tag and the
    // caller's knownVersion fallback applies.
    const normalizedTag = tag && tag.toLowerCase() !== "latest" ? tag : null;
    if (!seen.has(key)) seen.set(key, { owner, repo, tag: normalizedTag });
  }
  if (seen.size === 0) {
    // No link-based candidate at all, not even an ambiguous one: only then
    // does the curated wrapper-repo fallback apply, because a real link is
    // stronger than a name and an ambiguous result shouldn't get a third
    // guess.
    return _findKnownWrappedUpstream(notes, ownOwner, ownRepo);
  }
  if (seen.size !== 1) return null;
  return seen.values().next().value;
}

// The index of a markdown heading line that contains `version` anywhere, not
// necessarily as the whole rest of the line, because real headings add things:
// "## 2026.7.5 - 2026-07-31" (matterbridge add-on) and "## v3.22.0
// (2026-08-01)" (alexbelgium's mealie add-on). HA's
// SupervisorAddonUpdateEntity.async_release_notes() requires the version to be
// the entire rest of the heading, so it misses these and returns the whole,
// often years-long changelog. null when no heading mentions the version, which
// isn't an error (a GitHub release body usually has none).
//
// The version must not be followed by ".", "-" or a digit (a negative
// lookahead rather than a word boundary), because alexbelgium's changelog has
// "## v3.17.0-1" right above "## v3.17.0", and a word boundary accepts the "-"
// so "v3.17.0" matched inside "v3.17.0-1" first. A space before a dash
// ("2026.7.5 - 2026-07-31") is unaffected.
//
// A leading "v" or "V" on `version` is stripped and made optional in the
// heading too, so the entity's convention and the changelog's can differ:
// ha_washdata reports "v0.6.3" but its CHANGELOG.md says "## 0.6.3 -
// 2026-12-15", and without this a one-version bump showed the whole history.
// Mirrors semver.py's strip_version_prefix; shared by
// _findChangelogHeadingIndex and _countVersionHeadingSections, which both need
// to ignore the same "v" mismatch. Only a v or V directly before a digit
// counts as a prefix, exactly like semver.py's strip_version_prefix, so this
// and _isPrereleaseVersion share one implementation. Coerces to String and
// trims first, like semver.py's str(version).strip(), so every call site gets
// a clean string.
function _stripVersionPrefix(version) {
  const trimmed = String(version).trim();
  return /^[vV](?=\d)/.test(trimmed) ? trimmed.slice(1) : trimmed;
}

function _findChangelogHeadingIndex(text, version) {
  if (!version) return null;
  const escaped = _stripVersionPrefix(version).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(`^#{1,6}[ \\t].*\\b[vV]?${escaped}(?![.\\-\\d])`, "m").exec(text);
  return match ? match.index : null;
}

// The number of leading '#' characters of the heading at index in text, so
// _trimChangelogToVersion's downgrade branch only treats headings at the same
// depth as a version heading as boundaries (see that branch).
function _headingLevel(text, index) {
  let level = 0;
  while (index + level < text.length && text[index + level] === "#") level += 1;
  return level;
}

// Splits changelog text into one chunk per heading of depth <= maxLevel
// (default 6, any heading, which _countVersionHeadingSections still wants),
// each running from its heading to just before the next one at that depth, or
// the end. Used by _trimChangelogToVersion's downgrade branch to reorder a
// newest-first block oldest-first without losing or reflowing text.
function _splitIntoHeadingSections(text, maxLevel = 6) {
  const headingRe = new RegExp(`^#{1,${maxLevel}}[ \\t].*$`, "gm");
  const indices = [];
  let match;
  while ((match = headingRe.exec(text))) {
    indices.push(match.index);
  }
  if (indices.length === 0) return [text];
  return indices.map((start, i) => text.slice(start, i + 1 < indices.length ? indices[i + 1] : text.length));
}

// How many distinct versions a changelog's top-level headings mention, not how
// many headings there are, so a single release's own structure ("## Highlights
// & Changes", "## Bug Fixes", #24) isn't counted as several versions by
// _splitIntoHeadingSections' any-heading rule. Matches the heading shapes
// _findChangelogHeadingIndex documents ("v3.22.0", "2026.7.5") and the "##
// {tag_name}" headings compile_release_range builds for a real multi-version
// jump.
//
// Distinct rather than a raw count, because HACS wraps a single release as a
// "# v0.6.3" heading and its body repeats the version as "## 0.6.3 -
// 2026-12-15" (ha_washdata), which is one release, not two. A "v" mismatch
// between them is normalised as in _findChangelogHeadingIndex.
function _countVersionHeadingSections(text) {
  const versionHeadingRe = /^#{1,6}[ \t]+([vV]?\d\S*)/;
  const versions = new Set();
  for (const section of _splitIntoHeadingSections(text)) {
    const match = versionHeadingRe.exec(section);
    if (match) versions.add(_stripVersionPrefix(match[1]));
  }
  return versions.size;
}

// Trims release-notes text to the section for toVersion, stopping before
// fromVersion's heading if that is found too, the same idea as
// github_release_notes.py's compile_release_range but for a changelog's loose
// markdown headings (see _findChangelogHeadingIndex for why HA's own attempt
// often fails). Returns `notes` unchanged when toVersion's heading isn't
// found: it only ever narrows real content, never adds any, so applying it to
// every source (including already scoped ones like the GitHub fallback's
// single release) is safe.
//
// Mirrored, not shared (with _findChangelogHeadingIndex and
// _splitIntoHeadingSections), in changelog_trim.py's trim_changelog_to_version
// (used by get_release_notes); keep both in sync by hand. Its tests cover the
// real cases mentioned here.
function _trimChangelogToVersion(notes, fromVersion, toVersion) {
  if (!notes || !toVersion) return notes;
  const startIndex = _findChangelogHeadingIndex(notes, toVersion);
  if (startIndex == null) return notes;
  const afterStartLine = notes.indexOf("\n", startIndex);
  const searchFrom = afterStartLine === -1 ? notes.length : afterStartLine + 1;
  // In a downgrade (fromVersion newer than toVersion), fromVersion's heading
  // comes before toVersion's in this newest-first text, so the plain search
  // below never finds it and the result ran to the end of the file (from
  // v3.10.1 to v3.9.2 in alexbelgium's mealie changelog walked back to 2021).
  // A downgrade is "what am I giving up", which the versions between toVersion
  // and fromVersion describe, so all of them are shown, like
  // compile_release_range's downgrade branch: every heading from fromVersion
  // down through toVersion's section, reordered oldest-first (you land on
  // toVersion, then read forward to fromVersion, the version you were on). The
  // block is split into its heading sections and reversed, not just sliced.
  // Not the same as the case below where fromVersion was never given, whose
  // run to the end of the file is correct there.
  const fromHeadingIndex = fromVersion ? _findChangelogHeadingIndex(notes.slice(0, startIndex), fromVersion) : null;
  if (fromHeadingIndex != null) {
    // Bounded to fromVersion's heading depth rather than any heading, because
    // Keep-a-Changelog files nest "### Added" and "### Fixed" inside each "##
    // x.y.z" section. Matching those as the next boundary cut a version short
    // and split its sub-headings into separate chunks before reversing,
    // scrambling the order within a version. Mirrors changelog_trim.py's
    // _heading_level and _next_heading_re.
    const level = _headingLevel(notes, fromHeadingIndex);
    const nextHeading = new RegExp(`^#{1,${level}}[ \\t]`, "m").exec(notes.slice(searchFrom));
    const blockEnd = nextHeading ? searchFrom + nextHeading.index : notes.length;
    return _splitIntoHeadingSections(notes.slice(fromHeadingIndex, blockEnd), level).reverse().join("");
  }
  if (!fromVersion) return notes.slice(startIndex);
  // Searched only from just after toVersion's heading line, because
  // fromVersion's heading must be a later one; a coincidental match on
  // toVersion's own line would cut the result to nothing.
  const relativeEndIndex = _findChangelogHeadingIndex(notes.slice(searchFrom), fromVersion);
  return relativeEndIndex == null ? notes.slice(startIndex) : notes.slice(startIndex, searchFrom + relativeEndIndex);
}

class UpdateManagerPanel extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    // Bound once (not a new closure per connectedCallback), so
    // addEventListener and removeEventListener in connectedCallback and
    // disconnectedCallback refer to the same function. An arrow function, like
    // HA's url-sync-mixin.ts, so `this` stays this panel.
    //
    // Closes the detail dialog on the Android and Companion App back button
    // (#32), which otherwise leaves the panel, because this reused
    // <ha-adaptive-dialog> isn't opened through HA's dialog manager and has no
    // history entry of its own. _openDetailDialog pushes a same-URL entry ({
    // umDialogOpen: true }) when it opens, not on a same-entity rebuild; this
    // reacts when that key is missing from history.state while the dialog is
    // still open, meaning the back button consumed it, whatever was stacked
    // above. Setting .open = false is how _updateDialogProgress closes it too;
    // the "closed" listener (_ensureShell) does the rest and knows not to call
    // history.back() here.
    this._popstateListener = () => {
      if (this._dialogEntityId != null && !(history.state && history.state.umDialogOpen)) {
        this._dialogEl.open = false;
      }
    };
    this._tab = "updates";
    // tab name -> its last scrollTop, restored on returning (see set route).
    // All three tabs share one scroll element, hass-tabs-subpage's internal
    // .content div (this._contentEl is slotted inside it), so each tab
    // otherwise inherited the previous tab's position.
    this._scrollPositions = {};
    // The same for the detail dialog's scrollable body (see
    // _dialogScrollContainer), one element reused for every entity and History
    // entry, so each remembers its own position instead of flashing the
    // previous one. Keyed by _dialogScrollKey (entity_id for the pending view,
    // entity_id plus the History entry's identity for a History dialog,
    // because different past installs have different notes). Saved whenever a
    // dialog is left (_openDetailDialog's switch-away and the "closed"
    // handler) and read back on arrival.
    this._dialogScrollPositions = new Map();
    this._route = null;
    this._updates = null;
    this._rolloutGroups = [];
    this._rolloutStatusByEntityId = new Map();
    // entityId -> the other entity_id currently blocking it
    // (rollout_manager.py's tier_blocked_entity_ids, possibly null), a Map so
    // the badge can name it, like the Zigbee queue's "Waiting for X".
    this._tierWaiting = new Map();
    this._tierWaitingBackup = new Set();
    this._stuck = new Map();
    // entityId -> Date.now() when first seen installing, client-side only;
    // feeds INSTALLING_PROMOTE_DELAY_MS's debounce.
    this._installingSince = new Map();
    // entityId -> Date.now() when last seen installing, kept separately from
    // _installingSince (which resets on any false reading); feeds
    // INSTALLING_FLICKER_GRACE_MS (see _isEffectivelyInstalling).
    this._installingLastTrueAt = new Map();
    // Set of entityIds from the server; see _loadAll and
    // _isEffectivelyInstalling.
    this._recentlyInstalling = new Set();
    // entityId -> Date.now() when last shown in the Installing section for any
    // reason; feeds INSTALLING_SECTION_GRACE_MS (see _buildUpdatesList).
    this._installingSectionLastSeenAt = new Map();
    // entityId -> { percentage, rememberedAt } for the last real
    // update_percentage; feeds _stateWithRememberedPercentage.
    this._lastKnownPercentage = new Map();
    this._installLog = null;
    // Whether _loadOlderHistory's "before" call has run for the current
    // this._installLog; reset on every _loadAll, which replaces it with a
    // fresh default page. See _buildHistoryList's "show older history" button
    // and _openDetailDialog's historyEntry-not-found fallback.
    this._installLogOlderLoaded = false;
    // Prevents a duplicate fetch from a double click or racing callers (see
    // _loadOlderHistory).
    this._installLogLoadingOlder = false;
    // How many of this._installLog's entries _buildHistoryList considers,
    // newest first (see HISTORY_RENDER_PAGE_SIZE). Reset with this._installLog
    // on a fresh _loadAll and grown by HISTORY_RENDER_PAGE_SIZE with each
    // "show older history" click. Works together with
    // this._historyEarlierRevealed below; each guards something different.
    this._historyRenderLimit = HISTORY_RENDER_PAGE_SIZE;
    // Whether the "earlier" bucket (see historySections) has been revealed
    // this session. It starts hidden even when it would fit within
    // this._historyRenderLimit; only the same button flips it.
    this._historyEarlierRevealed = false;
    this._settings = null;
    this._defaults = null;
    this._dialogEntityId = null;
    this._dialogLastState = null;
    // One-shot: true from the moment "Open update" hands off to HA's more-info
    // dialog, cleared by _updateDialogProgress the first time it sees this
    // entity start installing, because HA's dialog is then the front-most UI
    // the user chose and no redirect is needed. This dialog stays open
    // underneath so closing HA's dialog reveals it again; _openDetailDialog
    // resets the flag too.
    //
    // Cleared at that first transition rather than kept until a reset, because
    // a handoff that never installed left it true forever and a later
    // unrelated install of the same entity then never redirected.
    this._dialogHandoffActive = false;
    this._dialogActionButtons = [];
    this._installSnapshots = null;
    this._formData = null;
    this._loadError = null;
    // Release notes for an already published version don't change, so they
    // aren't fetched again on every reopen. Cleared only by a full page
    // reload; shared by _fetchGithubReleaseNotesFallback and
    // _fetchReleaseNotesForPendingUpdate (different key prefixes, one Map).
    // Community verdicts (verdict_for_version) are deliberately not cached,
    // because votes can change between two dialog opens (see
    // websocket_api.py).
    this._releaseNotesCache = new Map();
    // translations.js, loaded dynamically (see _loadTranslations); null until
    // _translationsReady resolves. _updateShell and _renderContent wait for
    // _translationsReady, because connectedCallback, set hass and set route
    // can each be the first thing HA's panel resolver calls.
    this._translations = null;
    // See _openEntityFromDeepLink's own comment.
    this._pendingDeepLink = null;
    this._initialLoadDone = false;
    this._translationsReady = _translationsPromise.then((t) => {
      this._translations = t;
    });
  }

  set hass(hass) {
    const first = !this._hass;
    this._hass = hass;
    if (first) {
      this._initialLoad();
    } else {
      this._updateShell();
      this._updateDialogProgress();
      this._updateInstallProgress();
      this._checkForNewUpdateEntities();
    }
  }

  get hass() {
    return this._hass;
  }

  get _tr() {
    if (!this._translations) return null;
    return this._translations[this._hass && this._hass.language] || this._translations.en;
  }

  set narrow(narrow) {
    this._narrow = narrow;
    this._updateShell();
  }

  // hass-tabs-subpage's real scroll element (.content.ha-scrollbar in its
  // shadow root), not this._contentEl, which is only slotted into it.
  // hass-tabs-subpage has no public API for this (its @restoreScroll decorator
  // is private and tied to browser history), so this reaches into its shadow
  // root.
  _scrollContainer() {
    return this._subpageEl && this._subpageEl.shadowRoot && this._subpageEl.shadowRoot.querySelector(".content");
  }

  // this._dialogEl (a real ha-adaptive-dialog) has no bodyContainer of its
  // own: it renders either a nested ha-dialog or a nested ha-bottom-sheet
  // depending on the current viewport (confirmed against both components'
  // real source), and only that inner element owns the actual scrollable
  // .body div, one shadow root deeper. Both inner components use the same
  // .body class, so querying whichever one is currently rendered works
  // either way.
  _dialogScrollContainer() {
    const inner = this._dialogEl && this._dialogEl.shadowRoot && this._dialogEl.shadowRoot.querySelector("ha-dialog, ha-bottom-sheet");
    return inner && inner.shadowRoot && inner.shadowRoot.querySelector(".body");
  }

  // this._dialogScrollPositions's own key for one specific dialog "page" --
  // entity_id alone for the entity's live pending view, entity_id plus the
  // History entry's own identity (installed_at + to_version, the same pair
  // _afterDialogAction's own re-lookup already uses to recognize one exact
  // entry) for a History row's dialog, since the same entity's different
  // past installs can show differently long content.
  _dialogScrollKey(entityId, historyEntry) {
    return historyEntry ? `${entityId}:${historyEntry.installed_at}:${historyEntry.to_version}` : entityId;
  }

  // Saves the scroll position of whatever is showing under its key, if the
  // dialog is open; shared by _openDetailDialog's switch-away and the "closed"
  // listener (see _ensureShell), the two moments a dialog is left.
  _saveDialogScrollPosition() {
    if (!this._dialogEl.open || this._dialogEntityId == null) return;
    const el = this._dialogScrollContainer();
    if (!el) return;
    this._dialogScrollPositions.set(this._dialogScrollKey(this._dialogEntityId, this._dialogHistoryEntry), el.scrollTop);
  }

  // Set by HA's panel resolver on every navigation under this panel's URL
  // (such as /update-manager/history), like every HA settings page (see
  // hass-router-page.ts, compute-route.ts).
  set route(route) {
    // Remembers the departing tab's scroll position (see
    // this._scrollPositions), read before this._tab changes.
    const oldScrollContainer = this._scrollContainer();
    if (oldScrollContainer) this._scrollPositions[this._tab] = oldScrollContainer.scrollTop;
    const path = (route && route.path) || "";
    if ((path === "" || path === "/") && route && route.prefix) {
      // Land on the Updates tab by default, like /config redirecting to its
      // first sub-page.
      //
      // this._route is corrected to the redirected path too, because
      // hass-tabs-subpage's active-tab matching (willUpdate) compares
      // `route.prefix + route.path` with each tab's full path; with an empty
      // path no tab looked active on the bare panel URL.
      history.replaceState(null, "", `${route.prefix}/updates`);
      this._route = { ...route, path: "/updates" };
      this._tab = "updates";
    } else {
      this._route = route;
      this._tab = tabForPath(path);
    }
    this._updateShell();
    this._renderContent();
    // Restores the *new* tab's own remembered position (0 for one never
    // scrolled on before), now that its content has been rebuilt above.
    const newScrollContainer = this._scrollContainer();
    if (newScrollContainer) newScrollContainer.scrollTop = this._scrollPositions[this._tab] || 0;
    this._openEntityFromDeepLink();
  }

  // A Phone notification links to ?entity_id=... (and ?to_version=... for
  // History); the params are removed from the URL right away so later
  // navigation doesn't reopen the dialog.
  //
  // The link is only remembered here and opened by _openPendingDeepLink
  // once data, translations and the dialog are ready, because on a cold
  // start this runs before they have loaded.
  _openEntityFromDeepLink() {
    const params = new URLSearchParams(window.location.search);
    const entityId = params.get("entity_id");
    if (!entityId) return;
    const toVersion = params.get("to_version");
    params.delete("entity_id");
    params.delete("to_version");
    const search = params.toString();
    history.replaceState(null, "", window.location.pathname + (search ? `?${search}` : ""));
    if (this._tab !== "updates" && this._tab !== "history") return;
    this._pendingDeepLink = { tab: this._tab, entityId, toVersion };
    this._openPendingDeepLink();
  }

  // Runs after a deep link arrives and again when the first load ends,
  // and opens the link once everything is ready. A History link opens the
  // entity's newest install-log entry, preferring one that matches
  // to_version.
  _openPendingDeepLink() {
    const link = this._pendingDeepLink;
    if (!link || !this._initialLoadDone || !this._translations || !this._dialogEl) return;
    this._pendingDeepLink = null;
    if (this._tab !== link.tab) return;
    if (link.tab === "updates") {
      this._openDetailDialog(link.entityId);
      return;
    }
    const entries = (this._installLog || []).filter((e) => e.entity_id === link.entityId);
    const entry =
      (link.toVersion && entries.find((e) => e.to_version === link.toVersion || e.to_version_display === link.toVersion)) ||
      entries[0];
    if (entry) this._openDetailDialog(entry.entity_id, entry);
  }

  // Only read for config.integration_version, which comes from the real
  // manifest.json (see panel.py) instead of a hand-kept constant like the
  // Lovelace cards' CARD_VERSION; _buildVersionLink is the one reader.
  set panel(panel) {
    this._panel = panel;
  }

  connectedCallback() {
    this._ensureShell();
    this._updateShell();
    this._renderContent();
    window.addEventListener("popstate", this._popstateListener);
  }

  disconnectedCallback() {
    window.removeEventListener("popstate", this._popstateListener);
  }

  async _initialLoad() {
    this._ensureShell();
    this._updateShell();
    this._renderContent();
    await this._loadAll();
    // A second _updateShell() call, because the active-tab highlight still
    // didn't show on first load. Whatever order HA's resolver sets hass,
    // narrow and route in, all of them have fired by the time this WebSocket
    // round trip finishes, so re-pushing route here (as a fresh object, see
    // _updateShell) is a safe late catch-up.
    this._updateShell();
    // Seeds this._installingSince and this._installSnapshots for the first
    // time, because an entity already installing before the page loaded first
    // rendered under "Ready to update" and only moved to Installing seconds
    // later: _updateInstallProgress normally seeds them, but only reactively
    // (see set hass), never on the first load. Safe this early: with empty
    // snapshots every per-entity diff stops at `if (!prev) continue`, so it
    // only seeds state, and the _renderContent() right after stays the one
    // real render.
    //
    // Entities already installing are backdated past
    // INSTALLING_PROMOTE_DELAY_MS instead of seeded with Date.now(), because
    // that delay exists to hide near-instant installs, which these clearly
    // aren't. Set first, so the call below (which only fills still unset
    // entries) leaves it alone.
    for (const u of this._updates || []) {
      if (this._isEffectivelyInstalling(u.entity_id)) {
        this._installingSince.set(u.entity_id, Date.now() - INSTALLING_PROMOTE_DELAY_MS);
      }
    }
    this._updateInstallProgress();
    this._renderContent();
    // translations.js is normally long resolved by now, but nothing
    // guarantees it beat _loadAll's own round-trip; the shell (and with
    // it _dialogEl) only gets built once it has.
    await this._translationsReady;
    this._ensureShell();
    this._initialLoadDone = true;
    this._openPendingDeepLink();
  }

  async _loadAll() {
    if (!this._hass) return;
    try {
      const [updatesResp, logResp, settingsResp] = await Promise.all([
        this._hass.callWS({ type: "update_manager/updates" }),
        this._hass.callWS({ type: "update_manager/install_log" }),
        this._hass.callWS({ type: "update_manager/get_settings" }),
      ]);
      this._updates = updatesResp.updates;
      // Warms _resolveDeviceIdentity's cache for every pending update in the
      // background as soon as the list is known, like the backend's
      // release_notes_prefetch.py but for a frontend-only cache. Otherwise a
      // dialog's first open in a session could pop in a manufacturer and model
      // line and rebuild once it resolved; this warming is why
      // _openDetailDialog needs no fixed delay. No onResolved, because only
      // the cache matters. A no-op for entities without a device (the
      // synchronous pre-filter in _resolveDeviceIdentity) and for anything
      // already cached.
      //
      // Staggered, because a large instance would otherwise queue dozens of
      // update_manager/device_identity round trips over one websocket at once,
      // the burst coordinator.py's _STARTUP_QUERY_STAGGER and
      // release_notes_prefetch.py's _PREFETCH_STAGGER avoid on the backend.
      this._updates.forEach((u, index) => {
        setTimeout(() => _resolveDeviceIdentity(this._hass, u.entity_id), index * WARM_STAGGER_MS);
        // Same staggered warming, for _communityIdentifiableCache above --
        // see that cache's own comment for why only this one field is
        // safe to warm ahead of time.
        if (u.latest_version && u.installed_version) {
          setTimeout(() => _warmCommunityIdentifiable(this._hass, u.entity_id, u.latest_version), index * WARM_STAGGER_MS);
        }
      });
      // The same warming for every entity the History tab can open a dialog
      // for that isn't pending, because an up-to-date entity visited only
      // through History never passes through this._updates, and its dialog
      // rebuilt on a cold cache. Continues the stagger from the loop above.
      // Uses logResp.entries, because this._installLog is assigned further
      // down.
      const warmedEntityIds = new Set(this._updates.map((u) => u.entity_id));
      const historyOnlyEntityIds = [...new Set(logResp.entries.map((e) => e.entity_id))].filter(
        (id) => !warmedEntityIds.has(id)
      );
      historyOnlyEntityIds.forEach((entityId, index) => {
        setTimeout(() => _resolveDeviceIdentity(this._hass, entityId), (this._updates.length + index) * WARM_STAGGER_MS);
      });
      // ready_at comes from the backend (coordinator.py's
      // _cache_timing_fields, computed from the server's own `now`) and is
      // read verbatim everywhere, like pending_install.execute_at. Recomputing
      // Date.now() + remaining_seconds on the client drifted:
      // remaining_seconds is a cache snapshot up to _RECHECK_INTERVAL old, so
      // each fetch overshot by its age and the pill crept forward (10:00,
      // 10:01, 10:07).
      this._rolloutGroups = updatesResp.rollout_groups || [];
      this._rebuildRolloutStatusMap();
      // Tier-gate counterpart of _rolloutGroups (see rollout_manager.py's
      // tier_blocked_entity_ids): entity_id -> the blocking entity_id or null,
      // rebuilt into a Map like this._rolloutStatusByEntityId.
      this._tierWaiting = new Map(Object.entries(updatesResp.tier_waiting || {}));
      // The this._tierWaiting keys blocked by HA's backup lock
      // (rollout_manager.py's tier_blocked_due_to_backup_entity_ids), so the
      // badge can say "waiting for X's backup to finish" instead of "waiting
      // for X to finish".
      this._tierWaitingBackup = new Set(updatesResp.tier_waiting_backup || []);
      // entityIds rollout_manager.py's own periodic tracking has recently
      // (see its own _RECENTLY_INSTALLING_GRACE) observed in_progress true
      // -- consulted by _isEffectivelyInstalling as a source of truth that
      // survives this exact reload/panel re-entry, unlike
      // this._installingLastTrueAt's own client-side memory.
      this._recentlyInstalling = new Set(updatesResp.recently_installing || []);
      // entityId -> { since: Date, isZigbee } (see rollout_manager.py's
      // stuck_since_snapshot). since drives the live duration ("Installing for
      // 3h 40m"); isZigbee picks between the battery wake-up tip and neutral
      // text, decided server-side.
      this._stuck = new Map(
        Object.entries(updatesResp.stuck || {}).map(([id, info]) => [
          id,
          { since: new Date(info.since), isZigbee: !!info.is_zigbee },
        ])
      );
      // Compared with the module-level _lastKnownNewestInstall (see there), so
      // the vote nudge's cached outcome is only invalidated when a new install
      // actually landed, not on every call: _checkForNewUpdateEntities calls
      // this for any update entity change in the house.
      this._installLog = logResp.entries.slice().reverse();
      // Reset on every _loadAll, like this._installLogOlderLoaded below,
      // because this._installLog is replaced with the default page again and a
      // cap sized for the previous array no longer applies.
      this._historyRenderLimit = HISTORY_RENDER_PAGE_SIZE;
      this._historyEarlierRevealed = false;
      const newestInstall = this._installLog[0]?.installed_at;
      if (newestInstall !== _lastKnownNewestInstall) {
        _voteNudgeOutcome = undefined;
        _lastKnownNewestInstall = newestInstall;
      }
      // Also true when the backend's default page already covers everything,
      // so the button has nothing to load and stays hidden.
      this._installLogOlderLoaded = !logResp.has_more;
      this._settings = settingsResp.options;
      this._defaults = settingsResp.defaults;
      if (!this._formData) {
        // const.py's DEFAULT_WAIT_DAYS as fallback for anything not stored
        // yet, not an empty object, because a field missing from _formData was
        // left out of the save payload by pickKnownSettings and
        // save_settings's vol.Required schema rejected it ("required key not
        // provided"). excluded_entities, trusted_voters and notify_targets
        // aren't part of it, so each gets its own empty-array default.
        const fallback = this._defaults || {};
        // The postponement schedule's 14 fields default to disabled and empty
        // (like coordinator.py's schedule_from_options), not from
        // DEFAULT_WAIT_DAYS, because this is an off-by-default toggle like
        // hide_postponed and show_skipped_updates.
        const scheduleDefaults = {};
        for (const day of WEEKDAYS) {
          scheduleDefaults[`${day}_ready_enabled`] = false;
          scheduleDefaults[`${day}_ready_time`] = "";
        }
        this._formData = {
          enabled: true,
          ai_safety_check_entity_id: null,
          excluded_entities: [],
          whitelisted_entities: [],
          trusted_voters: [],
          notify_targets: [],
          hide_postponed: true,
          show_skipped_updates: true,
          show_not_installable_updates: true,
          ...scheduleDefaults,
          ...fallback,
          ...pickKnownSettings(this._settings),
        };
      }
      this._loadError = null;
    } catch (err) {
      this._loadError = isConnectionLostError(err) ? LOAD_ERROR_CONNECTION_LOST : describeLoadError(err);
    }
    // Snapshot of every available update entity (state not "unavailable" or
    // "unknown"), mapped to a signature of its state ("on" or "off") plus
    // latest_version. Includes entities update_manager/updates never returns
    // (excluded ones), see _checkForNewUpdateEntities. Taken even after a
    // failed load, so a reconnect retry doesn't look "new" again.
    if (this._hass) {
      this._knownUpdateEntitySignatures = new Map(
        Object.entries(this._hass.states)
          .filter(([id, s]) => id.startsWith("update.") && s.state !== "unavailable" && s.state !== "unknown")
          .map(([id, s]) => [id, updateEntitySignature(s)])
      );
    }
  }

  // After an HA restart, update entities (Zigbee2MQTT's in particular) can
  // take minutes to report in, long after the first _loadAll(), and every
  // other reactive check only iterates this._updates, so a new entity stayed
  // invisible until a refresh. websocket_api.py's commands are plain request
  // and response without a subscription, so this fills the gap client-side:
  // every hass push is compared with the snapshot _loadAll() keeps, and a full
  // reload runs as soon as something update_manager/updates should be asked
  // about again appears.
  //
  // Each entity's updateEntitySignature is compared, not just its id, so an
  // already tracked entity changing from "off" to "on" (a new update) or
  // getting a newer latest_version also triggers a reload.
  //
  // Checked by availability, not by entity_id presence, because HA registers
  // an MQTT entity's entity_id long before Zigbee2MQTT reports real data, as
  // "unavailable" in the meantime; only its availability is new.
  //
  // Compared against every available update entity, not just this._updates,
  // because an excluded entity never appears there and would otherwise look
  // new on every push, reloading forever. Once recorded, its signature is
  // stable like any other.
  _checkForNewUpdateEntities() {
    if (!this._hass || this._reloadingForNewEntities) return;
    if (!this._knownUpdateEntitySignatures) return;
    for (const id in this._hass.states) {
      if (!id.startsWith("update.")) continue;
      const state = this._hass.states[id];
      if (state.state === "unavailable" || state.state === "unknown") continue;
      if (this._knownUpdateEntitySignatures.get(id) === updateEntitySignature(state)) continue;
      this._reloadingForNewEntities = true;
      this._loadAll().then(() => {
        this._reloadingForNewEntities = false;
        if (this._tab === "updates") this._renderContent();
      });
      return;
    }
  }

  // The same "hass-notification" toast event real HA pages use
  // (src/util/toast.ts's showToast: a bubbling, composed CustomEvent that
  // reaches HA's toast manager). Shared by _refresh's confirmation and the
  // Install button's error handler.
  _showToast(message) {
    this.dispatchEvent(
      new CustomEvent("hass-notification", {
        detail: { message },
        bubbles: true,
        composed: true,
      })
    );
  }

  // Last-resort release-notes source for the pending-update dialog and
  // History: GitHub's release body for this release_url, fetched server-side
  // (update_manager/github_release_notes, see websocket_api.py). null on any
  // failure (no or unparseable release_url, a 404, a network error), never
  // shown as an error, because this is an enrichment.
  //
  // fromVersion asks the backend to compile every release since that version
  // instead of only the newest (see compile_release_range).
  //
  // toVersion asks the backend to correct releaseUrl's tag to the release
  // matching that version first, because for HACS releaseUrl means "latest
  // available", which showed the wrong notes after a downgrade. Always pass
  // the version the fetch is for (u.latest_version for the pending dialog,
  // entry.to_version for History). Cached in this._releaseNotesCache (see the
  // constructor), keyed on every input that can change the result, so another
  // fromVersion or toVersion never gets another jump's notes. Decoration
  // (emoji, links) happens in insertReleaseNotesSection, so every source is
  // decorated, not only this one.
  //
  // A transient failure (network, rate limit, a renamed repo's 404) is not
  // cached, so one bad request doesn't poison the key for the rest of the
  // session. An empty result isn't cached either (see the guard below and
  // _fetchReleaseNotesForPendingUpdate), because notes can be filled in after
  // the first fetch. Returns { notes, correctedUrl }, not just notes, so
  // callers can also correct the "Read release announcement" link for a
  // downgrade. correctedUrl is the match's html_url, or null without a
  // correction; callers use it as insertReleaseNotesSection's linkUrl.
  // entityId lets the backend derive a fresh, correct release_url instead of
  // trusting `releaseUrl`, because a History entry keeps the release_url from
  // install time, and old Core entries still have a non-GitHub URL. See
  // _handle_github_release_notes's entity_id comment for why this is always
  // safe.
  async _fetchGithubReleaseNotesFallback(releaseUrl, fromVersion, toVersion, entityId) {
    if (!releaseUrl) return { notes: null, correctedUrl: null, owner: null, repo: null };
    const cacheKey = `github:${releaseUrl}:${fromVersion || ""}:${toVersion || ""}`;
    if (this._releaseNotesCache.has(cacheKey)) return this._releaseNotesCache.get(cacheKey);
    let result;
    try {
      result = await this._hass.callWS({
        type: "update_manager/github_release_notes",
        release_url: releaseUrl,
        ...(fromVersion ? { from_version: fromVersion } : {}),
        ...(toVersion ? { to_version: toVersion } : {}),
        ...(entityId ? { entity_id: entityId } : {}),
      });
    } catch {
      return { notes: null, correctedUrl: null, owner: null, repo: null };
    }
    const resolved = {
      notes: (result && result.notes) || null,
      correctedUrl: (result && result.corrected_url) || null,
      // owner and repo: the project this release_url resolved to, so a caller
      // can apply per-project treatment (such as the History card's Core and
      // ESPHome announcement link) without hardcoding entity_id, as
      // hacs_identity.py's _ESPHOME_CHANGELOG_URL_RE comment explains.
      owner: (result && result.owner) || null,
      repo: (result && result.repo) || null,
    };
    // Only a real result is cached, as in _fetchReleaseNotesForPendingUpdate,
    // because a release's notes can be filled in after the release or tag
    // exists.
    if (resolved.notes) this._releaseNotesCache.set(cacheKey, resolved);
    return resolved;
  }

  // The pending-update dialog's release-notes call: a get_release_notes
  // service call (services.py), not a websocket command, because that service
  // already does everything this dialog used to mirror in JS (GitHub first,
  // native and Zigbee OTA fallback, trimming, the upstream addendum, the Core
  // announcement link). cacheKey shares this._releaseNotesCache with
  // _fetchGithubReleaseNotesFallback under its own "release_notes:" prefix.
  async _fetchReleaseNotesForPendingUpdate(entityId, toVersion, cacheKey) {
    if (this._releaseNotesCache.has(cacheKey)) return this._releaseNotesCache.get(cacheKey);
    let outcome;
    try {
      outcome = await this._hass.callService(
        "update_manager", "get_release_notes", { entity_id: entityId, to_version: toVersion }, undefined, false, true
      );
    } catch {
      return { notes: null, messages: [], releaseUrl: null };
    }
    // HA's call_service response envelope, matching services.py's
    // supports_response=SupportsResponse.ONLY and the existing
    // this._hass.callService(...) use above.
    const response = (outcome && outcome.response) || outcome || {};
    const resolved = {
      notes: response.notes || null,
      messages: response.messages || [],
      releaseUrl: response.release_url || null,
    };
    // Same "only a real result is worth caching" reasoning as
    // _fetchGithubReleaseNotesFallback above.
    if (resolved.notes) this._releaseNotesCache.set(cacheKey, resolved);
    return resolved;
  }

  // Same cache, with a "blog" prefix. See blog_announcements.py's
  // BLOG_ANNOUNCEMENT_FETCHERS for what is fetched per project
  // (home-assistant.io's release blog for Core, esphome.io's for ESPHome,
  // never GitHub). Overrides the "Open release announcement" link in History's
  // per-entry section, gated on owner and repo rather than entity_id; the
  // pending-update dialog gets its link from get_release_notes (services.py's
  // final_release_url). Only `url` is used here; the backend embeds `intro`
  // into a .0 release's notes itself (see websocket_api.py's
  // _async_blog_aware_section). Cached per owner, repo and version, because
  // every install of a version maps to the same post.
  //
  // One project-agnostic method rather than one per project, so a new project
  // only needs an entry in BLOG_ANNOUNCEMENT_FETCHERS.
  async _fetchBlogAnnouncement(owner, repo, latestVersion) {
    const cacheKey = `blog:${owner}/${repo}:${latestVersion}`;
    if (this._releaseNotesCache.has(cacheKey)) return this._releaseNotesCache.get(cacheKey);
    let result;
    try {
      result = await this._hass.callWS({ type: "update_manager/blog_announcement", owner, repo, latest_version: latestVersion });
    } catch {
      result = null;
    }
    const resolved = { url: (result && result.url) || null };
    this._releaseNotesCache.set(cacheKey, resolved);
    return resolved;
  }

  // "Also see: OWNER/REPO's release notes": many add-ons wrap an upstream
  // project, and their notes are often a one-line "bumped to X" pointing at
  // the real notes (see _findEmbeddedUpstreamRelease). A tag in the embedded
  // link is used directly; for a bare releases link, `knownVersion` is tried
  // as the tag, because an add-on's version often is the upstream tag (as for
  // mealie-recipes/mealie). Reuses _fetchGithubReleaseNotesFallback's cache.
  // Never follows a second link (one level deep only) and shows nothing when
  // no link is found, several repos are referenced, or the guessed tag 404s.
  //
  // Scans the same fromVersion and toVersion trimmed text the Release notes
  // section shows, not the raw `notes`, because native add-on notes can be the
  // entire changelog (see _trimChangelogToVersion), whose links from every
  // version would dilute the "exactly one distinct reference" check.
  async _appendUpstreamReleaseNotes(container, before, tr, notes, releaseUrl, fromVersion, toVersion) {
    const scoped = _trimChangelogToVersion(notes, fromVersion, toVersion);
    const ownRepo = _parseGithubReleaseUrl(releaseUrl);
    const found = _findEmbeddedUpstreamRelease(scoped, ownRepo && ownRepo.owner, ownRepo && ownRepo.repo, fromVersion);
    if (!found) return;
    const tag = found.tag || toVersion;
    if (!tag) return;
    const upstreamUrl = `https://github.com/${found.owner}/${found.repo}/releases/tag/${tag}`;
    // toVersion is passed as the third argument (not null), like services.py's
    // _async_with_upstream_addendum: without a tag in the link, `tag` is our
    // own toVersion, which may be formatted differently from the upstream tag
    // ("1.11.0" against "v1.11.0"). Passing null made a single exact-tag
    // lookup that 404ed on that mismatch; as toVersion it goes through the
    // version listing path, which strips the "v" on both sides.
    const { notes: upstreamNotes } = await this._fetchGithubReleaseNotesFallback(upstreamUrl, null, tag);
    if (!upstreamNotes) return;
    const label = document.createElement("p");
    const strong = document.createElement("strong");
    strong.textContent = tr.dialog_upstream_release_notes(`${found.owner}/${found.repo}`);
    label.appendChild(strong);
    container.insertBefore(label, before);
    const markdown = document.createElement("ha-markdown");
    markdown.content = _decorateReleaseNotes(upstreamNotes, upstreamUrl);
    container.insertBefore(markdown, before);
    _tightenReleaseMetaSpacing(markdown);
  }

  async _refresh() {
    // Fetches our own state (updates, history, settings) again and redraws,
    // and (see the homeassistant.update_entity call below) makes every
    // integration poll for a new version now, instead of only showing what the
    // coordinator already knew. The spin and disable can be too brief to
    // notice, so this also fires the same "hass-notification" toast HA pages
    // use (see _showToast).
    const btn = this._subpageEl && this._subpageEl.querySelector(".refresh-btn");
    if (btn) btn.disabled = true;
    const icon = btn && btn.querySelector("ha-icon");
    if (icon) icon.classList.add("spinning");
    try {
      // The same service HA's Settings > Updates page calls for "Check for
      // updates" (frontend src/data/update.ts, checkForEntityUpdates): every
      // update entity re-polls its integration, not only pending ones, because
      // a brand-new update isn't pending anywhere yet.
      //
      // Unlike checkForEntityUpdates, entities that are installing are
      // skipped: polling a busy entity can make its integration report a
      // momentarily inconsistent state, which the coordinator may read as "no
      // longer pending" and drop, removing the row and its spinner before the
      // install finishes. There is no reason to look for a newer version
      // mid-install anyway.
      const updateEntityIds = Object.keys(this._hass.states).filter(
        (entityId) => entityId.startsWith("update.") && !this._isEffectivelyInstalling(entityId)
      );
      // Awaited before _loadAll(), so the refresh button also pulls in current
      // votes: community verdicts are otherwise cached for up to an hour
      // (community_verdict.py's _REFRESH_INTERVAL). This fetches fresh
      // verdicts for every pending entity and patches the coordinator's cache
      // before _loadAll() reads it, and reconciles my_votes.py's local record
      // with community-votes server-side (websocket_api.py's
      // refresh_community_verdicts), an explicit "tell me now" that skips the
      // grace period a passive dialog open respects.
      //
      // Runs alongside the update_entity dispatch and its 15s wait rather than
      // before it, because the two are unrelated; both still finish before
      // _loadAll() reads their results.
      const verdictRefresh = this._hass.callWS({ type: "update_manager/refresh_community_verdicts" });
      // A no-op .catch() that only silences the browser's unhandled-rejection
      // warning: a quick rejection would otherwise be reported long before the
      // real `await verdictRefresh` below (after the 15s wait), which still
      // propagates the error into this method's try/finally.
      verdictRefresh.catch(() => {});
      if (updateEntityIds.length) {
        this._showToast(this._tr.refreshing_toast);
        await this._hass.callService("homeassistant", "update_entity", { entity_id: updateEntityIds });
        // There is no reliable way to know when every poll has finished (HA's
        // checkForEntityUpdates waits the same way). 15s balances giving
        // slower integrations (a HACS repo's GitHub round trip) time to land
        // against leaving the button spinning.
        await new Promise((resolve) => setTimeout(resolve, 15000));
      }
      await verdictRefresh;
      await this._loadAll();
      this._renderContent();
      this._showToast(this._tr.refreshed_toast);
    } finally {
      if (btn) btn.disabled = false;
      if (icon) icon.classList.remove("spinning");
    }
  }

  // Builds the page chrome once: hass-tabs-subpage, the layout /config/devices
  // and others use (menu button, title, tab bar wired to HA routing). Only its
  // properties are updated afterwards, so it and its child state (scroll
  // position) survive tab switches and refreshes.
  _ensureShell() {
    // Deferred when this runs (from connectedCallback or _initialLoad) before
    // translations.js has resolved (see the constructor). Re-enters once
    // ready; _shellBuilt still makes the build run once.
    if (!this._translations) {
      this._translationsReady.then(() => this._ensureShell());
      return;
    }
    if (this._shellBuilt) return;
    this._shellBuilt = true;

    this.shadowRoot.innerHTML = `<style>${this._styles()}</style>`;

    const subpage = document.createElement("hass-tabs-subpage");
    subpage.tabs = TAB_DEFS.map((t) => ({ path: t.path, name: this._tr[t.nameKey], iconPath: t.iconPath }));
    // A top-level sidebar panel, not a nested page. Without mainPage=true,
    // hass-tabs-subpage shows a back arrow that navigates history, and only
    // falls back to the menu icon when history.state?.root is true, which
    // isn't guaranteed when opened from the sidebar.
    subpage.mainPage = true;

    // One wrapping div instead of slotting each toolbar icon, because
    // hass-tabs-subpage's #toolbar-icon wrapper has no display:flex of its
    // own; its ::slotted([slot="toolbar-icon"]) rule only centres each slotted
    // element's content, so two siblings stacked vertically. Slotting one
    // flex-row wrapper still gets that rule, and this file's toolbar-icons
    // rule lays out its children in a row.
    const toolbarIcons = document.createElement("div");
    toolbarIcons.className = "toolbar-icons";
    toolbarIcons.setAttribute("slot", "toolbar-icon");

    // Overflow (⋮) menu, using the same ha-dropdown and ha-dropdown-item HA's
    // /config/system/updates page uses for "Show skipped updates"
    // (ha-config-section-updates.ts), following its pattern and placement. Two
    // independent checkboxes where HA has one, and unlike HA (which resets on
    // every visit) both are saved through the normal settings autosave; see
    // _updateShell for how .checked stays in sync.
    //
    // Placed before refreshBtn (to its left, unlike HA) and only shown on the
    // Updates tab (see _syncOverflowMenu). The icon group sits flush against
    // the toolbar's right edge, so refreshBtn, being last, keeps the same
    // position whether the menu shows or not; after it, refreshBtn would shift
    // sideways.
    const menuBtn = document.createElement("button");
    menuBtn.className = "icon-btn";
    menuBtn.title = this._hass.localize("ui.common.menu");
    menuBtn.setAttribute("slot", "trigger");
    menuBtn.innerHTML = `<ha-icon icon="mdi:dots-vertical"></ha-icon>`;

    const overflowMenu = document.createElement("ha-dropdown");
    overflowMenu.appendChild(menuBtn);

    const makeMenuCheckbox = (value, label) => {
      const item = document.createElement("ha-dropdown-item");
      item.type = "checkbox";
      item.value = value;
      item.textContent = label;
      overflowMenu.appendChild(item);
      return item;
    };
    const showSkippedItem = makeMenuCheckbox("show_skipped_updates", this._tr.menu_show_skipped_updates);
    const showNotInstallableItem = makeMenuCheckbox(
      "show_not_installable_updates",
      this._tr.menu_show_not_installable_updates
    );

    // Instance fields rather than DOM queries, so _updateShell can refresh
    // their .checked when this._formData changes; the menu is built once, so
    // nothing else keeps them in sync.
    this._showSkippedMenuItem = showSkippedItem;
    this._showNotInstallableMenuItem = showNotInstallableItem;

    // wa-select bubbles from the clicked ha-dropdown-item (ha-dropdown.ts's
    // HaDropdownSelectEvent). Writes into this._formData like the settings
    // fields do (see _buildGeneralCard). Checkbox items don't carry their new
    // value, so the field's current value is toggled. Re-renders immediately,
    // so the Updates tab reflects the filter before the debounced save, and
    // schedules the usual autosave.
    overflowMenu.addEventListener("wa-select", (e) => {
      const field = e.detail.item.value;
      if (field !== "show_skipped_updates" && field !== "show_not_installable_updates") return;
      this._formData = { ...this._formData, [field]: !this._formData[field] };
      showSkippedItem.checked = this._formData.show_skipped_updates;
      showNotInstallableItem.checked = this._formData.show_not_installable_updates;
      this._renderContent();
      this._scheduleAutosave();
    });

    toolbarIcons.appendChild(overflowMenu);
    this._overflowMenuEl = overflowMenu;

    const refreshBtn = document.createElement("button");
    refreshBtn.className = "icon-btn refresh-btn";
    refreshBtn.title = this._tr.refresh;
    refreshBtn.innerHTML = `<ha-icon icon="mdi:refresh"></ha-icon>`;
    refreshBtn.addEventListener("click", () => this._refresh());
    toolbarIcons.appendChild(refreshBtn);

    subpage.appendChild(toolbarIcons);

    const content = document.createElement("div");
    content.className = "content";
    subpage.appendChild(content);

    this.shadowRoot.appendChild(subpage);
    this._subpageEl = subpage;
    this._contentEl = content;

    // Built once and reused: the per-entity detail dialog (see
    // _openDetailDialog), a real ha-adaptive-dialog, so it closes like every
    // HA dialog (scrim click, Escape) and uses HA's mobile bottom sheet like
    // ha-more-info-dialog does. allow-mode-change makes the reused element
    // re-check the viewport on every open instead of keeping its first mode.
    const dialog = document.createElement("ha-adaptive-dialog");
    dialog.setAttribute("allow-mode-change", "");
    // Also set unconditionally by ha-more-info-dialog.ts, not guessed:
    // without it, ha-bottom-sheet's own wa-drawer body part isn't a flex
    // column, so its handle/header/content/footer just stack as one plain
    // block instead of a fixed header and footer around an independently
    // scrolling middle section, and the sheet's own max-height clips that
    // whole stack rather than only the scrollable middle, which is what a
    // half-open-looking, cut-off sheet on mobile turned out to be.
    dialog.flexContent = true;
    // The sheet sometimes opened shifted down by a leftover transform.
    // ha-bottom-sheet.ts's swipe-to-dismiss sets a `--dialog-transform`
    // property while dragging, and only its two snap-back branches
    // (_animateSnapBack) clear it; both swipe-to-close branches
    // (_handleTouchEnd) set _drawerOpen = false and leave it on the host. HA
    // creates a fresh more-info dialog each time, but this dialog is reused,
    // so the residue offset the next open. Cleared explicitly before every
    // open.
    dialog.addEventListener("opened", () => {
      const bottomSheet = this._dialogEl.shadowRoot && this._dialogEl.shadowRoot.querySelector("ha-bottom-sheet");
      if (bottomSheet) {
        bottomSheet.style.removeProperty("--dialog-transform");
        bottomSheet.style.removeProperty("--dialog-transition");
      }
      // A second restore on top of _openDetailDialog's synchronous one,
      // because ha-bottom-sheet is now built on wa-drawer, which can reset
      // scrolling during its opening layout. requestAnimationFrame runs this
      // after that layout settles, rather than after a guessed delay.
      //
      // Delegates to _openDetailDialog's this._dialogApplyScroll, the same
      // decision its synchronous restore uses, so this doesn't undo the
      // scrollIntoView of the default-expanded card. Waits for that card's
      // release notes to load first (see defaultExpandedReadyPromise), because
      // scrolling before a long fetch lands can leave it mispositioned once
      // the real content replaces the loader.
      const runScrollRestore = () => {
        const ready = this._dialogDefaultExpandedReady || Promise.resolve();
        // .catch, because a failed fetch still counts as loaded here (the
        // card's height has settled and the loader is gone); a rejection
        // skipping the .then below would mean the scroll never happens.
        ready.catch(() => {}).then(() => {
          // Stopped before applying this correction (see _openDetailDialog's
          // guardLoop), so the guard can't fight this scrollIntoView on a
          // later frame. The guard has usually stopped itself by now (short
          // fixed deadline); this is a fast path for when the promise resolves
          // sooner.
          if (this._dialogScrollGuardStop) {
            this._dialogScrollGuardStop();
            this._dialogScrollGuardStop = null;
          }
          const el = this._dialogScrollContainer();
          // Skipped when the user has scrolled during the wait, because
          // jumping to the default-expanded card would undo it.
          // this._dialogRestoreScrollTop is what this correction or the guard
          // would have left, so anything else means the user scrolled.
          if (el && el.scrollTop !== this._dialogRestoreScrollTop) return;
          if (this._dialogApplyScroll) this._dialogApplyScroll(el, true, true);
        });
      };
      // On the bottom sheet, waits for wa-drawer's "wa-after-show" (its
      // animation-complete event, bubbling and composed, see the repoMenu
      // stopPropagation above) instead of "opened" plus a
      // requestAnimationFrame, because the smooth scroll to the default card
      // otherwise started during the slide-up. The desktop ha-dialog has no
      // such event and keeps the immediate timing.
      if (bottomSheet) {
        // A timeout fallback next to the event, so the scroll still runs
        // (later) if the event doesn't arrive here.
        let ranScrollRestore = false;
        const runOnce = () => {
          if (ranScrollRestore) return;
          ranScrollRestore = true;
          runScrollRestore();
        };
        bottomSheet.addEventListener("wa-after-show", runOnce, { once: true });
        setTimeout(runOnce, 1000);
      } else {
        requestAnimationFrame(runScrollRestore);
      }
    });
    dialog.addEventListener("closed", () => {
      // Before dialog.open turns false below, because
      // _saveDialogScrollPosition's guard reads it; this is the one place a
      // real close (not a switch to another entity, see _openDetailDialog) is
      // observed.
      this._saveDialogScrollPosition();
      dialog.open = false;
      this._dialogEntityId = null;
      this._dialogHandoffActive = false;
      // Found by review: this used to leave a stale historyEntry behind,
      // harmless today (every read of it is guarded by _dialogEntityId
      // first) but dead state that's an easy trap for a future reader.
      this._dialogHistoryEntry = null;
      // A real close is one of the two places this can still be running (the
      // other is the next open's guardLoop replacing it, see
      // _openDetailDialog); there is nothing to correct without a dialog.
      if (this._dialogScrollGuardStop) {
        this._dialogScrollGuardStop();
        this._dialogScrollGuardStop = null;
      }
      // Both close over _openDetailDialog's local scope (entries, built DOM
      // nodes); left set, they kept all of that reachable while the dialog was
      // closed.
      this._dialogApplyScroll = null;
      this._dialogDefaultExpandedReady = null;
      // Consumes the history entry _openDetailDialog pushed on open, but only
      // if it is still there. When the back button caused this close, the
      // browser already removed it (see this._popstateListener, which only
      // sets dialog.open to false), and history.back() would go back one entry
      // too far. Only history.state.umDialogOpen is checked, because HA's
      // history.replaceState merges keys into this object rather than
      // replacing it, so the key survives HA's own dialogs.
      if (history.state && history.state.umDialogOpen) history.back();
    });
    this.shadowRoot.appendChild(dialog);
    this._dialogEl = dialog;
  }

  _updateShell() {
    // Same as _ensureShell's guard: callers (such as connectedCallback) call
    // _ensureShell, _updateShell and _renderContent back to back, and when
    // translations aren't ready, _ensureShell's deferred run creates
    // _subpageEl after this call returned. So this needs its own deferred
    // re-run, not only the !this._subpageEl guard below, which would leave the
    // panel blank because nothing calls it again. Promise .then() callbacks
    // run in registration order, so _ensureShell's continuation (registered
    // first) always runs before this one and _subpageEl exists.
    if (!this._translations) {
      this._translationsReady.then(() => this._updateShell());
      return;
    }
    if (!this._subpageEl) return;
    this._subpageEl.hass = this._hass;
    this._subpageEl.narrow = this._narrow;
    // Only a real route is forwarded, never a {prefix:"",path:""} filler,
    // because HA's resolver sets `hass` before `route` and the first
    // _updateShell() call otherwise gave hass-tabs-subpage an empty route at
    // first paint.
    //
    // A fresh object each time instead of this._route itself, because
    // hass-tabs-subpage only recomputes its active tab (_activeTab, see its
    // willUpdate) when Lit's !== check sees `route` change. _updateShell runs
    // from several setters with the same this._route between navigations, so
    // no tab looked active.
    if (this._route) this._subpageEl.route = { ...this._route };

    // Keeps the overflow menu's two checkboxes (see _ensureShell) matching
    // this._formData, which doesn't exist yet when the menu is built (it is
    // created in _loadAll) and can change later. _updateShell runs after each
    // of those, so re-applying .checked here (cheap, idempotent) keeps them in
    // sync.
    if (this._showSkippedMenuItem && this._formData) {
      this._showSkippedMenuItem.checked = this._formData.show_skipped_updates;
      this._showNotInstallableMenuItem.checked = this._formData.show_not_installable_updates;
    }
  }

  // Keeps the overflow menu matching what is in the list, not only which tab
  // is active. A checkbox for an empty group toggles nothing visible, so it is
  // hidden while its group is empty, and the whole menu (trigger included) is
  // hidden when both are empty. The saved setting is untouched, so the
  // checkbox reappears with its old value once something is skipped again.
  //
  // Called from _renderContent only: every real trigger (a tab switch or
  // this._updates changing) already calls _renderContent right after
  // _updateShell, and the setters that call _updateShell alone (hass, narrow)
  // never change this._tab or this._updates.
  _syncOverflowMenu() {
    if (!this._overflowMenuEl) return;
    const updates = this._updates || [];
    const hasNotInstallable = updates.some(isNotInstallableUpdate);
    const hasSkipped = updates.some(isSkippedUpdate);
    if (this._showSkippedMenuItem) {
      this._showSkippedMenuItem.style.display = hasSkipped ? "" : "none";
    }
    if (this._showNotInstallableMenuItem) {
      this._showNotInstallableMenuItem.style.display = hasNotInstallable ? "" : "none";
    }
    // visibility rather than display: none, because hass-tabs-subpage's
    // #tabbar centres in the space between the menu button and this slot
    // (`#tabbar { flex: 1; justify-content: center }`), so a hidden button
    // shrank the slot and shifted the tabs sideways on tab switch. Keeping its
    // layout box reserved (invisible and non-interactive) keeps the slot's
    // width and the tabs' position constant.
    const showOverflowMenu = this._tab === "updates" && (hasSkipped || hasNotInstallable);
    this._overflowMenuEl.style.visibility = showOverflowMenu ? "" : "hidden";
    this._overflowMenuEl.inert = !showOverflowMenu;
  }

  // Runs on every hass push (see set hass), like more-info-update.ts's
  // reactive stateObj, but only touches the DOM when the open dialog's entity
  // has a new state object (HA replaces only changed entities' states, so !==
  // is cheap). Only the open dialog's own DOM (status text, Skip, Cancel,
  // Unskip); reloading Updates and History after an install is handled by
  // _updateInstallProgress, which also works without the dialog. The install
  // and its live progress happen in HA's own more-info dialog ("Open update"),
  // so once an install starts, however it started (Update all, auto-install,
  // the rollout queue), this method redirects to it and this dialog is no
  // longer shown. What follows the redirect (disabling Skip, Cancel and
  // Unskip, the "Installing…" text) only matters during HA's dialog close
  // animation, before this._dialogEntityId is cleared; see the redirect.
  _updateDialogProgress() {
    if (!this._dialogEntityId) return;
    const state = entityState(this._hass, this._dialogEntityId);
    // entity_id is this panel's identity for the dialog's entity; there is no
    // unique_id tracking here. A rename (for example from HA's more-info
    // dialog, reachable from this dialog) makes the old entity_id disappear
    // from hass.states, so the dialog stayed open with stale content and
    // rendered broken on the next rebuild. Closing it is the proportionate
    // choice, because following the rename live would need an entity-registry
    // subscription, and renames mid-dialog are rare. this._dialogLastState is
    // updated here too, because the "closed" event (which clears
    // this._dialogEntityId, see _ensureShell) only fires after the close
    // animation and each push in between re-triggered this branch.
    if (state === undefined && this._dialogLastState !== undefined) {
      this._dialogLastState = state;
      this._dialogEl.open = false;
      return;
    }
    if (state === this._dialogLastState) return;
    const wasInstalling = updateIsInstalling(this._dialogLastState);
    this._dialogLastState = state;

    const installing = updateIsInstalling(state);

    // The same redirect _openDetailDialog does at open time, for an install
    // that starts (Update all, auto-install, the rollout queue) while this
    // entity's dialog is already open. Only on the transition from not
    // installing to installing (wasInstalling), not on every later push, and
    // only in the live pending view, never a History view (_dialogHistoryEntry
    // set).
    //
    // Requires installedVersion !== latestVersion, because some integrations
    // set in_progress again briefly after an install finished (a reboot or
    // verification phase) with nothing left to install. That bounced the user
    // back into HA's dialog right as they closed it, while _afterDialogAction
    // had already reopened this dialog for the completion (see
    // justCompletedInstall).
    const installedVersion = state && state.attributes && state.attributes.installed_version;
    const latestVersion = state && state.attributes && state.attributes.latest_version;
    if (installing && !wasInstalling && !this._dialogHistoryEntry && installedVersion !== latestVersion) {
      if (this._dialogHandoffActive) {
        // Consumed here, not just checked: HA's dialog is already in front
        // because the user chose "Open update", so there is nothing to
        // redirect from. Clearing it now keeps a later, unrelated install of
        // this entity from being suppressed too (see the flag).
        this._dialogHandoffActive = false;
        return;
      }
      this._dialogEl.open = false;
      this._openMoreInfo(this._dialogEntityId);
      return;
    }

    for (const btn of this._dialogActionButtons) btn.disabled = installing;
  }

  // Runs on every hass push (see set hass), whether or not the dialog is open,
  // and checks every entity in this._updates for two things: whether it
  // started or stopped installing (drives the Updates list spinner, see
  // installingIndicatorNode and _buildListRow), and whether installed_version
  // changed. The latter is the one signal every install eventually produces,
  // even for entities that never report in_progress; relying on in_progress
  // alone left both the dialog and the list looking stuck for those, and the
  // list only refreshed when the dialog happened to be open.
  _updateInstallProgress() {
    if (!this._updates) return;
    const previous = this._installSnapshots || new Map();
    const next = new Map();
    let installingChanged = false;
    let anyVersionChanged = false;
    let dialogEntityVersionChanged = false;
    // Entities whose installed_version just changed to a new value, unlike
    // anyVersionChanged above (which also fires when a new latest_version is
    // discovered); feeds _optimisticallyAdvanceRolloutQueue.
    const finishedEntityIds = [];
    for (const u of this._updates) {
      const state = entityState(this._hass, u.entity_id);
      // The raw live reading without grace adjustment, tracked apart from
      // `installing` below, because a fast-failing manual install (rejected
      // immediately for needing a newer HA Core) could leave the spinner stuck
      // forever. this._recentlyInstalling is a snapshot from the last
      // _loadAll(), and _isEffectivelyInstalling's flicker-grace timer re-arms
      // whenever in_progress or that stale snapshot is true, so once the
      // snapshot stretched `installing` nothing ever turned it off: the reload
      // that would refresh the snapshot never fired because nothing looked
      // changed. The raw reading has no memory, so its true to false edge
      // still reaches the installingChanged check and breaks the deadlock.
      const rawInstalling = updateIsInstalling(state);
      // Passed to _isEffectivelyInstalling so it doesn't compute
      // updateIsInstalling(state) again; this loop runs over every update
      // entity on nearly every hass push.
      const installing = this._isEffectivelyInstalling(u.entity_id, state, rawInstalling);
      const installedVersion = state && state.attributes && state.attributes.installed_version;
      // This loop already caught installed_version changing (an install
      // finishing) but not latest_version changing on its own (a newer version
      // discovered in the background), so an open dialog kept showing a stale
      // "New version" until reopened.
      const latestVersion = state && state.attributes && state.attributes.latest_version;
      // The same for skipped_version: clearing "skipped" from HA's more-info
      // dialog left this page showing "Skipped". installed_version and
      // latest_version don't change on that transition (only skipped_version,
      // and the state derived from it, see UpdateEntity.state in
      // homeassistant/components/update/__init__.py), so neither check below
      // caught it; a real skip had the same blind spot.
      const skippedVersion = state && state.attributes && state.attributes.skipped_version;
      next.set(u.entity_id, { installing, rawInstalling, installedVersion, latestVersion, skippedVersion });
      // Every push while installing, not gated on installingChanged below --
      // see _patchListRowProgress's own comment for why this needs its own,
      // more frequent hook.
      if (installing) this._patchListRowProgress(u.entity_id, state);
      // Feeds INSTALLING_PROMOTE_DELAY_MS's debounce: set when this first
      // turns true, not on every later push while it stays true.
      if (installing) {
        if (!this._installingSince.has(u.entity_id)) {
          this._installingSince.set(u.entity_id, Date.now());
          // Makes sure the promotion is evaluated again once the debounce
          // window has passed, even if nothing else renders in the meantime:
          // installingChanged below only renders once, at elapsed 0, which is
          // too early to promote, and nothing else was scheduled for when the
          // delay ends.
          setTimeout(() => {
            if (this._tab === "updates") this._renderContent();
          }, INSTALLING_PROMOTE_DELAY_MS);
        }
      } else {
        this._installingSince.delete(u.entity_id);
      }
      const prev = previous.get(u.entity_id);
      if (!prev) continue;
      if (prev.installing !== installing || prev.rawInstalling !== rawInstalling) installingChanged = true;
      if (prev.installedVersion !== installedVersion || prev.latestVersion !== latestVersion || prev.skippedVersion !== skippedVersion) {
        anyVersionChanged = true;
        if (u.entity_id === this._dialogEntityId) dialogEntityVersionChanged = true;
        if (prev.installedVersion !== installedVersion && installedVersion) finishedEntityIds.push(u.entity_id);
      }
    }
    this._installSnapshots = next;
    if (dialogEntityVersionChanged) {
      // _afterDialogAction already does loadAll, reopen in place (if
      // this._dialogEntityId still matches) and renderContent, so an open
      // dialog shows the entity's new History entry once its install finishes.
      // The Install button is fire-and-forget (see its click handler; awaiting
      // it closed the dialog too early or left it spinning on a slow install),
      // so nothing else told an open dialog its install had finished, and it
      // kept showing stale pending facts and an enabled Install button.
      //
      // justCompletedInstall: true, because "Open update" hands off to HA's
      // more-info dialog without closing this one (see _openMoreInfo). A
      // changed installed_version already proves the install is done even if
      // in_progress (a separate, sometimes later state write) hasn't cleared
      // yet; without this, _openDetailDialog read that stale flag and bounced
      // straight back into HA's dialog after the user had closed it.
      this._afterDialogAction(this._dialogEntityId, true);
    } else if (anyVersionChanged || installingChanged) {
      // A reload, not a render of the current this._updates,
      // this._rolloutGroups and this._tierWaiting, for two reasons: rendering
      // on every version change regardless of tab let _renderContent()'s
      // innerHTML wipe drop focus from the Settings tab's trusted-voters
      // field, and rollout_manager.py can advance its queue and dispatch the
      // next device server-side, so rendering the stale pre-advance
      // this._rolloutGroups showed that device without a progress indicator.
      // The reload always happens; the render only on the Updates tab
      // (Settings never depends on this._updates, and Updates and History
      // render fresh when opened).
      //
      // Optimistic promotion (see _optimisticallyAdvanceRolloutQueue) happens
      // first and renders immediately, before awaiting the reload; otherwise
      // nothing appeared until the reload resolved, defeating the point. Only
      // for a real completion, not a bare installingChanged.
      if (finishedEntityIds.length && this._optimisticallyAdvanceRolloutQueue(finishedEntityIds)) {
        if (this._tab === "updates") this._renderContent();
      }
      this._loadAll().then(() => {
        if (this._tab === "updates") this._renderContent();
      });
    }
  }

  // The Updates row's progress ring or spinner (installingIndicatorNode,
  // _buildListRow) was only built when installingChanged fired, so once per
  // install at its start, and stayed frozen at that first update_percentage
  // (often 0 or unreported) while HA's more-info dialog showed live progress
  // for the same entity. update_percentage is read the same way in both
  // places; only nothing told this row to redraw while `installing` stayed
  // true. This runs on every hass push for each installing entity (see the
  // call site), patching just that node instead of a full _renderContent() on
  // every percentage tick.
  _patchListRowProgress(entityId, rawState) {
    if (this._tab !== "updates" || !this._contentEl) return;
    const row = this._contentEl.querySelector(`[data-entity-id="${CSS.escape(entityId)}"]`);
    const indicator = row && row.querySelector(".row-end > .progress-ring, .row-end > ha-spinner");
    if (!indicator) return;
    // See _stateWithRememberedPercentage's own comment: this push's own
    // update_percentage can genuinely be absent even though the install
    // itself is still very much ongoing, so this is never trusted directly
    // -- falls back to the last real percentage this entity reported
    // itself, if this still counts as installing at all.
    const state = this._stateWithRememberedPercentage(entityId, rawState);
    const percentage = state && state.attributes && state.attributes.update_percentage;
    const isRing = isProgressRingNode(indicator);
    if (isRing !== shouldShowProgressRing(state)) {
      // A percentage just crossed 0 (or dropped back to it/disappeared) --
      // the node itself needs to change shape (spinner <-> ring), not just
      // a value tweak. Same rule installingIndicatorNode's own initial
      // build already uses (shouldShowProgressRing), not duplicated here.
      indicator.replaceWith(installingIndicatorNode(state, this._tr));
    } else if (isRing) {
      setProgressRingValue(indicator, percentage);
    }
  }

  // One update_manager/install call per entity rather than one batched
  // update.install service call like ha-config-section-updates.ts's
  // _updateAll, because the raw service call bypassed update_manager/install
  // and the Zigbee rollout queue (rollout_manager.py) couldn't gate "Update
  // all". RolloutManager decides dispatch or queue per entity_id.
  // Fire-and-forget apart from a try/catch per entity for the error toast; no
  // loading state and no clear-skip handling, because a "ready" entity is
  // never skipped or postponed.
  //
  // No real client-side tiering, only a narrow send-order tie-break for two
  // pairings whose outcome rollout_manager.py's tier gate decides anyway (see
  // install_tiers.py's module docstring): the server is the one place that
  // sees in-flight entries and real ZHA network membership, and this only
  // changes which request arrives first when several are sent at once. Every
  // request is still sent; the server decides per entity_id whether to
  // dispatch or hold. See the "ready" row loop in _buildUpdatesList
  // (this._tierWaiting, this._stuck) for how the panel shows it.
  async _updateAllInGroup(group) {
    const entityIds = group.entities
      .filter((u) => !this._isEffectivelyInstalling(u.entity_id))
      .map((u) => u.entity_id)
      // .map(...) below sends every request in array order (each callWS sends
      // synchronously before Promise.allSettled awaits them), so this rank is
      // also the order requests reach the server: 0: everything else (safe
      // tier, most updates), sent before Core so rollout_manager.py's
      // _pending_safe_tier_entity sees them in flight and defers Core's
      // request (capped at 3 minutes there), instead of Core's backup pausing
      // them mid-install. Most of these need a restart to finish anyway, which
      // Core's update is about to do. 1: Core itself. 2: device_class
      // "firmware", which keeps the existing tie-break where Core reaches the
      // gate first: a ZHA firmware update shares Core's process, the pairing
      // install_tiers.py's "zha_firmware" entry splits out. Read from
      // hass.states (device_class is a plain attribute); the exact ZHA check
      // stays server-side, so this only needs to be conservative.
      .sort((a, b) => coreDispatchRank(this._hass, a) - coreDispatchRank(this._hass, b));
    if (!entityIds.length) return;
    // Fired immediately, before any dispatch or reload work, so the click
    // visibly registers however long the real work (several WS round trips)
    // takes.
    this._showToast(this._tr.update_all_started_toast(entityIds.length));
    const results = await Promise.allSettled(
      entityIds.map((entityId) => this._hass.callWS({ type: "update_manager/install", entity_id: entityId }))
    );
    // Seeded optimistically for every entity the server actually dispatched
    // (`queued: false`, see websocket_api.py's _handle_install), because
    // update.install runs as a background task there and in_progress may not
    // be set yet when the response arrives. Dispatching two Zigbee devices on
    // one network otherwise showed the queued one in Installing ("Waiting for
    // X") while X itself still sat under Ready to update. Backdated past
    // INSTALLING_PROMOTE_DELAY_MS, like _initialLoad does for entities already
    // installing, so both promote together.
    results.forEach((result, i) => {
      if (result.status === "fulfilled" && result.value && result.value.queued === false) {
        // _installingLastTrueAt too, not only _installingSince below, because
        // _isEffectivelyInstalling (which gates entry into the Installing
        // section) checks _installingLastTrueAt first. A fresh dispatch's
        // in_progress may not have propagated by this render, so the backdated
        // _installingSince was never reached. This was most visible for a
        // Zigbee network's new front entity: everything queued behind it shows
        // regardless (see _buildUpdatesList's force-include), so the front
        // looked like the only one that hadn't started.
        this._installingLastTrueAt.set(entityIds[i], Date.now());
        this._installingSince.set(entityIds[i], Date.now() - INSTALLING_PROMOTE_DELAY_MS);
      }
    });
    // Reloads this._rolloutGroups, this._tierWaiting and this._updates right
    // after dispatching, then rebuilds, because an entity the server queued (a
    // Zigbee sibling while another is in flight, or a tier-blocked one) never
    // changes its HA state while queued, so nothing reactive
    // (_updateInstallProgress) would show it as queued. Runs whether or not
    // any install succeeded, because the tier and rollout picture can change
    // either way.
    await this._loadAll();
    this._renderContent();
    results.forEach((result, i) => {
      if (result.status !== "rejected") return;
      const entityId = entityIds[i];
      const err = result.reason;
      let message = describeLoadError(err);
      if (message.includes(entityId)) {
        message = message.split(entityId).join(friendlyEntityName(this._hass, entityId));
      }
      this._showToast(message);
    });
  }

  // The Postponed group's header button: the same action as the dialog's
  // per-entity "Ready" button (update_manager/force_ready, see that
  // addAction), for every entity in the group at once. Every entity with
  // group.key === "waiting" is postponed by construction (see groupUpdates),
  // so no extra status filter is needed, only the same effectively-installing
  // exclusion _updateAllInGroup uses (defensive; a waiting entity is never
  // installing in practice).
  async _markAllReadyInGroup(group) {
    const entities = group.entities.filter((u) => !this._isEffectivelyInstalling(u.entity_id));
    if (!entities.length) return;
    this._showToast(this._tr.mark_all_ready_started_toast(entities.length));
    const results = await Promise.allSettled(
      entities.map((u) =>
        this._hass.callWS({ type: "update_manager/force_ready", entity_id: u.entity_id, to_version: u.latest_version })
      )
    );
    await this._loadAll();
    this._renderContent();
    results.forEach((result, i) => {
      if (result.status !== "rejected") return;
      const entityId = entities[i].entity_id;
      const err = result.reason;
      let message = describeLoadError(err);
      if (message.includes(entityId)) {
        message = message.split(entityId).join(friendlyEntityName(this._hass, entityId));
      }
      this._showToast(message);
    });
  }

  // Reloads our data and rebuilds this dialog in place instead of closing it,
  // because closing after Cancel, Skip or Clear skipped hid the confirmation
  // that it worked, and the list needed a manual refresh to catch up.
  // _openDetailDialog rebuilds from fresh data, so it handles a changed status
  // or an entity no longer tracked, and setting dialog.open to its current
  // value doesn't flicker.
  async _afterDialogAction(entityId, justCompletedInstall = false) {
    // INSTALLING_SECTION_GRACE_MS's holdover only bridges a server-driven
    // release (a queue advancing, a tier gate opening) until in_progress turns
    // true. Cancel or Leave queue reaching this method is the opposite, a
    // deliberate exit with no install following, and the grace timestamp from
    // the previous render would keep the entity in the Installing section for
    // the grace window, undoing the reload below until an unrelated later
    // refresh.
    this._installingSectionLastSeenAt.delete(entityId);
    await this._loadAll();
    // this._dialogHistoryEntry rather than a bare entityId reopen, so the
    // History entry the user had open stays expanded after this refresh (see
    // _openDetailDialog's defaultExpandIndex, matched by installed_at and
    // to_version, because the this._loadAll() above replaced this._installLog
    // with new objects). Otherwise any successful action button reset it to
    // the most recent entry.
    if (this._dialogEntityId === entityId) {
      this._openDetailDialog(entityId, this._dialogHistoryEntry, null, false, justCompletedInstall);
    }
    this._renderContent();
  }

  _renderContent() {
    // Same reasoning as _updateShell's own guard above.
    if (!this._translations) {
      this._translationsReady.then(() => this._renderContent());
      return;
    }
    if (!this._contentEl) return;
    // See _syncOverflowMenu: this is the one place that reliably runs every
    // time this._updates changes (a refresh, an install, skip or unskip
    // finishing), not only on a tab switch.
    this._syncOverflowMenu();
    // Found by review: the device-flow poll (_buildCommunityCard) used to
    // only ever get cleared by rebuilding the Settings card itself, so
    // switching to another tab mid-poll (waiting for GitHub approval) left
    // it running against a now-detached statusContainer, still popping a
    // "timed out"/"failed" toast on whatever tab the user navigated to.
    if (this._tab !== "settings" && this._communityLinkPollTimer) {
      clearInterval(this._communityLinkPollTimer);
      this._communityLinkPollTimer = null;
    }
    const hasData = this._updates !== null;
    this._contentEl.innerHTML = "";
    // All three tabs share the same centred, padded page grid; each keeps its
    // own class for its content (grouped cards, dated item cards, a settings
    // form). See _styles' shared content--* rule for the width and padding.
    this._contentEl.className =
      this._tab === "settings"
        ? "content content--form"
        : this._tab === "updates"
          ? "content content--groups"
          : "content content--list";

    if (this._loadError) {
      // A real ha-alert, matching every other warning in this panel (the
      // paused banner, the stuck alert, the held-back alert), instead of plain
      // red text. this._tr is non-null here, because _renderContent's caller
      // waits for _translationsReady first (see its guard).
      const connectionLost = this._loadError === LOAD_ERROR_CONNECTION_LOST;
      const errorAlert = document.createElement("ha-alert");
      // A dropped connection (HA restarting, a network blip) resolves itself,
      // so it shows as a plain warning with the "reload once it's back" text,
      // without the alarming "Couldn't load Update Manager" title.
      errorAlert.alertType = connectionLost ? "warning" : "error";
      if (!connectionLost) errorAlert.title = this._tr.load_error_title;
      errorAlert.textContent = connectionLost ? this._tr.load_error_connection_lost : this._loadError;
      this._contentEl.appendChild(errorAlert);
      return;
    }
    if (!hasData) {
      this._contentEl.innerHTML = `<div class="loading">${escapeHtml(this._tr.loading)}</div>`;
      return;
    }

    if (this._tab === "updates") {
      this._contentEl.appendChild(this._buildUpdatesList());
    } else if (this._tab === "history") {
      this._contentEl.appendChild(this._buildHistoryList());
    } else {
      this._contentEl.appendChild(this._buildSettingsCard());
    }
  }

  // The detail dialog's own "Marketplace" menu item (_repoMenuLinks/
  // _openDetailDialog): a real in-app SPA navigation to another panel, not
  // a page reload. Reimplements the core of home-assistant/frontend's own
  // navigate() (src/common/navigate.ts: history.pushState then fire a
  // location-changed event the app's own router listens for) rather than
  // importing it, same "no access to that internal module from a custom
  // panel" reasoning as _repoMenuLinks's own homeAssistantUrlToPath
  // reimplementation. Deliberately the minimal version, not the full
  // navigate() (which also closes open dialogs first and can prompt for
  // unsaved changes): this dialog is about to close itself right after
  // (see this call's own site), and nothing this panel shows has unsaved
  // state a navigation away from it could lose.
  _navigate(path) {
    history.pushState(null, "", path);
    this.dispatchEvent(new CustomEvent("location-changed", { bubbles: true, composed: true }));
  }

  // Opens HA's own more-info dialog for the entity. Only reachable from the
  // detail dialog's "more info" button (see _openDetailDialog); clicking a row
  // opens that dialog instead, because it can show our staging status,
  // countdown and history.
  _openMoreInfo(entityId) {
    if (!entityId) return;
    this.dispatchEvent(
      new CustomEvent("hass-more-info", { detail: { entityId }, bubbles: true, composed: true })
    );
  }

  // The icon and time pill (see timerBadge), shared by the Updates rows and
  // the detail dialog's status alert so "when does this happen" reads the same
  // in both. History's auto-install badge reuses it without `text` (icon only,
  // to avoid repeating "Automatically updated" down a long list); the title
  // attribute carries that label instead.
  //
  // A real ha-badge. .iconOnly is ha-badge's property for the no-text case
  // (ha-badge.ts hides the text, drops the horizontal padding and zeroes the
  // icon's negative margins), so that branch needs no CSS. `title` sits on the
  // badge host, a tooltip over the whole pill. `timerBadgeInfo.variant`
  // ("healthy" or "problematic", see verdictBadge) adds a CSS class for the
  // coloured variants (.timer-pill-healthy and -problematic); other callers
  // get the neutral default.
  _buildTimerPill(timerBadgeInfo) {
    const badge = document.createElement("ha-badge");
    badge.className = timerBadgeInfo.variant ? `timer-pill timer-pill-${timerBadgeInfo.variant}` : "timer-pill";
    const pillIcon = document.createElement("ha-svg-icon");
    pillIcon.path = timerBadgeInfo.icon;
    pillIcon.slot = "icon";
    badge.appendChild(pillIcon);
    badge.title = timerBadgeInfo.title || "";
    // badge.append(...), not badge.textContent = ...: textContent's setter
    // replaces every existing child, which silently threw away pillIcon
    // right above the moment any pill had text at all (every
    // countdown/verdict pill; only an icon-only pill, which never reaches
    // this branch, was unaffected).
    if (timerBadgeInfo.text) badge.append(timerBadgeInfo.text);
    else badge.iconOnly = true;
    return badge;
  }

  // Both the Zigbee rollout queue and the disruption-order tier gate name the
  // entity_id they wait on (tr.waiting_for_entity), falling back to
  // tr.tier_waiting_text only for the tier gate's rare case where nothing
  // blocks it in this snapshot (see rollout_manager.py's
  // tier_blocked_entity_ids). Shared by _buildInstallingCard's timer badge and
  // _buildTimeline's step 4 detail line.
  _describeWaitingFor(tr, entityId, isQueuedInRollout, rolloutStatus, tierBlockingEntityId) {
    if (isQueuedInRollout) {
      return tr.waiting_for_entity(friendlyEntityName(this._hass, rolloutStatus.waitingForEntityId));
    }
    if (!tierBlockingEntityId) return tr.tier_waiting_text;
    if (isBackupManagerEntity(this._hass, tierBlockingEntityId)) return tr.waiting_for_backup_text;
    if (this._tierWaitingBackup.has(entityId)) {
      return tr.waiting_for_entity_backup_text(friendlyEntityName(this._hass, tierBlockingEntityId));
    }
    return tr.waiting_for_entity(friendlyEntityName(this._hass, tierBlockingEntityId));
  }

  // One row for both the Updates and History lists (see _buildUpdateRow and
  // _buildHistoryRow): state-badge as the entity icon (slot="start"), the name
  // as headline, one supporting-text line, and a chevron for "tap for more".
  // Clicking opens the per-entity detail dialog, not HA's more-info (see
  // _openMoreInfo). `timerBadgeInfo` (see timerBadge) is the optional trailing
  // icon and time pill left of the chevron, because the supporting line only
  // shows the version. verdictBadgeInfo (see verdictBadge) is a second,
  // independent pill left of the timer pill, so a row can show a community
  // verdict and a countdown together.
  //
  // timerBadgeInfo.statusIcon and statusText (see _buildInstallingCard) are a
  // third, mutually exclusive shape, because "Waiting for other updates to
  // finish first" doesn't fit a pill sized for "Tomorrow 14:00". statusIcon
  // replaces the chevron, like the installing spinner, and the wrapping second
  // subtitle line holds the explanation.
  _buildListRow(entityId, supportingText, onClick, timerBadgeInfo, verdictBadgeInfo) {
    const row = document.createElement("ha-list-item-button");
    row.hasMeta = true;
    // Lets _patchListRowProgress find this exact row again later without a
    // full re-render, see that method's own comment for why.
    row.dataset.entityId = entityId;

    const start = document.createElement("div");
    start.slot = "start";
    const stateBadge = document.createElement("state-badge");
    stateBadge.stateObj = entityState(this._hass, entityId);
    start.appendChild(stateBadge);
    row.appendChild(start);

    const headline = document.createElement("span");
    headline.slot = "headline";
    headline.textContent = friendlyEntityName(this._hass, entityId);
    row.appendChild(headline);

    const supporting = document.createElement("span");
    supporting.slot = "supporting-text";
    supporting.textContent = supportingText;
    if (timerBadgeInfo && timerBadgeInfo.statusText) {
      supporting.classList.add("wraps");
      supporting.appendChild(document.createElement("br"));
      const statusLine = document.createElement("span");
      statusLine.className = timerBadgeInfo.statusAttention ? "status-line attn" : "status-line";
      statusLine.textContent = timerBadgeInfo.statusText;
      supporting.appendChild(statusLine);
    }
    row.appendChild(supporting);

    const end = document.createElement("div");
    end.slot = "end";
    end.className = "row-end";
    // Installing replaces the pill and chevron entirely, like
    // ha-config-updates.ts's row, where the spinner or ring replaces the
    // chevron.
    if (timerBadgeInfo && timerBadgeInfo.installing) {
      end.appendChild(
        installingIndicatorNode(this._stateWithRememberedPercentage(entityId, entityState(this._hass, entityId)), this._tr)
      );
    } else if (timerBadgeInfo && timerBadgeInfo.statusIcon) {
      const statusIcon = document.createElement("ha-svg-icon");
      statusIcon.path = timerBadgeInfo.statusIcon;
      statusIcon.className = timerBadgeInfo.statusAttention ? "status-icon attn" : "status-icon";
      end.appendChild(statusIcon);
    } else {
      if (verdictBadgeInfo) end.appendChild(this._buildTimerPill(verdictBadgeInfo));
      if (timerBadgeInfo) end.appendChild(this._buildTimerPill(timerBadgeInfo));
      end.appendChild(document.createElement("ha-icon-next"));
    }
    row.appendChild(end);

    row.addEventListener("click", onClick);
    return row;
  }

  // One card per active Zigbee rollout group (see rollout_manager.py's
  // docstring). It only appears once a second device on the same Zigbee
  // network is asked to install while one is in flight; an untouched sibling
  // in "Ready to update" shows no queue card. Same building blocks as the
  // ready and waiting cards (_buildListRow, installingIndicatorNode), with a
  // different trailing state per row: the front entity gets the installing
  // spinner, the rest a "waiting for X" pill, because there is nothing to
  // count down. Shared by this and _buildUpdatesList's group cards (the
  // ha-card, .card-content, .card-header and .title shell). Callers append
  // body content to the returned `content` and extra header content (an
  // "Update all" button) to `header`.
  _buildCardShell(titleText) {
    const card = document.createElement("ha-card");
    card.outlined = true;

    const content = document.createElement("div");
    content.className = "card-content";

    const header = document.createElement("div");
    header.className = "card-header";
    const title = document.createElement("div");
    title.className = "title";
    title.setAttribute("role", "heading");
    title.textContent = titleText;
    header.appendChild(title);
    content.appendChild(header);
    card.appendChild(content);

    return { card, content, header };
  }

  // One card for everything installing or held back: the Zigbee groups, the
  // tier gate (install_tiers.py) and plain installs dispatched immediately, so
  // a section called "Installing" means what it says. These are removed from
  // "Ready to update" entirely (see _installingEntityIds in
  // _buildUpdatesList), never reordered there.
  //
  // What each entry waits on (the timer badge's statusText) is decided by
  // _describeWaitingFor, shared with _buildTimeline's step 4 detail line.
  _buildInstallingCard(entityIds) {
    const tr = this._tr;
    const { card, content } = this._buildCardShell(tr.installing_section_title);
    const list = document.createElement("ha-list-base");

    // Installing first, then stuck, then waiting or queued, because entityIds
    // has no meaningful order (it follows this._updates), so an installing
    // device could land below several that weren't doing anything. Array.sort
    // is stable, so entities keep their order within a group.
    const priority = (entityId) => {
      if (this._stuck.get(entityId)) return 1;
      if (this._isEffectivelyInstalling(entityId)) return 0;
      return 2;
    };
    // Secondary key within the same priority: rollout queue members sort by
    // queue position, so each prints directly below the entity its "Waiting
    // for X" badge names. A tier-blocked entry has no position (several
    // entities can block at once and _tier_blocking_entity names one), so it
    // is grouped by its blocking entity_id, which at least prints entries
    // waiting on the same thing together. null, keeping the stable order, only
    // for an entry with neither.
    const rolloutSortKey = (entityId) => {
      const status = this._rolloutStatusFor(entityId);
      if (status && status.groupKey != null) {
        return `0\u0000${status.groupKey}\u0000${String(status.position).padStart(6, "0")}`;
      }
      const blockingEntityId = this._tierWaiting.get(entityId);
      return blockingEntityId ? `1\u0000${blockingEntityId}` : null;
    };
    entityIds
      .slice()
      .sort((a, b) => {
        const byPriority = priority(a) - priority(b);
        if (byPriority !== 0) return byPriority;
        const ka = rolloutSortKey(a);
        const kb = rolloutSortKey(b);
        if (ka == null || kb == null) return 0;
        return ka < kb ? -1 : ka > kb ? 1 : 0;
      })
      .forEach((entityId) => {
        const u = this._updates.find((x) => x.entity_id === entityId);
        // "installed → latest", matching the Updates list's rows
        // (_buildUpdatesList) and the History tab's (_buildHistoryList).
        const supportingText = [
          deviceAreaName(this._hass, entityId),
          u ? formatVersionJump(u.installed_version_display, u.latest_version_display, u.installed_version_real, u.latest_version_real) : null,
        ]
          .filter(Boolean)
          .join(" ⋅ ");
        let timerBadgeInfo;
        const stuck = this._stuck.get(entityId);
        if (stuck) {
          timerBadgeInfo = {
            statusIcon: ICON_WRENCH,
            statusText: tr.stuck_waiting_text(formatStuckDuration(tr, stuck.since)),
            statusAttention: true,
          };
        } else if (this._isEffectivelyInstalling(entityId)) {
          timerBadgeInfo = { installing: true };
        } else {
          // this._rolloutStatusFor already walks this._rolloutGroups to find
          // who is ahead in the queue for the dialog's Install button, so it
          // is reused here instead of a second walk. An entity queued behind
          // another (status !== "installing") gets that entity's name;
          // anything else here is tier-waiting (named through
          // this._tierWaiting, see above) or an entity
          // INSTALLING_SECTION_GRACE_MS still holds after it was released (see
          // _buildUpdatesList), which has no name.
          const rolloutStatus = this._rolloutStatusFor(entityId);
          const tierBlockingEntityId = this._tierWaiting.get(entityId);
          timerBadgeInfo = {
            statusIcon: ICON_CLOCK_OUTLINE,
            statusText: this._describeWaitingFor(tr, entityId, !!rolloutStatus, rolloutStatus, tierBlockingEntityId),
          };
        }
        list.appendChild(
          this._buildListRow(entityId, supportingText, () => this._openDetailDialog(entityId), timerBadgeInfo)
        );
      });
    content.appendChild(list);
    return card;
  }

  // The tolerant "does this entity still count as installing for display"
  // check: see INSTALLING_FLICKER_GRACE_MS for why a bare in_progress read
  // (updateIsInstalling(entityState(...))) isn't enough to decide membership
  // of the Installing section. Also true for anything rollout_manager.py's
  // recently_installing (this._recentlyInstalling, see _loadAll) vouches for,
  // because leaving and re-entering the panel creates a new instance with an
  // empty this._installingLastTrueAt, so a render that hit a sleepy device's
  // false reading had no history to fall back on, unlike the server. Updates
  // this._installingLastTrueAt whenever in_progress is true (from either
  // source), so every call site shares one record. `state`, when the caller
  // has it, saves an entityState() lookup. rawInstalling lets a caller that
  // already computed updateIsInstalling(state) (see _updateInstallProgress)
  // pass it in instead of computing it again.
  _isEffectivelyInstalling(entityId, state = entityState(this._hass, entityId), rawInstalling = updateIsInstalling(state)) {
    if (rawInstalling || this._recentlyInstalling.has(entityId)) {
      this._installingLastTrueAt.set(entityId, Date.now());
      return true;
    }
    const lastTrue = this._installingLastTrueAt.get(entityId);
    if (lastTrue != null && Date.now() - lastTrue < INSTALLING_FLICKER_GRACE_MS) return true;
    this._installingLastTrueAt.delete(entityId);
    return false;
  }

  // Fills in the last known update_percentage when the live state has none,
  // for an entity that still counts as installing (_isEffectivelyInstalling).
  // Shared by everything that chooses between spinner and ring
  // (installingIndicatorNode through _buildListRow, and
  // _patchListRowProgress), so a full rebuild (_refresh's reload, re-entering
  // the panel, other non-reactive renders) doesn't drop recent progress just
  // because this push lacks it.
  _stateWithRememberedPercentage(entityId, state) {
    const live = state && state.attributes && state.attributes.update_percentage;
    if (live != null) {
      this._lastKnownPercentage.set(entityId, { percentage: live, rememberedAt: Date.now() });
      return state;
    }
    if (!this._isEffectivelyInstalling(entityId, state)) {
      this._lastKnownPercentage.delete(entityId);
      return state;
    }
    const remembered = this._lastKnownPercentage.get(entityId);
    if (remembered == null || Date.now() - remembered.rememberedAt >= REMEMBERED_PERCENTAGE_GRACE_MS) {
      return state;
    }
    return { ...state, attributes: { ...state.attributes, update_percentage: remembered.percentage } };
  }

  // Rebuilds this._rolloutStatusByEntityId from this._rolloutGroups, shared by
  // _loadAll (server data) and _optimisticallyAdvanceRolloutQueue (a local
  // guess before the next round trip), so both derive the map the same way.
  // waitingForEntityId is each entry's immediate predecessor (group.entities[i
  // - 1]), not always group.entities[0], because in a three-deep queue the
  // third entry also waits for the second.
  _rebuildRolloutStatusMap() {
    this._rolloutStatusByEntityId = new Map();
    for (const group of this._rolloutGroups) {
      group.entities.forEach((entry, i) => {
        const waitingForEntityId = i > 0 ? group.entities[i - 1].entity_id : null;
        // groupKey and position are read by _buildInstallingCard's sort, so a
        // group's members print in queue order and each "Waiting for X" badge
        // sits right below X.
        this._rolloutStatusByEntityId.set(entry.entity_id, {
          status: entry.status,
          waitingForEntityId,
          groupKey: group.key,
          position: i,
        });
      });
    }
  }

  // Optimistically promotes a Zigbee queue's next entry as soon as its front
  // finishes (installed_version changed, passed in as finishedEntityIds),
  // instead of waiting for the next _loadAll(). A promoted device's
  // in_progress can take seconds to turn true, and nothing else reloads in
  // that gap (see INSTALLING_SECTION_GRACE_MS), so it dropped out of both the
  // waiting and installing checks and looked stuck. Seeds
  // this._installingLastTrueAt for the new front as if it had been seen
  // installing, reusing INSTALLING_FLICKER_GRACE_MS instead of a separate
  // "optimistic" flag; it corrects itself like a real flicker, because the
  // _loadAll() already scheduled (see _updateInstallProgress) overwrites the
  // guess. Returns whether anything changed, so the caller knows whether an
  // immediate render is worthwhile.
  _optimisticallyAdvanceRolloutQueue(finishedEntityIds) {
    let advanced = false;
    for (const finishedId of finishedEntityIds) {
      const group = this._rolloutGroups.find((g) => g.entities[0] && g.entities[0].entity_id === finishedId);
      if (!group) continue;
      group.entities = group.entities.slice(1).map((e, i) => ({ ...e, status: i === 0 ? "installing" : "queued" }));
      if (group.entities[0]) this._installingLastTrueAt.set(group.entities[0].entity_id, Date.now());
      advanced = true;
    }
    if (!advanced) return false;
    // rollout_groups_snapshot's "2+ entries" rule (a lone entry isn't a
    // queue), mirrored so a two-entry group that lost its front doesn't show
    // its last member as waiting.
    this._rolloutGroups = this._rolloutGroups.filter((g) => g.entities.length >= 2);
    this._rebuildRolloutStatusMap();
    return true;
  }

  // O(1) lookup into this._rolloutStatusByEntityId (built once per
  // _loadAll() from this._rolloutGroups, see rollout_manager.py's own
  // rollout_groups_snapshot), null if entityId isn't part of any active
  // queue right now. Used both to exclude a queued/installing entity from
  // its normal ready/waiting group (see _buildUpdatesList) and to
  // swap the dialog's Install button for the same "waiting for X" state
  // (no-override decision, see rollout_manager.py's own docstring: a
  // queued device can't jump the line from here either).
  _rolloutStatusFor(entityId) {
    return this._rolloutStatusByEntityId.get(entityId) || null;
  }

  // Default sort: safest first (green, then orange, then red); see
  // compareUpdates for the secondary ordering. No interactive sort or filter
  // controls, like HA's /config updates list; this is a short at-a-glance
  // list. Grouped into cards (see groupUpdates), like HA's updates page. The
  // card structure copies ha-config-section-updates.ts's template rather than
  // ha-card's built-in `.header`: .card-content > .card-header > .title, with
  // the group title and an "Update all" button side by side. max-width and
  // padding match that page's styles exactly, down to the --ha-space-* tokens.
  _buildUpdatesList() {
    const tr = this._tr;
    const outer = document.createElement("div");
    outer.className = "update-groups-outer";

    // Shown whenever the master pause switch is off (see _buildGeneralCard)
    // -- without this, a paused instance would silently look identical to
    // a normal one: same statuses, same "will update automatically"
    // projections, just nothing actually happening, which read as broken
    // rather than paused.
    if (this._settings && this._settings.enabled === false) {
      const pausedAlert = document.createElement("ha-alert");
      pausedAlert.alertType = "warning";
      pausedAlert.title = tr.paused_banner;
      outer.appendChild(pausedAlert);
    }

    if (!this._updates.length) {
      outer.appendChild(this._buildUpdatesEmptyState(tr.updates_empty_title, tr.updates_empty));
      return outer;
    }

    // Everything installing or held back (tier gate or Zigbee model gate) goes
    // into one "Installing" card above the ready and waiting groups (see
    // _buildInstallingCard), and is excluded from its normal group in the same
    // pass, so no entity shows twice. A plain install only joins after
    // INSTALLING_PROMOTE_DELAY_MS (see this._installingSince); queued entries,
    // already committed to a wait, show immediately.
    const installingEntityIds = [];
    const now = Date.now();
    this._updates.forEach((u) => {
      const entityId = u.entity_id;
      // Only an entity queued behind another (or tier-waiting) is included
      // unconditionally. A Zigbee queue's front entity is not, even though
      // rollout_groups still lists it: a front that stopped installing (about
      // to be skipped server-side, see rollout_manager.py's
      // _async_advance_past_stalled_front) shouldn't look installing just
      // because this._rolloutGroups hasn't caught up. It falls through to the
      // updateIsInstalling check below instead: still installing means shown
      // (debounced), otherwise it returns to its real status ("ready").
      const rolloutStatus = this._rolloutStatusFor(entityId);
      if (this._tierWaiting.has(entityId) || (rolloutStatus && rolloutStatus.status !== "installing")) {
        this._installingSectionLastSeenAt.set(entityId, now);
        installingEntityIds.push(entityId);
        return;
      }
      if (!this._isEffectivelyInstalling(entityId)) {
        // Neither confirmed waiting nor installing, but shown here very
        // recently: whatever blocked it (the tier gate especially, which has
        // no deterministic "next" like a Zigbee queue, see
        // _optimisticallyAdvanceRolloutQueue) can release it before its
        // in_progress turns true, so it keeps its spot for a short grace
        // window instead of vanishing and looking stuck (see
        // INSTALLING_SECTION_GRACE_MS).
        const lastSeen = this._installingSectionLastSeenAt.get(entityId);
        if (lastSeen != null && now - lastSeen < INSTALLING_SECTION_GRACE_MS) installingEntityIds.push(entityId);
        return;
      }
      // Seeded here too, not only by _updateInstallProgress, because a render
      // that doesn't go through it first (such as _afterDialogAction's
      // _loadAll() and _renderContent() after a server-side Zigbee queue
      // advance) could reach an installing entity that this._installingSince
      // never seeded, so it never promoted into the Installing section until
      // something else changed its in_progress. Same
      // seed-then-schedule-a-follow-up-render pattern as that method, so the
      // debounce window gets a second look.
      if (!this._installingSince.has(entityId)) {
        this._installingSince.set(entityId, Date.now());
        setTimeout(() => {
          if (this._tab === "updates") this._renderContent();
        }, INSTALLING_PROMOTE_DELAY_MS);
      }
      const since = this._installingSince.get(entityId);
      if (since != null && now - since >= INSTALLING_PROMOTE_DELAY_MS) {
        this._installingSectionLastSeenAt.set(entityId, now);
        installingEntityIds.push(entityId);
      }
    });
    if (installingEntityIds.length) outer.appendChild(this._buildInstallingCard(installingEntityIds));

    const installingSet = new Set(installingEntityIds);
    const remainingUpdates = this._updates.filter((u) => !installingSet.has(u.entity_id));
    if (!remainingUpdates.length) return outer;

    const groups = groupUpdates(
      tr,
      remainingUpdates,
      this._formData.show_skipped_updates,
      this._formData.show_not_installable_updates
    );

    // remainingUpdates isn't empty (checked above) but groups is, because
    // every update is skipped or not installable and both overflow menu
    // toggles are off. Without this, the tab rendered nothing,
    // indistinguishable from updates_empty's "nothing to do", which would be
    // wrong.
    //
    // Also requires !installingEntityIds.length, because the message says
    // every update is hidden while the Installing card (appended just above
    // whenever it has entries) would still be visible.
    if (!groups.length && !installingEntityIds.length) {
      outer.appendChild(this._buildUpdatesEmptyState(tr.updates_empty_title, tr.updates_hidden_by_filter));
      return outer;
    }

    const wrap = document.createElement("div");
    wrap.className = "update-groups";

    groups.forEach((group) => {
      const { card, content, header } = this._buildCardShell(group.title);
      // Only the "ready" group, like HA's own placement
      // (ha-config-section-updates.ts's showUpdateAll); bulk installing isn't
      // the point for postponed, skipped or not installable groups. A plain
      // ha-button rather than ha-progress-button, because HA's button here has
      // no loading state either: _updateAll only wraps the service call in a
      // try/catch for the error toast, like this._updateAllInGroup.
      if (group.key === "ready") {
        const updateAllBtn = document.createElement("ha-button");
        updateAllBtn.appearance = "plain";
        updateAllBtn.size = "s";
        updateAllBtn.textContent = tr.update_all;
        updateAllBtn.disabled = group.entities.every((u) => updateIsInstalling(entityState(this._hass, u.entity_id)));
        updateAllBtn.addEventListener("click", () => this._updateAllInGroup(group));
        header.appendChild(updateAllBtn);
      } else if (group.key === "waiting") {
        // Same placement and style as "ready" above, for the group this action
        // belongs to; see _markAllReadyInGroup.
        const markAllReadyBtn = document.createElement("ha-button");
        markAllReadyBtn.appearance = "plain";
        markAllReadyBtn.size = "s";
        markAllReadyBtn.textContent = tr.mark_all_ready;
        markAllReadyBtn.addEventListener("click", () => this._markAllReadyInGroup(group));
        header.appendChild(markAllReadyBtn);
      }

      const list = document.createElement("ha-list-base");
      group.entities
        .slice()
        .sort((a, b) => compareUpdates(a, b, this._settings))
        .forEach((u) => {
          // The version, plus the device's area (ha-config-updates.ts shows
          // "AreaName ⋅ version") and a "(skipped)" annotation when this
          // entity is skipped, like that component's unconditional "(skipped)"
          // suffix in any group. The status and countdown live in the group
          // heading and the trailing timer badge (see timerBadge). The version
          // reads "installed → latest", like the History tab's "from_version →
          // to_version" (_buildHistoryList); HA has no list of updates still
          // waiting, so there is no native format to follow here. "(skipped)"
          // is hidden while installing, so clicking Install on a postponed or
          // skipped update stops looking postponed or skipped right away.
          const installingNow = updateIsInstalling(entityState(this._hass, u.entity_id));
          list.appendChild(
            this._buildListRow(
              u.entity_id,
              [
                deviceAreaName(this._hass, u.entity_id),
                formatVersionJump(u.installed_version_display, u.latest_version_display, u.installed_version_real, u.latest_version_real) +
                  (u.status === "skipped" && !installingNow ? ` (${tr.status_skipped_suffix})` : ""),
              ]
                .filter(Boolean)
                .join(" ⋅ "),
              () => this._openDetailDialog(u.entity_id),
              timerBadge(tr, u, this._settings, this._hass, this._narrow),
              verdictBadge(tr, u.community_verdict)
            )
          );
        });
      content.appendChild(list);
      wrap.appendChild(card);
    });

    outer.appendChild(wrap);
    return outer;
  }

  // The Updates tab's two empty states, nothing left to update
  // (tr.updates_empty) and everything hidden by the overflow menu's filters
  // (tr.updates_hidden_by_filter), share this builder: either way no
  // actionable row is on screen, so both get the same celebratory icon and
  // colour and the same vote nudge underneath, each with its own primaryText.
  // Two stacked cards of unequal weight: updating is this page's purpose, so
  // the primary card leads, and the vote nudge is secondary both visually
  // (.hint-styled intro, no heading) and in timing (only once resolved, after
  // the primary card shows).
  _buildUpdatesEmptyState(title, text) {
    const tr = this._tr;
    const wrap = document.createDocumentFragment();

    // The same visual recipe as the detail dialog's .dialog-header
    // (_buildDialogHeaderShell): a large centred icon, a bold title, text
    // below. It has its own classes, because that header is built around a
    // live entity's state-badge.
    const card = document.createElement("ha-card");
    card.outlined = true;
    const header = document.createElement("div");
    header.className = "empty-state-header";
    const icon = document.createElement("ha-svg-icon");
    icon.className = "empty-state-icon";
    icon.path = ICON_CHECK_CIRCLE;
    header.appendChild(icon);
    const titleEl = document.createElement("div");
    titleEl.className = "empty-state-title";
    titleEl.textContent = title;
    header.appendChild(titleEl);
    const textEl = document.createElement("div");
    textEl.className = "empty-state-text";
    textEl.textContent = text;
    header.appendChild(textEl);
    card.appendChild(header);
    wrap.appendChild(card);

    // Resolved once per _loadAll() snapshot (_voteNudgeOutcome, reset there),
    // not per render, because re-running the github_link_status and
    // verdict_for_version scan on every tab switch looked like reloading.
    //
    // Nothing of the vote nudge (not even its heading) is built until the
    // outcome is known, because showing a heading and spinner first made it
    // flash in and vanish in the common "nothing to show" case.
    // _buildVoteNudgeSection inserts it after the primary card (`card`, still
    // in scope) only once resolved and only if outcome.type isn't "none"; no
    // space is reserved for it meanwhile.
    if (_voteNudgeOutcome) {
      if (_voteNudgeOutcome.type !== "none") wrap.appendChild(this._buildVoteNudgeSection(tr, _voteNudgeOutcome));
      return wrap;
    }

    // Guarded with the same isStale() shape as the detail dialog's async
    // sections, here meaning "was this empty-state build superseded" (tab
    // switched, or _renderContent ran again, for example after a new update
    // was announced).
    const generation = (this._voteNudgeGeneration = (this._voteNudgeGeneration || 0) + 1);
    const isStale = () => this._tab !== "updates" || this._voteNudgeGeneration !== generation;

    (async () => {
      let status;
      try {
        status = await this._hass.callWS({ type: "update_manager/github_link_status" });
      } catch {
        // Left unresolved on a transient failure (not cached as "none")
        // -- the next tab visit tries again fresh instead of a network
        // blip permanently suppressing it for the rest of the session.
        return;
      }
      if (isStale()) return;
      // No GitHub account linked: nothing is shown, like "none" below.
      if (status.status !== "linked") {
        _voteNudgeOutcome = { type: "none" };
        return;
      }

      // Finds up to 2 candidates: the first is shown now and the second is
      // kept in reserve (_voteNudgePrefetched), so a vote on the first can
      // show it instantly without a spinner (see _advanceVoteNudge).
      const [first, second] = await this._scanVoteNudgeCandidates(2);
      if (isStale()) return;
      _voteNudgePrefetched = second || null;
      _voteNudgeOutcome = first ? { type: "candidate", ...first } : { type: "none" };
      if (_voteNudgeOutcome.type !== "none") {
        card.insertAdjacentElement("afterend", this._buildVoteNudgeSection(tr, _voteNudgeOutcome));
      }
    })();

    return wrap;
  }

  // The vote nudge section (.history-section-heading and its body), built only
  // once the outcome is known (see _buildUpdatesEmptyState). Only called for
  // outcome.type "candidate"; "none" (no GitHub account linked, or nothing
  // left to vote on) never calls this.
  _buildVoteNudgeSection(tr, outcome) {
    const nudgeSection = document.createElement("div");
    nudgeSection.className = "vote-nudge-section";
    const heading = document.createElement("h2");
    heading.className = "history-section-heading";
    heading.textContent = tr.vote_nudge_heading;
    nudgeSection.appendChild(heading);
    const nudgeBody = document.createElement("div");
    // Named so _advanceVoteNudge can re-find this exact element fresh from
    // the live DOM later, instead of trusting a reference that a full
    // _renderContent() rebuild (a background refresh, while a vote's own
    // report dialog was still open) may have already detached.
    nudgeBody.className = "vote-nudge-body";
    nudgeSection.appendChild(nudgeBody);
    this._renderVoteNudgeCandidate(nudgeBody, tr, outcome.entry, outcome.counts);
    return nudgeSection;
  }

  // Each entity's newest entry only (walking this._installLog newest first),
  // because an entity that has moved on shouldn't surface an older unvoted
  // jump. If that newest entry is older than 30 days (the "This month" cutoff
  // historySections uses, see daysSince), the entity is skipped entirely
  // rather than falling back to an older entry: a vote on a jump that old
  // tells nobody deciding about a recent update anything useful, and otherwise
  // the scan would reach further back through History with every vote. Any
  // History entry is eligible, not only manual installs, because the vote is
  // about the jump, not about something you clicked Install on yourself.
  //
  // Shuffled before probing rather than kept newest first: oldest first gives
  // more soak time but risks aging out of the 30-day window, newest first is
  // topical but may be too early for an opinion, so every eligible candidate
  // gets an equal chance. Shuffled before the VOTE_NUDGE_SCAN_LIMIT slice, not
  // after, so it is a real random sample of the whole pool rather than a
  // recency-biased shuffle of the newest 10.
  //
  // _voteNudgeSeenEntityIds (module-level, see there): every entity already
  // resolved this session (shown, prefetched or voted on) is excluded too, so
  // _advanceVoteNudge's background refill moves on to untried entities instead
  // of re-probing the same few within VOTE_NUDGE_SCAN_LIMIT.
  //
  // Probes at most VOTE_NUDGE_SCAN_LIMIT entries after those exclusions,
  // stopping once `limit` qualifying ones (identifiable, not yet voted) are
  // found; returns fewer, down to none, when the budget doesn't contain that
  // many.
  async _scanVoteNudgeCandidates(limit) {
    const seenEntities = new Set();
    const candidates = [];
    for (const entry of this._installLog) {
      if (seenEntities.has(entry.entity_id)) continue;
      seenEntities.add(entry.entity_id);
      if (_voteNudgeSeenEntityIds.has(entry.entity_id)) continue;
      if (daysSince(entry.installed_at) < 30) candidates.push(entry);
    }
    // Fisher-Yates in place; candidates is this scan's own local array, and
    // nothing depends on its order.
    for (let i = candidates.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [candidates[i], candidates[j]] = [candidates[j], candidates[i]];
    }
    const found = [];
    for (const entry of candidates.slice(0, VOTE_NUDGE_SCAN_LIMIT)) {
      if (found.length >= limit) break;
      // Local and instant, no external round trip; see _voteNudgeSeenJumps for
      // why this is the real device identity (manufacturer and model), not
      // just the version. Entries without a device (identity null: a HACS,
      // Core or app entity) have no sibling, so this check never excludes
      // them.
      const identity = await _deviceIdentityPromise(this._hass, entry.entity_id);
      const jumpKey = identity ? `${identity.manufacturer}/${identity.model}::${entry.to_version}` : null;
      if (jumpKey && _voteNudgeSeenJumps.has(jumpKey)) continue;
      let result;
      try {
        result = await this._hass.callWS({
          type: "update_manager/verdict_for_version",
          entity_id: entry.entity_id,
          version: entry.to_version,
        });
      } catch {
        // Not marked seen, so a transient failure doesn't exclude this entry
        // for good, unlike the resolved outcomes below.
        continue;
      }
      // Marked seen for every resolved outcome, not only "identifiable and not
      // yet voted": unidentifiable, already voted, own_repo or a new candidate
      // are all stable facts for this session, so none should be probed again
      // on a later refill and waste the scan's fixed probe budget.
      _voteNudgeSeenEntityIds.add(entry.entity_id);
      if (jumpKey) _voteNudgeSeenJumps.add(jumpKey);
      // Updates still waiting for a restart are left out: there is
      // nothing to vote on until the new version runs.
      if (result.identifiable && !result.my_verdict && !result.own_repo && !result.restart_pending) {
        // own_repo is excluded from `found` (already marked seen above),
        // because nudging someone to vote on their own release is pointless:
        // the vote is accepted server-side (see websocket_api.py's
        // _handle_verdict_for_version) but never counts toward the public
        // tally.
        found.push({ entry, counts: result.verdict || { healthy_count: 0, problematic_count: 0 } });
      }
    }
    return found;
  }

  // Called once a vote on the shown candidate lands (healthy here, problematic
  // through _openReportDialog's onVoted). Shows the prefetched next candidate
  // instantly when one is ready, without a spinner or round trip, because a
  // full rescan showed the loader again at the one moment it should feel
  // instant. Then refills the prefetch slot in the background (already
  // excluded from that scan through _voteNudgeSeenEntityIds, see
  // _scanVoteNudgeCandidates), so the next vote is instant too.
  //
  // _voteNudgePrefetched is only null here because an earlier scan found
  // nothing else, never because nothing was checked yet: a candidate is only
  // shown after that scan ran (see _buildUpdatesEmptyState). So null means
  // there is no next one, and the section simply hides, without a rescan or
  // spinner.
  //
  // Shown as-is without re-verifying, because a vote takes minutes to
  // propagate through community-votes (a GitHub Action), far too slow for a
  // re-check right after voting to catch anything. The one case that needs
  // instant handling, an identical sibling device, is prevented from being
  // prefetched at all by _scanVoteNudgeCandidates' local device-identity dedup
  // (_voteNudgeSeenJumps). Finds the live .vote-nudge-body in this._contentEl
  // each time rather than taking it as an argument, because the full report
  // dialog (_openReportDialog) can stay open while a reason is written, and
  // any _renderContent() rebuild in the meantime replaces the Updates tab's
  // DOM and detaches a container captured earlier. Does nothing if the Updates
  // tab isn't showing or a refresh already removed the section.
  _advanceVoteNudge(tr) {
    if (this._tab !== "updates") return;
    const container = this._contentEl?.querySelector(".vote-nudge-body");
    if (!container) return;
    if (_voteNudgePrefetched) {
      const { entry, counts } = _voteNudgePrefetched;
      _voteNudgePrefetched = null;
      _voteNudgeOutcome = { type: "candidate", entry, counts };
      this._renderVoteNudgeCandidate(container, tr, entry, counts);
      this._scanVoteNudgeCandidates(1).then((found) => {
        if (this._tab !== "updates") return;
        _voteNudgePrefetched = found[0] || null;
      });
      return;
    }
    _voteNudgeOutcome = { type: "none" };
    container.closest(".vote-nudge-section")?.remove();
  }

  // Linked branch: one qualifying History entry, never a carousel, because
  // paging through several updates without having experienced each one would
  // dilute the trust signal community verdicts rely on. The row is the same
  // _buildListRow and ha-card shape a History entry uses, including its
  // click-to-dialog. "Mark as healthy" votes immediately with one click, like
  // _buildVoteControls' healthyBtn (a healthy vote has no extra fields); on
  // success _advanceVoteNudge takes over (see there). "Report as problematic"
  // opens _openReportDialog on the reason, notes and link form, because a
  // useful problematic vote needs a reason; _advanceVoteNudge runs there too
  // once the report succeeds. Shared by every vote submit (the vote nudge's
  // healthy button, _buildVoteControls' healthy button and
  // _buildProblematicForm's submit), which each repeated this try/catch.
  // Raises on failure; callers decide what follows success (a toast, an
  // onVoted or onSubmitted callback), and only the request and error toast are
  // shared.
  async _submitVote(payload) {
    try {
      return await this._hass.callWS({ type: "update_manager/vote", ...payload });
    } catch (err) {
      this._showToast(describeLoadError(err));
      throw err;
    }
  }

  // Shown when the disabled "Mark as healthy" is tapped before a restart.
  // A toast rather than a tooltip, because tooltips don't show on touch
  // screens, with a link to Repairs where the restart is offered.
  _showRestartToRateToast(tr) {
    this.dispatchEvent(
      new CustomEvent("hass-notification", {
        detail: {
          message: tr.community_vote_restart_first,
          // HA's own translated "Repairs" label.
          action: {
            text: this._hass.localize("ui.panel.config.repairs.caption") || "Repairs",
            action: () => this._navigate("/config/repairs"),
          },
        },
        bubbles: true,
        composed: true,
      })
    );
  }

  _renderVoteNudgeCandidate(container, tr, entry, counts) {
    container.innerHTML = "";

    const card = document.createElement("ha-card");
    card.outlined = true;
    const list = document.createElement("ha-list-base");
    list.appendChild(
      this._buildListRow(
        entry.entity_id,
        formatVersionJump(entry.from_version_display || entry.from_version, entry.to_version_display || entry.to_version, entry.from_version_real, entry.to_version_real),
        () => this._openDetailDialog(entry.entity_id, entry)
      )
    );
    card.appendChild(list);

    // Part of this card, right under the row it concerns, not a free-floating
    // pair of buttons. Icon-only (verdictIcon(), the same healthy and
    // problematic pairing as the read-only verdict badge on this tab),
    // labelled with the existing vote count for each side, because text labels
    // ("Mark as healthy", "Report as problematic") were far too big for a
    // compact nudge, and this data (result.verdict, from the
    // verdict_for_version call that found the candidate) was otherwise thrown
    // away. aria-label (the full community_verdict_healthy and _problematic
    // sentence, not just the count) gives the accessible name and native
    // tooltip.
    const actions = document.createElement("div");
    actions.className = "vote-nudge-actions";
    card.appendChild(actions);
    container.appendChild(card);

    const healthyBtn = document.createElement("ha-progress-button");
    healthyBtn.appearance = "filled";
    healthyBtn.size = "s";
    healthyBtn.iconPath = verdictIcon(false);
    // Zero stays icon-only (centred, so a "0" doesn't read like an error);
    // only a real count gets a visible label. vote-nudge-icon-only drives the
    // CSS rule that removes the icon and label gap, but only for this case
    // (see that rule).
    if (counts.healthy_count > 0) healthyBtn.label = String(counts.healthy_count);
    else healthyBtn.classList.add("vote-nudge-icon-only");
    healthyBtn.setAttribute("aria-label", tr.community_verdict_healthy(counts.healthy_count));
    healthyBtn.addEventListener("click", () =>
      _runProgressAction(healthyBtn, async () => {
        const result = await this._submitVote({ entity_id: entry.entity_id, version: entry.to_version, verdict: "healthy" });
        this._showToast(tr.community_vote_confirmed_healthy(result.updated, result.own_repo_healthy_vote));
        // 2000ms, matching ha-progress-button's own real built-in
        // success-checkmark window (verified against its real source), so
        // the next candidate (_advanceVoteNudge, promoted instantly from
        // the already-prefetched one, no spinner) doesn't replace this
        // one out from under that checkmark before the user actually
        // sees it.
        setTimeout(() => this._advanceVoteNudge(tr), 2000);
      })
    );
    actions.appendChild(healthyBtn);

    const reportBtn = document.createElement("ha-button");
    reportBtn.appearance = "filled";
    reportBtn.size = "s";
    // Zero stays icon-only (centred, so a "0" doesn't read like an error);
    // only a real count gets a visible label. Set before the icon below, which
    // is appended after it rather than replacing it (see that append).
    if (counts.problematic_count > 0) reportBtn.textContent = String(counts.problematic_count);
    else reportBtn.classList.add("vote-nudge-icon-only");
    reportBtn.setAttribute("aria-label", tr.community_verdict_problematic(counts.problematic_count));
    const reportIcon = document.createElement("ha-svg-icon");
    reportIcon.slot = "start";
    reportIcon.path = verdictIcon(true);
    // ha-button only auto-sizes a slotted start icon at size="xs", not
    // "s" (confirmed against its real source), unlike ha-progress-button
    // (healthyBtn above), which forces that same 16px at "s" too, but only
    // inside its own shadow root.
    reportIcon.style.setProperty("--mdc-icon-size", "16px");
    reportBtn.appendChild(reportIcon);
    reportBtn.addEventListener("click", () =>
      this._openReportDialog(entry.entity_id, entry, () => this._advanceVoteNudge(tr))
    );
    actions.appendChild(reportBtn);

    // A plain, low-emphasis way out for whoever genuinely has no opinion
    // on this specific jump, distinct from the two vote buttons above it
    // -- its own full-width row underneath, not squeezed into .vote-
    // nudge-actions' own flex pair. Never votes anything, just moves on.
    const skipBtn = document.createElement("ha-button");
    skipBtn.appearance = "plain";
    skipBtn.size = "s";
    skipBtn.className = "vote-nudge-skip";
    skipBtn.textContent = tr.vote_nudge_skip;
    skipBtn.addEventListener("click", () => this._advanceVoteNudge(tr));
    card.appendChild(skipBtn);
  }

  // A card per entry rather than one shared list, for the same white card,
  // border and spacing as the detail dialog's history cards. Grouped into
  // historySections' Today, Yesterday, This week and later sections, each with
  // a plain-text heading; a real ha-card per group (like the Updates tab)
  // would put a card per row inside another card, which HA's design language
  // doesn't do. The default install_log fetch (_loadAll) only returns recent
  // entries plus each entity's per-entity floor (see websocket_api.py's
  // DEFAULT_PAGE_POLICY), so one response can never approach HA's ~4MB
  // websocket message limit. This fetches everything older, once, in one
  // follow-up call: from the History tab's "show older history" button or from
  // _openDetailDialog's historyEntry-not-found fallback below.
  async _loadOlderHistory() {
    // _installLogLoadingOlder prevents a race: a double click, or the button
    // racing _openDetailDialog's historyEntry-not-found fallback (both call
    // this), could both pass the _installLogOlderLoaded check while the first
    // call awaits its response, sending two identical requests and appending
    // the same older entries twice.
    if (this._installLogOlderLoaded || this._installLogLoadingOlder || !this._hass) return;
    this._installLogLoadingOlder = true;
    try {
      // `all: true` returns the exact complement of the default page (see
      // websocket_api.py's _handle_install_log) rather than a date-cursor
      // query, because a cursor anchored at the oldest loaded entry had a gap:
      // another entity's older per-entity floor pick could be newer than the
      // cursor without ever being sent in either response.
      const resp = await this._hass.callWS({ type: "update_manager/install_log", all: true });
      // A plain concat would not stay newest first: the complement can contain
      // entries newer than some already loaded (another entity's older floor
      // pick that was in the default page), so the two sorted halves
      // interleave wrongly. Re-sorting the merged result is simpler than
      // merging by hand, and cheap (at most MAX_ENTRIES entries, once).
      this._installLog = this._installLog
        .concat(resp.entries.slice().reverse())
        .sort((a, b) => (a.installed_at < b.installed_at ? 1 : a.installed_at > b.installed_at ? -1 : 0));
      this._installLogOlderLoaded = true;
      this._renderContent();
    } catch (err) {
      // Best effort: the button stays visible, so the user can try again.
    } finally {
      this._installLogLoadingOlder = false;
    }
  }

  _buildHistoryList() {
    const tr = this._tr;
    if (!this._installLog.length) {
      // buildEmptyStateCard matches ha-config-section-updates.ts, so the empty
      // state is its own ha-card like every other section on this tab.
      return buildEmptyStateCard(tr.history_empty);
    }

    const outer = document.createElement("div");
    outer.className = "history-sections";
    // One shared ha-card and ha-list-base per section, not one per entry (like
    // _buildUpdatesList's per-group list), because many separate custom
    // elements (each with its own shadow root, ripple and focus machinery)
    // left enough main-thread weight that the detail dialog's entrance
    // animation never got a frame on mobile Safari. Two complementary caps,
    // each guarding something different: this._historyRenderLimit bounds the
    // combined total of all sections (the date-bounded ones can still be
    // large, such as a mass-upgrade day), and this._historyEarlierRevealed
    // additionally hides "earlier", the one bucket that keeps growing for as
    // long as the instance exists, even when it would fit within that budget.
    const cappedLog = this._installLog.slice(0, this._historyRenderLimit);
    const allSections = historySections(tr, cappedLog);
    const earlierPresent = allSections.some((section) => section.key === "earlier");
    const moreAvailableLocally =
      this._historyRenderLimit < this._installLog.length || (earlierPresent && !this._historyEarlierRevealed);
    const sectionsToRender = allSections.filter(
      (section) => section.key !== "earlier" || this._historyEarlierRevealed
    );
    sectionsToRender.forEach((section) => {
      const heading = document.createElement("h2");
      heading.className = "history-section-heading";
      heading.textContent = section.label;
      outer.appendChild(heading);

      const card = document.createElement("ha-card");
      card.outlined = true;
      card.className = "history-section-card";
      const list = document.createElement("ha-list-base");
      section.items.forEach((entry) => {
        // Only "Today" shows a relative time in the subtitle, where "3 hours
        // ago" versus "just now" is useful; every other section's heading
        // already places its rows in time.
        const versionJump = formatVersionJump(entry.from_version_display || entry.from_version, entry.to_version_display || entry.to_version, entry.from_version_real, entry.to_version_real);
        const supporting =
          section.key === "today" ? `${versionJump} ⋅ ${relativeTime(tr, entry.installed_at)}` : versionJump;
        // Same download-icon pill _buildListRow already renders for the
        // Updates tab's own auto-install countdown (see timerBadge),
        // reused here, not a new mechanism, so this list shows the same
        // auto/manual distinction the per-entity dialog's own history
        // cards already do (entry.auto_installed), instead of only
        // showing it there.
        const badge = entry.auto_installed ? { icon: ICON_AUTO_DOWNLOAD, title: installMethodText(tr, entry) } : null;
        const row = this._buildListRow(
          entry.entity_id,
          supporting,
          () => this._openDetailDialog(entry.entity_id, entry),
          badge
        );
        list.appendChild(row);
      });
      card.appendChild(list);
      outer.appendChild(card);
    });
    // Same button and label either way: from here "show more" and "show older"
    // are the same request (see moreAvailableLocally), so the user needn't
    // care which this is.
    if (moreAvailableLocally || !this._installLogOlderLoaded) {
      const loadOlderWrap = document.createElement("div");
      loadOlderWrap.className = "history-load-older";
      const loadOlderBtn = document.createElement("ha-button");
      loadOlderBtn.appearance = "filled";
      loadOlderBtn.size = "s";
      loadOlderBtn.textContent = tr.history_load_older;
      loadOlderBtn.addEventListener("click", () => {
        this._historyRenderLimit += HISTORY_RENDER_PAGE_SIZE;
        this._historyEarlierRevealed = true;
        // Already-loaded entries just need a re-render (cheap, no
        // network); once those run out, bumping the limit ahead of time
        // means _loadOlderHistory's own _renderContent call (at its own
        // completion) already picks up the new limit, instead of this
        // needing a second, redundant render of its own right after.
        if (moreAvailableLocally) {
          this._renderContent();
        } else {
          this._loadOlderHistory();
        }
      });
      loadOlderWrap.appendChild(loadOlderBtn);
      outer.appendChild(loadOlderWrap);
    }
    return outer;
  }

  // A real ha-adaptive-dialog (built once, see _ensureShell) filled per click,
  // rather than HA's more-info, which knows nothing of Update Manager's
  // staging status, pending-install countdown and cancel, or per-entity
  // install history. A button at the bottom still opens the real more-info for
  // raw attributes and native controls.
  //
  // Structure follows HA's own more-info dialogs: the header bar is title-only
  // (headerTitle, as in ha-more-info-dialog.ts, whose header has no icon
  // either), the icon lives in the content area (like
  // ha-more-info-state-header.ts), status uses ha-alert, and version facts use
  // more-info-update.ts's key/value ".row" pattern. communityOverride ({
  // healthy_count, problematic_count, other_jumps, problematic_reasons,
  // my_reason, my_verdict, trusted_vote, trusted_voters_matched, identifiable
  // }), when given, replaces u.community_verdict, u.trusted_vote and
  // u.trusted_voters_matched (the coordinator's cache, up to an hour old) for
  // this build. See applyLiveVerdict below, which calls this method again with
  // its live verdict_for_version result when it differs from what is shown;
  // heldBackByCommunity (and the Cancel button and "will update automatically"
  // alert it gates) used to come only from that stale cache, so a vote in this
  // dialog, or a cache that already disagreed, left a contradictory alert
  // until the dialog was reopened. One visual timeline for the whole lifecycle
  // of this pending update, replacing the separate ready, status and held-back
  // alerts. Every fact it needs is derived once in _openDetailDialog
  // (isQueuedInRollout, isTierWaiting, rolloutStatus, heldBackByCommunity) and
  // passed in as one options object, so each fact is decided in one place. It
  // doesn't take effectiveTrustedVote or effectiveTrustedVotersMatched,
  // because the "held back" step only points at the Community section further
  // down instead of repeating its reasoning.
  //
  // Steps, in order, each optional except the first two: 1. Update available.
  // Includes the postponement wait (there is no gap between availability and
  // the wait starting). "Ready now" (force_ready) lives here while waiting. 2.
  // Ready to update (group_ready). Includes the announcement as a quiet
  // annotation rather than its own step, because announcer.py's decide_action
  // always announces on the first tick that sees is_ready=True, the same
  // instant. 3. Auto-install. Omitted when auto-install doesn't apply (no
  // pending_install and no projected time). Covers "Installed" too: this
  // dialog hands off to HA's more-info dialog when a real install starts (the
  // updateIsInstalling redirect at the top of this method and in
  // _updateDialogProgress), and by the time an install finishes, u is gone
  // (installed_version changed) and a History entry replaces this timeline. 4.
  // Installing. Only while blocked by the Zigbee network gate or the
  // disruption-order tier gate, reached from Ready to update (a manual
  // install) or from Auto-install (its timer firing into a blocked gate). The
  // DOM and CSS copy HA's ha-timeline component
  // (src/components/trace/ha-timeline.ts, used by the automation trace and
  // logbook: .timeline-start with icon and .line, .content, the raised,
  // not-enabled and last modifiers, the --timeline-color property), not the
  // element itself, because that element is only registered once the
  // Automation Trace panel's JS chunk has loaded in the session, and otherwise
  // `<ha-timeline>` rendered as an unknown element without its icon and line.
  // Plain elements give the same look without depending on that. Wrapped in a
  // plain outlined container, not a nested ha-card, because the dialog body is
  // otherwise a flat stack of sections.
  _buildTimeline(
    u,
    tr,
    entityId,
    {
      isQueuedInRollout,
      isTierWaiting,
      rolloutStatus,
      heldBackByCommunity,
      communityHealthyCount,
      communityProblematicCount,
      communityMyVerdict,
      communityMyReason,
      communityOtherJumps,
      communityProblematicReasons,
      communityIdentifiable,
      effectiveTrustedVote,
      effectiveTrustedVotersMatched,
      applyLiveVerdict,
    }
  ) {
    // The entity_id isTierWaiting waits on (null for the tier gate's rare case
    // where nothing blocks it in this snapshot, see rollout_manager.py's
    // tier_blocked_entity_ids), derived here because isTierWaiting, entityId
    // and this._tierWaiting already contain it.
    const tierBlockingEntityId = isTierWaiting ? this._tierWaiting.get(entityId) : null;
    const wrap = document.createElement("div");
    wrap.className = "timeline";
    // set_custom_message's free-text slot (services.py), shown at the top of
    // the card above the timeline. A step-shaped block reusing .step-icon,
    // .step-content, .step-title and .step-detail for the same look, but
    // without a .step-line (it isn't part of the chain), followed by a
    // full-width <hr> before the first real step. Never added to `steps`, so
    // it doesn't affect the .last and .done passes below.
    if (u.custom_message) {
      const block = document.createElement("div");
      // .last too, not just .step, for the same "no connector below, so no
      // reserved min-height or padding" treatment a real last step gets (see
      // the .step:not(.last) rules); this block never has a .step-line.
      block.className = "step last";
      const start = document.createElement("div");
      start.className = "step-start";
      const icon = document.createElement("ha-svg-icon");
      icon.className = "step-icon";
      icon.path = ICON_MESSAGE_TEXT;
      start.appendChild(icon);
      block.appendChild(start);
      const content = document.createElement("div");
      content.className = "step-content";
      const title = document.createElement("div");
      title.className = "step-title";
      title.textContent = tr.dialog_custom_message_heading;
      content.appendChild(title);
      const detail = document.createElement("div");
      detail.className = "step-detail";
      // ha-markdown, not textContent: this is the same component the
      // release-notes block elsewhere in this file already uses (see
      // insertReleaseNotesSection), so bold/italic/lists render and real
      // paragraph breaks (a blank line, standard Markdown) are preserved
      // instead of getting collapsed by the browser's default plain-text
      // whitespace handling (issue #34/#35). No breaks:true: that would
      // also turn a single, non-blank-line newline inside otherwise
      // flowing prose into a visible break, which isn't what either issue
      // actually asked for or evidenced. A plain string with no Markdown
      // syntax in it (every message so far) still renders as itself.
      const markdown = document.createElement("ha-markdown");
      markdown.content = u.custom_message;
      detail.appendChild(markdown);
      content.appendChild(detail);
      block.appendChild(content);
      wrap.appendChild(block);
      const divider = document.createElement("hr");
      // Its own class rather than the shared .dialog-content hr rule (margin:
      // 0 on purpose), because this divider sits inside the timeline card
      // between this block and the timeline and needs some spacing.
      divider.className = "custom-message-divider";
      wrap.appendChild(divider);
    }
    // Prefers the real-firmware-version classification over the raw-integer
    // one whenever it's known (see coordinator.py's own version_size_real):
    // a genuine "x.y.z" comparison is more accurate than two incomparable
    // raw OTA integers, which almost always fall back to "large" anyway.
    const versionSize = u.version_size_real ?? u.version_size;
    const size = tr[`size_${versionSize}_short`] || versionSize;
    const autoInstallProjected = projectedAutoInstallTime(u, this._settings);

    const steps = [];
    // colorVar is a full var(--token) expression, or null to keep the default
    // secondary-text-color (for an upcoming step, .not-enabled's 0.5 opacity
    // is enough dimming).
    const addStep = (colorVar, iconPath, titleText, timeText, { notEnabled = false } = {}) => {
      const step = document.createElement("div");
      step.className = "step";
      if (notEnabled) step.classList.add("not-enabled");
      if (colorVar) step.style.setProperty("--timeline-color", colorVar);
      // .step-line (the connector to the next step) only takes this step's
      // --timeline-color once the step is done. success-color is used for
      // every done step and nothing else, so it is the reliable signal rather
      // than a flag every call site must pass. An active step's coloured line
      // read as if the path ahead had already happened; only a completed
      // segment should look travelled. Provisional: the look-ahead pass before
      // .last is applied revokes it when the next step is .not-enabled.
      if (colorVar === "var(--success-color)") step.classList.add("done");
      const start = document.createElement("div");
      start.className = "step-start";
      const icon = document.createElement("ha-svg-icon");
      icon.className = "step-icon";
      icon.path = iconPath;
      start.appendChild(icon);
      const line = document.createElement("div");
      line.className = "step-line";
      start.appendChild(line);
      step.appendChild(start);
      const content = document.createElement("div");
      content.className = "step-content";
      const titleRow = document.createElement("div");
      titleRow.className = "step-title-row";
      const title = document.createElement("span");
      title.className = "step-title";
      title.textContent = titleText;
      titleRow.appendChild(title);
      if (timeText) {
        const time = document.createElement("span");
        time.className = "step-time";
        time.textContent = timeText;
        titleRow.appendChild(time);
      }
      content.appendChild(titleRow);
      step.appendChild(content);
      wrap.appendChild(step);
      steps.push(step);
      return content;
    };
    // The step's shared action row: every button of this step (its main action
    // plus the report toggle, see addReportControls) goes in one row, main
    // action first. Created lazily, so a step with one action or none never
    // gets an empty row.
    const getActionsRow = (content) => {
      let row = content.querySelector(".step-actions");
      if (!row) {
        row = document.createElement("div");
        row.className = "step-actions";
        content.appendChild(row);
      }
      return row;
    };
    const addDetail = (content, text) => {
      const detail = document.createElement("div");
      detail.className = "step-detail";
      detail.textContent = text;
      content.appendChild(detail);
    };
    // A trailing (unlike addDetailWithIcon's leading) xs info button that
    // opens a modal with the AI safety check's reason, because a "passed"
    // verdict can look questionable against the notes, and a "failed" one gave
    // no clue what went wrong (a provider outage). Only called when a reason
    // exists (see the aiCheckText and ai_check_reason branch). retryAction,
    // given only for a "failed" result worth retrying (see the "failed"
    // branch), is passed to the modal, so "Try again" sits in the dialog that
    // shows the provider error.
    const addDetailWithInfoButton = (content, text, reason, retryAction) => {
      const detail = document.createElement("div");
      detail.className = "step-detail step-detail-icon";
      const span = document.createElement("span");
      span.textContent = text;
      detail.appendChild(span);
      const infoBtn = document.createElement("ha-icon-button");
      infoBtn.path = ICON_INFO;
      infoBtn.label = tr.ai_safety_check_reason_button_label;
      infoBtn.className = "step-detail-info-button";
      infoBtn.addEventListener("click", () => this._openAiCheckReasonModal(tr, reason, retryAction));
      detail.appendChild(infoBtn);
      content.appendChild(detail);
    };
    // The same ha-progress-button every action in this dialog uses, placed in
    // the step's shared action row (getActionsRow), main action first, because
    // every call site calls this before addReportControls. No
    // --wa-color-on-normal override: that only fixed a button inside
    // ha-alert's tinted slot="action", and these buttons no longer sit in an
    // alert, so it only forced HA's normal blue text to a flat,
    // disabled-looking colour. Defaults to "filled" rather than "plain",
    // because a plain button's missing fill and border left empty space to its
    // left and looked misaligned. This deliberately departs from HA's design
    // guidance (contributors.home-assistant.io/design/components/button
    // reserves plain for cancel and dismiss actions). appearance can still be
    // overridden per call; Force ready passes "filled" explicitly.
    const addAction = (content, label, onClick, { appearance = "filled" } = {}) => {
      const btn = document.createElement("ha-progress-button");
      btn.appearance = appearance;
      // "s" rather than the default "m", together with the appearance change
      // above.
      btn.size = "s";
      btn.label = label;
      btn.disabled = updateIsInstalling(this._dialogLastState);
      btn.addEventListener("click", () => _runProgressAction(btn, onClick));
      getActionsRow(content).appendChild(btn);
      this._dialogActionButtons.push(btn);
    };

    // Steps 1 and 2 merge when the wait (plus any postponement schedule)
    // created no real gap: u.ready_since (coordinator.py's deterministic
    // wait_deadline and schedule resolution, not the possibly lagging
    // announced_at) equals u.available_since exactly, so two separate steps
    // would repeat the same fact and time. Compared with ready_since rather
    // than announced_at, because the question is whether a wait existed by
    // design; announced_at can lag available_since by a tick even with zero
    // wait. Exact string equality is safe, because both come from the same
    // available_since value with nothing added. Never true while "waiting"
    // (evaluate_staging's `elapsed >= wait` makes a zero wait "ready" from the
    // first tick) or "skipped" (which has its own step 2 rendering below).
    const mergeAvailableAndReady = u.status !== "waiting" && u.status !== "skipped" && u.available_since && u.available_since === u.ready_since;

    // The community verdict's full picture (summary sentences, reported
    // reasons, and the report or update-report action) on whichever step
    // represents "Ready to update" (merged or separate, upcoming or done), and
    // on the "Skipped" step, so the fact and the action to report an issue sit
    // at the decision point instead of in a separate widget.
    //
    // communityVerdictLines renders both directions independently without
    // suppression: a trusted voter's "healthy" used to hide non-trusted
    // "problematic" reports. heldBackByCommunity still uses
    // effectiveTrustedVote to decide whether auto-install proceeds; that is a
    // deliberate override of behaviour, but hiding the other reports was never
    // intended. Passed to addReportControls so its toggle can hide this
    // element while the edit form is open, because together they showed the
    // same category, notes and link twice. They differ (this is
    // community-votes' last confirmed record on GitHub, the form is your local
    // editable draft), so they take turns in the same spot: view mode shows
    // the record, edit mode the draft.
    let myReasonEl = null;
    // Returns the problematic line's wrapper (or null when nobody voted
    // problematic), so each call site passes it to addReportControls itself
    // instead of sharing one mutable variable across steps; the AI-cancelled
    // step never calls this, so a shared variable would still hold another
    // step's wrapper and the form would land in the wrong step.
    const addCommunityDetail = (step) => {
      const plan = communityDetailPlan(
        tr,
        { healthy_count: communityHealthyCount, problematic_count: communityProblematicCount },
        communityMyVerdict,
        communityMyReason,
        effectiveTrustedVote,
        effectiveTrustedVotersMatched,
        communityProblematicReasons
      );
      const rendered = renderCommunityVerdictLines(step, tr, plan);
      myReasonEl = rendered.myReasonEl;
      return rendered.problematicWrapper;
    };

    // The report or update-report action, with the same
    // hidden-until-identifiable gate as before: an unidentifiable jump (such
    // as a Zigbee firmware update without a resolvable release_url) gets no
    // report action. allowHealthy is always false here (Journey A, not
    // installed yet); see _buildVoteControls for why "confirm healthy" never
    // belongs before installing. Its toggle joins the step's shared action row
    // (getActionsRow), always after the main action, so it lands last. The
    // form it reveals stays a separate element in the step's content below the
    // row. onVoted rebuilds the whole dialog with an optimistic override
    // (applyLiveVerdict, see _openDetailDialog) rather than re-rendering in
    // place like _buildCommunitySection, because this step's DOM has no
    // persistent handle to itself. aiPrefillReason (optional): a draft reason
    // to open the form with when nothing has been voted yet, used by the
    // auto_install_cancelled branch to carry the AI check's reasoning into the
    // notes field instead of retyping it. Never overrides an existing
    // communityMyReason, which is your real report. wrapperEl (optional):
    // addCommunityDetail's problematic-line wrapper for this step, when there
    // is one. Appending there aligns the button and form with the verdict
    // sentence's text instead of its icon. Falls back to `step` when there is
    // no such line (nobody voted problematic, or the AI-cancelled step's
    // icon-less detail line).
    const addReportControls = (step, aiPrefillReason = null, wrapperEl = null) => {
      if (!communityIdentifiable) return;
      const target = wrapperEl || step;
      // dialog-vote, the same class _buildCommunitySection's controlsContainer
      // uses, so its field spacing (ha-form's margin-top when not the first
      // child, full-width fields) applies here too.
      const formWrap = document.createElement("div");
      formWrap.className = "dialog-vote";
      target.appendChild(formWrap);
      this._buildVoteControls(
        formWrap, tr, entityId, u.latest_version, false, communityMyVerdict,
        communityMyReason || (aiPrefillReason ? { reason_category: "", notes: aiPrefillReason, link: "" } : null),
        (verdict, reason) => {
          applyLiveVerdict({
            ...optimisticVoteCounts(
              { healthy_count: communityHealthyCount, problematic_count: communityProblematicCount },
              communityMyVerdict,
              verdict
            ),
            trusted_vote: effectiveTrustedVote,
            trusted_voters_matched: effectiveTrustedVotersMatched,
            other_jumps: communityOtherJumps,
            problematic_reasons: communityProblematicReasons,
            my_verdict: verdict,
            my_reason: verdict === "problematic" ? reason : null,
            identifiable: true,
          });
        },
        getActionsRow(target),
        myReasonEl,
        aiPrefillReason ? tr.community_report_toggle_ai_reason : null
      );
    };

    // "Other jumps landing on this destination version": one addDetailWithIcon
    // line per jump (capped at MAX_OTHER_JUMPS server-side, see
    // other_jumps_from_payload) after an icon-less heading line, reusing
    // verdictBadge and community_other_jump_line. Nothing at all while
    // communityOtherJumps is empty (no other jumps, or the live verdict fetch
    // hasn't resolved), the same "only real facts" rule as addCommunityDetail.
    const addOtherJumpsDetail = (step) => {
      if (!communityOtherJumps || !communityOtherJumps.length) return;
      addDetail(step, tr.community_other_jumps_heading);
      for (const jump of communityOtherJumps) {
        const badge = verdictBadge(tr, jump);
        if (badge) addDetailWithIcon(step, badge.icon, tr.community_other_jump_line(jump.from_version, badge.title), badge.variant);
      }
    };

    // True once the AI safety check itself cancelled auto-install, as
    // opposed to a plain manual Cancel, which never carries a reason (see
    // install_manager.py's own async_cancel).
    const aiCancelledAutoInstall = u.auto_install_cancelled && !!u.auto_install_cancel_reason;
    // The report controls move to that step instead of step 1 only while
    // nothing has been voted (see below), because the AI already surfaced a
    // likely problem and "report this as a known issue" belongs next to its
    // reasoning. Once a problematic vote exists, "Update your report" stays on
    // step 1, next to the vote tally it affects (addCommunityDetail).
    const moveReportControlsToCancelStep = aiCancelledAutoInstall && communityMyVerdict !== "problematic";

    if (mergeAvailableAndReady) {
      // tr.group_ready rather than dialog_timeline_update_available: the more
      // actionable label wins once merged, just as the announcement is folded
      // into this step without a combined title.
      const step = addStep("var(--success-color)", ICON_CHECK_CIRCLE, tr.group_ready, absoluteWhen(tr, u.version_available_since || u.available_since, this._hass));
      addDetail(step, `${formatVersionJump(u.installed_version_display, u.latest_version_display, u.installed_version_real, u.latest_version_real)} [${size}]`);
      const problematicWrapper = addCommunityDetail(step);
      addOtherJumpsDetail(step);
      if (!moveReportControlsToCancelStep) addReportControls(step, null, problematicWrapper);
    } else {
      // Step 1: Update available. Always ICON_UPDATE, because no two visible
      // steps may share an icon, so state (waiting, active, done) is expressed
      // only through --timeline-color and .not-enabled dimming, never by
      // swapping in ICON_CLOCK_OUTLINE. version_available_since is stable
      // (coordinator.py's cache entry, set once per version) and known from
      // the first tick, so it is shown in every state. Not available_since:
      // that anchors the wait period, which a patch follow-up release can
      // leave pointing at an older version (#17), so it looked wrong next to
      // the version named right below. Falls back to available_since only for
      // a cache entry read before the first refresh after upgrading to the
      // version that added the field. The version jump (installed -> latest,
      // plus size) lives here too, instead of the old "Postponed for N days"
      // policy sentence, and this is now the only place for that fact.
      const step1 = addStep(
        u.status === "waiting" ? "var(--primary-color)" : "var(--success-color)",
        ICON_UPDATE,
        tr.dialog_timeline_update_available,
        absoluteWhen(tr, u.version_available_since || u.available_since, this._hass)
      );
      addDetail(step1, `${formatVersionJump(u.installed_version_display, u.latest_version_display, u.installed_version_real, u.latest_version_real)} [${size}]`);
      // In step 1 rather than in each status branch below (skipped, waiting,
      // ready and postponed each had a copy), because it concerns the version
      // jump shown right above, and step 1 always renders.
      const problematicWrapper1 = addCommunityDetail(step1);
      addOtherJumpsDetail(step1);
      if (!moveReportControlsToCancelStep) addReportControls(step1, null, problematicWrapper1);

      // Step 2: Ready to update (with the announcement as an annotation).
      // Always ICON_CHECK_CIRCLE, never ICON_CLOCK_OUTLINE, because step 1 (or
      // step 4 when queued) may already show a clock. u.ready_at is only set
      // while "waiting"; once ready, coordinator.py's _cache_timing_fields
      // clears it with remaining_seconds, so the done branch can't use it.
      // pending_install.announced_at, when present, is the closest real fact
      // for when this became ready (decide_action announces on the first tick
      // that sees it), so it is preferred over u.ready_since (a derived value,
      // see _resolve_ready_since), because it is a recorded event.
      // u.ready_since covers a manual-only entity (auto-install off, so never
      // announced). Both are None in rare cases (an always-blocked size, or a
      // "Ready now" override recorded before ready_since existed); the raw iso
      // is checked before calling absoluteWhen, so an unknown time shows
      // nothing rather than tr.dash. No separate "Announced" annotation
      // repeating the same value. "skipped" is checked first and rendered
      // separately, because a skipped entity (u.status is never "waiting" once
      // skipped, see coordinator.py's _cache_skipped) otherwise got the done
      // branch's green checkmark, reading as success for an update the user
      // declined.
      //
      // --primary-color rather than --disabled-text-color, which read as
      // inactive: primary is what every "this is where the update stands" step
      // uses (step 1 while waiting, Auto-install while counting down,
      // Installing while queued), and skipped is the item's current,
      // deliberate state. Its own icon (ICON_CANCEL) and title
      // (tr.status_skipped, not group_ready) keep it distinct. Unskip lives
      // here rather than in the footer, because a button belongs on the step
      // it unlocks, as with Force ready.
      if (u.postponed_min_ha_version) {
        // Nothing here; step 3b below covers this state. Neither "ready,
        // Install now" nor "waiting, Force ready" makes sense while blocked on
        // a too old HA Core, because both actions would fail with the same
        // error.
      } else if (u.status === "skipped") {
        const step = addStep("var(--primary-color)", ICON_CANCEL, tr.status_skipped, null);
        // Community content and report controls live on step 1 (see there).
        // Unskip is this step's only action.
        addAction(step, tr.dialog_unskip, async () => {
          await this._hass.callWS({ type: "update_manager/unskip", entity_id: entityId });
          await this._afterDialogAction(entityId);
        });
      } else if (u.status === "waiting") {
        const step = addStep(null, ICON_CHECK_CIRCLE, tr.group_ready, absoluteWhen(tr, u.ready_at, this._hass), { notEnabled: true });
        // Community content and report controls live on step 1 (see there).
        // Force ready unlocks this step (it jumps to "ready"), so the button
        // belongs here rather than on "Update available".
        addAction(
          step,
          tr.dialog_force_ready,
          async () => {
            await this._hass.callWS({ type: "update_manager/force_ready", entity_id: entityId, to_version: u.latest_version });
            await this._afterDialogAction(entityId);
          },
          // filled rather than accent: skipping the wait is an optional
          // shortcut, not the expected path, unlike Install once ready, and
          // accent (ha-button.ts's loudest tier) overstated that. filled is a
          // distinct middle tier, still a step above the plain Cancel, Unskip
          // and "Report a known issue", enough to read as the more inviting of
          // the two actions without suggesting you must use it.
          { appearance: "filled" }
        );
      } else {
        const readySince = (u.pending_install && u.pending_install.announced_at) || u.ready_since;
        addStep("var(--success-color)", ICON_CHECK_CIRCLE, tr.group_ready, readySince ? absoluteWhen(tr, readySince, this._hass) : null);
      }
    }

    // Step 3b: Postponed (needs a newer HA Core), shown before step 3,
    // matching the order these happen in. Its own condition rather than nested
    // in step 3, because a postponed entity has neither a pending_install
    // (never created for this, see install_manager.py's self._postponed) nor a
    // meaningful autoInstallProjected (see step 3 for why that is shown
    // without a date while postponed). Shows the running Core version next to
    // the required one, because the required version alone doesn't say how far
    // off you are. No Cancel here: there is no countdown to interrupt, and
    // update_manager/cancel_pending_install records self._cancelled[entity_id]
    // = to_version, suppressing auto-install for that to_version until a newer
    // one appears. An HA Core update doesn't change to_version, so Cancel
    // would permanently break the promise that this becomes a normal update
    // again.
    //
    // Suppressed for a native_auto_update entity. It can still happen there:
    // that entity's auto-install never reaches here (see
    // effective_auto_install_state's hard gate), but a manual Install isn't
    // gated and can fail with the same Core error (see websocket_api.py's
    // async_mark_postponed call). Both this step and step 3c rendered
    // independently, showing two contradictory explanations ("waiting on HA
    // Core" and "Home Assistant manages this on its own schedule"). Step 3c
    // wins, because native_auto_update is the lasting fact, while the
    // postponement only concerned that one manual attempt, which Update
    // Manager would never retry for this entity anyway.
    if (u.postponed_min_ha_version && !u.native_auto_update) {
      // "var(--warning-color)", no notEnabled: a real, current blocking
      // condition (a first attempt already happened and failed), not a
      // merely-projected future action, same treatment as the
      // heldBackByCommunity step below.
      const step = addStep("var(--warning-color)", ICON_PAUSE_CIRCLE_OUTLINE, tr.dialog_timeline_postponed, null);
      addDetail(step, tr.dialog_timeline_postponed_detail(u.postponed_min_ha_version, this._hass.config.version));
    }

    // Step 3c: Managed by Home Assistant, shown instead of Step 3 below
    // whenever Home Assistant's own per-entity "Auto update" toggle is on
    // (coordinator.py's own native_auto_update). That toggle means Home
    // Assistant installs this update itself, on its own schedule,
    // regardless of this panel's own staging/community/auto-install rules
    // (announcer.py's own effective_auto_install_state treats it as the
    // same hard gate as auto_install_excluded). Without this step,
    // Auto-install would simply never appear, with nothing explaining why.
    if (u.native_auto_update) {
      const step = addStep(null, ICON_AUTO_DOWNLOAD, tr.dialog_timeline_native_auto_update, null, { notEnabled: true });
      addDetail(step, tr.dialog_timeline_native_auto_update_detail);
    } else if (u.pending_install || autoInstallProjected) {
      // Step 3: Auto-install (absorbs Installed), omitted entirely when
      // it doesn't apply to this size/entity at all. While postponed,
      // u.pending_install is already cleared (install_manager.py's own
      // async_mark_postponed/_async_run_install both do this), but
      // autoInstallProjected is a pure, staging-rules-only client projection
      // with no awareness of postponed_min_ha_version, so it still computes
      // a date, one that's stale until coordinator.py's own
      // async_reset_available_since re-anchors available_since the moment
      // this actually resumes. Shown anyway with that date suppressed rather
      // than the whole step hidden, and deliberately with no detail text
      // either: whether this installs immediately once the HA Core
      // requirement is met or still waits out its own staging period first
      // depends on this entity's settings, so no single sentence here would
      // be accurate for every case. No Cancel action for the same
      // permanent-block reason the Postponed step above has none.
      if (u.postponed_min_ha_version) {
        const step = addStep(null, ICON_AUTO_DOWNLOAD, tr.dialog_timeline_auto_install, null, { notEnabled: true });
        // A real "don't auto-install this version" choice, like the
        // projected-preview branch below. Unlike the Postponed step's
        // (deliberately removed) Cancel, this isn't about the HA Core
        // requirement but about whether this to_version should auto-install
        // once that is no longer a blocker.
        addAction(step, tr.cancel_auto_install, async () => {
          await this._hass.callWS({
            type: "update_manager/cancel_pending_install",
            entity_id: entityId,
            to_version: u.latest_version,
          });
          await this._afterDialogAction(entityId);
        });
      } else if (u.pending_install) {
        if (heldBackByCommunity) {
          const step = addStep(
            "var(--warning-color)",
            ICON_ALERT,
            tr.dialog_timeline_auto_install,
            absoluteWhen(tr, u.pending_install.execute_at, this._hass)
          );
          addDetail(step, tr.dialog_timeline_held_back_pointer);
        } else {
          const done = isQueuedInRollout || isTierWaiting;
          // Not --primary-color ("active") while merely counting down to
          // execute_at: primary is reserved for a step that matches the
          // entity's actual current status (step 1 while u.status is
          // "waiting", step 4 while the header says "Installing"). Here the
          // status is still "ready" (see headerStateText and the Ready to
          // update step), and a scheduled execute_at doesn't change that. So
          // it gets the same neutral not-enabled treatment as the
          // not-yet-announced preview branch below, because both mean nothing
          // is happening yet.
          const step = addStep(
            done ? "var(--success-color)" : null,
            ICON_AUTO_DOWNLOAD,
            tr.dialog_timeline_auto_install,
            absoluteWhen(tr, u.pending_install.execute_at, this._hass),
            { notEnabled: !done }
          );
          // AI safety check outcome. Only set once a real PendingAnnouncement
          // exists (the check runs after EVENT_ANNOUNCED, see
          // install_manager.py's _fire_announced), so this is the only branch
          // it appears in. "passed" and "failed" don't remove the step; the
          // install proceeds as scheduled, unlike "blocked" (see the step
          // below, where pending_install is already cleared). "failed" has an
          // info button like "passed", except for the two standard reasons (no
          // release notes, or they couldn't be fetched), which are stated
          // directly in the timeline. ai_check_reason_code picks which (see
          // websocket_api.py); None means the generic label with an info
          // button.
          if (u.ai_check_result === "passed") {
            // ai_check_notable: the AI's own judgement of whether its reason
            // adds anything beyond the generic label. reason itself is always
            // set (see ai_safety_check.py's AiSafetyCheckResult, kept for the
            // debug log).
            if (u.ai_check_reason && u.ai_check_notable) {
              addDetailWithInfoButton(step, tr.dialog_timeline_ai_check_passed, u.ai_check_reason);
            } else {
              addDetail(step, tr.dialog_timeline_ai_check_passed);
            }
          } else if (u.ai_check_result === "failed") {
            const standardText =
              u.ai_check_reason_code === "no_release_notes"
                ? tr.dialog_timeline_ai_check_failed_no_release_notes
                : u.ai_check_reason_code === "fetch_error"
                  ? tr.dialog_timeline_ai_check_failed_fetch_error
                  : null;
            if (standardText) {
              addDetail(step, standardText);
            } else if (u.ai_check_reason) {
              // !done: same "nothing left to affect once past the
              // scheduling stage" gate the Cancel action right below
              // already uses for this exact step.
              const retryAction = !done
                ? async () => {
                    await this._hass.callWS({
                      type: "update_manager/retry_ai_check",
                      entity_id: entityId,
                      to_version: u.pending_install.to_version,
                    });
                    await this._afterDialogAction(entityId);
                  }
                : null;
              addDetailWithInfoButton(step, tr.dialog_timeline_ai_check_failed, u.ai_check_reason, retryAction);
            } else {
              addDetail(step, tr.dialog_timeline_ai_check_failed);
            }
          }
          if (!done) {
            addAction(step, tr.cancel_auto_install, async () => {
              await this._hass.callWS({
                type: "update_manager/cancel_pending_install",
                entity_id: entityId,
                to_version: u.pending_install.to_version,
              });
              await this._afterDialogAction(entityId);
            });
          }
        }
      } else {
        // Cancellable even before an announcement or pending_install exists,
        // because "will update automatically" without a way to act on it was a
        // gap. install_manager.py's async_cancel records the cancellation
        // whether or not a PendingAnnouncement exists, so only the to_version
        // needs choosing: u.latest_version, the version this projection is
        // for.
        const step = addStep(null, ICON_AUTO_DOWNLOAD, tr.dialog_timeline_auto_install, absoluteWhen(tr, autoInstallProjected, this._hass), {
          notEnabled: true,
        });
        addAction(step, tr.cancel_auto_install, async () => {
          await this._hass.callWS({
            type: "update_manager/cancel_pending_install",
            entity_id: entityId,
            to_version: u.latest_version,
          });
          await this._afterDialogAction(entityId);
        });
      }
    } else if (u.auto_install_cancelled) {
      // The branch above only runs while pending_install or
      // autoInstallProjected is truthy, and both are cleared the moment a
      // cancellation happens (install_manager.py's async_cancel,
      // projectedAutoInstallTime's auto_install_cancelled check), so
      // Auto-install vanished without a trace once cancelled, manually or by
      // the AI. No reason for a manual cancel (install_manager.py never passes
      // one there); a short explanation for an AI-driven one.
      const step = addStep(null, ICON_AUTO_DOWNLOAD, tr.dialog_timeline_auto_install, null, { notEnabled: true });
      addDetail(
        step,
        u.auto_install_cancel_reason
          ? tr.dialog_timeline_cancelled_reason(u.auto_install_cancel_reason)
          : tr.dialog_timeline_cancelled
      );
      // Report controls land here instead of Step 1/Ready above (see
      // moveReportControlsToCancelStep's own comment) only while nothing's
      // been voted yet, opened straight into a draft with the AI's own
      // reasoning already in the notes field. An already-cast problematic
      // vote, same as a plain manual cancel with no reasoning to hand off,
      // keeps its report controls ("Update your report") on Step 1/Ready,
      // unchanged, right next to the vote tally it would be revising.
      if (moveReportControlsToCancelStep) addReportControls(step, u.auto_install_cancel_reason);
    }

    // Step 4: Installing. Only while blocked by the Zigbee network gate or the
    // disruption-order tier gate, reached from Ready to update (a manual
    // install) or from Auto-install (its timer firing into a blocked gate).
    if (isQueuedInRollout || isTierWaiting) {
      const step = addStep("var(--primary-color)", ICON_CLOCK_OUTLINE, tr.installing_section_title);
      addDetail(step, this._describeWaitingFor(tr, entityId, isQueuedInRollout, rolloutStatus, tierBlockingEntityId));
      addAction(step, tr.cancel_auto_install, async () => {
        await this._hass.callWS({ type: "update_manager/cancel_queued", entity_id: entityId });
        await this._afterDialogAction(entityId);
      });
    }

    // .last suppresses this step's connecting line (see the .step-line CSS).
    // Set afterwards, because steps 3 and 4 are conditional, so which step is
    // last isn't known when each is added.
    steps[steps.length - 1].classList.add("last");

    // A done step's line only stays coloured if the next step continues the
    // progress: "Ready to update" showed a green line above a neutral,
    // not-yet-active Auto-install, implying progress that hadn't happened.
    // .not-enabled marks every step where nothing is happening yet (Ready to
    // update while waiting, Auto-install while projected or counting down), so
    // done only wins when the next step isn't one of those. A look-ahead pass
    // rather than inside addStep, because adjacency isn't known there, the
    // same reason .last is applied afterwards.
    for (let i = 0; i < steps.length - 1; i++) {
      if (steps[i].classList.contains("done") && steps[i + 1].classList.contains("not-enabled")) {
        steps[i].classList.remove("done");
      }
    }

    return wrap;
  }

  // The .dialog-header, .dialog-header-info and .dialog-header-name skeleton
  // shared by _openDetailDialog's two header branches (a real entity, or one
  // that no longer exists). Each branch fully configures its own stateBadgeEl
  // and statusBadgeEl (logo and classList, or textContent, type and click
  // listener) before calling this, because that part differs. identityEl
  // (optional, only built by the real-entity branch) sits between the name and
  // the status badge; see _buildDeviceIdentityLine. Returns the info column,
  // so a device-identity line that resolves after the header is built (see
  // _openDetailDialog's deviceIdentity call site) can be inserted in place
  // later. Reopening the whole dialog for it caused a visible second full open
  // whenever _resolveDeviceIdentity's cache was cold for the clicked entity.
  _buildDialogHeaderShell(body, stateBadgeEl, nameText, statusBadgeEl, identityEl = null) {
    const header = document.createElement("div");
    header.className = "dialog-header";
    header.appendChild(stateBadgeEl);
    const info = document.createElement("div");
    info.className = "dialog-header-info";
    const nameEl = document.createElement("div");
    nameEl.className = "dialog-header-name";
    nameEl.textContent = nameText;
    info.appendChild(nameEl);
    if (identityEl) info.appendChild(identityEl);
    info.appendChild(statusBadgeEl);
    header.appendChild(info);
    body.appendChild(header);
    return info;
  }

  // skipScrollSave: only the older-history backfill's reopen (below) passes
  // true. That reopen fires right after the dialog's first render, often
  // before the scroll-to-default-card logic has run (see
  // defaultExpandedCardEl), so saving the current scroll would store a stale
  // position near the top and restore it instead of letting the scroll-to-card
  // decision run again; the dialog then sometimes landed at the top instead of
  // on the right History item.
  _openDetailDialog(entityId, historyEntry = null, communityOverride = null, skipScrollSave = false, skipInstallingRedirect = false) {
    // While an update is installing, HA's more-info dialog has the real
    // progress bar and percentage, so it is opened directly instead of ours.
    // Only for the entity's live pending view (!historyEntry), because a
    // History row is a past install unrelated to what the entity is doing now.
    // See _updateDialogProgress's matching guard for an install that starts
    // while this dialog is open.
    //
    // skipInstallingRedirect: _afterDialogAction passes true for
    // justCompletedInstall, because it knows the install just finished
    // (installed_version changing triggered the rebuild), so a stale
    // in_progress reading must not bounce this back into HA's more-info
    // dialog.
    if (!historyEntry && !skipInstallingRedirect && updateIsInstalling(entityState(this._hass, entityId))) {
      this._openMoreInfo(entityId);
      return;
    }
    // This dialog is being shown again, so any earlier "Open update" handoff
    // (see that flag) is resolved; from here on _updateDialogProgress's
    // redirect applies again if a new install starts.
    this._dialogHandoffActive = false;
    const tr = this._tr;
    const dialog = this._dialogEl;
    // Read before anything touches the dialog, to tell a fresh open (push a
    // history entry so the Android or Companion App back button closes this
    // instead of leaving the panel, see this._popstateListener) from a
    // same-entity rebuild while open (_afterDialogAction, a live-verdict
    // disagreement, the Spook, device-identity and community-verdict reopens
    // below), which must not push a second entry.
    const wasAlreadyOpen = dialog.open;
    // Each entity and History entry remembers its own scroll position
    // (this._dialogScrollPositions) instead of restoring only for a
    // same-entity rebuild and resetting otherwise, which briefly flashed the
    // previous dialog's position when switching quickly. Saved under whatever
    // was showing before this call, if the dialog was open: for a same-entity
    // rebuild (_afterDialogAction, a live-verdict disagreement) it saves and
    // reads its own position back, a no-op, and for a direct switch to another
    // entity or entry, where the "closed" listener (_ensureShell) never fires.
    if (!skipScrollSave) this._saveDialogScrollPosition();
    const dialogScrollKey = this._dialogScrollKey(entityId, historyEntry);
    const restoreScrollTop = this._dialogScrollPositions.get(dialogScrollKey) || 0;
    // Tracks which entity the dialog is showing, so an in-flight release-notes
    // fetch (see below) can tell it is stale if the dialog closes or reopens
    // for another entity first.
    this._dialogEntityId = entityId;
    this._dialogHistoryEntry = historyEntry;
    // Bumped on every call, including a same-entity reopen, because
    // _resolveDeviceIdentity and _resolveSpookBlueprintInfo reopen this dialog
    // for the same entityId once their backend call resolves, and the
    // entityId-only check above didn't notice that a newer render had replaced
    // this one's body, loader and releaseNotesAnchor. The in-flight
    // release-notes fetch then wrote into a detached tree, while the visible
    // spinner (from the newer render) was never removed.
    this._dialogRenderGeneration = (this._dialogRenderGeneration || 0) + 1;
    const myRenderGeneration = this._dialogRenderGeneration;
    // Shared by every async fetch this method kicks off (release notes,
    // verdict_for_version, github_link_status) instead of each repeating
    // the same staleness check inline.
    const isDialogStale = () => this._dialogEntityId !== entityId || this._dialogRenderGeneration !== myRenderGeneration;
    // Updated live by _updateDialogProgress (see set hass) as state_changed
    // pushes arrive, like more-info-update.ts's reactive stateObj. No `||
    // null` fallback: entityState() returns `undefined` for an entity already
    // gone at open time, and coercing it to `null` made
    // _updateDialogProgress's `this._dialogLastState !== undefined` guard
    // (meant for an entity vanishing after open, such as a rename) close the
    // dialog immediately for an entity that never existed. With plain
    // `undefined`, a missing entity reads `state === this._dialogLastState`
    // and the dialog stays open, as it should for a historical entry.
    this._dialogLastState = entityState(this._hass, entityId);
    this._dialogActionButtons = [];
    dialog.innerHTML = "";
    // A slotted span (slot="headerTitle") rather than the dialog.headerTitle
    // string property, like ha-more-info-dialog.ts: ha-adaptive-dialog's
    // string path renders a <span slot="title"> without overflow handling
    // (only ha-dialog-header's .header-content column sets it, which doesn't
    // affect block children), so a long title was clipped without "...".
    // ha-more-info-dialog's .title p rule (min-width: 0; width: 100%;
    // overflow: hidden; text-overflow: ellipsis) produces HA's ellipsis,
    // mirrored here through .dialog-title.
    const titleSpan = document.createElement("span");
    titleSpan.className = "dialog-title";
    titleSpan.slot = "headerTitle";
    titleSpan.textContent = friendlyEntityName(this._hass, entityId);
    dialog.appendChild(titleSpan);

    const body = document.createElement("div");
    body.className = "dialog-content";

    const state = entityState(this._hass, entityId);
    const u = this._updates.find((x) => x.entity_id === entityId);
    // Named once and used at both places that gate the pending-update block
    // (body content and its action buttons). It no longer requires
    // !historyEntry, which hid the section when the dialog was opened from a
    // History entry even though the entity had a current, unrelated pending
    // update; that mixed "which History card expands" with "is there a pending
    // update". The History section below expands the right card itself
    // (defaultExpandIndex, matched by historyEntry), so the dialog looks the
    // same whichever row opened it.
    const showPendingUpdate = !!u;

    // Hoisted up here from right above the History section further down:
    // this used to be computed twice, once there for the History list and
    // once more by hand just for this entity's own release_url, with a
    // different fallback chain each time (see repoLinks' own comment
    // below). Skipped entirely when there's no history at all, not shown
    // with an empty-state message: a heading for a section with nothing
    // under it just adds noise, especially for a purely historical entity
    // that's otherwise short on content.
    const entries = this._installLog.filter((entry) => entry.entity_id === entityId);

    // This entity's own repo links/Marketplace-repository gate, resolved
    // once up here rather than separately at each of the early
    // Marketplace-info/menu-building call sites below. Both are a
    // per-repository fact, the same regardless of which specific version a
    // given History entry/the live pending update is about. `u.release_url`
    // when there's a live pending update, else entries[0]'s own (newest
    // first, same order the History cards below render in): the owner/repo
    // a release_url resolves to never depends on which specific jump
    // produced it, so this doesn't need its own historyEntry-specific
    // branch, same reasoning the History section's own menu-building
    // already relied on before this was hoisted up to share with it.
    const releaseUrlForRepo = u ? u.release_url : entries[0] && entries[0].release_url;
    const repoLinks = _repoMenuLinks(this._hass, entityId, releaseUrlForRepo);
    // about's destination is fixed and doesn't depend on the backend call
    // below, so it is set as soon as the synchronous _looksLikeSpookEntity
    // check says yes. The menu then always has at least this item for a Spook
    // blueprint entity, even if the backend call never resolves; waiting on
    // spookInfo (like repository and automations still do) left the whole menu
    // missing whenever that call failed.
    if (_looksLikeSpookEntity(this._hass, entityId)) repoLinks.about = "https://spook.boo/blueprint/#updates";
    // repository/automations genuinely do need the backend (the real
    // source address/live count), so these still only show up once that
    // resolves. Neither configuration/repository/issues above found
    // anything for one of these either, so the menu wouldn't otherwise
    // render at all without about's own synchronous fallback above. No
    // menu existing yet for this entity means there's nothing to patch in
    // place once this resolves (unlike marketplaceInfo below, which only
    // ever touches an already-open menu), reopening is the simplest way
    // to show it up without a second, parallel "build the menu" path just
    // for this one case.
    const spookInfo = _resolveSpookBlueprintInfo(this._hass, entityId, () => {
      if (isDialogStale()) return;
      this._openDetailDialog(entityId, historyEntry, communityOverride);
    });
    if (spookInfo) {
      if (spookInfo.source_url) repoLinks.repository = spookInfo.source_url;
      // A filtered dashboard with nothing to show isn't useful, so this opens
      // the native Blueprints page, search-prefilled with the blueprint's name
      // (the friendly_name Spook sets, see the entity_picture comment above),
      // so it lands roughly on just this one.
      const blueprintState = entityState(this._hass, entityId);
      const blueprintName = blueprintState && blueprintState.attributes.friendly_name;
      // Two genuinely different destinations depending on count, so this
      // gets its own label and icon either way rather than reusing one
      // generic "Automations"/robot icon for both, landing on the
      // Blueprints page itself (see above) read as wrong under that same
      // label.
      if (spookInfo.count > 0) {
        repoLinks.automations = spookInfo.list_url;
        const isScript = spookInfo.blueprint_domain === "script";
        repoLinks.automationsLabel = isScript ? tr.dialog_menu_scripts_count(spookInfo.count) : tr.dialog_menu_automations_count(spookInfo.count);
        // Same icons HA's own config-sections.ts uses for these two real
        // tabs (mdiRobot/mdiScriptText), confirmed against its real
        // source, not a close-enough guess.
        repoLinks.automationsIcon = isScript ? "mdi:script-text" : "mdi:robot";
      } else {
        repoLinks.automations = `/config/blueprint/dashboard?search=${encodeURIComponent(blueprintName || "")}&sort=name`;
        repoLinks.automationsLabel = tr.dialog_menu_blueprints;
        // Same icon HA's own config-sections.ts uses for the real
        // Blueprints tab (mdiPaletteSwatch), confirmed against its real
        // source.
        repoLinks.automationsIcon = "mdi:palette-swatch";
      }
    }
    // Patches the header's identity line in place when this resolves late,
    // instead of reopening the whole dialog, like the header's logo check
    // below (see applyResolvedLogo). A History open has no guarantee this was
    // warmed for every entity (only a staggered best effort, see _loadAll),
    // and a full rebuild flickered just to add one line.
    // onDeviceIdentityResolved is assigned below, once headerInfo, headerName
    // and stateValue exist (the real-entity branch), and this resolver can
    // settle before that, so it reads through this indirection instead of
    // closing over variables that don't exist yet.
    let onDeviceIdentityResolved = null;
    const deviceIdentity = _resolveDeviceIdentity(this._hass, entityId, (resolvedIdentity) => {
      if (isDialogStale() || !onDeviceIdentityResolved) return;
      onDeviceIdentityResolved(resolvedIdentity);
    });
    let marketplaceInfo = null;
    // null until known. With a linked account the per-version counts in
    // the notes replace the repo-wide Marketplace figure.
    let githubLinked = null;
    // Both assigned later, once the menu/release-notes section below is
    // built, and read by the resolve callback right below, which only
    // runs later still (after this whole synchronous dialog build has
    // finished), so both are guaranteed to already hold their real
    // elements whenever that callback fires.
    let issuesMenuItemEl = null;
    let liveReleaseNotesHeading = null;
    // Computed once here, because both places that need it must agree for the
    // same version (see _isPrereleaseVersion for why a pre-release has no
    // download count). Guarded by showPendingUpdate like effectiveTrustedVote
    // below, because u is undefined for a History-entry open and this threw
    // before dialog.open was reached, so no History dialog could open. Both
    // uses run only when showPendingUpdate is true, so the false value is
    // never acted on; it only must not throw.
    const toVersionIsPrerelease = showPendingUpdate && _isPrereleaseVersion(u.latest_version);
    // Only worth asking for a confirmed Marketplace repository, re-derived
    // from the device's own configuration_url (via repoLinks above) so a
    // legacy-HACS-custom-repo/Core/OS/Supervisor-add-on entity never
    // triggers a network request for a stat it can't have.
    if (repoLinks.configuration && repoLinks.configuration.marketplace) {
      const parsedForInfo = _parseGithubReleaseUrl(releaseUrlForRepo);
      if (parsedForInfo) {
        // Waits for both marketplaceInfo and githubLinked, which can settle
        // in either order, so the pill doesn't flash in and out.
        const maybeShowMarketplaceDownloads = () => {
          if (githubLinked !== false || !marketplaceInfo || !liveReleaseNotesHeading || toVersionIsPrerelease) return;
          _applyReleaseNotesDownloads(liveReleaseNotesHeading, marketplaceInfo.downloads);
        };
        marketplaceInfo = _resolveMarketplaceInfo(this._hass, parsedForInfo.owner, parsedForInfo.repo, (result) => {
          // A full _openDetailDialog re-render used to sit here, firing
          // whenever the Marketplace fetch resolved while the dialog was
          // already open, which tore the whole dialog down and rebuilt it:
          // a visible flicker every time, and if the ⋮ menu happened to be
          // open, the fresh rebuild's new dropdown replaced it already
          // closed, reading as the menu closing itself for no reason.
          // Patching just the two spots that depend on this result avoids
          // both.
          if (isDialogStale()) return;
          marketplaceInfo = result;
          if (issuesMenuItemEl && result.issues != null) {
            while (issuesMenuItemEl.lastChild !== issuesMenuItemEl.firstChild) issuesMenuItemEl.removeChild(issuesMenuItemEl.lastChild);
            issuesMenuItemEl.append(tr.dialog_menu_issue_tracker_count(result.issues));
          }
          maybeShowMarketplaceDownloads();
        });
        const onLinkStatusSettled = (status) => {
          if (isDialogStale()) return;
          // A failed check counts as "not linked", so a network error
          // doesn't hide the pill.
          githubLinked = !!status && status.status === "linked";
          maybeShowMarketplaceDownloads();
        };
        this._hass.callWS({ type: "update_manager/github_link_status" }).then(onLinkStatusSettled, () => onLinkStatusSettled(undefined));
      }
    }

    // Hoisted so a queued entity's dialog explains what it waits for and
    // offers to leave the queue (back to ready) instead of a plain status
    // alert. A queued entity's staging status is already "ready"
    // (rollout_manager.py's pacing is a separate gate, see _buildUpdatesList's
    // force-include), and statusText and timerBadge have no rollout awareness
    // (fine for the list row, which gets it from _buildInstallingCard), so the
    // dialog fell through to a plain "Ready to update" alert without
    // explanation or a way out.
    const rolloutStatus = showPendingUpdate ? this._rolloutStatusFor(entityId) : null;
    const isQueuedInRollout = !!(rolloutStatus && rolloutStatus.status === "queued");
    // The same question as isQueuedInRollout for the disruption-order gate
    // (see this._tierWaiting and install_tiers.py, separate from the Zigbee
    // one): the staging status is "ready" here too, so it gets the same
    // treatment (explains what it waits for, and "Open update" stays clickable
    // as a deliberate override, see that button), but no Cancel, because the
    // tier gate is re-evaluated continuously rather than being a queue
    // position to leave.
    const isTierWaiting = !!(showPendingUpdate && this._tierWaiting.has(entityId));

    // Hoisted above the header, whose short .state value always shows the
    // plain status (ready, waiting, skipped), because it answers "which group
    // is this filed under" even if the alert repeats the word.
    // `heldBackByCommunity` still gates the plain status alert (and its
    // Cancel): a community block means auto-install won't run, so "will update
    // automatically at X" would be false in any staging status, not only
    // "ready". A "waiting" entity with a projected auto-install and a negative
    // vote showed both "will update automatically" and "held back", plus a
    // Cancel for an install that would never run. communityOverride, once the
    // live fetch is in (see this method's doc comment), replaces the
    // coordinator's stale cache values below; effectiveTrustedVote drives
    // heldBackByCommunity. Guarded by showPendingUpdate like
    // communityProblematicCount below, because `u` is undefined for a
    // History-entry open (an installed entity without a current pending
    // update) and reading `u.trusted_vote` threw before dialog.open, so no
    // History dialog could open.
    const effectiveTrustedVote = communityOverride ? communityOverride.trusted_vote : showPendingUpdate ? u.trusted_vote : undefined;
    // Same shape as effectiveTrustedVote: the coordinator's cache carries it
    // too (community_verdict.py's peek_cached_trusted_vote), so the timeline's
    // verdict sentence (communityVerdictLines) can name a trusted voter by
    // @username.
    const effectiveTrustedVotersMatched = communityOverride
      ? communityOverride.trusted_voters_matched
      : showPendingUpdate
      ? u.trusted_voters_matched
      : undefined;
    const communityProblematicCount = showPendingUpdate
      ? communityOverride
        ? communityOverride.problematic_count
        : (u.community_verdict && u.community_verdict.problematic_count) || 0
      : 0;
    // Same shape as communityProblematicCount just above, for the
    // timeline's own community summary sentence (see _buildTimeline's own
    // addCommunityDetail).
    const communityHealthyCount = showPendingUpdate
      ? communityOverride
        ? communityOverride.healthy_count
        : (u.community_verdict && u.community_verdict.healthy_count) || 0
      : 0;
    // Unlike the two counts above, there's no cached fallback at all --
    // u.community_verdict never carries other_jumps (only the live
    // verdict_for_version fetch does, see the fetch further down this same
    // method), so this is simply empty until that fetch resolves and hands
    // it in via communityOverride, same "correct in place once live data
    // disagrees" rebuild this whole communityOverride mechanism already
    // does for the other two.
    const communityOtherJumps = communityOverride ? communityOverride.other_jumps || [] : [];
    // Same no-cached-fallback shape as communityOtherJumps, only known once
    // the live fetch resolves. Lets the timeline's community line (see
    // addCommunityDetail) say "You reported..." instead of "1 person
    // reported..." when that person is the viewer, which otherwise
    // contradicted the "you"-aware confirmation elsewhere in the dialog.
    const communityMyVerdict = communityOverride ? communityOverride.my_verdict : undefined;
    // Same no-cached-fallback shape; feeds the timeline's reasons list and
    // "your own reason" detail (addCommunityDetail).
    const communityProblematicReasons = communityOverride ? communityOverride.problematic_reasons || [] : [];
    const communityMyReason = communityOverride ? communityOverride.my_reason : undefined;
    // Gates the timeline's report-controls form (addReportControls) so a
    // report action that would always fail is never offered. Seeded from
    // _communityIdentifiableCache when warm (see that cache for why this one
    // fact is safe to reuse across opens), because otherwise the report button
    // didn't exist on the first render and popped in once the live fetch
    // resolved, while every other field had a cached fallback. The live fetch
    // still re-confirms it; this is only a head start.
    const communityIdentifiable = communityOverride
      ? !!communityOverride.identifiable
      : !!(showPendingUpdate && u.latest_version && _communityIdentifiableCache.get(`${entityId}::${u.latest_version}`));
    const heldBackByCommunity =
      showPendingUpdate &&
      // effectiveTrustedVote/communityProblematicCount, not u's own plain
      // fields: this needs to reflect a vote just cast in this same
      // dialog session immediately, before coordinator.py's own
      // held_back_by_community field has had a chance to catch up with a
      // real refresh. The one place this project's own client-side code
      // still needs communityBlocksAutoInstall itself, every other caller
      // reads that field directly instead.
      communityBlocksAutoInstall(effectiveTrustedVote, communityProblematicCount, u.auto_install_whitelisted) &&
      !u.auto_install_excluded &&
      u.status !== "skipped";
    // isQueuedInRollout and isTierWaiting are checked first, because u.status
    // is still "ready" for a queued or tier-blocked entity, and status_ready
    // would say "Ready to update" above a timeline whose active step says
    // "Installing". installing_section_title is also the entity's section name
    // on the Updates tab (see _buildInstallingCard: "Installing" covers queued
    // and blocked entities too), so every surface (list section, dialog
    // header, timeline step) uses the same word for this state.
    const headerStateText = showPendingUpdate
      ? isQueuedInRollout || isTierWaiting
        ? tr.installing_section_title
        : (u.status === "waiting" ? tr.status_waiting_short : tr[`status_${u.status}`]) || u.status
      : null;

    // A plain state-badge with our own name and status text rather than
    // state-info, because state-info forces its name onto one ellipsized line
    // (state-info.ts's .name: white-space: nowrap; overflow: hidden;
    // text-overflow: ellipsis, with no ::part or custom property to override
    // it), so long device names were always cut off. Shown whenever the entity
    // still exists, even for a historical entry from the History tab, because
    // it reflects the entity's real current state; the status line below only
    // applies when there is a pending update.
    if (state) {
      const stateBadge = document.createElement("state-badge");
      // The wider brand logo instead of the square icon, when one's
      // actually confirmed to exist, this card only, not list rows
      // elsewhere in this panel. .has-logo (own CSS below): state-badge's
      // own real background-size: cover (confirmed against its real
      // source) would crop a wordmark-shaped logo to fit its own fixed
      // square box the same way it fits a square icon, so this gets its
      // own, wider, non-cropping treatment instead.
      const picture = state.attributes && state.attributes.entity_picture;
      let logoUrl = null;
      // Patches stateBadge directly when a check below resolves late instead
      // of rebuilding the whole dialog, because a History open (with nothing
      // warming this check beforehand) visibly flickered just to patch in a
      // logo. The resolved URL only changes this one element.
      const applyResolvedLogo = (resolvedUrl) => {
        if (isDialogStale()) return;
        stateBadge.classList.add("has-logo");
        stateBadge.stateObj = { ...state, attributes: { ...state.attributes, entity_picture: resolvedUrl } };
      };
      if (typeof picture === "string" && picture.includes("/api/brands/")) {
        // _resolveBrandApiLogo's own comment: this route's own request
        // always succeeds whether or not a domain really has a logo of its
        // own, so a real dimension check, not just an existence one, is
        // what actually decides whether this card uses it.
        logoUrl = _resolveBrandApiLogo(this._hass, picture, applyResolvedLogo);
      } else if (typeof picture === "string" && /\/api\/hassio\/addons\/[^/]+\/icon$/.test(picture)) {
        // A Supervisor add-on ("Apps"), see _resolveAddonLogo's own comment.
        logoUrl = _resolveAddonLogo(picture, applyResolvedLogo);
      } else {
        // Our own github-raw fallback (entity_picture missing entirely, a
        // plugin/card repo, see _fallbackBrandIconUrl's own comment) has
        // no server-side fallback-to-icon of its own, so this does need
        // its own existence check first.
        const parsedRepo = _parseGithubReleaseUrl(state.attributes && state.attributes.release_url);
        const dark = Boolean(this._hass && this._hass.themes && this._hass.themes.darkMode);
        logoUrl = parsedRepo
          ? (dark && _fallbackBrandLogoUrl(parsedRepo.owner, parsedRepo.repo, true, applyResolvedLogo)) ||
            _fallbackBrandLogoUrl(parsedRepo.owner, parsedRepo.repo, false, applyResolvedLogo)
          : null;
      }
      stateBadge.classList.toggle("has-logo", !!logoUrl);
      stateBadge.stateObj = logoUrl
        ? { ...state, attributes: { ...state.attributes, entity_picture: logoUrl } }
        : state;

      // The status (such as "Ready to update") rather than available_since, in
      // this subtitle spot, replacing the separate right-aligned .state
      // column. A real ha-badge (ha-badge.ts), HA's small rounded pill,
      // themeable from outside through its custom properties (--ha-badge-size
      // and others), unlike state-info's truncation. Shown whenever the entity
      // still exists (same `state` guard as the name and icon), not only with
      // showPendingUpdate, so the History dialog gets a badge too. The "Up to
      // date" and "Update available" pair reads `u` (Update Manager's
      // tracking), not the entity's raw state.state, because the "hide
      // postponed" feature sets skipped_version == latest_version on postponed
      // or held-back entities (so HA's update count doesn't nag), and by HA
      // Core's skip semantics (see latestVersionIsSkipped) those report
      // state=off despite a tracked pending version. `u` isn't fooled by that
      // and is this panel's authoritative pending signal everywhere.
      // state.state === "on" is only a defensive fallback for an entity not
      // tracked in this._updates at all.
      const stateValue = document.createElement("ha-badge");
      stateValue.className = "dialog-header-status";
      const hasPendingUpdate = !!u || state.state === "on";
      // No longer clickable: it used to be the way to reach a pending update
      // hidden because the dialog was opened from a History entry. Now that
      // showPendingUpdate is simply `!!u`, a pending update is always shown in
      // this section, so there is nowhere to navigate to.
      stateValue.textContent = showPendingUpdate
        ? headerStateText
        : hasPendingUpdate
          ? tr.status_update_available
          : tr.status_up_to_date;
      // state.attributes.friendly_name, already the device's own real name
      // by the time it gets here (see entityState's own comment), not a
      // second, redundant friendlyEntityName(this._hass, entityId) call.
      const headerName = (state.attributes && state.attributes.friendly_name) || entityId;
      const headerInfo = this._buildDialogHeaderShell(
        body, stateBadge, headerName, stateValue, _buildDeviceIdentityLine(headerName, deviceIdentity)
      );
      onDeviceIdentityResolved = (resolvedIdentity) => {
        if (isDialogStale()) return;
        const identityEl = _buildDeviceIdentityLine(headerName, resolvedIdentity);
        if (identityEl) headerInfo.insertBefore(identityEl, stateValue);
      };
    } else {
      // A purely historical entry for an entity that no longer exists at
      // all: opening History for a long-removed entity used to have no
      // header at all. A real state-badge with no stateObj set renders
      // the same warning-triangle fallback (confirmed against its real
      // source, mdiAlert in a yellow .missing box) the Updates/History
      // list rows already show for free for this exact case
      // (_buildListRow's own identical stateBadge.stateObj =
      // entityState(...) pattern, also undefined here).
      // friendlyEntityName's own entityId fallback stands in for a name,
      // same as the dialog's own title bar above. "Unavailable" instead
      // of the usual Up-to-date/Update available pair, which wouldn't
      // mean anything for an entity Home Assistant doesn't know about
      // anymore.
      const stateValue = document.createElement("ha-badge");
      stateValue.className = "dialog-header-status";
      stateValue.textContent = tr.status_unavailable;
      this._buildDialogHeaderShell(body, document.createElement("state-badge"), friendlyEntityName(this._hass, entityId), stateValue);
    }

    // A historical entity (nothing pending) no longer gets a top-level
    // community section here; voting lives in each of its History entries
    // below (see the entries.forEach loop), consistently, whether or not
    // something is pending.

    // showPendingUpdate (`!!u`): whenever the entity genuinely has a
    // pending update, this section shows it, regardless of which row was
    // actually clicked to open this dialog (an entity's own row, a
    // rollout-queue entry, or a specific History entry). The embedded
    // History section further down (its own defaultExpandIndex) is what
    // actually responds to a specific historyEntry, by auto-expanding
    // the matching card, entirely independent of this section.
    if (showPendingUpdate) {
      // No progress bar of our own here: live install progress lives in HA's
      // more-info dialog, reached through the "Open update" button below.

      // The entity's "title" attribute (such as "Frontend") is no longer shown
      // as a heading, because only some entities report it, so it appeared
      // inconsistently.

      // The former alert stack is one timeline now (see _buildTimeline); the
      // same communityProblematicCount, heldBackByCommunity, isQueuedInRollout
      // and isTierWaiting facts, hoisted above the header, are passed to it.
      // The announcement is part of the Ready to update step, and the current
      // and latest version plus size are the Update available step's detail
      // line, instead of a fact table that only repeated the timeline.
      //
      // Corrects effectiveTrustedVote and the timeline's community content in
      // place, but only when live data (the verdict_for_version fetch below,
      // or a vote cast in the timeline's report form) differs from what this
      // dialog was built with, so a routine open where both agree doesn't
      // rebuild. problematic_reasons, other_jumps and identifiable have no
      // cached fallback (see communityOtherJumps), so any change in them
      // counts as a difference, not only a changed count. Holds the timeline's
      // current DOM element, reassigned every time applyLiveVerdict patches
      // it. Declared here rather than at _buildTimeline's call below, because
      // applyLiveVerdict's closure must reach whichever element is live,
      // including after an earlier correction replaced the original.
      let timelineEl = null;
      const applyLiveVerdict = (live) => {
        if (isDialogStale()) return;
        const changed =
          (live.other_jumps || []).length !== communityOtherJumps.length ||
          (live.problematic_reasons || []).length !== communityProblematicReasons.length ||
          live.healthy_count !== communityHealthyCount ||
          live.problematic_count !== communityProblematicCount ||
          live.trusted_vote !== effectiveTrustedVote ||
          live.my_verdict !== communityMyVerdict ||
          // Revising an existing problematic vote's category, notes or link
          // keeps every field above identical (same verdict, counts and list
          // lengths), so this is checked separately; otherwise the edit
          // skipped the rebuild and "Your reason" kept the old text until
          // reopening.
          JSON.stringify(live.my_reason || null) !== JSON.stringify(communityMyReason || null) ||
          !!live.identifiable !== communityIdentifiable;
        if (!changed) return;
        // Patches only the timeline (and the Open update button's accent, if
        // present; see heldBackByCommunity below) in place instead of a full
        // _openDetailDialog rebuild, which caused a visible pop-in shortly
        // after opening. A difference here is common rather than rare:
        // other_jumps, problematic_reasons and my_reason have no cached
        // fallback (see communityOtherJumps), so any entity with one of them
        // differed on every open. Same fix as marketplaceInfo's resolve
        // callback above.
        const newHeldBackByCommunity =
          communityBlocksAutoInstall(live.trusted_vote, live.problematic_count, u.auto_install_whitelisted) &&
          !u.auto_install_excluded &&
          u.status !== "skipped";
        if (timelineEl) {
          const newTimelineEl = this._buildTimeline(u, tr, entityId, {
            isQueuedInRollout,
            isTierWaiting,
            rolloutStatus,
            heldBackByCommunity: newHeldBackByCommunity,
            communityHealthyCount: live.healthy_count,
            communityProblematicCount: live.problematic_count,
            communityMyVerdict: live.my_verdict,
            communityMyReason: live.my_reason,
            communityOtherJumps: live.other_jumps || [],
            communityProblematicReasons: live.problematic_reasons || [],
            communityIdentifiable: !!live.identifiable,
            effectiveTrustedVote: live.trusted_vote,
            effectiveTrustedVotersMatched: live.trusted_voters_matched,
            applyLiveVerdict,
          });
          timelineEl.replaceWith(newTimelineEl);
          timelineEl = newTimelineEl;
        }
        if (canOpenUpdate) openBtn.appearance = u.status === "ready" && !newHeldBackByCommunity ? "accent" : "plain";
      };
      // Experiment: the timeline now has its own styled box (see
      // .timeline's own comment), so the Release notes section's usual
      // leading <hr> would double up on that same boundary when nothing
      // else landed in between. Tracked here rather than assumed, since a
      // stuck-install alert can genuinely sit between the two (see
      // stuckInfo below), and that alert still needs its own normal
      // separators on both sides.
      let timelineImmediatelyAboveReleaseNotes = true;
      timelineEl = this._buildTimeline(u, tr, entityId, {
        isQueuedInRollout,
        isTierWaiting,
        rolloutStatus,
        heldBackByCommunity,
        communityHealthyCount,
        communityProblematicCount,
        communityMyVerdict,
        communityMyReason,
        communityOtherJumps,
        communityProblematicReasons,
        communityIdentifiable,
        effectiveTrustedVote,
        effectiveTrustedVotersMatched,
        applyLiveVerdict,
      });
      body.appendChild(timelineEl);
      // Community verdict data for this pending jump: other_jumps,
      // problematic_reasons and my_reason have no cached fallback (only this
      // live fetch knows them), so the timeline first renders with what is
      // known (the coordinator's cached counts and trusted_vote) and corrects
      // itself through applyLiveVerdict once this resolves.
      //
      // Only on the first render (communityOverride still null): a reopen that
      // already carries a live communityOverride (Skip, Unskip, Force ready,
      // _afterDialogAction) doesn't need to ask again.
      //
      // Deliberately uncached each time this guard lets it through (see
      // _fetchCommunityVerdict: a vote can change between two opens). What
      // changed is only how the answer is applied: applyLiveVerdict patches
      // the timeline and Open update button in place instead of rebuilding the
      // dialog.
      if (!communityOverride && u.latest_version && u.installed_version) {
        _fetchCommunityVerdict(this._hass, entityId, u.latest_version).then((live) => {
          if (isDialogStale() || !live) return;
          applyLiveVerdict(live);
        });
      }

      // Shown once this entity has passed rollout_manager.py's
      // _STUCK_THRESHOLD (see this._stuck), because Update Manager should help
      // the user here. The icon is the same wrench as the row and Repairs,
      // through ha-alert's icon slot (<slot name="icon">). The action sits in
      // the alert's action slot next to its explanation, not in the footer
      // with Skip, Cancel and Close. Not called "Skip", which already means
      // "stop suggesting this version": this doesn't cancel the install, which
      // may still finish, it only stops the entity from holding others back
      // (see RolloutManager.async_stop_waiting_for).
      const stuckInfo = this._stuck.get(entityId);
      if (stuckInfo) {
        const alert = document.createElement("ha-alert");
        alert.alertType = "warning";
        alert.title = tr.dialog_stuck_title(formatStuckDuration(tr, stuckInfo.since));
        const alertIcon = document.createElement("ha-svg-icon");
        alertIcon.slot = "icon";
        alertIcon.path = ICON_WRENCH;
        alert.appendChild(alertIcon);
        const alertBody = document.createElement("span");
        alertBody.textContent = stuckInfo.isZigbee ? tr.dialog_stuck_body_zigbee : tr.dialog_stuck_body_neutral;
        alert.appendChild(alertBody);
        const stopWaitingBtn = document.createElement("ha-button");
        stopWaitingBtn.slot = "action";
        stopWaitingBtn.appearance = "plain";
        stopWaitingBtn.textContent = tr.dialog_stop_waiting;
        stopWaitingBtn.addEventListener("click", async () => {
          stopWaitingBtn.disabled = true;
          await this._hass.callWS({ type: "update_manager/stop_waiting", entity_id: entityId });
          if (!isDialogStale()) await this._afterDialogAction(entityId);
        });
        alert.appendChild(stopWaitingBtn);
        body.appendChild(alert);
        timelineImmediatelyAboveReleaseNotes = false;
      }

      // Not rendered here but in the Release notes section below
      // (appendReleaseNotesSection), so "Read release announcement" sits under
      // the "Release notes" heading, also when there are no notes. Only the
      // attribute read remains here.
      //
      // u.release_url (coordinator.py's cache, through update_manager/updates)
      // rather than state.attributes.release_url, because a Core update's
      // native release_url is always
      // "https://www.home-assistant.io/latest-release-notes/", never
      // version-specific (see hacs_identity.py's corrected_release_url). The
      // backend corrects it once for every entity, so the frontend uses that.
      const releaseUrl = u.release_url;

      // Release notes come from get_release_notes (services.py); see the call
      // site below for why this dialog relies on that one pipeline. The `<hr>`
      // and markdown block are only appended once real content is in hand, so
      // an empty reply never leaves a bare `<hr>`. An anchor placed
      // synchronously, so appendReleaseNotes can always insert before the
      // History section below (also appended synchronously) however long the
      // fetch takes; a trailing body.appendChild put the notes after History
      // whenever they resolved later. A separate, earlier anchor than
      // releaseNotesAnchor, so a message alert always lands above the notes,
      // whatever the insertion order.
      const releaseNotesMessagesAnchor = document.createComment("release-notes-messages");
      body.appendChild(releaseNotesMessagesAnchor);
      const insertReleaseNotesMessages = (messages) => {
        // Own alert per message, right above the actual notes, same shape
        // more-info-update.ts itself renders these in (get_release_notes's
        // own messages field, services.py), e.g. "do not unplug the device
        // while updating". Independent of where the notes content itself
        // ended up coming from: these describe the install itself, not the
        // text shown under it.
        for (const message of messages || []) {
          const messageAlert = document.createElement("ha-alert");
          messageAlert.alertType = message.severity;
          messageAlert.textContent = message.message;
          body.insertBefore(messageAlert, releaseNotesMessagesAnchor);
        }
      };
      const releaseNotesAnchor = document.createComment("release-notes");
      body.appendChild(releaseNotesAnchor);
      // notes may be null or empty: releaseUrl alone still justifies the
      // section, with only the link. Never called when both are empty. The
      // timeline's report controls (see addReportControls) don't depend on
      // this section. Messages are handled by insertReleaseNotesMessages
      // above; the caller below reads them from the same service response.
      const appendReleaseNotesSection = (notes, linkUrl) => {
        // Captured into the outer liveReleaseNotesHeading (see this
        // method's own marketplaceInfo comment) so a downloads count that
        // resolves after this heading already exists can still reach it.
        // toVersionIsPrerelease gates both this initial pass and that
        // later one identically (see _isPrereleaseVersion's own comment).
        liveReleaseNotesHeading = insertReleaseNotesSection(
          body,
          releaseNotesAnchor,
          tr,
          notes,
          releaseUrl,
          // The _display versions rather than raw installed_version and
          // latest_version, because a known add-on's raw version keeps its
          // Docker tag suffix ("v0.150.0-noble-full", Scrypted), which the
          // heading showed verbatim while every other version display uses the
          // stripped pair (coordinator.py's _addon_display_versions). The pair
          // equals the raw one for anything else, and matches the compiled
          // GitHub notes' headings, so trimming and matching work here too.
          u.installed_version_display,
          u.latest_version_display,
          linkUrl,
          // Usually still unknown at this point; maybeShowMarketplaceDownloads
          // applies the pill once both values have arrived.
          !toVersionIsPrerelease && githubLinked === false && marketplaceInfo && marketplaceInfo.downloads,
          timelineImmediatelyAboveReleaseNotes
        );
      };
      // One call for everything this section needs (content, messages and the
      // correct link, including Core's announcement override, see
      // services.py's final_release_url) rather than separate fetch, priority
      // and fallback paths of our own. get_release_notes (services.py) does
      // GitHub first with native fallback, trimming, the embedded upstream
      // addendum and the Core link override server-side, the same pipeline
      // automations and the AI safety check use, so this dialog and that
      // service can't drift apart (as services.py's module docstring
      // requires). release_notes_cache.py and release_notes_prefetch.py run
      // this call in the background once an update becomes pending, so it is
      // usually an instant in-memory hit. Includes installed_version, not just
      // latest_version, because get_release_notes compiles its range from the
      // entity's current installed_version server-side. Without it, a later
      // open after installed_version changed (with latest_version the same)
      // would return notes for the old range. Every sibling key in this file
      // includes its from-version for the same reason.
      const primaryCacheKey = `release_notes:${entityId}:${u.installed_version}:${u.latest_version}`;
      const loader = !this._releaseNotesCache.has(primaryCacheKey) ? buildReleaseNotesLoader() : null;
      if (loader) body.insertBefore(loader, releaseNotesAnchor);

      (async () => {
        const result = await this._fetchReleaseNotesForPendingUpdate(entityId, u.latest_version, primaryCacheKey);
        if (isDialogStale()) {
          if (loader) loader.remove();
          return;
        }
        if (loader) loader.remove();
        insertReleaseNotesMessages(result.messages);
        if (result.notes || releaseUrl || result.releaseUrl) {
          appendReleaseNotesSection(result.notes, result.releaseUrl || releaseUrl);
        }
      })();

    }

    // The default install_log page (see _loadAll) only has recent entries plus
    // each entity's floor, so an open from an entity's row showed that partial
    // slice without saying more existed. Backfilling in the background on
    // every open, not only for a missing historyEntry (see
    // defaultExpandIndex), keeps this section complete once it resolves; it
    // runs once per panel session (guarded by _installLogOlderLoaded).
    //
    // Reopens only once _installLogOlderLoaded is true: _loadOlderHistory's
    // fetch can fail silently (best effort, see that method), leaving the flag
    // false, and an unconditional reopen then saw the same false flag and
    // triggered another load and reopen, forever, freezing the page after a
    // single failed fetch. With this check a failure is a silent no-op,
    // matching the "Show older history" button's best-effort behaviour.
    if (!this._installLogOlderLoaded) {
      this._loadOlderHistory().then(() => {
        if (!isDialogStale() && this._installLogOlderLoaded) this._openDetailDialog(entityId, historyEntry, communityOverride, true);
      });
    }

    // entries (History entries for this entity) and repoLinks (its own
    // Marketplace/Repository/Issues links) are both computed once, up near
    // the top of this method now, see their own comments there.

    // The header's "Marketplace, Repository, Issues" menu: HA's native
    // more-info dialog has a Repository and Issue tracker menu (its ⋮ button)
    // for HACS and Marketplace entities, and this offers the same on our
    // dialog plus a link to the repo's Marketplace page. Built here, outside
    // the showPendingUpdate block, so a History-only dialog (u undefined) gets
    // one too, because the repository exists either way. Appended to `dialog`
    // (slot="headerActionItems", see ha-adaptive-dialog) here rather than next
    // to the title span, because append order among differently slotted
    // children doesn't affect rendering. Omitted entirely (not an empty or
    // disabled menu) when none of the links resolve, as for Core, Supervisor
    // and OS, or a new entity without History or a pending update.
    {
      if (repoLinks.configuration || repoLinks.repository || repoLinks.about || repoLinks.issues) {
        // A real ha-icon-button trigger with an explicit placement, not
        // the toolbar's own plain-button pattern (_syncOverflowMenu's own
        // menuBtn above), fixing an earlier bug where opening this
        // specific menu scrolled the dialog's own body to the top.
        // Matched to HA's own real dialog-header dropdown
        // (ha-more-info-dialog.ts's own admin/camera overflow menus,
        // confirmed against its real source): both use <ha-icon-button
        // slot="trigger"> plus placement="bottom-end" on the ha-dropdown
        // itself, never a plain <button>, and never left on the
        // library's own default placement.
        const menuBtn = document.createElement("ha-icon-button");
        menuBtn.label = this._hass.localize("ui.common.menu");
        menuBtn.setAttribute("slot", "trigger");
        menuBtn.innerHTML = `<ha-icon icon="mdi:dots-vertical"></ha-icon>`;
        const repoMenu = document.createElement("ha-dropdown");
        repoMenu.className = "dialog-menu";
        repoMenu.setAttribute("slot", "headerActionItems");
        repoMenu.setAttribute("placement", "bottom-end");
        repoMenu.appendChild(menuBtn);
        // The same icons HA's Marketplace repository overflow menu uses for
        // "repository" and "issue_tracker"
        // (ha-marketplace-repository-overflow-menu.ts: mdiGithub, mdiBug). The
        // configuration item's icon and label depend on what it resolves to
        // (see _repoMenuLinks): mdi:store and "Marketplace" for that one known
        // shape, otherwise mdi:cog and "Visit" (HA's
        // ui.panel.config.devices.open_configuration_url wording,
        // ha-config-device-page.ts).
        const addMenuLink = (value, icon, label) => {
          const item = document.createElement("ha-dropdown-item");
          item.value = value;
          item.innerHTML = `<ha-icon slot="icon" icon="${icon}"></ha-icon>`;
          item.append(label);
          repoMenu.appendChild(item);
          return item;
        };
        if (repoLinks.configuration) {
          const { marketplace } = repoLinks.configuration;
          addMenuLink("configuration", marketplace ? "mdi:store" : "mdi:cog", marketplace ? tr.dialog_menu_marketplace : tr.dialog_menu_visit);
        }
        // automationsLabel is already known for certain whenever this
        // renders at all (unlike issues' own marketplaceInfo below, which
        // can still be mid-flight the first time its own menu item
        // exists): repoLinks.automations only ever comes from spookInfo
        // above, resolved as one single object, count included, well
        // before the menu-building code even runs. First, ahead of
        // repository/about: the one in-app link among these three (every
        // other item here opens an external page), and the one most
        // people actually want first for a Spook blueprint entity.
        if (repoLinks.automations) addMenuLink("automations", repoLinks.automationsIcon, repoLinks.automationsLabel);
        if (repoLinks.repository) addMenuLink("repository", "mdi:github", tr.dialog_menu_repository);
        if (repoLinks.about) addMenuLink("about", "mdi:information-outline", tr.dialog_menu_about);
        if (repoLinks.issues) {
          // The open-issue count, when Marketplace's own real repository
          // info has already resolved it (marketplaceInfo, see this
          // method's own top comment). null/undefined (still resolving,
          // or not a Marketplace repository at all) keeps the plain,
          // countless label instead. Captured into the outer
          // issuesMenuItemEl either way, so a count that resolves after
          // this item already exists can still reach it in place.
          const issueCount = marketplaceInfo && marketplaceInfo.issues;
          issuesMenuItemEl = addMenuLink("issues", "mdi:bug", issueCount != null ? tr.dialog_menu_issue_tracker_count(issueCount) : tr.dialog_menu_issue_tracker);
        }
        // wa-select, not a click listener on each item: same real event
        // (confirmed against ha-dropdown.ts) the toolbar's own overflow
        // menu already relies on, see _ensureShell's own matching comment.
        // configuration._navigate's or window.open's, between the two,
        // keyed on configuration.inApp (a homeassistant:// deep link vs. a
        // plain external URL, e.g. an ESPHome device's own local web
        // server, see _repoMenuLinks's own top comment). repository/issues
        // are always a real external github.com URL.
        repoMenu.addEventListener("wa-select", (e) => {
          const value = e.detail.item.value;
          if (value === "configuration" && repoLinks.configuration) {
            if (repoLinks.configuration.inApp) this._navigate(repoLinks.configuration.href);
            else window.open(repoLinks.configuration.href, "_blank", "noopener");
          } else if (value === "automations" && repoLinks.automations) {
            // An in-app HA path (/config/automation|script/dashboard?...),
            // not an external URL, same treatment as configuration's own
            // inApp branch above, see _repoMenuLinks's own top comment.
            this._navigate(repoLinks.automations);
          } else if (repoLinks[value]) {
            window.open(repoLinks[value], "_blank", "noopener");
          }
        });
        // _ensureShell's own `dialog.addEventListener("closed", ...)` has
        // no target check, so this dropdown's own "closed" event bubbles
        // straight through into it. That alone doesn't explain the
        // reported scroll-jump (it fires on close, after the jump already
        // happened), but it's still a real gap matching
        // ha-more-info-dialog.ts's own @closed=${stopPropagation} on both
        // its header dropdowns, so it's stopped here too.
        //
        // The actual cause, only on the narrow-viewport ha-bottom-sheet
        // variant: ha-bottom-sheet.ts's own wa-drawer listens for "wa-show"
        // with no event.target/eventPhase check (its sibling _handleHide
        // guards with `ev.eventPhase !== Event.AT_TARGET`, _handleShow
        // doesn't). This dropdown's slotted content is a real
        // composed-tree descendant of that same wa-drawer, so its own
        // "wa-show" (bubbling+composed) reaches that unguarded handler,
        // which re-runs its own open bookkeeping and focuses its autofocus
        // element, and that focus() call is what scrolls the sheet's
        // content back to the top. Never reached on desktop, since
        // ha-dialog's own wrapper isn't a wa-drawer. A real HA Core gap,
        // not fixable from here, so this just stops this dropdown's own
        // "wa-show"/"wa-after-show" from reaching it at all.
        ["closed", "wa-show", "wa-after-show"].forEach((evt) => repoMenu.addEventListener(evt, (e) => e.stopPropagation()));
        dialog.appendChild(repoMenu);
      }
    }
    // Declared outside the `if` below, because applyDialogScroll further down
    // reads it whether or not the dialog has history entries.
    let defaultExpandedCardEl = null;
    // Resolves once the default-expanded card's release notes have finished
    // loading (see the promise ensureReleaseNotesSection returns). Starts
    // resolved, because most opens have nothing to wait for (no entries, or
    // the notes were already available). A long fetch changes the card's
    // height when it lands, so scrolling before then can leave it
    // mispositioned.
    let defaultExpandedReadyPromise = Promise.resolve();
    if (entries.length) {
      // A divider between whatever renders above (the Community section or the
      // changelog block) and the "History" heading. Only when something
      // rendered above (showPendingUpdate): in a History-only dialog nothing
      // sits between .dialog-header, which is its own bordered box, and here,
      // so the divider would be a redundant second boundary.
      if (showPendingUpdate) body.appendChild(document.createElement("hr"));
      const historyHeading = document.createElement("h3");
      historyHeading.textContent = tr.dialog_history_heading;
      body.appendChild(historyHeading);

      // An ha-card per entry rather than a plain <ul>, the same outlined card
      // as the Settings tab, read top to bottom as a timeline (newest first,
      // like the log). Each card is clickable when there is somewhere to go
      // (release notes to expand, or a release page). Only the version jump,
      // time and auto or manual pill are always visible; the card opens to
      // show details.
      //
      // At most one entry starts expanded. When opened for a specific entry
      // (historyEntry, from the History tab): that one, matched by
      // installed_at and to_version rather than identity, because
      // _afterDialogAction reloads this._installLog (new objects) before
      // reopening with the old historyEntry, so `===` would fail. Otherwise
      // the most recent entry (entries[0]; this._installLog is newest first,
      // see _loadAll's .slice().reverse()), but only when there is no pending
      // update (`u`) already drawing attention, so opening from the Updates
      // tab or a rollout-queue row (both have `u`) doesn't also expand
      // History. `-1` never matches an `index`, so every card stays collapsed
      // then. _afterDialogAction re-evaluates `u` each time, so once an
      // install finishes and `u` is falsy, the newest entry (that install)
      // expands on the refreshed dialog without special handling.
      const defaultExpandIndex = (() => {
        if (historyEntry) {
          // If it isn't found because the backfill above hasn't resolved yet,
          // that backfill's .then() reopens this dialog once it does, so no
          // retry is needed here.
          const i = entries.findIndex(
            (e) => e.installed_at === historyEntry.installed_at && e.to_version === historyEntry.to_version
          );
          if (i !== -1) return i;
          return 0;
        }
        return u ? -1 : 0;
      })();

      const list = document.createElement("div");
      list.className = "dialog-history";
      // Set below once the matching entry's card is built; applyDialogScroll
      // uses it (defaultExpandedCardEl is declared above this `if`) to scroll
      // straight to it with a plain scrollIntoView. That is reliable now that
      // the real cause of the dialog's jank (the History tab's per-entry
      // ha-card count, see _buildHistoryList) is fixed.
      entries.forEach((entry, index) => {
        const card = document.createElement("ha-card");
        card.outlined = true;

        const content = document.createElement("div");
        content.className = "card-content dialog-history-card";

        const versionText = formatVersionJump(entry.from_version_display || entry.from_version, entry.to_version_display || entry.to_version, entry.from_version_real, entry.to_version_real);
        const whenText = relativeTime(tr, entry.installed_at);
        const pill = entry.auto_installed
          ? this._buildTimerPill({ icon: ICON_AUTO_DOWNLOAD, title: installMethodText(tr, entry) })
          : null;

        // Every entry expands the same way, whether it has release notes, only
        // a release_url, or neither, because the install method and timing are
        // worth showing even without a changelog, like the pending-update
        // dialog's plain fact rows.
        const row = document.createElement("ha-list-item-button");
        row.hasMeta = true;
        const headline = document.createElement("span");
        headline.slot = "headline";
        headline.textContent = versionText;
        row.appendChild(headline);
        const supporting = document.createElement("span");
        supporting.slot = "supporting-text";
        supporting.textContent = whenText;
        row.appendChild(supporting);
        const end = document.createElement("div");
        end.slot = "end";
        end.className = "row-end";
        if (pill) end.appendChild(pill);
        const isDefaultExpanded = index === defaultExpandIndex;
        if (isDefaultExpanded) defaultExpandedCardEl = card;
        const chevron = document.createElement("ha-svg-icon");
        chevron.path = ICON_CHEVRON_DOWN;
        chevron.className = "dialog-history-chevron";
        chevron.classList.toggle("open", isDefaultExpanded);
        end.appendChild(chevron);
        row.appendChild(end);
        content.appendChild(row);

        // Toggled by hand (not ha-expansion-panel's built-in toggle, see
        // ICON_CHEVRON_DOWN): just a hidden attribute and a rotated icon.
        // Collapsed by default, except the one entry defaultExpandIndex
        // picked.
        const expandWrap = document.createElement("div");
        expandWrap.className = "dialog-history-notes-wrap";
        expandWrap.hidden = !isDefaultExpanded;

        // The same buildKeyValueRows the pending-update section uses: plain
        // label and value rows. Two labels match the pending timeline's step
        // vocabulary: "Update available" (formerly "Available since") and
        // "Ready to update" (formerly "Announced"; announced_at is the same
        // fact the live timeline's done step 2 shows, see _buildTimeline, and
        // not "Auto-install", which means the execute_at countdown there).
        // Facts this entry doesn't have (available_since and announced_at are
        // null on a manual install or on older entries) are skipped rather
        // than shown as unknown.
        expandWrap.appendChild(
          buildKeyValueRows([
            [
              tr.dialog_timeline_update_available,
              entry.version_available_since || entry.available_since
                ? absoluteWhen(tr, entry.version_available_since || entry.available_since, this._hass)
                : null,
            ],
            [tr.group_ready, entry.announced_at ? absoluteWhen(tr, entry.announced_at, this._hass) : null],
            [tr.dialog_history_installed_at, absoluteWhen(tr, entry.installed_at, this._hass)],
            [tr.dialog_history_method_label, installMethodText(tr, entry)],
            // null (not false) on a manual install, because install_log.py's
            // backup_used is only certain for an auto-install (which always
            // requests a backup when supported); a manual install may have
            // gone through HA's own dialog and its checkbox, invisible to us,
            // so the row is left out instead of guessed. Also null for a real
            // false, because an entity that can't make a backup offers nothing
            // to act on, like other irrelevant facts left off this card.
            [tr.dialog_history_backup_label, entry.backup_used ? tr.dialog_history_backup_yes : null],
          ])
        );

        // Marks where the changelog and release-notes block starts, so the
        // lazily built Community section (see ensureCommunitySection) is
        // always inserted right before it, because votes rendered after long
        // release notes were easy to miss, while spotting a reported problem
        // before reading is the point. An empty comment node, not an element,
        // so nothing can be styled or matched by CSS.
        const changelogAnchor = document.createComment("changelog");
        expandWrap.appendChild(changelogAnchor);

        // No release_summary fallback here, unlike the pending-update section
        // which reads it live: for a HACS entity (see HACS's update.py) that
        // attribute is `repository.pending_restart` rendered as an HTML
        // snippet, true only between an install and the next restart.
        // install_log.py's _on_install freezes it at install time, when it is
        // almost always still true, so History showed a permanent "Restart of
        // Home Assistant required" alert. release_notes (the durable
        // changelog) has no such problem and stays. The release_url link
        // renders as part of this section (see buildReleaseUrlLinkRow), so
        // without notes it still sits under the "Release notes" heading.
        // entry.release_notes is normally used as is, except when HACS's
        // compile is anchored to the wrong end entirely (imprecise scoping is
        // handled by insertReleaseNotesSection's trim step). HACS's
        // async_release_notes() ("Compile release notes from installed version
        // up to the latest") has no concept of a downgrade: it always walks
        // from what it considers latest down to installed_version, so for a
        // downgrade (7.1.10 -> 7.1.9) it returns notes for different, newer
        // versions, with from_version's heading at the top and to_version's
        // never included (the loop stops at that tag before appending it).
        // Detected like the trim step finds headings: from_version's heading
        // present and to_version's absent is specific to this failure and
        // doesn't match a normal upgrade, whose compiled range never includes
        // from_version's heading (see _findChangelogHeadingIndex).
        const releaseNotesLooksWrongForThisJump =
          !!entry.release_notes &&
          _findChangelogHeadingIndex(entry.release_notes, entry.from_version) != null &&
          _findChangelogHeadingIndex(entry.release_notes, entry.to_version) == null;
        // The same last-resort GitHub fallback as the pending-update section
        // (_fetchGithubReleaseNotesFallback), because entry.release_notes is
        // only install_log.py's snapshot of the entity's release_notes or
        // release_summary at install time, which HACS entities often lack (see
        // that method) or get wrong (releaseNotesLooksWrongForThisJump).
        //
        // Lazy, like ensureCommunitySection below, because fetching for every
        // entry without notes in this forEach meant N live requests per dialog
        // open, mostly for entries nobody expands.
        //
        // The branch that already has good text (no fetch needed) is lazy too,
        // because decorating long stored notes (trimming, heading matching,
        // markdown rendering in insertReleaseNotesSection and
        // _appendUpstreamReleaseNotes) costs time proportional to the text,
        // fetch or not; doing it for every collapsed card made a History open
        // take 275ms of synchronous work. One rule for both cases: built once,
        // only when expanded. Returns a promise that resolves once this card's
        // release-notes section is built, including the async GitHub fallback
        // when taken, so the default-expanded card's scroll timing (see
        // defaultExpandedReadyPromise) isn't undone by a fetch that changes
        // the card's height. The promise itself is cached (not only
        // releaseNotesSectionBuilt), so a second call (the row's expand toggle
        // below) returns the same promise instead of `undefined`.
        let releaseNotesSectionPromise = null;
        const ensureReleaseNotesSection = () => {
          if (releaseNotesSectionPromise) return releaseNotesSectionPromise;
          if (entry.release_notes && !releaseNotesLooksWrongForThisJump) {
            // No download count here, unlike the pending-update section below:
            // marketplaceInfo.downloads is the repository's all-time total,
            // not per version, and this card is about a past version
            // (entry.to_version), almost never the current latest. _display
            // with a raw fallback, like formatVersionJump's callers; see the
            // pending-update call of insertReleaseNotesSection for why raw
            // versions aren't enough for a known add-on (Scrypted's Docker tag
            // suffix).
            insertReleaseNotesSection(
              expandWrap, null, tr, entry.release_notes, entry.release_url,
              entry.from_version_display || entry.from_version, entry.to_version_display || entry.to_version,
              null, undefined
            );
            this._appendUpstreamReleaseNotes(
              expandWrap, null, tr, entry.release_notes, entry.release_url,
              entry.from_version_display || entry.from_version, entry.to_version_display || entry.to_version
            );
            releaseNotesSectionPromise = Promise.resolve();
            return releaseNotesSectionPromise;
          }
          if (!entry.release_url) {
            releaseNotesSectionPromise = Promise.resolve();
            return releaseNotesSectionPromise;
          }
          // The same "reserve the space instead of a sudden gap" treatment as
          // the pending-update notes (see buildReleaseNotesLoader), because
          // even though this is only fetched once expanded, the fetch can take
          // a moment after the click.
          const loader = buildReleaseNotesLoader();
          expandWrap.insertBefore(loader, changelogAnchor.nextSibling);
          // The same fromVersion and toVersion range for Core as for any other
          // entity; see the pending-update section's comment on this call.
          releaseNotesSectionPromise = this._fetchGithubReleaseNotesFallback(
            entry.release_url,
            entry.from_version_display || entry.from_version,
            entry.to_version_display || entry.to_version,
            entry.entity_id
          ).then(async ({ notes, correctedUrl, owner, repo }) => {
            // Link override for known blog projects only; see
            // _fetchBlogAnnouncement. Gated on owner and repo (this
            // release_url's GitHub identity) rather than entity_id, because
            // there is no fixed set of ESPHome device entity_ids (see
            // hacs_identity.py's _ESPHOME_CHANGELOG_URL_RE). entry.to_version
            // rather than from_version, because the announcement describes
            // what was installed, like entry.release_url. No intro override: a
            // .0 release in `notes` already carries its intro, embedded
            // server-side (see websocket_api.py's _async_blog_aware_section).
            //
            // Checked client-side before calling _fetchBlogAnnouncement: its
            // backend handler already returns "nothing to override" for
            // unknown projects, but skipping the round trip for nearly every
            // entry avoids a useless websocket call on every History expand.
            let linkUrl = correctedUrl;
            if (_BLOG_ANNOUNCEMENT_PROJECTS.has(`${owner}/${repo}`)) {
              const announcement = await this._fetchBlogAnnouncement(owner, repo, entry.to_version);
              linkUrl = announcement.url || correctedUrl;
            }
            loader.remove();
            if (isDialogStale()) return;
            // changelogAnchor.nextSibling is read here rather than earlier, so
            // anything that landed after changelogAnchor in the meantime (such
            // as the Community section) stays put now that the loader above
            // has removed itself. Captured once in a local rather than read
            // again for _appendUpstreamReleaseNotes below, because
            // insertReleaseNotesSection's insertions moved things, and a fresh
            // read would find its just-inserted <hr> instead of the original
            // insertion point.
            const insertionPoint = changelogAnchor.nextSibling;
            // No download count here either, and _display with a raw fallback,
            // for the same reasons as this card's other
            // insertReleaseNotesSection call above.
            insertReleaseNotesSection(
              expandWrap, insertionPoint, tr, notes, entry.release_url,
              entry.from_version_display || entry.from_version, entry.to_version_display || entry.to_version,
              linkUrl, undefined
            );
            if (notes) {
              this._appendUpstreamReleaseNotes(
                expandWrap, insertionPoint, tr, notes, entry.release_url,
                entry.from_version_display || entry.from_version, entry.to_version_display || entry.to_version
              );
            }
          });
          return releaseNotesSectionPromise;
        };

        // Built lazily, once, the first time this entry's card is expanded,
        // rather than for every entry on open, because websocket_api.py's
        // verdict_for_version handler is deliberately uncached (see its
        // docstring), and building it for every entry would turn one open into
        // N live requests. Always Journey B (allowHealthy=true), because every
        // entry here is installed. Never rebuilt; collapsing and expanding
        // again only hides and shows it.
        let entryCommunitySection = null;
        const ensureCommunitySection = () => {
          if (entryCommunitySection) return;
          entryCommunitySection = this._buildCommunitySection(
            tr, entityId, entry.from_version, entry.to_version, true, isDialogStale
          );
          // Inserted right before changelogAnchor rather than at the end, so
          // it sits between the facts above and the release notes below
          // however long they are (see changelogAnchor). No extra <hr> before
          // it, because _buildCommunitySection adds its own leading divider.
          // No trailing <hr> either, because the release-notes section
          // (insertReleaseNotesSection) adds its own leading <hr> whenever it
          // has content (sync and async paths), and a second one duplicated
          // it. That also covers an entry.release_url whose fallback finds no
          // notes, which used to get a divider with nothing below it.
          if (entryCommunitySection) {
            expandWrap.insertBefore(entryCommunitySection, changelogAnchor);
          }
        };
        if (isDefaultExpanded) {
          ensureCommunitySection();
          defaultExpandedReadyPromise = ensureReleaseNotesSection();
        }

        content.appendChild(expandWrap);
        row.addEventListener("click", () => {
          expandWrap.hidden = !expandWrap.hidden;
          chevron.classList.toggle("open", !expandWrap.hidden);
          if (!expandWrap.hidden) {
            ensureCommunitySection();
            ensureReleaseNotesSection();
          }
        });

        card.appendChild(content);
        list.appendChild(card);
      });
      body.appendChild(list);
    }

    dialog.appendChild(body);

    // slot="footer", the dialog's real footer (ha-dialog and ha-bottom-sheet's
    // WebAwesome-based ::slotted([slot="footer"]) already gives it flex, gap
    // and padding), not an unslotted div: a sticky unslotted div landed inside
    // the scrollable body, which broke scrolling and cramped the buttons.
    // update.clear_skipped is the same service HA's dialog calls
    // (update/services.yaml). Skip is plain (secondary); Open update is the
    // one filled (primary) action when it is the recommended next step (see
    // canOpenUpdate). Unskip lives on the timeline's step 2 for a skipped
    // entity (see _buildTimeline), because a button belongs on the step it
    // unlocks, like Force ready.
    const actions = document.createElement("div");
    actions.slot = "footer";

    // Same showPendingUpdate guard as the body content above. Only shown in
    // response to our own community verdict: now that "Open update" gives
    // access to HA's own Skip, an unconditional Skip would just duplicate HA's
    // generic feature, so it earns its place as a reaction to a reported
    // problem with this jump. Not the same condition as the "held back" alert
    // (which also checks auto_install_excluded and trusted_vote), because
    // skipping is a personal decision regardless of auto-install: even an
    // always-manual Core, Supervisor or OS update, or one with a trusted
    // healthy override, can be worth skipping over a reported problem. Reuses
    // communityProblematicCount (hoisted near the top of this method with
    // heldBackByCommunity) instead of deriving
    // u.community_verdict.problematic_count again, so there is one fact rather
    // than two copies that could drift.
    const hasProblematicVote = communityProblematicCount > 0;
    if (showPendingUpdate && u.status !== "skipped" && hasProblematicVote) {
      const skipBtn = document.createElement("ha-progress-button");
      skipBtn.appearance = "plain";
      skipBtn.label = tr.dialog_skip;
      skipBtn.disabled = updateIsInstalling(this._dialogLastState);
      skipBtn.addEventListener("click", () =>
        _runProgressAction(skipBtn, async () => {
          // update_manager/skip rather than a plain hass.callService, because
          // this entity may already be auto-skipped by the hide_postponed
          // feature (staging_skip.py), where a bare update.skip is a no-op
          // (skipped_version already equals latest_version). The websocket
          // command first releases staging_skip.py's record, so this explicit
          // skip is reflected.
          await this._hass.callWS({ type: "update_manager/skip", entity_id: entityId });
          await this._afterDialogAction(entityId);
        })
      );
      actions.appendChild(skipBtn);
      this._dialogActionButtons.push(skipBtn);
    }

    // The primary action hands off to HA's own more-info-update dialog (its
    // Install button, live progress and backup checkbox) instead of imitating
    // it, because our copy added nothing and re-implementing it caused real
    // bugs (release_summary HTML rendered as text, a [hidden] specificity
    // bug). "Open update" only when there is a pending, installable update
    // (the old Install button's condition); otherwise (opened from the History
    // tab, or an update that can't be installed, such as manual-flash
    // firmware) it falls back to a generic "More info", because there is
    // nothing specific to open.
    //
    // Doesn't close this dialog first, so closing HA's dialog reveals this one
    // underneath instead of the bare Updates list.
    const canOpenUpdate = !!(showPendingUpdate && u.installable);
    const openBtn = document.createElement("ha-progress-button");
    if (canOpenUpdate) {
      // "accent" rather than "filled" for the primary look: in ha-button
      // "filled" uses the softer --wa-color-fill-normal and "accent" the
      // bolder --wa-color-fill-loud, meant for a page's one primary action;
      // "filled" looked pale and secondary. Only accent once the update is
      // ready: while waiting or skipped, the loudest button inviting a manual
      // install would undermine staging. Also plain rather than accent
      // whenever heldBackByCommunity, because a flagged "ready" update
      // otherwise had its loudest button inviting the manual install the
      // warning above discourages.
      openBtn.appearance = u.status === "ready" && !heldBackByCommunity ? "accent" : "plain";
      // Keeps the standard "Open update" label while queued or tier-waiting,
      // because the "waiting for X" fact is already in the status alert above.
      // Clickable either way on purpose: the staging status is already "ready"
      // whatever the queue or tier position (see rollout_manager.py), and
      // clicking through to HA's dialog (see the click handler below, also
      // reached for a tier-waiting entity) is an explicit choice to install
      // early, accepting whatever disruption or mesh-instability risk that
      // carries.
      openBtn.label = tr.dialog_open_update;
      openBtn.disabled = updateButtonIsDisabled(this._dialogLastState);
    } else {
      openBtn.appearance = "plain";
      openBtn.label = tr.dialog_more_info;
    }
    // Always opens HA's more-info dialog. A Zigbee rollout-group member not
    // yet queued used to install through update_manager/install directly to
    // keep rollout_manager.py's mesh pacing, which HA's dialog knows nothing
    // about. That narrow case now bypasses pacing like every other path
    // through HA's dialog, a deliberate tradeoff for one predictable button
    // behaviour everywhere.
    //
    // Doesn't close this dialog first: HA's more-info dialog opens on top, and
    // closing it reveals this one with whatever changed in the meantime.
    // this._dialogHandoffActive is a one-shot flag consumed by
    // _updateDialogProgress the first time it sees this; see that flag.
    openBtn.addEventListener("click", () => {
      this._dialogHandoffActive = true;
      this._openMoreInfo(entityId);
    });
    actions.appendChild(openBtn);

    dialog.appendChild(actions);

    // A remembered position (an actual previous scroll in this exact
    // dialog) always wins over scrolling to the default-expanded card --
    // only a genuinely fresh open (no remembered position at all yet)
    // jumps straight to it.
    const hasRememberedScroll = this._dialogScrollPositions.has(dialogScrollKey);
    // scrollToCard: only the "opened" listener's call passes true. The
    // synchronous call below (right after dialog.open=true, with nothing async
    // before it) only stamps out the reused element's stale scroll position
    // from its previous entity before anything paints, using a plain
    // el.scrollTop assignment that works even before the dialog is visible.
    // scrollIntoView needs committed layout and did nothing this early, so the
    // stale position stayed visible until the later "opened" correction,
    // bringing back the flash this call prevents.
    const applyDialogScroll = (el, scrollToCard, smooth) => {
      if (!el) return;
      if (scrollToCard && defaultExpandedCardEl && !hasRememberedScroll) {
        defaultExpandedCardEl.scrollIntoView({ block: "start", behavior: smooth ? "smooth" : "instant" });
      } else {
        el.scrollTop = restoreScrollTop;
      }
    };
    // Read back by _ensureShell's "opened" listener for its second restore;
    // see that listener for why it defers to this instead of keeping its own
    // copy of the decision.
    this._dialogApplyScroll = applyDialogScroll;
    // Read back by the same listener before it calls _dialogApplyScroll; see
    // defaultExpandedReadyPromise.
    this._dialogDefaultExpandedReady = defaultExpandedReadyPromise;
    // Read back by the same listener's deferred correction to tell a scroll it
    // caused itself (the guardLoop below, or this value already in place) from
    // a real user scroll while waiting on that promise; see that listener.
    this._dialogRestoreScrollTop = restoreScrollTop;

    // No deferred setTimeout or rAF before this point: the skipped entrance
    // animation from History was caused by too many ha-card and ha-list-base
    // elements on that tab (see _buildHistoryList), fixed there, so this open
    // needs no artificial delay, just like the Updates tab's open through the
    // same method.
    if (!isDialogStale()) {
      // Cleared here too, not only in the "opened" listener (see its comment
      // on the stray --dialog-transform and --dialog-transition inline style a
      // swipe-to-dismiss on ha-bottom-sheet leaves behind), because clearing
      // it only after opening let this reused element's entrance transition
      // play with the leftover value, so a History dialog closed by swiping
      // carried the residue into the next entrance and looked like a skipped
      // animation. Mobile only, because ha-bottom-sheet isn't used on desktop.
      // A no-op (bottomSheet is null) outside the mobile breakpoint, the same
      // guard as the "opened" listener.
      const bottomSheet = dialog.shadowRoot && dialog.shadowRoot.querySelector("ha-bottom-sheet");
      if (bottomSheet) {
        bottomSheet.style.removeProperty("--dialog-transform");
        bottomSheet.style.removeProperty("--dialog-transition");
      }
      if (!wasAlreadyOpen) {
        // A same-URL dummy history entry, the trick HA's dialog manager uses
        // (make-dialog-manager.ts's showDialog, history.pushState without
        // url), reimplemented because a custom panel can't reach that internal
        // module (see _navigate). umDialogOpen isn't one of HA's reserved
        // state keys (dialog, dialogData, opensDialog, see url-sync-mixin.ts's
        // _popstateChangeListener), so HA's global popstate listener ignores
        // this entry and it never collides with HA's own dialog-closing logic,
        // even with one of HA's dialogs (such as "more info" below) on top.
        history.pushState({ umDialogOpen: true }, "");
      }
      dialog.open = true;
      applyDialogScroll(this._dialogScrollContainer());
      // The synchronous reset above lands correctly (still correct when
      // "opened" fires), but ha-bottom-sheet's internal library (wa-drawer,
      // see the --dialog-transform comment above for its other quirk) then
      // writes this reused element's previous scrollTop back within a single
      // frame, before wa-after-show (sometimes before "opened"), so the stale
      // value painted for some frames before the "opened" listener's late
      // correction ran. Rather than guess another fixed delay against an
      // internal reset we can't see, this stamps the correct value back on
      // every frame until that correction takes over.
      if (this._dialogScrollGuardStop) this._dialogScrollGuardStop();
      let scrollGuardActive = true;
      this._dialogScrollGuardStop = () => {
        scrollGuardActive = false;
      };
      // Bounded by its own short, fixed deadline, not only by
      // runScrollRestore's call to _dialogScrollGuardStop (still a fast path),
      // because that correction waits on defaultExpandedReadyPromise, a real
      // fetch of this card's release notes. On a slow or cold fetch this loop
      // fought every manual scroll for as long as the fetch took, right when
      // the arriving notes made the dialog tall enough to scroll. The
      // wa-drawer reset it guards against settles within a frame of opening,
      // so 500ms is a generous margin for a slow device and far below a real
      // fetch.
      const guardDeadline = performance.now() + 500;
      // Resolved once rather than queried through two shadow roots on every
      // frame, because the reused dialog's container keeps its identity for
      // the life of this loop; re-resolved below only if it wasn't available
      // the first time (a safety net, since the synchronous reset above found
      // it in every observed run).
      let guardEl = this._dialogScrollContainer();
      const guardLoop = () => {
        if (!scrollGuardActive || performance.now() > guardDeadline) return;
        if (!guardEl) guardEl = this._dialogScrollContainer();
        if (guardEl && guardEl.scrollTop !== restoreScrollTop) guardEl.scrollTop = restoreScrollTop;
        requestAnimationFrame(guardLoop);
      };
      requestAnimationFrame(guardLoop);
    }
  }

  // Debounced instead of firing on every value-changed event, because
  // ha-form's number selector (wait_days, announce_hours) fires on every
  // keystroke, and saving mid-edit would recompute staging rules against a
  // half-typed number. Saves after 800ms without further edits.
  _scheduleAutosave() {
    clearTimeout(this._autosaveTimer);
    this._autosaveTimer = setTimeout(() => {
      this._autosaveTimer = null;
      this._saveSettingsNow();
    }, 800);
  }

  async _saveSettingsNow() {
    const settingsOnly = pickKnownSettings(this._formData);
    try {
      await this._hass.callWS({ type: "update_manager/save_settings", ...settingsOnly });
      this._settings = { ...settingsOnly };
      // _formData too, not just _settings: trusted_voters' own
      // normalization above (_normalizeTrustedVoterUsername) can change
      // what actually got saved from what the live widget still holds, and
      // _formData is never otherwise refreshed from _settings past the
      // very first load (see _loadAll's own `if (!this._formData)` guard).
      // Left stale, a picker modal reopened later would show the
      // unstripped text back, as if the normalization never happened.
      this._formData = { ...this._formData, ...settingsOnly };
      // Re-fetches Updates and History too, because new rules can change an
      // entity's ready or waiting verdict immediately (see coordinator.py's
      // async_update_rules). Doesn't re-render, because the Settings tab is
      // open and rebuilding its form mid-edit would drop focus and cursor
      // position.
      await this._loadAll();
      this._showToast(this._tr.settings_saved_toast);
    } catch (err) {
      this._showToast(describeLoadError(err));
    }
  }

  // A heading + a button showing how many entries are currently
  // configured, opening the real picker in its own modal (_openListModal).
  // No description span here on the page itself: that same text already
  // sits in the modal (passed through as `descriptionText` below),
  // showing it twice would be redundant. Originally built only for the
  // never/always auto-update pair (`key`/`otherKey` always the two
  // opposite sides of the same pair, excluded_entities vs.
  // whitelisted_entities, so an entity already on the other list can be
  // excluded from this one's own entity-selector picker), generalized to
  // also cover trusted_voters' own plain text-chip list. `schema`, when
  // given, overrides _openListModal's own entity-selector default
  // entirely; `otherKey` stays meaningless (and unused) for a
  // schema-driven caller. `countText` too, defaulting to
  // tr.entity_list_configured_count's own "N entities", wrong wording for
  // trusted_voters' own list of usernames, so that caller passes its own.
  _buildListSummary(tr, { key, otherKey, headingText, descriptionText, schema, countText = tr.entity_list_configured_count }) {
    const row = document.createElement("ha-settings-row");
    const heading = document.createElement("span");
    heading.slot = "heading";
    heading.textContent = headingText;
    row.appendChild(heading);
    const btn = document.createElement("ha-button");
    btn.appearance = "plain";
    btn.size = "s";
    // ha-settings-row's control slot has min-width: 0 without nowrap, so "3
    // entities" wrapped onto two lines in a narrow row; this keeps the
    // button's text on one line like other rows' controls.
    btn.className = "entity-list-count-btn";
    btn.textContent = countText((this._formData[key] || []).length);
    btn.addEventListener("click", () =>
      this._openListModal(tr, { key, otherKey, title: headingText, description: descriptionText, button: btn, schema, countText })
    );
    row.appendChild(btn);
    return row;
  }

  // The modal _buildListSummary's own button opens: a separate,
  // dedicated ha-dialog (not this panel's own this._dialogEl, which is
  // already heavily tied to one specific update entity's own detail view,
  // see _openDetailDialog) since this one is a plain, generic "pick some
  // things" form with nothing else going on. Appended directly to this
  // element's own shadow root, not into the regular content tree
  // _renderContent rebuilds, so a settings autosave triggered from inside
  // it (see the form's own value-changed below) can't ever yank it out
  // from under an open picker. `button` is only used to refresh its own
  // "N configured" label once this modal closes, not while it's still
  // open: re-rendering mid-pick would rebuild the selector underneath
  // the user's own in-progress interaction.
  _openListModal(tr, { key, otherKey, title, description, button, schema, countText }) {
    const modal = document.createElement("ha-dialog");
    modal.headerTitle = title;
    // Snapshot of this one field only, not the whole settings object.
    // Every other field autosaves independently of this modal (see
    // _buildSettingsCard's own comment); this is only ever about reverting
    // `key` itself if the modal closes without Save. Restored in the
    // "closed" listener below unless savedDraft ends up true.
    const originalValue = this._formData[key];
    let savedDraft = false;

    const desc = document.createElement("p");
    desc.className = "hint";
    desc.textContent = description;
    modal.appendChild(desc);

    const form = document.createElement("ha-form");
    // desc/form had no gap of their own (.hint's own margin is 0, see its
    // comment, and this modal's children sit in plain document order, no
    // .dialog-content-style flex gap here), reading as the add-username
    // control sitting right up against the helper text above it.
    form.className = "list-modal-form";
    form.hass = this._hass;
    // The never/always auto-update pair's own entity-selector shape stays
    // the default (no caller passes `schema` for those two). A
    // `schema`-passing caller (trusted_voters) wants its own, different
    // selector entirely, see _buildListSummary's own comment.
    form.schema = schema || [
      {
        name: key,
        selector: {
          entity: {
            multiple: true,
            filter: { domain: "update" },
            // Never both at once; see const.py's CONF_WHITELISTED_ENTITIES for
            // why this is prevented here instead of resolved by precedence
            // later.
            exclude_entities: this._formData[otherKey] || [],
          },
        },
      },
    ];
    form.data = this._formData;
    form.computeLabel = () => "";
    form.computeHelper = () => "";
    form.addEventListener("value-changed", (e) => {
      // `|| []`, like every other multiple:true entity or text selector here,
      // because ha-form emits null once the last chip is removed. Blank
      // entries (trusted_voters' text-chip "add" button fires this before any
      // typing) aren't filtered here but at save time (pickKnownSettings'
      // LIST_SETTINGS_FIELDS handling), or the add flow looks broken.
      const chosen = e.detail.value[key] || [];
      this._formData = { ...this._formData, [key]: chosen };
      form.data = this._formData;
      // No _scheduleAutosave() here anymore: the Save button below looked
      // like it deferred persisting until pressed, but every pick was
      // already autosaving itself in the background regardless, same as
      // before the button existed. A pick now only updates this local
      // draft; Save is what actually commits it (see its own comment
      // below).
    });
    modal.appendChild(form);

    // "Save", not the old "Close": more logical for a dialog than a bare
    // Close. Actually defers now too (see value-changed's own comment
    // above): this is the one thing in this modal that calls
    // _saveSettingsNow at all.
    const saveBtn = document.createElement("ha-button");
    saveBtn.slot = "footer";
    saveBtn.textContent = tr.save;
    saveBtn.addEventListener("click", () => {
      savedDraft = true;
      this._saveSettingsNow();
      modal.open = false;
    });
    modal.appendChild(saveBtn);

    modal.addEventListener("closed", () => {
      modal.remove();
      // Closed some other way (Escape/backdrop, never a Cancel button of
      // its own) without ever pressing Save: this field's own draft picks
      // must not linger in the live, shared this._formData for some
      // unrelated field's own later autosave to persist by accident.
      if (!savedDraft) this._formData = { ...this._formData, [key]: originalValue };
      // Refreshes only the count, not a full _renderContent, for the same
      // mid-edit focus reason as _saveSettingsNow's caller.
      button.textContent = countText((this._formData[key] || []).length);
    });

    this.shadowRoot.appendChild(modal);
    modal.open = true;
  }

  // A plain read-only modal for the AI safety check's reason text. The same
  // bare ha-dialog construction as _openListModal above, with simpler content
  // (no form or Save, only a close button) and nothing to revert on close.
  //
  // retryAction, when given (a failed check worth retrying, see
  // _buildTimeline's call site), adds a "Try again" button as body content
  // below the reason, not in the footer (Close's spot), because this is where
  // the raw provider error (such as a 503 "high demand") is shown.
  _openAiCheckReasonModal(tr, reason, retryAction) {
    const modal = document.createElement("ha-dialog");
    modal.headerTitle = tr.ai_safety_check_reason_title;
    const body = document.createElement("p");
    body.className = "hint";
    body.textContent = reason;
    modal.appendChild(body);
    if (retryAction) {
      // ha-progress-button with the same _runProgressAction idiom as every
      // action button in this dialog (see addAction), because closing the
      // modal on click while the retry ran in the background gave no sign of
      // progress and left the stale failure in the timeline. The backend call
      // is awaited throughout (see install_manager.py's async_retry_ai_check),
      // so the spinner stays as long as the check takes, and the modal only
      // closes once _afterDialogAction (inside retryAction) has rebuilt the
      // dialog with the result.
      const retryBtn = document.createElement("ha-progress-button");
      retryBtn.appearance = "filled";
      retryBtn.size = "s";
      retryBtn.className = "ai-check-retry-btn";
      retryBtn.label = tr.retry_ai_check;
      retryBtn.addEventListener("click", () =>
        _runProgressAction(retryBtn, async () => {
          await retryAction();
          modal.open = false;
        })
      );
      modal.appendChild(retryBtn);
    }
    const closeBtn = document.createElement("ha-button");
    closeBtn.slot = "footer";
    closeBtn.appearance = "outlined";
    closeBtn.textContent = tr.close;
    closeBtn.addEventListener("click", () => {
      modal.open = false;
    });
    modal.appendChild(closeBtn);
    modal.addEventListener("closed", () => modal.remove());
    this.shadowRoot.appendChild(modal);
    modal.open = true;
  }

  // Shared by every plain "label [+ description] + one ha-selector control"
  // row in General, Postponement and Auto-update below, which otherwise repeat
  // the same heading, description, selector, value-changed and autosave
  // wiring. The weekday schedule rows (_buildPostponementCard's
  // renderSchedule) don't use it, because they need a second control (the
  // remove button). disabled and disabledReason follow the convention of the
  // Lovelace cards' _mkFormRow: disabledReason replaces descriptionText while
  // disabled, control.disabled is set directly (ha-selector supports it), and
  // the row gets a shared dimmed, non-interactive class. Those cards rebuild
  // the whole form on every change; this one doesn't, so a caller that must
  // react live to another row's value re-applies this itself (see the AI
  // entity-picker row below). draft: the Notifications dialog's five toggle
  // rows (see _openNotificationsModal) use the same row shape but wait for the
  // dialog's Save button, like _openListModal's draft. They read and write a
  // local object instead of the shared this._formData, because edits there
  // could be persisted by an unrelated field's autosave timer while the modal
  // was open. slim: ha-settings-row's built-in [slim] attribute, for a tight
  // group of rows (the Notifications dialog's category rows, Auto-update's
  // size toggles). slim alone didn't close the visual gap, because
  // ha-selector-boolean.ts's shadow CSS hardcodes a 56px min-height on its
  // internal ha-switch with no CSS hook. So a slim boolean row renders a bare
  // <ha-switch> directly, the same element ha-selector-boolean wraps, without
  // that height; as a direct slotted child, ha-settings-row's
  // ::slotted(ha-switch) padding rule (zeroed by slim) applies too. Non-slim
  // boolean rows (the master switch, hide_postponed) keep ha-selector, so that
  // ::slotted padding doesn't appear where it was never accounted for.
  _buildSettingsRow(tr, { headingText, descriptionText, selector, key, coerce = (v) => v, disabled = false, disabledReason = null, draft = null, slim = false }) {
    const row = document.createElement("ha-settings-row");
    row.slim = slim;
    row.classList.toggle("settings-row-disabled", disabled);
    const heading = document.createElement("span");
    heading.slot = "heading";
    heading.textContent = headingText;
    row.appendChild(heading);
    const descriptionEl = document.createElement("span");
    descriptionEl.slot = "description";
    descriptionEl.textContent = disabled ? disabledReason : descriptionText;
    if (descriptionEl.textContent) row.appendChild(descriptionEl);
    const store = draft || this._formData;
    if (selector.boolean && slim) {
      const switchEl = document.createElement("ha-switch");
      switchEl.checked = coerce(store[key]);
      switchEl.disabled = disabled;
      switchEl.addEventListener("change", (e) => {
        const value = e.target.checked;
        if (draft) {
          draft[key] = value;
        } else {
          this._formData = { ...this._formData, [key]: value };
        }
        if (!draft) this._scheduleAutosave();
      });
      row.appendChild(switchEl);
      return row;
    }
    const control = document.createElement("ha-selector");
    control.hass = this._hass;
    control.selector = selector;
    // ha-input always renders a hint-line slot and only collapses it
    // ("hint-hidden") when there is no hint and required is false, among other
    // conditions, and ha-selector's required defaults to true. Nothing built
    // through this helper is required in the HTML-validation sense (a value or
    // default is always in _formData), so this is safe everywhere.
    control.required = false;
    control.disabled = disabled;
    control.value = coerce(store[key]);
    control.addEventListener("value-changed", (e) => {
      // undefined -> null, because a clearable single entity selector (the AI
      // safety check row) fires value-changed with detail.value undefined when
      // cleared. The key stays in _formData and pickKnownSettings, but
      // JSON.stringify drops undefined values when callWS serialises the
      // payload, so the schema saw the key missing and rejected it ("required
      // key not provided") although None is accepted. Normalised here, where
      // every field's value-changed passes, instead of in each call site.
      const value = e.detail.value === undefined ? null : e.detail.value;
      if (draft) {
        draft[key] = value;
      } else {
        this._formData = { ...this._formData, [key]: value };
      }
      control.value = value;
      if (!draft) this._scheduleAutosave();
    });
    row.appendChild(control);
    return row;
  }

  // "General": only the master pause switch (const.py's CONF_ENABLED). "Hide
  // postponed updates" lives in "Postponement", because it is about postponed
  // updates, not general behaviour. The master switch is one ha-settings-row
  // (heading, full explanation, switch), the shape every setting on this page
  // uses, like the "Number format" row on /profile/general. ha-settings-row.ts
  // is HA's established component for "label + description + arbitrary end
  // control". Two differences from ha-row-item matter: its supporting text
  // wraps (`.secondary { white-space: normal }`, where ha-row-item is nowrap),
  // so the helper text fits in the row, and its content slot has real padding
  // (--settings-row-content-padding-block, 16px top and bottom), which a
  // full-height ha-input (56px plus 8px bottom padding) needs to not look
  // cramped next to two lines of text. "General" has a plain card header like
  // every other card; the brand logo sits in a page-level header above all
  // cards (_buildPageHeader), like HA's
  // /config/integrations/integration/<domain> page. The master switch keeps
  // its own outlined sub-row (.general-enabled-row) to stand apart from the
  // size explanation below it in the same card. Postponement's wait_days and
  // Auto-update's auto_install toggle depend on the size concept too, but it
  // is read early, when someone is getting oriented, so it gets top billing. A
  // plain <ul> for the size explanations looked inconsistent with the other
  // cards' rows; .size-examples only uses custom bullets for the short
  // version-jump examples, under each size's lead sentence.
  _buildGeneralCard(tr) {
    const card = document.createElement("ha-card");
    card.outlined = true;
    card.header = tr.enabled_section_title;

    const body = document.createElement("div");
    body.className = "card-content";

    // A fixed sentence describing what the switch does read oddly while it was
    // off, so enabledDescription picks field_enabled_helper_on or _off for the
    // current state, live. _buildSettingsRow only wires value-changed to
    // this._formData and autosave, and _saveSettingsNow never re-renders the
    // Settings tab (that would drop focus from a field mid-edit), so this
    // needs its own second listener on the control.
    const enabledDescription = (enabled) => (enabled ? tr.field_enabled_helper_on : tr.field_enabled_helper_off);
    const enabledRow = this._buildSettingsRow(tr, {
      headingText: tr.field_enabled,
      descriptionText: enabledDescription(!!this._formData.enabled),
      selector: { boolean: {} },
      key: "enabled",
      coerce: (v) => !!v,
    });
    enabledRow.classList.add("general-enabled-row");
    const enabledDescriptionEl = enabledRow.querySelector('span[slot="description"]');
    const enabledControlEl = enabledRow.querySelector("ha-selector");
    if (enabledDescriptionEl && enabledControlEl) {
      enabledControlEl.addEventListener("value-changed", (e) => {
        enabledDescriptionEl.textContent = enabledDescription(!!e.detail.value);
      });
    }
    body.appendChild(enabledRow);

    const sizesIntro = document.createElement("p");
    sizesIntro.className = "section-intro subsection-gap";
    sizesIntro.textContent = tr.sizes_intro_lead;
    body.appendChild(sizesIntro);

    // Each size in two compact lines: label and lead share one line
    // (.size-row), and the examples follow on a smaller secondary-coloured
    // line (.size-examples-line, middot-separated). Grouped in its own sub-div
    // rather than appended to .card-content, whose generic 16px top margin
    // would separate a size's two lines as much as one size from the next.
    const sizesGroup = document.createElement("div");
    sizesGroup.className = "sizes-group";
    for (const size of SIZES) {
      const sizeBlock = document.createElement("div");
      sizeBlock.className = "size-block";
      const row = document.createElement("p");
      row.className = "size-row";
      // .subsection-label reused inline (font-size: inherit scales it to
      // .size-row's smaller size, see that rule), the same class
      // Postponement's and Auto-update's group headings use, so it reads as a
      // heading rather than body text.
      const label = document.createElement("span");
      label.className = "subsection-label";
      label.textContent = tr[`size_${size}_short`];
      row.appendChild(label);
      row.appendChild(document.createTextNode(" " + tr[`size_${size}_lead`]));
      sizeBlock.appendChild(row);
      const examplesLine = document.createElement("p");
      examplesLine.className = "size-examples-line";
      examplesLine.textContent = tr[`size_${size}_examples`]().join(" · ");
      sizeBlock.appendChild(examplesLine);
      sizesGroup.appendChild(sizeBlock);
    }
    body.appendChild(sizesGroup);

    card.appendChild(body);
    return card;
  }

  // Only the logo, centred, without title or version text: the wide
  // icon-and-wordmark logo.png (not icon.png) already carries the name, and
  // the version is at the bottom of this page (_buildVersionLink).
  _buildPageHeader() {
    const header = document.createElement("div");
    header.className = "page-header";
    const logo = document.createElement("img");
    logo.className = "page-header-logo";
    logo.src = "/update_manager_brand/logo.png";
    logo.alt = this._tr.field_enabled;
    header.appendChild(logo);
    return header;
  }

  // ha-card and ha-progress-button, the same building blocks (and
  // .card-content and .card-actions convention) as /config/general's settings
  // cards, so this feels HA-native. Two cards rather than one long one:
  // "Update rules" (the per-size wait and auto-install rules) and
  // "Auto-install" (announcement and always-manual entities) are different
  // concerns, and splitting them keeps the possibly long always-manual list
  // from pushing the announcement setting down. Both write into the same
  // this._formData and save as one payload.
  _buildSettingsCard() {
    const tr = this._tr;
    const wrap = document.createElement("div");
    wrap.className = "settings-cards";

    // Above every card rather than inside the first, like HA's
    // /config/integrations/integration/<domain> page puts its logo above its
    // cards, reduced to just the centred logo (see _buildPageHeader). Same
    // 600px max-width column as the cards (see .settings-cards .page-header,
    // which shares .settings-cards ha-card's values).
    wrap.appendChild(this._buildPageHeader());

    // First card: the settings that apply regardless of size, plus the size
    // explanations; see _buildGeneralCard for why both live here.
    wrap.appendChild(this._buildGeneralCard(tr));

    wrap.appendChild(this._buildPostponementCard(tr));
    // Always rendered, not only once some size's auto_install toggle is on,
    // because the trusted-voter override in this card (see
    // _buildAutoInstallCard) works independently of any size toggle.
    wrap.appendChild(this._buildAutoInstallCard(tr));
    // No Save button: every field autosaves (debounced, see
    // _scheduleAutosave), so a separate button added nothing.

    // Its own small card, not folded into Auto-update above: 10 toggles
    // across 5 categories is its own self-contained concern, opened in a
    // dialog rather than shown inline (same "compact row + modal" shape as
    // _buildListSummary above, see _openNotificationsModal).
    wrap.appendChild(this._buildNotificationsCard(tr));

    wrap.appendChild(this._buildCommunityCard(tr));

    // Always last, below every card: the same versioned GitHub link the
    // sibling Lovelace cards put at the bottom of their editor ("Slideshow
    // Card vX.Y.Z"). A row rather than just the link, with "Copy settings" to
    // its left, so both sit where someone scrolling to the bottom of Settings
    // looks.
    wrap.appendChild(this._buildSettingsFooter(tr));

    return wrap;
  }

  _buildSettingsFooter(tr) {
    const footer = document.createElement("div");
    footer.className = "settings-footer";

    // A plain <button> rather than ha-button, because this debug aid shouldn't
    // stand out next to the version link; it gets the same muted treatment
    // instead of a call-to-action's weight.
    const copyBtn = document.createElement("button");
    copyBtn.type = "button";
    copyBtn.className = "version-link settings-footer-copy-btn";
    copyBtn.textContent = tr.copy_settings_button;
    copyBtn.addEventListener("click", () => this._copySettingsToClipboard(tr));
    footer.appendChild(copyBtn);

    const separator = document.createElement("span");
    separator.className = "settings-footer-separator";
    separator.textContent = "·";
    footer.appendChild(separator);

    footer.appendChild(this._buildVersionLink());
    return footer;
  }

  // For pasting into a GitHub issue, saving the usual round trip of settings
  // questions in a bug report. Plain pickKnownSettings (the same filtered
  // shape save_settings sends) rather than a hand-built shape, so there is no
  // second form to keep in sync, and it is what a later "paste to import"
  // would read. No access token (that lives only in github_auth_manager, never
  // in entry.options or _formData), only the linked username, which is useful
  // in a bug report (an expired link still counts as linked, as on the
  // Settings card).
  //
  // this._linkedGithubUsername is read directly rather than through a fresh
  // update_manager/github_link_status call, because Safari (the Companion App
  // webview and mobile Safari) is stricter than Chrome about what still counts
  // as a trusted user gesture, and even one fast await before the clipboard
  // call lost it. Nothing async runs before _copyTextToClipboard, which is the
  // only await in the chain; _buildCommunityCard's renderLinked,
  // renderNotLinked and renderExpired keep the field up to date.
  async _copySettingsToClipboard(tr) {
    const settings = pickKnownSettings(this._formData);
    const payload = { ...settings, github_username: this._linkedGithubUsername || null };
    try {
      await _copyTextToClipboard(JSON.stringify(payload, null, 2));
      this._showToast(tr.copy_settings_toast);
    } catch (err) {
      // Logged as well as toasted, because a generic "couldn't copy" toast
      // gave no clue why. The log says what the browser or webview actually
      // did (navigator.clipboard missing, writeText's rejection reason, or
      // execCommand returning false), visible in the console for whoever
      // debugs it.
      console.error("Update Manager: couldn't copy settings to clipboard", err);
      this._showToast(tr.copy_settings_failed_toast);
    }
  }

  _buildVersionLink() {
    const link = document.createElement("a");
    link.href = "https://github.com/HA-Update-Manager/ha-update-manager";
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.className = "version-link";
    const version = this._panel && this._panel.config && this._panel.config.integration_version;
    link.textContent = version ? `Update Manager v${version}` : "Update Manager";
    return link;
  }

  // "Notifications": Sidebar toggles for 5 categories (install_manager.py's
  // and rollout_manager.py's self._notify_settings), plus a pointer to the
  // separate mobile-app blueprint. Activity logging always happens and isn't
  // configurable here (see notification_dispatcher.py). Its own small card
  // rather than a row in Auto-update, because it is a self-contained concern.
  _buildNotificationsCard(tr) {
    const card = document.createElement("ha-card");
    card.outlined = true;
    card.header = tr.notifications_section_title;

    const body = document.createElement("div");
    body.className = "card-content";

    const row = document.createElement("ha-settings-row");
    const heading = document.createElement("span");
    heading.slot = "heading";
    heading.textContent = tr.notifications_section_desc;
    row.appendChild(heading);
    const configureBtn = document.createElement("ha-button");
    configureBtn.appearance = "plain";
    configureBtn.size = "s";
    configureBtn.textContent = tr.notifications_configure_button;
    configureBtn.addEventListener("click", () => this._openNotificationsModal(tr));
    row.appendChild(configureBtn);
    body.appendChild(row);

    card.appendChild(body);
    return card;
  }

  // The modal opened by _buildNotificationsCard's Configure button, with the
  // same "dedicated ha-dialog, snapshot and revert unless Save" shape as
  // _openListModal, but with 5 boolean rows and a real Save button in the
  // footer (see _buildSettingsRow's draft parameter). All 5 keys live in a
  // local draft object while the modal is open, because writing into
  // this._formData left an unsaved toggle exposed to another field's autosave
  // timer; they are merged into this._formData only when Save is pressed.
  _openNotificationsModal(tr) {
    const modal = document.createElement("ha-dialog");
    modal.headerTitle = tr.notifications_section_title;

    const keys = NOTIFICATION_CATEGORIES.flatMap((c) => [c.sidebarKey, c.phoneKey]);
    const draft = Object.fromEntries(keys.map((key) => [key, this._formData[key]]));
    draft.notify_targets = this._formData.notify_targets || [];

    // .card-content, like every ha-card body on this page (see
    // _buildAutoInstallCard), reusing its 16px and 24px spacing.
    // .notifications-body tightens a category's label and description so they
    // read as one unit, like .field-label + .hint elsewhere; see that rule's
    // CSS comment.
    const body = document.createElement("div");
    body.className = "card-content notifications-body";

    // Hidden by default rather than absent: this migration notice is for
    // someone still on the old blueprint, so it is shown (as a warning
    // ha-alert, not a muted .hint) only once the lookup below finds an
    // automation using it.
    const blueprintAlert = document.createElement("ha-alert");
    blueprintAlert.alertType = "warning";
    blueprintAlert.style.display = "none";
    const blueprintAlertBody = document.createElement("span");
    blueprintAlert.appendChild(blueprintAlertBody);
    body.appendChild(blueprintAlert);
    const blueprintDivider = document.createElement("hr");
    blueprintDivider.className = "divider";
    blueprintDivider.style.display = "none";
    body.appendChild(blueprintDivider);

    this._hass
      .callWS({ type: "update_manager/notifications_blueprint_usage" })
      .then((result) => {
        if (!result || !result.usage_count) return;
        blueprintAlert.title = tr.notifications_blueprint_title_migrating;
        blueprintAlertBody.textContent = tr.notifications_blueprint_intro_migrating(result.usage_count);
        const editBtn = document.createElement("ha-button");
        editBtn.slot = "action";
        editBtn.textContent = tr.notifications_blueprint_edit_link;
        editBtn.addEventListener("click", () => this._navigate(result.list_url));
        blueprintAlert.appendChild(editBtn);
        blueprintAlert.style.display = "";
        blueprintDivider.style.display = "";
      })
      .catch(() => {});

    // The Phone targets field is always visible (unlike the migration alert
    // above), because every Phone toggle below depends on it. The same "known
    // options, custom value accepted" selector as ha-notify-dashboard's
    // mirror_dismiss_to field: both a notify entity and a legacy notify
    // service work (see notify_phone.py's is_notify_entity), and custom_value
    // accepts a target that hasn't registered yet (a phone about to be set
    // up).
    const targetsLabel = document.createElement("p");
    targetsLabel.className = "subsection-label subsection-gap";
    targetsLabel.textContent = tr.notifications_targets_title;
    body.appendChild(targetsLabel);
    const targetsHint = document.createElement("p");
    targetsHint.className = "hint";
    targetsHint.textContent = tr.notifications_targets_hint;
    body.appendChild(targetsHint);
    const targetsControl = document.createElement("ha-selector");
    targetsControl.hass = this._hass;
    targetsControl.required = false;
    targetsControl.selector = { select: { multiple: true, custom_value: true, mode: "dropdown", options: [] } };
    targetsControl.value = draft.notify_targets;
    targetsControl.addEventListener("value-changed", (e) => {
      draft.notify_targets = e.detail.value || [];
      targetsControl.value = draft.notify_targets;
    });
    body.appendChild(targetsControl);
    body.appendChild(document.createElement("hr")).className = "divider";

    this._hass
      .callWS({ type: "update_manager/notify_target_options" })
      .then((result) => {
        targetsControl.selector = {
          select: { multiple: true, custom_value: true, mode: "dropdown", options: (result && result.options) || [] },
        };
      })
      .catch(() => {});

    // One heading for the group of 5 categories below, like
    // _buildAutoInstallCard's Small, Medium and Large rows under one label. A
    // .subsection-label per category carries a group heading's weight (see
    // that class) and made all 5 read as separate sections; each category's
    // name is a normal-weight .field-label instead, one level below.
    const categoriesLabel = document.createElement("p");
    categoriesLabel.className = "subsection-label subsection-gap";
    categoriesLabel.textContent = tr.notifications_categories_label;
    body.appendChild(categoriesLabel);

    // A real grid with categories as rows and Phone and Sidebar as columns,
    // because per-category pairs of ha-settings-rows repeating "Phone" and
    // "Sidebar" five times didn't read as one shared axis. A column needs its
    // header only once. Not cramped on mobile, because only the label column
    // flexes; both switch columns keep a small fixed width.
    const grid = document.createElement("div");
    grid.className = "notif-grid";
    const cornerCell = document.createElement("span");
    grid.appendChild(cornerCell);
    const phoneHeader = document.createElement("span");
    phoneHeader.className = "notif-grid-col-header";
    phoneHeader.textContent = tr.notifications_channel_phone;
    grid.appendChild(phoneHeader);
    const sidebarHeader = document.createElement("span");
    sidebarHeader.className = "notif-grid-col-header";
    sidebarHeader.textContent = tr.notifications_channel_sidebar;
    grid.appendChild(sidebarHeader);

    const buildSwitchCell = (key) => {
      // A wrapping div is the grid cell rather than the ha-switch, because
      // ha-switch has a fixed intrinsic height, and centring it as a grid item
      // (align-items: center) shrinks its border box, leaving its
      // border-bottom higher than taller neighbouring cells. The div stretches
      // to the row's height like every other cell and centres the switch
      // inside.
      const cell = document.createElement("div");
      cell.className = "notif-grid-switch-cell";
      const switchEl = document.createElement("ha-switch");
      switchEl.checked = !!draft[key];
      switchEl.addEventListener("change", (e) => {
        draft[key] = e.target.checked;
      });
      cell.appendChild(switchEl);
      return cell;
    };
    NOTIFICATION_CATEGORIES.forEach((category) => {
      const labelCell = document.createElement("div");
      const label = document.createElement("p");
      label.className = "field-label";
      label.textContent = tr[category.labelKey];
      labelCell.appendChild(label);
      const desc = document.createElement("p");
      desc.className = "hint";
      desc.textContent = tr[category.descKey];
      labelCell.appendChild(desc);
      grid.appendChild(labelCell);
      grid.appendChild(buildSwitchCell(category.phoneKey));
      grid.appendChild(buildSwitchCell(category.sidebarKey));
    });
    body.appendChild(grid);
    modal.appendChild(body);

    const saveBtn = document.createElement("ha-button");
    saveBtn.slot = "footer";
    saveBtn.textContent = tr.save;
    saveBtn.addEventListener("click", () => {
      // Merged into the shared this._formData only here, not on every toggle;
      // see this method's comment above.
      this._formData = { ...this._formData, ...draft };
      this._saveSettingsNow();
      modal.open = false;
    });
    modal.appendChild(saveBtn);

    modal.addEventListener("closed", () => modal.remove());

    this.shadowRoot.appendChild(modal);
    modal.open = true;
  }

  // Account linking only: just "is a GitHub account linked or not", voting
  // itself lives elsewhere (the update detail dialog's own vote buttons,
  // see update_manager/vote below). Device Flow, not the usual
  // OAuth redirect: no client secret needed anywhere, matching this whole
  // feature's own "no hosted server" principle (see github_auth.py).
  // this._communityLinkPollTimer is cleared unconditionally
  // up front, not just on success/failure: rebuilding this card (a tab
  // switch, any other settings re-render) must never leave a previous
  // card's poll loop running detached in the background.
  _buildCommunityCard(tr) {
    if (this._communityLinkPollTimer) {
      clearInterval(this._communityLinkPollTimer);
      this._communityLinkPollTimer = null;
    }

    const card = document.createElement("ha-card");
    card.outlined = true;
    card.header = tr.community_section_title;

    const body = document.createElement("div");
    body.className = "card-content";

    const hint = document.createElement("p");
    hint.className = "section-intro";
    hint.textContent = tr.community_section_desc;
    body.appendChild(hint);

    const statusContainer = document.createElement("div");
    body.appendChild(statusContainer);
    card.appendChild(body);

    // Its own footer, a sibling of .card-content rather than nested in it,
    // like cloud-account-overview.ts's "Manage account" and "Sign out" buttons
    // (class="card-actions" directly under ha-card): ha-card's native styles
    // give a slotted ".card-actions" child a divider and padding.
    // Right-aligned, because this card shows one action at a time, so Unlink
    // reads as a distinct action rather than part of the "Linked as X" text.
    const actionsContainer = document.createElement("div");
    actionsContainer.className = "card-actions";
    card.appendChild(actionsContainer);

    const renderNotLinked = () => {
      // Kept in sync here, not fetched fresh at copy time: see
      // _copySettingsToClipboard's own comment for why that fetch has to
      // stay out of its own call path entirely.
      this._linkedGithubUsername = null;
      if (this._communityLinkPollTimer) {
        clearInterval(this._communityLinkPollTimer);
        this._communityLinkPollTimer = null;
      }
      // Restores the card's own original intro, in case renderLinked's
      // own swapped-in version (see its own comment) is still showing
      // from before an Unlink click reached this same, still-live card
      // instance without a full rebuild.
      hint.textContent = tr.community_section_desc;
      statusContainer.innerHTML = "";
      actionsContainer.innerHTML = "";
      const linkBtn = document.createElement("ha-progress-button");
      linkBtn.appearance = "filled";
      linkBtn.label = tr.community_link;
      linkBtn.addEventListener("click", () =>
        _runProgressAction(linkBtn, async () => {
          const result = await this._hass.callWS({ type: "update_manager/github_link_start" });
          renderPending(result);
        })
      );
      actionsContainer.appendChild(linkBtn);
    };

    const renderLinked = (username) => {
      this._linkedGithubUsername = username;
      // The card's intro (`hint`, in scope) otherwise kept saying "link your
      // GitHub account" after linking. renderNotLinked and renderExpired below
      // keep the original text, where that prompt is right.
      hint.textContent = tr.community_section_desc_linked;
      statusContainer.innerHTML = "";
      actionsContainer.innerHTML = "";
      const linkedText = document.createElement("p");
      // .field-label, not left unstyled: a bare <p> here keeps the
      // browser's own default paragraph margin, which is what was
      // leaving too much whitespace above the stats line below it.
      linkedText.className = "field-label";
      linkedText.textContent = tr.community_linked_as(username);
      statusContainer.appendChild(linkedText);
      // A small stats line from community-votes' analysis/voters.json, which
      // tracks this across the repo (a single static file without auth or API
      // rate limits, see voter_stats.py), with this username's entry picked
      // server-side. Resolved async and appended next to linkedText, never
      // replacing it, because the primary fact should be on screen immediately
      // (like the vote nudge). null when there is nothing to show (never
      // voted, or a fetch failure), and then no line at all, because "0 votes"
      // can't tell those apart.
      const generation = (this._voterStatsGeneration = (this._voterStatsGeneration || 0) + 1);
      this._hass.callWS({ type: "update_manager/voter_stats" }).then((stats) => {
        if (this._voterStatsGeneration !== generation || !statusContainer.isConnected) return;
        if (!stats || !stats.total_votes) return;
        const statsText = document.createElement("p");
        statsText.className = "hint";
        statsText.textContent = tr.voter_stats_summary(stats.total_votes);
        statusContainer.appendChild(statsText);
      });
      const unlinkBtn = document.createElement("ha-progress-button");
      unlinkBtn.appearance = "plain";
      unlinkBtn.label = tr.community_unlink;
      unlinkBtn.addEventListener("click", () =>
        _runProgressAction(unlinkBtn, async () => {
          await this._hass.callWS({ type: "update_manager/github_unlink" });
          renderNotLinked();
        })
      );
      actionsContainer.appendChild(unlinkBtn);
    };

    // Separate from renderLinked, because a refresh failure (see
    // github_auth.py's link_status) used to report plain "linked", so Settings
    // showed "Linked as X" with only Unlink and no way to fix it short of
    // unlinking and starting over. Re-link reuses the device-flow start and
    // poll of a fresh link (renderPending below), starting from
    // linked-but-broken.
    const renderExpired = (username) => {
      this._linkedGithubUsername = username;
      statusContainer.innerHTML = "";
      actionsContainer.innerHTML = "";
      const expiredText = document.createElement("p");
      expiredText.textContent = tr.community_link_expired_as(username);
      statusContainer.appendChild(expiredText);
      const relinkBtn = document.createElement("ha-progress-button");
      relinkBtn.appearance = "filled";
      relinkBtn.label = tr.community_relink;
      relinkBtn.addEventListener("click", () =>
        _runProgressAction(relinkBtn, async () => {
          const result = await this._hass.callWS({ type: "update_manager/github_link_start" });
          renderPending(result);
        })
      );
      actionsContainer.appendChild(relinkBtn);
      const unlinkBtn = document.createElement("ha-progress-button");
      unlinkBtn.appearance = "plain";
      unlinkBtn.label = tr.community_unlink;
      unlinkBtn.addEventListener("click", () =>
        _runProgressAction(unlinkBtn, async () => {
          await this._hass.callWS({ type: "update_manager/github_unlink" });
          renderNotLinked();
        })
      );
      actionsContainer.appendChild(unlinkBtn);
    };

    const renderPending = (result) => {
      statusContainer.innerHTML = "";
      actionsContainer.innerHTML = "";
      const instructions = document.createElement("p");
      instructions.textContent = tr.community_link_instructions;
      statusContainer.appendChild(instructions);

      const codeEl = document.createElement("p");
      codeEl.className = "community-link-code";
      codeEl.textContent = result.user_code;
      statusContainer.appendChild(codeEl);

      const link = document.createElement("a");
      link.href = result.verification_uri;
      link.target = "_blank";
      link.rel = "noreferrer";
      link.textContent = result.verification_uri;
      statusContainer.appendChild(link);

      const waiting = document.createElement("p");
      waiting.className = "hint";
      waiting.textContent = tr.community_link_waiting;
      statusContainer.appendChild(waiting);

      const deadline = Date.now() + result.expires_in * 1000;
      this._communityLinkPollTimer = setInterval(async () => {
        if (Date.now() > deadline) {
          renderNotLinked();
          this._showToast(tr.community_link_timed_out);
          return;
        }
        const status = await this._hass.callWS({ type: "update_manager/github_link_status" });
        if (status.status === "linked") {
          renderLinked(status.username);
        } else if (status.status === "failed") {
          renderNotLinked();
          this._showToast(tr.community_link_failed);
        }
      }, 3000);
    };

    this._hass.callWS({ type: "update_manager/github_link_status" }).then((status) => {
      if (status.status === "linked") renderLinked(status.username);
      else if (status.status === "expired") renderExpired(status.username);
      else renderNotLinked();
    });

    return card;
  }

  // The dialog's Community section: a compact verdict readout plus vote
  // controls for the (fromVersion, toVersion) jump the caller supplies. Only
  // called for Journey B (`allowHealthy=true`, an installed History entry's
  // jump, from that entry's expandable card, see the entries.forEach loop
  // below); Journey A (the current pending jump) has its equivalent on the
  // timeline (_buildTimeline's addCommunityDetail and addReportControls).
  // Returns null if either version is missing. Built as a standalone element
  // so the caller decides where it goes.
  //
  // Hidden until the identifiable check below resolves, so an unidentifiable
  // entity (such as a Zigbee update without release_url or recognised vendor
  // firmware) never flashes content it then hides.
  //
  // Renders from communityVerdictLines, the same per-direction sentence
  // builder as the timeline's addCommunityDetail, so History and pending
  // updates show identical content for the same facts.
  _buildCommunitySection(tr, entityId, fromVersion, toVersion, allowHealthy, isDialogStale) {
    if (!toVersion || !fromVersion) return null;

    const section = document.createElement("div");
    section.className = "dialog-community-section";
    section.hidden = true;
    section.appendChild(document.createElement("hr"));
    // A heading for this section and for the release notes, consistent with
    // the existing "History" heading.
    const heading = document.createElement("h3");
    heading.textContent = tr.dialog_community_heading;
    section.appendChild(heading);

    // The verdict rows share their own tight group, separate from the wider
    // gap to the action controls below, so the top reads as information and
    // the bottom as things you can do.
    const infoGroup = document.createElement("div");
    infoGroup.className = "dialog-community-info";
    section.appendChild(infoGroup);

    // Its own sibling group, not part of infoGroup: renderInfo rebuilds
    // infoGroup on every vote, but a vote never changes which other jumps
    // landed on this destination version (see below), so this is built once
    // after the initial fetch and never touched again.
    const otherJumpsGroup = document.createElement("div");
    otherJumpsGroup.className = "dialog-community-info";
    section.appendChild(otherJumpsGroup);

    const controlsContainer = document.createElement("div");
    controlsContainer.className = "dialog-vote";
    section.appendChild(controlsContainer);

    (async () => {
      let result;
      try {
        result = await this._hass.callWS({
          type: "update_manager/verdict_for_version",
          entity_id: entityId,
          version: toVersion,
        });
      } catch {
        return;
      }
      // Stale by the time it resolves (dialog closed, or reopened for another
      // entity); the same staleness guard as the release-notes fetch.
      if (isDialogStale() || !result.identifiable) return;
      section.hidden = false;

      const trustedUsernames = result.trusted_voters_matched || [];

      // Rebuilt in place (not a full dialog rebuild like the timeline's
      // applyLiveVerdict) on the initial resolve and after a vote in this
      // session, optimistically like the vote confirmation text, because
      // community-votes can take a moment to reflect a new vote, so a re-fetch
      // right after voting would often show the pre-vote picture.
      const renderInfo = (currentMyVerdict, currentReason, currentCounts) => {
        infoGroup.innerHTML = "";
        const plan = communityDetailPlan(
          tr, currentCounts, currentMyVerdict, currentReason, result.trusted_vote, trustedUsernames, result.problematic_reasons
        );
        if (!plan.lines.length) {
          const row = document.createElement("div");
          row.className = "dialog-community-verdict-line";
          row.title = tr.dialog_community_verdict_disclaimer;
          const span = document.createElement("span");
          span.textContent = tr.community_not_yet_rated;
          row.appendChild(span);
          infoGroup.appendChild(row);
        }
        // The same icon, colon and merged reason list layout as the timeline's
        // addCommunityDetail, sharing the whole loop
        // (renderCommunityVerdictLines), not just addDetailWithIcon, instead
        // of a separate, uncoloured version of the same facts.
        renderCommunityVerdictLines(infoGroup, tr, plan, tr.dialog_community_verdict_disclaimer);
      };

      // Other jumps landing on this destination version, if any, so the dialog
      // also shows how other jumps to this version were voted, with your own
      // jump's lines always first. Nothing at all when there are none yet;
      // this data is sparse early on, and an empty-state line would be noise.
      // Built once in its own sibling group (see otherJumpsGroup), not in
      // renderInfo, because a vote in this session never changes another
      // jump's counts.
      if (result.other_jumps && result.other_jumps.length) {
        const otherJumpsHeading = document.createElement("p");
        otherJumpsHeading.className = "hint";
        otherJumpsHeading.textContent = tr.community_other_jumps_heading;
        otherJumpsGroup.appendChild(otherJumpsHeading);
        result.other_jumps.forEach((jump) => {
          // Reuses verdictBadge (the exact same healthy/problematic-count
          // derivation the Updates-tab row's own pill already uses),
          // rather than re-deriving the icon/count/direction logic again.
          const badge = verdictBadge(tr, jump);
          if (badge) otherJumpsGroup.appendChild(buildVerdictLineRow(badge.icon, tr.community_other_jump_line(jump.from_version, badge.title)));
        });
      }
      const counts = result.verdict || { healthy_count: 0, problematic_count: 0 };
      renderInfo(result.my_verdict, result.my_reason, counts);

      const status = await this._hass.callWS({ type: "update_manager/github_link_status" });
      if (isDialogStale()) return;
      if (status.status !== "linked") {
        const prompt = document.createElement("p");
        prompt.className = "hint";
        prompt.textContent = tr.community_vote_link_prompt;
        controlsContainer.appendChild(prompt);
        return;
      }
      this._buildVoteControls(controlsContainer, tr, entityId, toVersion, allowHealthy, result.my_verdict, result.my_reason, (verdict, reason) => {
        // counts stays frozen at the original fetch, so a vote just cast isn't
        // in it yet; its contribution is added or removed here optimistically,
        // always relative to the original result.my_verdict, which stays
        // correct however often you re-vote in a session.
        const optimisticCounts = optimisticVoteCounts(counts, result.my_verdict, verdict);
        renderInfo(verdict, verdict === "problematic" ? reason : null, optimisticCounts);
      }, null, null, null, result.restart_pending);
    })();

    return section;
  }

  // The dialog's vote controls (see _openDetailDialog's Community section),
  // only built once the caller has confirmed the account is linked and this
  // version is identifiable. Two journeys:
  //
  // - Journey A, allowHealthy=false (from the Updates tab, for a pending
  //   update): there is no firsthand experience yet, so no "healthy" button,
  //   and the form is collapsed behind a toggle (the same mechanism as Journey
  //   B's "problematic" form, see toggleBtn), because an always-open
  //   three-field form cluttered the dialog for a rare, optional action.
  //   Limited to the three reasons knowable before installing, documented in
  //   the release notes (a breaking change, a newer HA version required, a dev
  //   or pre-release build), so people can warn others about a documented
  //   problem without having to install and break things first.
  // - Journey B, allowHealthy=true (from the History tab, for an installed or
  //   downgraded-to version): full voting; "healthy" is one click,
  //   "problematic" expands the same form with all five reasons, matching the
  //   community-votes issue form.
  //
  // A successful vote shows a toast rather than replacing `container` with a
  // confirmation line: community-votes' count only updates once its Action has
  // processed the issue, and onVoted (always called right before showConfirmed
  // below, see both call sites) already updates the verdict and reason facts
  // above optimistically, so showConfirmed only confirms the action. Every
  // failure still shows the backend's specific reason through _showToast
  // (not_linked, not_identifiable, vote_failed, see websocket_api.py's
  // _handle_vote).
  //
  // `onVoted(verdict, reason)` is called optimistically right before
  // showConfirmed, so row 1 above (see _buildCommunitySection) doesn't keep
  // saying "No one's reported on this jump yet." next to a successful vote.
  // `reason` (the submitted {reason_category, notes, link}, or null for a
  // healthy vote) lets both callers show your reason right away too.
  // myVerdict: your existing verdict for this jump, if any. The button
  // matching it is omitted (re-submitting the same verdict adds nothing); the
  // other stays, so changing your mind is one click. myReason: your existing {
  // reason_category, notes, link } for a prior problematic vote, if any
  // (community_verdict_payload.py's my_reason, the same shape as the "your own
  // reason" line above), used to pre-fill the form when you're revising it.
  // actionsRow, when given (only the timeline's shared action row, see
  // _buildTimeline's addReportControls), receives healthyBtn and toggleBtn
  // instead of container, so all of a step's actions (Force ready, Unskip,
  // Cancel) share one row, main action first (addReportControls is always
  // called after the step's primary action). formContainer, the revisable
  // form, always stays in container: only the button belongs in the shared
  // row. null for every other caller (_buildCommunitySection's Journey B),
  // where everything lands in container.
  //
  // viewEl, when given (only the timeline's static "my reason" display, see
  // addCommunityDetail's myReasonEl), takes turns with formContainer in the
  // same spot, because together they showed the same category, notes and link
  // twice. viewEl is community-votes' last confirmed record and formContainer
  // your editable draft; view mode (default) shows viewEl, and toggling open
  // shows the form instead. null for every other caller (Journey B has no
  // separate static element). toggleLabelOverride (optional) replaces
  // tr.community_report_toggle, only while nothing has been voted and
  // allowHealthy is false (Journey A). An existing problematic vote always
  // keeps tr.community_vote_problematic_update, because that label is about
  // revising your report.
  _buildVoteControls(container, tr, entityId, version, allowHealthy, myVerdict, myReason, onVoted, actionsRow = null, viewEl = null, toggleLabelOverride = null, restartPending = false) {
    // A toast for the one-off "it registered" feedback (see the comment
    // above). container is rebuilt with a fresh _buildVoteControls call
    // instead of a frozen confirmation line: the verdict and reason above are
    // already updated (onVoted, called right before this in both call sites),
    // so only the buttons would be stale (such as "Mark as healthy" right
    // after clicking it). The rebuild gives the same state a reopened dialog
    // would. container.isConnected guards the rebuild (not the toast), because
    // the timeline's onVoted (addReportControls) triggers a full dialog
    // rebuild (applyLiveVerdict) that detaches this container first, so
    // rebuilding it here was wasted work.
    const showConfirmed = (text, verdict, reason = null) => {
      this._showToast(text);
      if (!container.isConnected) return;
      container.innerHTML = "";
      this._buildVoteControls(
        container, tr, entityId, version, allowHealthy, verdict, reason, onVoted, actionsRow, viewEl, toggleLabelOverride, restartPending
      );
    };

    const formContainer = document.createElement("div");
    formContainer.hidden = true;

    if (allowHealthy && myVerdict !== "healthy") {
      const healthyBtn = document.createElement("ha-progress-button");
      healthyBtn.appearance = "filled";
      // Same size as the Updates tab's vote nudge (_renderVoteNudgeCandidate's
      // healthyBtn), because both answer the same question.
      healthyBtn.size = "s";
      // The same verdictIcon() as the read-only verdict badge on this tab
      // (thumb up against alert). ha-progress-button exposes iconPath as a
      // reactive property rather than a slotted child, unlike toggleBtn's
      // plain ha-button below.
      healthyBtn.iconPath = verdictIcon(false);
      healthyBtn.label = tr.community_vote_healthy;
      healthyBtn.addEventListener("click", () =>
        _runProgressAction(healthyBtn, async () => {
          const result = await this._submitVote({ entity_id: entityId, version, verdict: "healthy" });
          onVoted?.("healthy", null);
          showConfirmed(tr.community_vote_confirmed_healthy(result.updated, result.own_repo_healthy_vote), "healthy");
        })
      );
      // While the installed version still needs a restart, a healthy vote
      // would cover code that never ran, so the button is disabled. A
      // transparent layer on top takes the tap a disabled button would
      // swallow and explains why. The backend rejects the vote too.
      if (restartPending) {
        healthyBtn.disabled = true;
        const wrap = document.createElement("span");
        wrap.className = "vote-restart-pending-wrap";
        const catcher = document.createElement("span");
        catcher.className = "vote-restart-pending-catcher";
        catcher.setAttribute("role", "button");
        catcher.tabIndex = 0;
        catcher.setAttribute("aria-label", tr.community_vote_restart_first);
        catcher.addEventListener("click", () => this._showRestartToRateToast(tr));
        catcher.addEventListener("keydown", (ev) => {
          if (ev.key !== "Enter" && ev.key !== " ") return;
          ev.preventDefault();
          this._showRestartToRateToast(tr);
        });
        wrap.append(healthyBtn, catcher);
        (actionsRow || container).appendChild(wrap);
      } else {
        (actionsRow || container).appendChild(healthyBtn);
      }
    }

    // Always available, whatever myVerdict is, unlike healthyBtn above,
    // because hiding it after a problematic vote blocked updating the reason,
    // notes or link, or switching from healthy to problematic. A problematic
    // vote always has fields worth revisiting; a healthy one never does.
    //
    // Filled when allowHealthy (Journey B, an installed History entry),
    // matching healthyBtn's weight next to it, because this is an action we
    // want people to take. Outlined for Journey A's "Report a known issue"
    // (_buildTimeline's addReportControls, before installing): a visible shape
    // without healthyBtn's full weight, now that addAction's buttons beside it
    // are filled too.
    //
    // No --wa-color-on-normal override in either journey; see addAction for
    // why that override doesn't belong anywhere in this dialog.
    const toggleBtn = document.createElement("ha-button");
    toggleBtn.appearance = allowHealthy ? "filled" : "outlined";
    // "s" in both journeys, matching healthyBtn next to it and the Updates
    // tab's vote nudge, so the same action has the same size everywhere.
    toggleBtn.size = "s";
    // #7: this button stays visible after a problematic vote (see above), but
    // kept the "not yet voted" label, giving no sign the vote had registered.
    // Reachable from both journeys: Journey A's addReportControls passes its
    // my_verdict and my_reason straight through.
    toggleBtn.textContent =
      myVerdict === "problematic"
        ? tr.community_vote_problematic_update
        : allowHealthy
        ? tr.community_vote_problematic
        : toggleLabelOverride || tr.community_report_toggle;
    // No icon in Journey A: there this button sits right under the verdict
    // sentence's coloured icon (see addReportControls' wrapper handling), so a
    // second alert icon next to the label was redundant. Journey B's verdict
    // sentence doesn't reliably carry that icon (an unvoted jump shows a plain
    // "not yet rated" line, a healthy-only verdict a thumb-up), so the button
    // keeps its icon there, matching healthyBtn.
    if (allowHealthy) {
      const toggleIcon = document.createElement("ha-svg-icon");
      toggleIcon.slot = "start";
      toggleIcon.path = verdictIcon(true);
      toggleIcon.style.setProperty("--mdc-icon-size", "16px");
      toggleBtn.appendChild(toggleIcon);
    }
    toggleBtn.addEventListener("click", () => {
      formContainer.hidden = !formContainer.hidden;
      if (viewEl) viewEl.hidden = !formContainer.hidden;
      // Hide itself once the form it opens is showing: it already did its
      // job, and sitting right below the now-visible form/Submit button
      // reads as a redundant, confusing second "report" action.
      toggleBtn.hidden = !formContainer.hidden;
    });
    (actionsRow || container).appendChild(toggleBtn);
    container.appendChild(formContainer);

    this._buildProblematicForm(
      formContainer,
      tr,
      entityId,
      version,
      allowHealthy,
      myReason,
      (formData, result) => {
        onVoted?.("problematic", formData);
        showConfirmed(tr.community_vote_confirmed_problematic(result.updated), "problematic", formData);
      },
      null,
      () => toggleBtn.dispatchEvent(new Event("click"))
    );
  }

  // The reason, notes and link form for a "problematic" vote, plus its submit
  // to update_manager/vote, shared by _buildVoteControls' inline toggle
  // (Journeys A and B, above) and _openReportDialog's standalone view (the
  // Updates tab's vote nudge, below). onSubmitted(formData, result) only runs
  // once the call succeeds; what follows (an inline confirmation or closing a
  // dialog) is up to each caller. actionsContainer (optional): where the
  // submit button lands, apart from the rest of the form (container). null for
  // _buildVoteControls' inline toggle (the button stays under the form in
  // formContainer); _openReportDialog passes its dialog footer
  // (slot="footer"), so Submit sits in the real footer. onCancel (optional):
  // renders a Cancel button next to Submit, so a user who opens the form and
  // changes their mind can get back to the toggle without closing and
  // reopening the dialog. Omitted wherever a caller has no sensible "back"
  // action.
  _buildProblematicForm(container, tr, entityId, version, allowHealthy, myReason, onSubmitted, actionsContainer = null, onCancel = null) {
    if (!allowHealthy) {
      const intro = document.createElement("p");
      intro.className = "hint";
      intro.textContent = tr.community_report_intro;
      container.appendChild(intro);
    }

    // Journey A only gets the three reasons knowable from release notes (see
    // _buildVoteControls' docstring); "broken functionality" and "other"
    // require having run the version.
    const reasonOptions = (allowHealthy ? _JOURNEY_B_REASON_ORDER : _JOURNEY_A_REASON_ORDER).map((value) => ({
      value,
      label: tr[_VOTE_REASON_LABEL_KEYS[value]],
    }));

    // Pre-filled from myReason when you're revising an already-cast
    // problematic vote (GitHub issue #7), instead of handing back a blank
    // form that reads as if nothing was ever submitted.
    const formData = {
      reason_category: (myReason && myReason.reason_category) || "",
      notes: (myReason && myReason.notes) || "",
      link: (myReason && myReason.link) || "",
    };
    const form = document.createElement("ha-form");
    form.hass = this._hass;
    form.schema = [
      { name: "reason_category", selector: { select: { options: reasonOptions } } },
      { name: "notes", selector: { text: { multiline: true } } },
      { name: "link", selector: { text: {} } },
    ];
    form.data = formData;
    form.computeLabel = (s) => tr[`vote_field_${s.name}`];
    form.addEventListener("value-changed", (e) => {
      Object.assign(formData, e.detail.value);
      form.data = { ...formData };
    });
    container.appendChild(form);

    const submitBtn = document.createElement("ha-progress-button");
    submitBtn.appearance = "filled";
    submitBtn.label = tr.community_vote_submit;
    submitBtn.addEventListener("click", () =>
      _runProgressAction(submitBtn, async () => {
        if (!formData.reason_category) {
          this._showToast(tr.community_vote_reason_required);
          throw new Error("reason_category required");
        }
        const result = await this._submitVote({
          entity_id: entityId,
          version,
          verdict: "problematic",
          reason_category: formData.reason_category,
          notes: formData.notes || undefined,
          link: formData.link || undefined,
        });
        onSubmitted(formData, result);
      })
    );
    (actionsContainer || container).appendChild(submitBtn);

    if (onCancel) {
      const cancelBtn = document.createElement("ha-button");
      cancelBtn.appearance = "plain";
      cancelBtn.size = "s";
      cancelBtn.textContent = tr.community_vote_cancel;
      cancelBtn.addEventListener("click", onCancel);
      (actionsContainer || container).appendChild(cancelBtn);
    }
  }

  // A minimal standalone view in the shared dialog element: the entity and
  // version being judged plus the reason, notes and link form
  // (_buildProblematicForm), without a toggle, because arriving here already
  // means "report a problem". It swaps the content rather than stacking a
  // second dialog, because this panel reuses one ha-adaptive-dialog (see
  // _ensureShell), and a second instance would need its own backdrop and focus
  // handling (HA supports stacking only through its showDialog() manager,
  // which this panel doesn't use). A separate method so other places can reuse
  // it later (Journey A's timeline and Journey B's History rows still use
  // their inline toggle); the vote nudge is its only caller for now. onVoted
  // (optional) runs once the report succeeds, so the caller can clean up its
  // UI (the nudge removes itself) without this method knowing where it was
  // opened from.
  _openReportDialog(entityId, entry, onVoted = null) {
    const tr = this._tr;
    const dialog = this._dialogEl;
    // Invalidates in-flight async work tied to what the shared dialog last
    // showed (the detail dialog's release-notes and community fetches, see
    // _openDetailDialog's isDialogStale), the same reset _ensureShell's
    // "closed" listener does, because this view replaces the content without
    // going through that listener.
    this._dialogEntityId = null;
    this._dialogHistoryEntry = null;
    this._dialogHandoffActive = false;
    dialog.innerHTML = "";

    // The action rather than the entity name, because the entity and jump
    // appear in full right below (the same .dialog-header shape as the detail
    // dialog), so the view shows both what you're reporting and on what.
    const titleSpan = document.createElement("span");
    titleSpan.className = "dialog-title";
    titleSpan.slot = "headerTitle";
    titleSpan.textContent = tr.community_vote_problematic;
    dialog.appendChild(titleSpan);

    const body = document.createElement("div");
    body.className = "card-content";

    // The same .dialog-header, -info, -name and -identity classes as the
    // detail dialog's header (_buildDialogHeaderShell), because a real entity
    // is involved here, unlike _buildUpdatesEmptyState's dedicated classes.
    // Not built through that shell method, which requires a statusBadgeEl with
    // no equivalent here. -identity (small secondary text under the name) fits
    // the version jump as is. Not clickable: unlike the nudge's row, this is
    // context, not navigation.
    const header = document.createElement("div");
    header.className = "dialog-header";
    const stateBadge = document.createElement("state-badge");
    stateBadge.stateObj = entityState(this._hass, entityId);
    header.appendChild(stateBadge);
    const info = document.createElement("div");
    info.className = "dialog-header-info";
    const nameEl = document.createElement("div");
    nameEl.className = "dialog-header-name";
    nameEl.textContent = friendlyEntityName(this._hass, entityId);
    info.appendChild(nameEl);
    const jumpEl = document.createElement("div");
    jumpEl.className = "dialog-header-identity";
    jumpEl.textContent = formatVersionJump(entry.from_version_display || entry.from_version, entry.to_version_display || entry.to_version, entry.from_version_real, entry.to_version_real);
    info.appendChild(jumpEl);
    header.appendChild(info);
    body.appendChild(header);

    // The real footer (slot="footer") rather than inline content, like
    // _openDetailDialog's Skip and Open update buttons.
    const footer = document.createElement("div");
    footer.slot = "footer";

    // allowHealthy=true and myReason=null: the same Journey B reasons as
    // History's installed entries (this always is one), with nothing to
    // pre-fill, because the nudge only offers entries without a my_verdict
    // (see _buildUpdatesEmptyState's scan).
    this._buildProblematicForm(
      body,
      tr,
      entityId,
      entry.to_version,
      true,
      null,
      (formData, result) => {
        body.innerHTML = "";
        footer.innerHTML = "";
        const confirmed = document.createElement("p");
        confirmed.className = "dialog-community-confirmed";
        confirmed.textContent = tr.community_vote_confirmed_problematic(result.updated);
        body.appendChild(confirmed);
        body.appendChild(buildReasonItem(tr, formData));
        onVoted?.();
      },
      footer,
      () => {
        dialog.open = false;
      }
    );

    dialog.appendChild(body);
    dialog.appendChild(footer);
    dialog.open = true;
  }

  // "Update rules": plain and functional, without the earlier traffic-light
  // framing and emoji-dot legend. The community layer has its own card
  // (_buildCommunityCard below). "Postponement": per-size wait_days, "Hide
  // postponed updates" (#4, about postponed updates rather than general
  // behaviour), and the optional schedule of allowed ready days and times. The
  // per-size auto-install toggle lives in "Auto-update", because installing
  // automatically is a different concern from postponing, and shares a card
  // with the announcement, always-manual and trusted-voter settings that only
  // matter with auto-install.
  _buildPostponementCard(tr) {
    const card = document.createElement("ha-card");
    card.outlined = true;
    card.header = tr.settings_header;

    const body = document.createElement("div");
    body.className = "card-content";

    // Normal body size (see _buildGeneralCard on .section-intro: HA's
    // reference pages use plain body text for explanations, not a smaller
    // secondary style).
    const hint = document.createElement("p");
    hint.className = "section-intro";
    hint.textContent = tr.settings_hint;
    body.appendChild(hint);

    // ha-settings-row for every row here rather than ha-row-item or
    // ha-list-item-base (see _buildGeneralCard: its content slot pads the
    // control instead of tightly centring it, and its description wraps).
    // These rows also aren't expandable, avoiding an expand click to reach a
    // single field. What each size means is explained in General's intro
    // paragraph, not per-row tooltips. A real heading over this group of rows,
    // not only settings_hint's paragraph above, so the hierarchy within the
    // card matches the page's card-level structure. .subsection-label rather
    // than .field-label, because it heads a group of rows, not one row's label
    // and description.
    const sizeRowsLabel = document.createElement("p");
    sizeRowsLabel.className = "subsection-label subsection-gap";
    sizeRowsLabel.textContent = tr.postponement_sizes_label;
    body.appendChild(sizeRowsLabel);
    const sizeRows = document.createElement("div");
    for (const size of SIZES) {
      sizeRows.appendChild(
        this._buildSettingsRow(tr, {
          headingText: tr[`size_${size}_short`],
          selector: { number: { min: 0, max: 365, mode: "box", unit_of_measurement: tr.field_wait_days_unit } },
          key: `${size}_wait_days`,
        })
      );
    }
    body.appendChild(sizeRows);

    // A real divider ahead of the schedule section, not just whitespace,
    // because the wait-days mechanism and the schedule are separate concerns
    // (the schedule is an optional layer on top, see next_allowed_ready) and
    // deserve a harder break than a subsection label. Styled after
    // ha-form-divider.ts (a plain <hr>; HA has no dedicated component for this
    // outside ha-form) and used at every real subsection boundary on this
    // page, not between rows.
    body.appendChild(document.createElement("hr")).className = "divider";

    // The optional schedule (#4), fully off by default (see coordinator.py's
    // schedule_from_options). Each added day is one self-contained row (name,
    // time, remove button), so adding, configuring and removing a day all
    // happen in one place; a single multi-select with separate time rows below
    // put removing a day and setting its time in different controls. The add
    // control only lists days not yet added (so it never needs a remove of its
    // own) and disappears once all seven are added.
    const scheduleHint = document.createElement("p");
    scheduleHint.className = "section-intro";
    scheduleHint.textContent = tr.settings_schedule_hint;
    body.appendChild(scheduleHint);

    const scheduleRows = document.createElement("div");
    body.appendChild(scheduleRows);

    const addDayPicker = document.createElement("ha-selector");
    addDayPicker.hass = this._hass;
    addDayPicker.label = tr.field_ready_days_add;
    addDayPicker.required = false;
    body.appendChild(addDayPicker);

    const renderSchedule = () => {
      scheduleRows.innerHTML = "";
      const addedDays = WEEKDAYS.filter((day) => this._formData[`${day}_ready_enabled`]);
      for (const day of addedDays) {
        const row = document.createElement("ha-settings-row");
        const heading = document.createElement("span");
        heading.slot = "heading";
        heading.textContent = tr[`weekday_${day}_short`];
        row.appendChild(heading);

        // Time and remove grouped in their own inner row, appended to
        // ha-settings-row's default (content) slot as one unit.
        const controls = document.createElement("div");
        controls.className = "schedule-time-row-controls";

        // No .label of its own, because "At" rendered as a second label above
        // the field, redundant next to the day name; field_ready_time_helper
        // above already explains an empty value.
        const timeSelector = document.createElement("ha-selector");
        timeSelector.hass = this._hass;
        timeSelector.selector = { time: { no_second: true } };
        timeSelector.required = false;
        timeSelector.value = this._formData[`${day}_ready_time`] || undefined;
        timeSelector.addEventListener("value-changed", (e) => {
          // ha-selector's time value is always "HH:MM:SS" (ha-time-input
          // appends ":00" even with no_second, which only hides the seconds
          // field), so it is truncated to "HH:MM", which the backend's save
          // schema validates.
          const value = e.detail.value ? e.detail.value.slice(0, 5) : "";
          this._formData = { ...this._formData, [`${day}_ready_time`]: value };
          timeSelector.value = value || undefined;
          this._scheduleAutosave();
        });
        controls.appendChild(timeSelector);

        const removeBtn = document.createElement("ha-icon-button");
        removeBtn.path = ICON_DELETE_OUTLINE;
        removeBtn.label = tr.field_ready_remove(tr[`weekday_${day}_short`]);
        removeBtn.addEventListener("click", () => {
          this._formData = { ...this._formData, [`${day}_ready_enabled`]: false, [`${day}_ready_time`]: "" };
          this._scheduleAutosave();
          renderSchedule();
        });
        controls.appendChild(removeBtn);

        row.appendChild(controls);
        scheduleRows.appendChild(row);
      }
      scheduleRows.style.display = addedDays.length ? "" : "none";

      const remainingDays = WEEKDAYS.filter((day) => !addedDays.includes(day));
      // mode: "dropdown" is pinned, because ha-selector-select switches to a
      // radio list below 6 options, so the widget changed shape as days were
      // added.
      addDayPicker.selector = {
        select: {
          mode: "dropdown",
          options: remainingDays.map((day) => ({ value: day, label: tr[`weekday_${day}_short`] })),
        },
      };
      addDayPicker.value = undefined;
      addDayPicker.style.display = remainingDays.length ? "" : "none";
    };
    renderSchedule();

    addDayPicker.addEventListener("value-changed", (e) => {
      const day = e.detail.value;
      if (!day) return;
      this._formData = { ...this._formData, [`${day}_ready_enabled`]: true, [`${day}_ready_time`]: "" };
      this._scheduleAutosave();
      renderSchedule();
    });

    // At the bottom rather than the top, because this display preference
    // applies whichever mechanism above (wait days or the schedule) is
    // binding, so it reads better as a trailing toggle under both. It gets a
    // divider like every other subsection boundary on this page.
    body.appendChild(document.createElement("hr")).className = "divider";
    body.appendChild(
      this._buildSettingsRow(tr, {
        headingText: tr.field_hide_postponed,
        descriptionText: tr.field_hide_postponed_helper,
        selector: { boolean: {} },
        key: "hide_postponed",
        coerce: (v) => !!v,
      })
    );

    card.appendChild(body);
    return card;
  }

  // Its own card, always rendered whether or not any size's auto-install
  // toggle is on (see _buildSettingsCard: the trusted-voter override here
  // works independently of size toggles). The per-size auto-install toggle
  // lives here rather than in "Postponement" (#4), because installing
  // automatically is this card's concern. No size_*_desc here; what each size
  // means is explained in Postponement only. Announcement above the entities
  // list rather than below, because the list can grow long and would push the
  // announcement setting down.
  _buildAutoInstallCard(tr) {
    const card = document.createElement("ha-card");
    card.outlined = true;
    card.header = tr.auto_install_section_title;

    const body = document.createElement("div");
    body.className = "card-content";

    // No intro paragraph: the card header ("Auto-update") and the row labels
    // already say what this is, unlike Postponement, which needs a lead-in to
    // explain why postponing is worth it.

    // Never and always auto-update first in this card rather than after the
    // size and announcement rows, because they override everything else here
    // (see effective_auto_install_state's precedence), so reading top to
    // bottom meets them before the rules they override. Plain stacked
    // ha-settings-rows like every other row; an outline per row put outlines
    // inside this already outlined ha-card (card.outlined above), which looked
    // like a nested card. HA Core, Supervisor and OS update entities start as
    // ordinary pre-populated members of excluded_entities (see __init__.py's
    // _migrate_default_excluded_entities), not a separate hard-coded
    // exclusion, so removing one of these chips is a real, persisted choice.
    body.appendChild(
      this._buildListSummary(tr, {
        key: "excluded_entities",
        otherKey: "whitelisted_entities",
        headingText: tr.field_excluded_entities,
        descriptionText: tr.field_excluded_entities_helper,
      })
    );
    body.appendChild(
      this._buildListSummary(tr, {
        key: "whitelisted_entities",
        otherKey: "excluded_entities",
        headingText: tr.field_whitelisted_entities,
        descriptionText: tr.field_whitelisted_entities_helper,
      })
    );

    // Right under the never/always pair now, not at the end of this card
    // anymore: same override relationship to the rules below as that
    // pair has, so it reads better grouped with them. Own summary row
    // plus picker modal still, not merged into whitelisted_entities' own
    // dialog (two mismatched widget types read as bolted together, not
    // one coherent thing). schema given explicitly: a free-text chip
    // list (HA's own StringSelector, multiple: true), not an entity
    // selector, since this is a list of trusted GitHub usernames, any
    // one of whose healthy vote auto-installs a jump outright (see
    // community_verdict.py's own aggregation). No validation against
    // community-votes itself, purely a local, unverified username.
    body.appendChild(
      this._buildListSummary(tr, {
        key: "trusted_voters",
        headingText: tr.field_trusted_voters,
        descriptionText: tr.field_trusted_voters_helper,
        schema: [{ name: "trusted_voters", selector: { text: { multiple: true } } }],
        countText: tr.trusted_voters_configured_count,
      })
    );

    body.appendChild(document.createElement("hr")).className = "divider";

    // ha-settings-row for every row here, the same pattern as Postponement's
    // rows (see that method), without expandables or hand-rolled flex CSS. The
    // same subsection-label treatment as Postponement's size-rows group; see
    // that card.
    const autoInstallRowsLabel = document.createElement("p");
    autoInstallRowsLabel.className = "subsection-label subsection-gap";
    autoInstallRowsLabel.textContent = tr.auto_install_sizes_label;
    body.appendChild(autoInstallRowsLabel);
    const autoInstallRows = document.createElement("div");
    autoInstallRows.className = "tight-rows";
    for (const size of SIZES) {
      autoInstallRows.appendChild(
        this._buildSettingsRow(tr, {
          headingText: tr[`size_${size}_short`],
          selector: { boolean: {} },
          key: `${size}_auto_install`,
          coerce: (v) => !!v,
          // The same drifting-switch misalignment as the Notifications
          // dialog's Sidebar rows, with the same cause: a boolean
          // ha-selector's internal control isn't contained by this method's
          // zeroed .content padding (see the .card-content ha-settings-row CSS
          // comment).
          slim: true,
        })
      );
    }
    body.appendChild(autoInstallRows);

    // The same divider as every other subsection boundary on this page,
    // because announce_hours (when to warn before an auto-install) is its own
    // concern, not another per-size row of the group above.
    body.appendChild(document.createElement("hr")).className = "divider";

    // An "Announcement" subsection label, because announce_hours used to sit
    // between two dividers without one. Groups it with the AI entity-picker
    // row below, with the same subsection-label treatment as
    // autoInstallRowsLabel above.
    const announcementLabel = document.createElement("p");
    announcementLabel.className = "subsection-label subsection-gap";
    announcementLabel.textContent = tr.announcement_section_label;
    body.appendChild(announcementLabel);

    // Explains the concept the two rows below are both part of: on its
    // own, announce_hours alone read as just "a notice delay", not "the window
    // you (or the AI) still have to act in". Same .section-intro treatment
    // every other subsection with real explaining to do already uses (e.g.
    // scheduleHint above).
    const announcementIntro = document.createElement("p");
    announcementIntro.className = "section-intro";
    announcementIntro.textContent = tr.announcement_section_intro;
    body.appendChild(announcementIntro);

    // The same ha-settings-row shape as every other row on this page.
    // unit_of_measurement gives the field an "hours" suffix, like wait_days,
    // so the label doesn't need "(hours)". Its description wraps
    // (ha-settings-row), so no title-attribute fallback is needed.
    const announceHoursRow = this._buildSettingsRow(tr, {
      headingText: tr.announce_hours_label,
      descriptionText: tr.announce_hours_helper,
      // min: 0, not 1: issue #19, 0 skips the notice and installs as
      // soon as it's otherwise allowed (announcer.py's own decide_action).
      selector: { number: { min: 0, max: 336, mode: "box", unit_of_measurement: tr.announce_hours_unit } },
      key: "announce_hours",
    });
    body.appendChild(announceHoursRow);

    // AI safety check entity picker. Optional and never pre-filled (its
    // default in _loadAll is null until a user picks one); disabled while
    // announce_hours is 0, because that already means no cancel window for
    // anyone (#19), the AI included. Without any ai_task entity in this HA
    // instance the row is omitted instead of showing a selector nobody could
    // use.
    const hasAiTaskEntity = Object.keys(this._hass.states).some((id) => id.startsWith("ai_task."));
    if (hasAiTaskEntity) {
      // narrow: every other _buildSettingsRow row has a narrow control (a
      // switch, a number box; see this card's --settings-row-prefix-flex
      // comment for the 75/25 split tuned around that), and this is the first
      // row wide enough (an entity selector, especially with a chip) to
      // overflow .content and overlap the heading and description on a
      // phone-width screen. ha-settings-row's built-in answer is its `narrow`
      // property, which stacks prefix above content, and a consumer has to set
      // it. this._narrow is HA's narrow-viewport signal for this panel (see
      // the narrow setter above).
      const buildAiRow = (disabled) => {
        const row = this._buildSettingsRow(tr, {
          headingText: tr.ai_safety_check_entity_label,
          descriptionText: tr.ai_safety_check_entity_helper,
          selector: { entity: { filter: { domain: "ai_task" } } },
          key: "ai_safety_check_entity_id",
          disabled,
          disabledReason: tr.ai_safety_check_entity_disabled_reason,
        });
        row.narrow = this._narrow;
        // ha-settings-row's [narrow] state also draws a border-top, meant for
        // a separate row further down a long list, not a control stacked under
        // its own label, so it showed as an unwanted divider between
        // Announcement notice and this row. That border only reads
        // --divider-color, so overriding it locally for this row removes just
        // that line without affecting dividers elsewhere on the page.
        row.style.setProperty("--divider-color", "transparent");
        return row;
      };
      let currentAiRow = buildAiRow(this._formData.announce_hours === 0);
      body.appendChild(currentAiRow);
      // Live recompute, same wiring precedent as _buildGeneralCard's own
      // description-on-value-changed listener. This card doesn't rebuild
      // its whole form on every change, so disabled/disabledReason has to
      // be reapplied by hand (a fresh row, swapped in via replaceWith)
      // rather than falling out of a full-form rebuild the way it would on
      // package-tracker-card.js's own editor. currentAiRow itself is
      // reassigned each time, not just read once into a closure: replaceWith
      // on a now-detached old row would otherwise be a silent no-op on
      // every change after the first.
      const announceHoursControl = announceHoursRow.querySelector("ha-selector");
      if (announceHoursControl) {
        announceHoursControl.addEventListener("value-changed", (e) => {
          const rebuilt = buildAiRow(Number(e.detail.value) === 0);
          currentAiRow.replaceWith(rebuilt);
          currentAiRow = rebuilt;
        });
      }
    }

    card.appendChild(body);
    return card;
  }

  _styles() {
    // The same typography tokens (--ha-font-*) as this project family's other
    // cards (see cover-media-card.js), so text matches HA's scale and weight
    // instead of arbitrary pixel values.
    return `
      :host {
        display: block; height: 100%;
        font-family: var(--ha-font-family-body, inherit);
        -webkit-font-smoothing: var(--ha-font-smoothing, antialiased);
      }
      hass-tabs-subpage { display: block; height: 100%; }

      /* Plain <a> tags this panel builds by hand (release-announcement/
         reason/verification links) used to fall back to the browser's own
         default link color (blue) instead of HA's own -- confirmed
         against more-info-update.ts's own real source (its static styles,
         not guessed): its own "a" rule is exactly this one line, color
         only, underline untouched. ha-markdown's own internal links are
         unaffected -- that's a separate custom element with its own
         shadow root, this rule only ever reaches plain <a> elements
         sitting directly in this panel's own shadow tree. */
      a { color: var(--primary-color); }

      /* The single element actually slotted into hass-tabs-subpage's own
         "toolbar-icon" slot (see _ensureShell's own comment on why: its
         own #toolbar-icon wrapper has no display:flex of its own for
         multiple slotted siblings, only a single slotted element's own
         *individual* display:flex, which says nothing about how several
         such elements stack relative to each other). Lays out its own
         children (the refresh button, the overflow menu) in a row itself. */
      .toolbar-icons { display: flex; align-items: center; }
      /* color: inherit is deliberate, not a default left alone -- it picks
         up --sidebar-icon-color from hass-tabs-subpage's own
         ::slotted([slot="toolbar-icon"]) rule (confirmed against its real
         source), the exact same color HA's own real toolbar icon buttons
         (ha-icon-button, e.g. its own refresh/overflow icons on
         /config/system/updates) end up with too, since ha-icon-button
         itself colors its icon via currentColor rather than a color of
         its own. */
      .icon-btn {
        border: none; background: none; color: inherit; cursor: pointer;
        display: flex; align-items: center; justify-content: center;
        width: 40px; height: 40px; border-radius: 50%;
      }
      /* Matches ha-icon-button's own real hover overlay exactly (confirmed
         against its actual source, home-assistant/frontend's
         ha-icon-button.ts): a currentColor-tinted background at 10%
         opacity, not a fixed black -- the old rgba(0,0,0,0.05) barely
         showed at all in dark theme, since these icons already inherit
         --sidebar-icon-color (light-ish in dark theme) from
         hass-tabs-subpage's own ::slotted rule, and a black overlay reads
         as near-invisible against a light icon color. currentColor
         adapts automatically to both themes the same way HA's own does. */
      .icon-btn:hover { background: color-mix(in srgb, currentColor 10%, transparent); }
      .icon-btn:disabled { cursor: default; opacity: 0.6; }
      .icon-btn ha-icon.spinning { animation: um-spin 1s linear infinite; }
      @keyframes um-spin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }
      /* The detail dialog's own "Marketplace/Repository/Issues" menu
         (_openDetailDialog): ha-dialog-header's own .header-content
         (the title's real wrapper) has no margin of its own on the side
         facing .header-action-items, so this icon sat flush against a
         truncated title with no breathing room at all, direct user
         feedback, 2026-11-05, compared against HA's own native update
         dialog (More info > the ⋮ row), which always keeps a visible gap
         there. var(--ha-space-2), the same spacing token ha-dialog-header's
         own header-bar padding already uses. */
      .dialog-menu { margin-inline-start: var(--ha-space-2, 8px); }
      /* _openDetailDialog's own slot="headerTitle" span, the same rule
         (confirmed against its real source) HA's own more-info dialog uses
         on its own slotted title (ha-more-info-dialog.ts's own ".title p"),
         minus the "p" (a bare span here, not a paragraph): display: block
         so width/overflow apply at all (a plain inline span ignores both),
         min-width: 0 so it can actually shrink below its own text's natural
         width inside ha-dialog-header's flex row, white-space: nowrap
         spelled out explicitly rather than only relying on inheriting it
         from that row. */
      .dialog-title {
        display: block; min-width: 0; width: 100%;
        overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
      }

      .content { display: block; }
      .loading {
        color: var(--secondary-text-color); padding: 32px 0; text-align: center;
        font-size: var(--ha-font-size-m, 14px);
      }
      /* Every tab shares one padded/centered container (.content--groups/
         --form/--list below all resolve to the same rule). Without this,
         a loading message shown there stacked its own vertical padding on
         top of the container's, landing at a different (larger) amount
         than the rest of the page. The load-error state used to need this
         too, back when it was a bare, unstyled <div class="error"> -- now
         a real ha-alert (see _renderContent's own comment), it needs no
         special-casing here at all. */
      .content--groups .loading, .content--form .loading, .content--list .loading { padding: 0; }
      ha-list-base { display: block; }
      /* Found live, 2026-08-11, direct user feedback: this slot's own box
         (its internal layout used to stretch it to the row's full height,
         46px, not state-badge's own real, hardcoded 40x40px size, see
         state-badge.ts) didn't match otherwise -- e.g. a genuine entity
         picture/logo, not just an mdi icon, sat pinned to the top of that
         taller box instead of centered in it. HA's own reference CSS
         (ha-config-updates.ts) has this exact same gap, just apparently
         unnoticed there. Pinning the height to match state-badge's own
         real size directly, rather than centering within the extra 6px,
         removes the mismatch outright instead of working around it. This
         used to need a second rule alongside it (--md-list-item-leading-icon-size
         on ha-list-item-button, matching the slot's own box to that same
         40px first) -- removed 2026.11: ha-md-list-item (and every
         --md-list-item-* property with it) was removed from HA's own
         frontend that release (contributors.home-assistant.io/blog,
         "Frontend component updates in 2026.11"), already acknowledged
         back in 2026-08-11 as insufficient on its own anyway (see this
         same comment's own history) -- this one rule already did the real
         work by itself. Not yet live-verified against 2026.11 itself. */
      div[slot="start"] { position: relative; height: 40px; }
      .row-end { display: flex; align-items: center; gap: var(--ha-space-2, 8px); }
      /* _buildTimerPill, a real ha-badge now (see its own comment). Not a
         hand-picked size of our own: these three values are HA's own
         existing small-badge preset, copied verbatim from
         ha-filter-integrations.ts's real source (its inline count badges,
         the closest real precedent for a small badge inside a list row).
         --ha-badge-size itself only sets height/min-width, so white-space:
         nowrap is kept here too, same reason the old hand-rolled pill
         needed it: a short countdown string should never wrap mid-pill. */
      .timer-pill {
        --ha-badge-size: 22px; --ha-badge-font-size: var(--ha-font-size-xs);
        --ha-badge-icon-size: 14px; white-space: nowrap;
      }
      /* The two colored variants verdictBadge's own "variant" field picks
         (see _buildTimerPill's own comment): --ha-card-background is
         ha-badge's own real exposed surface token (confirmed against its
         real source) for the pill's fill, matched to a real filled button's
         own success/warning tokens (contributors.home-assistant.io/design/
         components/button/#color, confirmed against the real docs) rather
         than this pill's usual neutral --secondary-background-color/-text-
         color default above. --badge-color tints the icon specifically
         (ha-badge's own real accent token), the plain "color" below covers
         the count text next to it. */
      .timer-pill-healthy {
        --ha-card-background: var(--ha-color-fill-success-normal-resting);
        --badge-color: var(--ha-color-on-success-normal);
        color: var(--ha-color-on-success-normal);
      }
      .timer-pill-problematic {
        --ha-card-background: var(--ha-color-fill-warning-normal-resting);
        --badge-color: var(--ha-color-on-warning-normal);
        color: var(--ha-color-on-warning-normal);
      }
      /* addDetailWithIcon's own optional variant (the timeline's community
         verdict/other-jump lines): the exact same two tokens as
         .timer-pill-healthy/-problematic above, tinting just the icon, not
         the line's own text (still .step-detail's neutral secondary-text-
         color). Direct user feedback, 2026-11-29: this icon's shape alone
         (verdictIcon's alert vs. thumb-up) already matched the row badge's
         own icon, but with no color of its own it still read as unrelated
         to that badge at a glance. */
      .verdict-icon-healthy { color: var(--ha-color-on-success-normal); }
      .verdict-icon-problematic { color: var(--ha-color-on-warning-normal); }
      /* _buildListRow's own statusIcon/statusText trailing state (see that
         method's own comment) -- a full replacement for the pill+chevron,
         not a variant of .timer-pill: that pill is sized for a short
         countdown, not a full sentence like "Waiting for other updates to
         finish first". */
      .status-icon { color: var(--secondary-text-color); --mdc-icon-size: 20px; }
      .status-icon.attn { color: var(--warning-color); }
      /* supporting-text is single-line/ellipsized by default (md3 list
         item's own styling) -- only overridden for a row that actually has
         a second, wrapping status line, so every other row keeps its
         normal one-line truncation untouched. */
      span[slot="supporting-text"].wraps { white-space: normal; overflow: visible; text-overflow: initial; }
      .status-line { display: block; color: var(--secondary-text-color); }
      .status-line.attn { color: var(--warning-color); }

      ha-form { display: block; }
      /* margin-bottom, not padding-bottom on .content--form: every content--*
         container deliberately has 0 bottom padding of its own (see below)
         and instead relies on its last child for the trailing gap before
         the page ends. .update-groups' own cards each already carry a
         bottom margin, and .history-section-card does the same for its
         last section, but .settings-cards had nothing of its own, so
         Settings was the one tab that ended flush with no space at all
         below its last card. */
      /* Card-to-card gap is --ha-space-6 (24px), not an arbitrary 16px --
         found live, 2026-07-27, direct user feedback: matches Updates' own
         per-card margin-bottom below (confirmed against
         ha-config-section-updates.ts's real static styles: margin-bottom:
         max(24px, var(--safe-area-inset-bottom))) and History's own
         between-section margin, so all three tabs read as one consistent
         rhythm regardless of which one a given card sits on. */
      .settings-cards { display: flex; flex-direction: column; gap: var(--ha-space-6, 24px); }
      /* Same 600px per-card width as .update-groups ha-card below. All
         three tabs' cards read as one consistent-width column regardless
         of which tab put them there (2026-07-21, direct user feedback).
         Explicit width: 100% (not left at the default auto) plus max-width
         and margin: 0 auto together, not align-self -- a flex item's auto
         margins otherwise disable stretch-to-fill and shrink it to content
         width instead (found live), so align-self alone wouldn't reliably
         center every card here the way width: 100% + margin: 0 auto does.
         Same centering mechanism .update-groups ha-card below already uses
         in its own plain block context, just adapted for this flex one.
         .page-header shares this exact rule too (2026-08-12) -- it's not
         a card, but it sits in this same flex column above them and reads
         oddly wider than every card underneath it otherwise. */
      .settings-cards ha-card, .settings-cards .page-header, .settings-cards .settings-footer {
        width: 100%; max-width: 600px; margin: 0 auto;
      }
      /* "Copy settings" and the same "Update Manager vX.Y.Z" link this
         project's own sibling Lovelace cards already put at the bottom of
         their editor, centered side by side with a plain dot between
         them, direct user feedback, 2026-11-28 (not left/right split: a
         debug aid, not something meant to stand out from that link).
         .settings-cards' own flex gap above already gives this the same
         24px breathing room from the last card as every other section, so
         this doesn't need its own border-top divider on top of that. */
      .settings-footer { display: flex; align-items: center; justify-content: center; gap: 8px; }
      .settings-footer-separator { font-size: var(--ha-font-size-s, 13px); color: var(--secondary-text-color); }
      .settings-cards .version-link, .settings-footer-copy-btn {
        text-decoration: none; font-size: var(--ha-font-size-s, 13px); color: var(--secondary-text-color);
      }
      .settings-cards .version-link:hover, .settings-footer-copy-btn:hover { text-decoration: underline; }
      /* Same muted text, not a real <button>'s own default chrome, see
         _buildSettingsFooter's own comment for why this reuses
         .version-link's look instead of ha-button's. */
      .settings-footer-copy-btn {
        background: none; border: none; padding: 0; margin: 0; font-family: inherit; cursor: pointer;
      }
      ha-card { margin: 0; }
      .card-content { padding: 0 16px 16px; display: flex; flex-direction: column; }
      .card-content > *:not(:first-child) { margin-top: 16px; }
      /* No padding override of our own -- ha-card's own native
         ::slotted(.card-actions) styling already gives this a divider and
         var(--ha-space-2) padding, confirmed against its real source, the
         exact same values cloud-account-overview.ts's own "Manage
         account"/"Sign out" row uses. Our own previous 8px/16px/16px
         override (found live, 2026-08-11, direct user feedback: didn't
         match the Nabu Casa account page) was left over from a different
         context and just needs the flex/alignment part, not its own
         padding fighting the native one. */
      .card-actions { display: flex; justify-content: flex-end; }
      /* Size explanations, two compact lines each (_buildGeneralCard) --
         shrunk 2026-08-12, direct user feedback: the earlier stacked
         label/lead/bullet-list version took up too much height. A plain
         <ul> was tried even before that (reverted the same day it was
         first built, confirmed live it read as inconsistent with every
         other card's own settings-row rows) -- a
         tight 4px gap now, not that version's own generous 16px: two short
         lines per size read as one compact fact each, not three separate
         informational blocks worth deliberate breathing room. */
      .sizes-group { display: flex; flex-direction: column; gap: var(--ha-space-2, 8px); }
      .field-label + .section-intro,
      .subsection-label + .section-intro { margin-top: var(--ha-space-1, 4px); }
      .size-block { display: flex; flex-direction: column; gap: 2px; }
      /* Label + lead share this one line -- .subsection-label's own font-
         size (normally 14px, sized for a standalone heading) inherits
         this row's smaller size instead, scoped to just this context so
         Postponement/Auto-update's own group headings elsewhere keep
         their real 14px. */
      /* --ha-font-size-m, not -s -- direct user feedback, 2026-08-12: keep
         this to the page's own two already-established sizes (14px for a
         main line, matching .section-intro elsewhere; 13px only for the
         .size-examples-line below, matching .hint's own secondary size),
         not a third, in-between value. .subsection-label's own font-size
         (also 14px, unmodified) already matches this row's, no override
         needed the way .size-examples-line's own smaller context below
         does need one. */
      .size-row { margin: 0; font-size: var(--ha-font-size-m, 14px); line-height: 1.3; color: var(--primary-text-color); }
      .size-row .subsection-label { margin-inline-end: var(--ha-space-1, 4px); }
      /* Each size's own concrete version-jump examples, middot-joined onto
         one line (see _buildGeneralCard's own Array#join) instead of a
         multi-line list -- secondary/smaller than .size-row above, this is
         supporting detail, not the main point of either line. Tabular-nums
         so the version numbers' own digits line up. */
      .size-examples-line {
        margin: 0; font-size: var(--ha-font-size-s, 13px); line-height: 1.3;
        color: var(--secondary-text-color); font-variant-numeric: tabular-nums;
      }
      /* Page-level header (_buildPageHeader), above every Settings card
         instead of inside the first one -- inspired by (not a literal
         copy of, see this method's own 2026-08-12 simplification comment)
         ha-config-integration-page.ts's own real logo placement. Just the
         logo, centered, no separate title/version text next to it any
         more -- constrained to this page's own 600px column
         (.settings-cards ha-card, .settings-cards .page-header share that
         one rule) like every card below it. */
      .settings-cards .page-header { display: flex; justify-content: center; margin-bottom: 0; }
      .page-header-logo { display: block; height: 104px; width: auto; }
      /* Deliberately outlined against this card's own plain background
         (unlike every ha-settings-row elsewhere on this page, which sits
         flush) -- direct user feedback, 2026-08-12: with the header gone
         and only one row left in this card, the master switch needed to
         read as its own singled-out, elevated control, not just another
         plain settings row. Its own radius/padding, not reused from
         .card-content ha-settings-row's own zeroed inline padding below --
         that override stays a horizontal-only fix for every other row on
         this page, this one additionally needs room on every side for its
         own visible border. No display override here (found live,
         2026-08-12, direct user feedback: broke the row's own 75/25
         heading/control split) -- ha-settings-row's own :host is already
         flex internally for that exact layout, and setting display:
         block from outside collapses it back to a single column instead
         of just adding a border around the existing row shape. */
      .card-content ha-settings-row.general-enabled-row {
        border: 1px solid var(--ha-color-border-neutral-quiet); border-radius: 8px;
        padding-inline: var(--ha-space-4, 16px); padding-block: var(--ha-space-2, 8px);
      }
      /* See _buildListSummary's own comment: keeps "N entities" on
         one line instead of wrapping once the row's own control slot
         (ha-settings-row's min-width: 0) runs short on space. Targets
         ha-button's own exposed ::part(label) directly (confirmed against
         its real source), not a plain white-space on the host -- its
         internal label wrapper didn't inherit that the way a plain
         element would, confirmed live on a real narrow (mobile) viewport,
         2026-10-10: still wrapped to "5" / "entities" with only the host
         rule in place. */
      .entity-list-count-btn::part(label) { white-space: nowrap; }
      .hint {
        color: var(--secondary-text-color); font-size: var(--ha-font-size-s, 13px);
        line-height: 1.4; margin: 0;
      }
      /* _openListModal's own form, right after this same .hint. See its
         own comment for why this gap is needed here specifically. */
      .list-modal-form { margin-top: var(--ha-space-4, 16px); }
      /* _openAiCheckReasonModal's own "Try again" button, right after that
         same .hint -- same gap, same reasoning: butted directly against
         the reason text otherwise, direct user feedback, 2026-12-03. */
      .ai-check-retry-btn { margin-top: var(--ha-space-4, 16px); }
      /* Direct user feedback (screenshot), 2026-12-26: the dialog's
         generic .card-content spacing (16px between any two siblings, 24px
         above .subsection-gap) read as airy/un-HA-like once repeated
         across 5 categories -- tightened for this specific adjacent pair.
         Since extended to every other closely-related row group on this
         page too (see .tight-rows below). */
      .notifications-body .subsection-label + .hint { margin-top: var(--ha-space-1, 4px); }
      /* Direct user feedback: the Auto-install card's own Small/Medium/
         Large rows (_buildAutoInstallCard's own .tight-rows wrapper) are a
         closely-related group of adjacent rows, same zero-margin treatment
         as elsewhere on this page, shared selector, not duplicated per
         call site. */
      .tight-rows ha-settings-row + ha-settings-row { margin-top: 0; }
      /* Notifications dialog's own category x channel grid (see
         _openNotificationsModal) -- categories as rows, Phone/Sidebar as
         columns, direct user feedback, 2026-12-27 (replacing an earlier
         per-category pair of ha-settings-rows that still didn't read as
         one shared channel axis): grid-template-columns' own "1fr auto
         auto" keeps both switch columns a small, fixed width regardless
         of screen width -- only the label column is actually flexible,
         so this isn't any wider on mobile than a switch already was
         inside one of those old per-category rows. No align-items here --
         every direct cell stretches to the row's full height by default,
         so each one's own border-bottom lands on the same line across a
         row; a cell centers its own content internally instead (see
         .notif-grid-col-header/.notif-grid-switch-cell below). Centering
         them as grid items instead (align-items: center) shrunk each cell
         to its own content height first, so a short cell's border-bottom
         ended up higher than a taller neighbor's (found live, 2026-12-27). */
      .notif-grid { display: grid; grid-template-columns: 1fr auto auto; column-gap: var(--ha-space-4, 16px); }
      .notif-grid > * { padding-block: var(--ha-space-3, 12px); border-bottom: 1px solid var(--divider-color); }
      .notif-grid > :nth-last-child(-n+3) { border-bottom: none; }
      .notif-grid-col-header {
        display: flex; align-items: center; justify-content: center;
        font-size: var(--ha-font-size-s, 13px); font-weight: var(--ha-font-weight-medium, 500);
        color: var(--secondary-text-color);
      }
      .notif-grid-switch-cell { display: flex; align-items: center; justify-content: center; }
      /* Direct user feedback: .card-content's own 16px/16px/16px padding
         (left/right/bottom, see its own rule above) is meant for a card's
         body, sitting inside an already-padded ha-card -- stacked on top
         of ha-dialog's own native content padding here, it gave this
         dialog a different horizontal gutter than every other modal on
         this page (_openListModal/_openAiCheckReasonModal), which append
         their own content directly with no such wrapper. Zeroed back to
         ha-dialog's own native padding alone, same as those two -- only
         the vertical *inter-child* spacing rules above (.card-content > *,
         .subsection-gap) are what this dialog actually needed from
         .card-content, not its own padding box too. */
      .notifications-body { padding: 0; }
      /* A manually-drawn field label (see _buildAutoInstallCard), for a
         field whose own ha-form label had to be suppressed so a hint
         could sit between it and its control. Normal weight, not bold/
         medium: matches ha-settings-row's own heading slot (confirmed
         against its real source, even though this file doesn't use that
         component directly, since a custom-component detour for the rest
         of this page's fields wasn't wanted, direct user feedback), not a
         heavier typography scale of its own. The following .hint gets a much
         smaller top margin than .card-content's own generic 16px between
         unrelated blocks: this pair reads as one label+description
         unit, not two separate blocks. */
      .field-label { font-size: var(--ha-font-size-m, 14px); color: var(--primary-text-color); margin: 0; }
      .field-label + .hint { margin-top: var(--ha-space-1, 4px); }
      /* Heads a *group* of rows (Postponement/Auto-update's own size rows),
         not one row's own label+description pair -- medium weight, unlike
         .field-label's deliberately normal weight above, so a group heading
         reads as a level above the rows it introduces instead of blending
         in as just another row label. .subsection-gap (below) gives it (and
         every other subsection start on this page) more room than
         .card-content's own generic 16px between any two adjacent
         children -- direct user feedback, 2026-08-11: within-card hierarchy
         needed the same treatment the page's own card-level structure
         already had ("de hierarchie is iets wat op de pagina goed is maar
         in de secties/cards zelf nog niet"). */
      .subsection-label {
        font-size: var(--ha-font-size-m, 14px); font-weight: var(--ha-font-weight-medium, 500);
        color: var(--primary-text-color); margin: 0;
      }
      /* More specific than .card-content > *:not(:first-child)'s own 16px
         (a real class beats a bare universal selector), so this wins
         without needing !important. :not(:first-child) repeated here too --
         _buildAutoInstallCard's own first row (no intro paragraph above it,
         see that method's own comment) would otherwise get an unwanted 24px
         gap from the card's own top edge instead of sitting flush like
         every other card's first child does. */
      .card-content > .subsection-gap:not(:first-child) { margin-top: var(--ha-space-6, 24px); }
      /* A real divider between a card's own genuinely separate concern
         sections (Postponement's wait-days vs. schedule; Auto-update's
         install rows vs. entity lists) -- styled from ha-form-divider.ts's
         own real, verified source (a plain <hr>, no dedicated standalone HA
         component for this outside ha-form itself), not guessed. 16px on
         both sides, as asked -- margin: 0 on the divider itself so it comes
         from .card-content's own generic *:not(:first-child) 16px above
         (same as any other child) and the *next* element's own matching
         16px margin-top below; .card-content's flex column layout doesn't
         collapse adjacent margins the way normal block flow would, so
         adding a margin-bottom here too would have doubled the gap below
         instead of matching the one above. */
      .divider { border: none; border-top: 1px solid var(--ha-color-border-neutral-quiet); margin: 0; }
      /* Same dimmed/non-interactive convention package-tracker-card.js/
         slideshow-card.js's own .srow-disabled already uses, see
         _buildSettingsRow's own disabled/disabledReason comment. */
      .settings-row-disabled { opacity: .45; pointer-events: none; }
      /* Real body text for a card's own main explanation, not .hint's
         smaller secondary style (2026-08-11, direct user feedback
         researching real HA patterns against cloud-remote-pref.ts/
         ha-config-backup-app-update-backups.ts's own real source: both use
         a plain <p>, secondary *color* only, no smaller font-size --
         everything on this page used to go through .hint regardless of
         whether it was the main point or a minor aside). */
      .section-intro { color: var(--secondary-text-color); font-size: var(--ha-font-size-m, 14px); margin: 0; line-height: 1.4; }
      /* Postponement's own weekday schedule rows (issue #4) group a time
         selector and remove button together into one unit, appended into
         ha-settings-row's own default (content) slot -- keeps the two
         close to each other, rather than the row spacing them apart the
         way two separate top-level children would be. */
      .schedule-time-row-controls { display: flex; align-items: center; gap: var(--ha-space-1, 4px); }
      .schedule-time-row-controls > ha-selector { flex: 0 0 auto; width: 130px; }
      /* Every ha-settings-row in a settings card (switched from
         ha-list-item-base entirely, 2026-08-11 -- see _buildGeneralCard's
         own comment for the full reasoning). Its own :host has no
         vertical padding of its own at all (confirmed against its real
         source -- spacing between stacked rows comes entirely from
         .body's/.content's own internal padding, generous enough on its
         own not to need a wrapper gap on top), but does have a flat
         "padding: 0 var(--ha-space-4)" (16px) horizontally that isn't
         exposed as an overridable custom property the way ha-row-item's
         own padding was -- combined with .card-content's own 16px, a
         row's own text started a full 32px from the card edge instead of
         lining up with every plain paragraph's own 16px. Overridden here
         directly (a plain property, not a custom-property hook) so
         .card-content's own padding is the only one that counts. */
      /* Left (heading/description) vs right (control) split 50/50 by
         default -- confirmed against ha-settings-row.ts's own real source:
         .prefix-wrap (left) has flex: var(--settings-row-prefix-flex, 1),
         .content (right) has a flat, unexposed flex: 1 with no part=""
         to target it directly, so the only real lever is raising the
         left side's own share. 3 (75/25 once both sides' own flex-grow is
         weighed) leaves our controls (a switch, a narrow number field)
         their own natural width instead of stretching them, and gives the
         actual longer text on the left the room it can use -- direct user
         feedback, "vaak staat er links veel meer wat wel wat breedte kan
         gebruiken". */
      /* --settings-row-content-padding-block (default 16px top+bottom,
         also confirmed against the real source, unlike .content's own
         unexposed flex-grow above) zeroed too -- direct user feedback:
         combined with a real ha-input's own genuine 64px height (56px
         base + 8px own bottom padding, confirmed earlier), the row ended
         up 96px tall, reading as "far apart" again for closely related
         settings. Zeroed, the row is exactly as tall as its control
         actually needs (64px), no padding of its own on top. */
      .card-content ha-settings-row { padding-inline: 0; --settings-row-prefix-flex: 3; --settings-row-content-padding-block: 0; }

      /* One shared page grid for all three tabs (2026-07-21, direct user
         feedback: Updates, History and Settings each had their own
         container width before). Values match ha-config-section-updates.ts's
         own static styles exactly (confirmed against its real source, not
         approximated pixels); Updates just happened to be the first tab
         built against that reference. */
      .content--groups, .content--form, .content--list {
        padding: var(--ha-space-7, 28px) var(--ha-space-5, 20px) 0;
        max-width: 1040px; margin: 0 auto;
      }
      /* .content--form's own bottom padding, not a trailing margin on
         .settings-cards. Updates/History both get their own trailing
         space from a margin on their actual last card/section (a plain
         block context there, see .update-groups/.history-section-card),
         but .settings-cards is itself a flex column with no border/padding
         of its own separating it from .content--form, so a margin-bottom
         on it was liable to collapse straight through and not reliably
         show up in the scrollable area (found live: it didn't). Padding
         never collapses, so this is the more robust fix for this one
         container specifically. */
      .content--form { padding-bottom: var(--ha-space-6, 24px); }
      /* One rule for every capped/centered 600px card/alert on this tab,
         not a separate copy per DOM depth -- found by review: the rollout-
         queue-card fix (below) originally added its own third literal copy
         of this exact declaration next to two that already existed. The
         Installing card (_buildInstallingCard) and the empty-state
         card are appended directly to .update-groups-outer, not
         .update-groups -- found live, 2026-07-27, direct user feedback
         ("hij staat meer naar rechts"): a selector scoped to only
         .update-groups ha-card doesn't match those, so they fell through
         with no width cap or centering at all, rendering full-width
         instead of the same capped/centered 600px column every other card
         gets. A future sibling-level card type only needs adding to this
         one selector list, not a fourth copy of the declaration -- missed
         once anyway (found live, 2026-08-03, direct user feedback "card
         valt buiten het grid"): History's own empty state
         (buildEmptyStateCard(tr.history_empty), _buildHistoryList's own
         early return) is appended directly to .content--list, a sibling
         level this list didn't cover either, so it rendered at the full
         page width instead of matching every other card on that same tab
         (.history-section-card, further below). Missed again
         (found live, 2026-08-11, direct user feedback "houdt geen rekening
         met het grid"): the load-error alert (_renderContent's own
         this._loadError branch) is appended directly to .content--groups/
         .content--form/.content--list itself -- whichever tab happened to
         be active when the load failed -- a level shallower still, since
         it's shown before any of those tabs' own inner containers exist
         yet. */
      .update-groups-outer > ha-alert,
      .update-groups-outer > ha-card,
      .content--list > ha-card,
      .content--groups > ha-alert,
      .content--form > ha-alert,
      .content--list > ha-alert,
      .update-groups ha-card {
        display: block; max-width: 600px; margin: 0 auto var(--ha-space-6, 24px);
      }
      .update-groups { display: block; }
      /* .update-groups-outer, not .update-groups -- same reasoning as the
         width-cap/centering rule above (found live, 2026-07-27, then again
         2026-08-03 for History's own empty state): the Installing card
         (_buildInstallingCard) is also appended directly to
         .update-groups-outer, not nested inside .update-groups, so a
         selector scoped to only .update-groups fell through for it too --
         found live, 2026-08-09: the Installing section's own title/
         padding looked visibly different from every other card. Both card
         types share _buildCardShell, so they need to share this styling
         too; .update-groups-outer (a descendant selector, not just a
         direct-child one) still matches everything nested under
         .update-groups exactly as before, this only adds coverage for a
         card sitting one level shallower. */
      .update-groups-outer .card-content { padding: 0; display: block; }
      .update-groups-outer .card-header {
        display: flex; align-items: center; justify-content: space-between;
        gap: var(--ha-space-2, 8px);
        padding: var(--ha-space-4, 16px) var(--ha-space-2, 8px) 0 var(--ha-space-4, 16px);
      }
      .update-groups-outer .title { font-size: var(--ha-font-size-l, 18px); }
      /* Not scoped to .update-groups: the History tab's own empty state
         (see _buildHistoryList) reuses this same class/markup shape, not
         just the Updates tab's. */
      .no-updates { padding: 16px; }
      /* The Updates tab's own two empty states (_buildUpdatesEmptyState):
         same visual recipe as the detail dialog's own .dialog-header --
         big centered icon, bold title, text below -- its own dedicated
         classes, not literally shared ones (that header's real markup is
         built around a live entity's state-badge, which doesn't apply
         here at all). */
      .empty-state-header {
        display: flex; flex-direction: column; align-items: center; text-align: center;
        gap: var(--ha-space-2, 8px); padding: var(--ha-space-6, 24px) var(--ha-space-4, 16px);
      }
      .empty-state-icon { --mdc-icon-size: 48px; color: var(--ha-color-on-success-normal); }
      .empty-state-title {
        color: var(--primary-text-color);
        font-size: var(--ha-font-size-xl, 20px); font-weight: var(--ha-font-weight-bold, 700);
      }
      /* Same values as .hint elsewhere in this file, not a new size of its
         own -- this is that same secondary, de-emphasized role, just
         centered here instead of left-aligned. */
      .empty-state-text {
        color: var(--secondary-text-color); font-size: var(--ha-font-size-s, 13px);
        line-height: 1.4; max-width: 400px;
      }
      /* The vote-nudge section underneath (same method): a plain heading
         (.history-section-heading, the same class the History tab's own
         "Today"/"This week" headings use) plus a real History-row-shaped
         card, not another ha-card wrapping the whole section -- same
         600px width cap as every other card on this tab, applied to this
         wrapper itself since it's a plain div the existing per-ha-card
         selector above doesn't reach. */
      /* Own trailing margin-bottom, same token the shared ha-card/ha-alert
         rule above gives every other card -- this page's own trailing
         space always comes from whatever its own actual last element is
         (see that rule's own comment), and a plain div here doesn't match
         that selector at all (ha-card/ha-alert only). */
      .vote-nudge-section { max-width: 600px; margin: 0 auto var(--ha-space-6, 24px); }
      .vote-nudge-section ha-card { width: 100%; }
      /* The shared .update-groups-outer ha-list-base rule further below
         (margin-bottom: 8px, meant for the normal Updates-tab list rows)
         still applies here too -- this card's own list is one more
         descendant of .update-groups-outer. Zeroed here specifically:
         left in place, it stacked with .vote-nudge-actions' own top
         padding below for a visibly bigger gap than intended. */
      .vote-nudge-section ha-list-base { margin-bottom: 0; }
      /* Part of the row's own card (see _renderVoteNudgeCandidate), not a
         sibling below it -- its own padding since it's not using the
         .card-content class (that'd be zeroed by .update-groups-outer
         .card-content above, same reasoning _buildUpdatesEmptyState's own
         nudgeBody already ran into). Almost no top padding on purpose,
         full padding on the rest -- direct user feedback: this row+buttons
         pair should read as one unit, not two separately-spaced blocks. */
      .vote-nudge-actions {
        display: flex; align-items: center; gap: var(--ha-space-2, 8px);
        /* Bottom padding tightened from the original --ha-space-4 (16px):
           this row is no longer the card's own last element now that
           .vote-nudge-skip follows it, that breathing room belongs at the
           true bottom now, not stacked again on top of .vote-nudge-skip's
           own padding too. */
        padding: var(--ha-space-1, 4px) var(--ha-space-4, 16px) var(--ha-space-2, 8px);
      }
      /* Each button fills half the row (flex: 1). A real count label
         stays at the normal --ha-space-1 icon/label gap (the default
         below); only the true icon-only case (zero votes on that side,
         see _renderVoteNudgeCandidate's own comment) zeroes it, via the
         vote-nudge-icon-only class those buttons get instead.
         --ha-space-1: 0 specifically neutralizes ha-button's own real
         source (verified against @home-assistant/webawesome's
         button.styles.js): slot[name="start"]::slotted(*) always adds
         margin-inline-end using this exact token, meant as the gap before
         a label -- with no label at all, that leftover margin visibly
         pushed the icon off from the base .button's own already-centered
         (justify-content: center) layout. Set here, not ::part(start):
         ha-progress-button's own template never exportparts its inner
         ha-button (confirmed against its real source), so no ::part()
         chain reaches that deep from outside either component; a plain
         custom property is the only thing that actually cascades through
         both shadow boundaries down to it. */
      .vote-nudge-actions ha-progress-button,
      .vote-nudge-actions ha-button {
        flex: 1;
      }
      /* "Mark as healthy" while the installed version still needs a restart
         (see _buildVoteControls): the button itself is truly disabled, the
         transparent catcher on top takes the tap a disabled button would
         swallow. */
      .vote-restart-pending-wrap { position: relative; display: inline-flex; }
      .vote-restart-pending-catcher { position: absolute; inset: 0; cursor: pointer; border-radius: var(--ha-border-radius-pill, 9999px); }
      .vote-restart-pending-catcher:focus-visible { outline: 2px solid var(--primary-color); outline-offset: 2px; }
      .vote-nudge-actions ha-progress-button.vote-nudge-icon-only,
      .vote-nudge-actions ha-button.vote-nudge-icon-only {
        --ha-space-1: 0px;
      }
      /* Its own full-width row under .vote-nudge-actions, not one of its
         flex children -- a text-labeled "Skip" at half-width next to two
         icon-only buttons would read as oddly unbalanced. No top padding
         of its own (the --ha-space-2 above it, on .vote-nudge-actions' own
         now-tightened bottom, is the only gap between the two rows); the
         full --ha-space-4 card-bottom breathing room moved here instead,
         since this is now the card's real last element. */
      .vote-nudge-skip {
        display: block;
        width: 100%;
        padding: 0 var(--ha-space-4, 16px) var(--ha-space-4, 16px);
      }

      /* History tab: one shared outlined ha-card/ha-list-base per date
         section (see _buildHistoryList), same 600px width as the Updates/
         Settings cards above, grouped under plain-text date headings
         (historySections). Used to be one separate ha-card per entry
         instead -- changed live, 2026-12-17, direct user feedback: a long
         History tab built so many individual ha-card/ha-list-base custom
         elements that the detail dialog's own entrance animation, right
         after tapping a row, consistently never got a frame of its own to
         play at all on mobile Safari (confirmed by temporarily capping
         the tab to 3 rendered entries, which made the animation come
         back). Same grouped shape _buildUpdatesList's own per-group list
         already uses, not a new pattern. */
      .history-section-card { max-width: 600px; margin: 0 auto var(--ha-space-6, 24px); }
      .history-section-card .card-content { padding: 0; display: block; }
      /* Two earlier attempts at feeding ha-list-item-button's own hover/
         focus/active background a matching border-radius (via ::part(base),
         then via its own --ha-list-item-focus-radius custom property) were
         both confirmed live, 2026-11-07, to have no visible effect at all --
         whatever is actually blocking that CSS from reaching the shadow
         DOM, clipping the card itself sidesteps it entirely: ha-card's own
         real source sets no overflow of its own, so anything inside it
         (a square ripple included) can draw straight through its rounded
         corners regardless of its own border-radius. This also needs no
         per-row first/last-child logic for the Updates tab's own grouped
         cards below: the card's own boundary clips everything inside it
         uniformly, a middle row's own square corners were never touching
         that boundary to begin with. */
      .history-section-card,
      .update-groups-outer ha-card,
      .dialog-history ha-card { overflow: hidden; }
      /* No top margin: the gap above a section (including the very first
         one) already comes from the page's own top padding, or from the
         previous section's own .history-section-card margin-bottom. */
      .history-section-heading {
        font-size: var(--ha-font-size-l, 18px); font-weight: var(--ha-font-weight-medium, 500);
        max-width: 600px; margin: 0 auto var(--ha-space-2, 8px);
      }
      /* "Toon oudere geschiedenis" -- same 600px centered column as the
         cards/headings above it. It's the last element on this tab when
         shown, so it needs its own margin-bottom (History's trailing page
         space normally comes from the last .history-section-card's own
         margin-bottom, see the shared page-grid comment further below --
         without this, that space landed above the button instead of below
         it, the button then sitting flush against the bottom edge). */
      .history-load-older { max-width: 600px; margin: 0 auto var(--ha-space-6, 24px); text-align: center; }

      /* Detail dialog, a real ha-adaptive-dialog (see _ensureShell).
         Confirmed against a current stable release tag's real source, not
         guessed: plain ha-dialog itself has no bottom-sheet/drawer mode at
         all, it only ever renders an edge-to-edge fullscreen dialog below
         ~450px width or ~500px height, a correction of an earlier, wrong
         assumption in this same comment. The actual drawer behaviour, used
         by HA's own more-info dialog on mobile, comes from
         ha-adaptive-dialog swapping in a nested ha-bottom-sheet below
         ~870px width or ~500px height instead, which is why the switch was
         made. None of the old MDC-dialog implementation's custom
         properties (--mdc-dialog-*, --dialog-container-padding,
         --vertical-align-dialog, ...) exist on either current component, so
         setting them here would be a silent no-op. Content sizing already
         defaults sensibly (min(580px, 95vw) in dialog mode), so no width
         override needed. The one thing that *did* need fixing: the footer
         must be real light-DOM content with slot="footer" (see the
         actions.slot assignment in _openDetailDialog), an unslotted
         sticky-positioned div was landing inside the dialog's own
         scrollable .body along with everything else instead of in its
         dedicated, already-styled footer area, which is what was breaking
         scrolling and cramming the action buttons oddly.
         ::slotted([slot="footer"]) inside both ha-dialog's and
         ha-bottom-sheet's own styles already provides the flex/gap/padding
         for that area, so nothing extra is needed here for it either.
         Below: forces the bottom-sheet mode to always use the full
         available height instead of auto-sizing to content, direct
         request -- a plain custom property on this host element, not a
         change inside either component: both --ha-bottom-sheet-height and
         --ha-bottom-sheet-max-height are real, documented cssprops on
         ha-bottom-sheet itself, inherited down through ha-adaptive-dialog's
         own shadow root the same way any CSS custom property crosses a
         shadow boundary. Both still get clamped by ha-bottom-sheet's own
         safe-area-aware ceiling (max(safe-area-inset-top, 48px) kept clear
         at the top), so this can't push the sheet over the status bar/
         notch on its own. No effect on dialog mode: ha-dialog never reads
         either of these custom properties. */
      ha-adaptive-dialog { --ha-bottom-sheet-height: 100dvh; --ha-bottom-sheet-max-height: 100dvh; }
      .dialog-content { display: flex; flex-direction: column; gap: var(--ha-space-4, 16px); }
      .dialog-content h3 {
        margin: 0; font-size: var(--ha-font-size-m, 14px);
        font-weight: var(--ha-font-weight-medium, 500); color: var(--primary-text-color);
      }
      .release-notes-heading { display: flex; align-items: center; gap: var(--ha-space-2, 8px); flex-wrap: wrap; }
      /* Marketplace's own download count (insertReleaseNotesSection's own
         comment): a plain, un-badged inline span, a fact sitting right
         next to this h3's own title, not a separate pill competing with
         it for attention. Secondary-text color, same as
         every other small supporting detail in this dialog (e.g. .dialog-
         header-status's own neutral default), smaller than the heading's
         own 14px (.release-notes-heading above) since it's a parenthetical,
         not a second heading. */
      .release-notes-downloads {
        display: inline-flex; align-items: center; gap: 2px;
        font-size: var(--ha-font-size-s, 13px); font-weight: var(--ha-font-weight-normal, 400);
        color: var(--secondary-text-color);
      }
      .release-notes-downloads ha-svg-icon { --mdc-icon-size: 14px; }
      .dialog-content hr { border-color: var(--divider-color); border-bottom: none; margin: 0; }
      /* :not([hidden]), not a bare .dialog-community-section selector --
         found live, 2026-07-22: a bare class selector has the exact same
         specificity as the UA's own [hidden] rule, and since this one comes
         later in the cascade it was winning, silently keeping the section's
         "not yet rated" placeholder text visible even for an entity that
         turned out not identifiable at all (section.hidden = true was never
         actually taking effect). :not([hidden]) only matches while the
         attribute is absent, so [hidden] governs cleanly on its own once
         it's set. */
      /* A wider gap than infoGroup's own (see below) between the divider,
         the info group, and the action controls -- three distinct blocks,
         not one uniform stack. Explicit margin-top on the section's own
         leading divider, on top of that gap, not instead of it -- direct
         user feedback, 2026-07-27: the release-link row right above this
         section read as flush against the divider, with not enough
         breathing room to read as a new section starting. */
      .dialog-community-section:not([hidden]) { display: flex; flex-direction: column; gap: var(--ha-space-3, 12px); }
      .dialog-community-section > hr:first-child { margin-top: var(--ha-space-2, 8px); }
      .dialog-community-section p { margin: 0; }
      /* Tight, not the section's own wider gap: the question and the
         verdict readout read as one connected pair of facts, found live,
         2026-07-22 -- see _buildCommunitySection's own comment. */
      .dialog-community-info { display: flex; flex-direction: column; gap: var(--ha-space-1, 4px); }
      /* Extra space above "Other jumps to this version" specifically, on
         top of infoGroup's own tight 4px -- direct user feedback,
         2026-07-27: the verdict line, the "other jumps" heading, and every
         other-jump row all ran together as one dense block with no visual
         cue that "other jumps" starts a new, separate list. */
      .dialog-community-info > .hint { margin-top: var(--ha-space-2, 8px); }
      /* .step-detail's own margin-top (4px, meant for the timeline's own
         plain block stacking, no flex gap of its own) would otherwise add
         on top of infoGroup's own 4px flex gap between addDetailWithIcon's
         rows (doubling the gap to 8px) and before the first one too (a
         flex item's margin is never collapsed away) -- zeroed here so
         infoGroup's own single gap is the only spacing in play, same as
         every other row already in this same flex column. */
      .dialog-community-info > .step-detail { margin-top: 0; }
      /* The verdict sentence is this section's own headline fact, not a
         secondary detail the way every other .step-detail is in the
         timeline (there, it always sits under that step's own bold title,
         correctly subordinate to it) -- direct user feedback, 2026-12-06,
         from a real screenshot: it read as no more important than "Other
         jumps to this version" right below it, barely bigger than that
         .hint text. Back to this page's own normal 14px/primary-color line
         (matching what the .dialog-community-verdict-line it replaced
         already had), scoped to just the sentence's own span, not the
         whole .step-detail-icon-content wrapper around it -- the reason
         list/"N more" hint nested inside that wrapper stay exactly as
         secondary as the timeline's own copy. */
      .dialog-community-info .step-detail-icon-content > span {
        font-size: var(--ha-font-size-m, 14px);
        color: var(--primary-text-color);
      }
      /* Same 18px the "Other jumps" rows right below (still plain
         .dialog-community-verdict-line ones) already use -- left at the
         timeline's own smaller 16px here, this line's icon would read as
         less prominent than a less important fact's own icon right under
         it, backwards from the text-size fix just above. */
      .dialog-community-info > .step-detail-icon > ha-svg-icon {
        --mdc-icon-size: 18px;
      }
      /* :not([hidden]), same reasoning as .dialog-community-section above
         (found live there 2026-07-22, same bug independently found here via
         a screenshot 2026-07-29): a bare class selector ties the UA's own
         [hidden] rule in specificity and wins by coming later in the
         cascade, so verdictRow.hidden = true (_buildCommunitySection, for
         "you have no vote of your own, but others do -- the aggregate row
         below already covers it") silently failed to hide anything, leaving
         its stale "No one's reported on this jump yet." placeholder text
         (set at build time, before the real fetch resolves) visibly
         contradicting the aggregate/trusted-vote rows right below it. */
      .dialog-community-verdict-line:not([hidden]) { display: flex; align-items: center; gap: var(--ha-space-2, 8px); }
      .dialog-community-verdict-line ha-svg-icon { --mdc-icon-size: 18px; flex-shrink: 0; }
      /* buildReleaseNotesLoader's own placeholder -- centered, same small
         fixed footprint regardless of how long the notes it's standing in
         for turn out to be, so removing it never itself causes a jump. */
      .release-notes-loader { display: flex; justify-content: center; padding: var(--ha-space-4, 16px) 0; }
      /* Each reported problematic reason (category line + its own optional
         notes/link) as one visually grouped block -- direct user feedback,
         2026-07-29, from an actual screenshot: notes/link floating as
         plain unindented lines read as orphaned, disconnected from the
         category line above them, especially with more than one reason
         stacked back to back. Indented to align under the category text
         itself (18px icon + 8px gap), not under the icon. */
      .community-reason-item:not(:first-child) { margin-top: var(--ha-space-2, 8px); }
      .community-reason-item > .hint { margin-left: 26px; margin-top: var(--ha-space-1, 4px); }
      /* The category label itself (e.g. "Breaking change") -- found by
         review, 2026-08-19: .dialog-community-verdict-line has no font-size/
         color of its own, so here, nested one level down inside a reason
         item, it silently inherited the surrounding dialog's own full-size/
         primary-color text -- reading as heavier than the .hint notes/link
         directly below it, almost as heavy as a timeline step's own title.
         Scoped to .community-reason-item specifically, not the bare class,
         so this stays untouched. The primary verdict sentence in
         _buildCommunitySection/addCommunityDetail moved off this class
         entirely, 2026-12-06 (see addDetailWithIcon below instead). */
      .community-reason-item .dialog-community-verdict-line {
        font-size: var(--ha-font-size-s, 13px); color: var(--secondary-text-color);
      }
      /* buildReasonList's own several-reasons list, a real <ul>, native
         bullet markers instead of a repeated alert icon per line (see that
         function's own comment, direct user feedback, 2026-11-29). Keyed
         off .step-detail-icon-content, not off .step-content/.dialog-
         community-info (found by review, 2026-12-06: addDetailWithIcon's
         own return value is always a .step-detail-icon-content wrapper
         regardless of which ancestor called it, the real constant here,
         so a third caller never needs a third duplicated selector branch)
         -- it already lines up under the sentence text and inherits
         .step-detail's own font-size/color, no margin/size/color of its
         own needed here, only the bullet's own left padding and spacing
         between several reasons. */
      .step-detail-icon-content .community-reason-list {
        margin: 0;
        padding-left: var(--ha-space-5, 20px);
      }
      .step-detail-icon-content .community-reason-list li:not(:first-child) {
        margin-top: var(--ha-space-2, 8px);
      }
      .step-detail-icon-content .community-reason-list li > .hint {
        margin-top: var(--ha-space-1, 4px);
      }
      .dialog-vote { display: flex; flex-wrap: wrap; align-items: center; gap: var(--ha-space-2, 8px); }
      .dialog-vote > div { width: 100%; }
      /* :not(:first-child), not an unconditional margin-top -- found live,
         2026-07-22: Journey B's form has no intro paragraph before it (it's
         formContainer's own first child there), so this used to double up
         with .dialog-vote's own flex gap above it, one gap too many between
         the buttons and the form. Journey A's intro paragraph still gets
         this same spacing below it, since ha-form isn't the first child
         there. */
      .dialog-vote ha-form:not(:first-child) { margin-top: var(--ha-space-2, 8px); }
      .dialog-vote ha-form { display: block; }
      .dialog-community-confirmed { color: var(--primary-text-color); }
      /* Large and letter-spaced, meant to be read off a phone/laptop while
         typing it into GitHub's own device page, see _buildCommunityCard. */
      .community-link-code {
        font-family: var(--ha-font-family-code, monospace); font-size: var(--ha-font-size-2xl, 28px);
        letter-spacing: 0.15em; margin: var(--ha-space-2, 8px) 0;
      }
      /* The dialog's own "title card" (icon, name, status), styled as its
         own bordered box, direct user feedback, 2026-11-05, same
         treatment (border/radius/padding) as the Settings tab's own
         .general-enabled-row. Icon stacked above the name/status, not
         beside it (a further revision the same day): no single real HA
         page actually does this exact arrangement (checked: Settings >
         Devices & services's own integration cards keep the icon beside
         the text, not above it), this is this project's own design,
         kept to HA's own real spacing/typography tokens throughout rather
         than inventing new values. Replaces the former right-aligned
         .state column (the status moved into .dialog-header-status
         instead, see _openDetailDialog's own comment) and the plain
         .dialog-content hr divider .timeline used to draw right underneath
         it (see .timeline's own comment): this box is the boundary now, a
         second one directly below it just doubled up. */
      .dialog-header {
        display: flex; flex-direction: column; align-items: center; text-align: center;
        gap: var(--ha-space-2, 8px);
        border-radius: 8px;
        padding: var(--ha-space-4, 16px);
      }
      /* 64px, not state-badge's own real default (40px, confirmed against
         its actual source), direct user feedback, 2026-11-05: the icon
         is this card's own one focal point now that it sits alone above
         the text, rather than sharing a row with it. Scoped to this one
         header only, not a global override. */
      .dialog-header state-badge { width: 64px; height: 64px; }
      /* The fallback mdi icon (no entity_picture at all, almost always a
         custom card) never grew to match: a real picture is painted as
         the host's own background (background-size: cover, confirmed
         against state-badge.ts's real source), so it fills whatever box
         width/height above makes, but the fallback icon is a separate
         child (<ha-state-icon>, confirmed against its real source, no
         width/height of its own, state-badge.ts never sets any either),
         so it just sat at its own fixed, unrelated default size inside
         this much bigger box. --mdc-icon-size
         is ha-icon's/ha-svg-icon's own real sizing token, a plain CSS
         custom property, so it cascades straight through state-badge's
         own shadow DOM from here with no selector needed past the host.
         36px, not a literal 64:40 scale-up of the 24px default (38.4px):
         close to that same ratio, rounded to a plainer number. */
      .dialog-header state-badge { --mdc-icon-size: 36px; }
      /* .has-logo (see this card's own JS comment for why): a fixed wide
         box instead of the 64px square above, for an unusually wide
         wordmark, and background-size: contain instead of state-badge's
         own real "cover" default, so the whole logo actually fits rather
         than getting cropped to fill a square. width: auto was tried
         first and found live, 2026-11-05, to not actually work: state-
         badge renders no child content at all for a picture (confirmed
         against its real source, just a background-image set directly on
         the host), so an empty box has nothing of its own to auto-size
         width against and collapses toward zero instead. background-
         repeat: no-repeat, also found live the same day: state-badge's own
         real :host CSS never sets this either way, so the plain CSS
         default (repeat) tiled a second, partial copy of the logo into
         whatever empty space contain left in this wider box. */
      /* background-position: center, also found live, 2026-11-05: the
         plain CSS default (0% 0%, top-left) left whatever empty space
         contain didn't fill sitting at the bottom/right instead of split
         evenly, so a logo not exactly matching this box's own ratio sat
         pinned to the top, its own real bottom edge landing
         well short of the box's own rounded bottom corners below it
         (border-radius: 0 here for the same reason: a contain-fitted
         image this box doesn't exactly fill rarely touches its own
         rounded corners at all, so that radius was never doing anything
         but confusing exactly this). .has-no-radius in this selector too,
         not just .has-logo: every entity in this whole panel is domain
         "update" (state-badge's own getClass(), confirmed against its real
         source), so .has-no-radius is always present right alongside
         .has-logo, and that class's own border-radius rule below this one
         (same specificity otherwise, later in the stylesheet) would
         silently win the radius back without this, found live the same
         day: a stray rounded corner still showing after border-radius: 0
         was already set here. */
      .dialog-header state-badge.has-no-radius.has-logo {
        width: 160px; height: 84px; background-size: contain; background-repeat: no-repeat;
        background-position: center; background-color: transparent; border-radius: 0;
      }
      /* Rounded corners on every badge in this whole panel (list rows on
         both tabs, this header), not just this header's own bigger one,
         direct user feedback, 2026-11-05: "daar wordt alles net wat
         vriendelijker van". Targets .has-no-radius specifically, not
         .has-image (tried first, found live the same session: state-badge's
         own real getClass() (confirmed against its actual source)
         hardcodes has-no-radius: true for every entity in the "update"
         domain specifically, regardless of whether it has a real picture or
         not, has-image is genuinely unreachable for every entity this whole
         panel ever shows). --ha-border-radius-md (8px, confirmed against
         its own real default), not --ha-picture-border-radius (12px): too
         rounded on this rule's own 40px default row size, direct user
         feedback the same session, the bigger 64px header icon below
         keeps its own, separately tuned radius instead, scoped on top of
         this one. Both turned down a notch further: rows from
         --ha-border-radius-md (8px) to -sm (4px), the header from -lg
         (12px) to -md (8px). */
      state-badge.has-no-radius { border-radius: var(--ha-border-radius-sm, 4px); }
      .dialog-header state-badge.has-no-radius { border-radius: var(--ha-border-radius-md, 8px); }
      .dialog-header-info { display: flex; flex-direction: column; align-items: center; gap: var(--ha-space-2, 8px); min-width: 0; max-width: 100%; }
      /* Wraps across multiple lines instead of state-info's own forced
         single-line ellipsis (see this header's own top comment), the
         entire reason this card stopped using that component. Sized up
         from state-info's own real .name rule (plain --primary-text-color,
         no explicit size/weight of its own, confirmed against its real
         source) to read as this card's own title, not just another line of
         body text. */
      .dialog-header-name {
        color: var(--primary-text-color);
        font-size: var(--ha-font-size-xl, 20px); font-weight: var(--ha-font-weight-bold, 700);
        line-height: var(--ha-line-height-condensed); overflow-wrap: break-word;
      }
      /* ha-badge's own real default styling already fits (rounded pill,
         secondary-text color), only --ha-badge-size turned down a notch
         (its own real default, 36px, read as too tall next to this card's
         own compact name/status stack), its own exposed custom property,
         not a shadow-DOM override fight. */
      .dialog-header-status { --ha-badge-size: 28px; }
      /* A genuine Zigbee device's own manufacturer/model (or, when that's
         already said by the name itself, a plain "Zigbee2MQTT" link
         instead, see _buildDeviceIdentityLine's own top comment), small
         secondary-text either way, not competing with the real title
         above it. The clickable variant only ever differs by color/
         underline, same link convention ha-markdown's own real anchors
         already use elsewhere in this panel, not a one-off treatment. */
      .dialog-header-identity { color: var(--secondary-text-color); font-size: var(--ha-font-size-s, 13px); }
      .dialog-header-identity-link { color: var(--primary-color); text-decoration: underline; cursor: pointer; }
      /* The update-detail dialog's own timeline (_buildTimeline), replacing
         the old readyAlert/statusAlert/heldBackAlert stack -- .step/.step-
         start/.step-icon/.step-line/.step-content and the rules below are
         a translation of Home Assistant's own real ha-timeline
         component's actual static styles (confirmed against its real
         source, src/components/trace/ha-timeline.ts), not an
         approximation: every selector below is that component's own
         :host/:host([not-enabled])/:host(:not([lastItem]))/ha-svg-icon/
         .line/.content rule, same property values, just :host and its
         own attribute selectors renamed to .step and its own child
         classes (.not-enabled/.last) since the real element itself
         turned out to only be registered once the Automation Trace
         panel's own JS chunk happens to already be loaded in the browser
         (direct user feedback, 2026-08-12, found live: outline visible,
         markers/icons not, in a session that had never opened that other
         panel) -- this reproduces its look without that dependency.
         --timeline-color and its own --timeline-ball-color/
         --timeline-line-color overrides are the same real custom
         properties too, not renamed. One deliberate deviation: the real
         component's own [raised] 1.3x icon scale (used there for
         automation trace's own "currently executing" emphasis) isn't
         used here at all -- direct user feedback, 2026-08-12, tried
         faithfully first: looked messy for this dialog's own "active
         step" case, --timeline-color's own color change already carries
         that emphasis on its own. */
      .step { display: flex; flex-direction: row; }
      .step:not(.last) { min-height: 50px; }
      .step-start {
        display: flex; flex-direction: column; align-items: center;
        margin-inline-end: 8px; width: 24px;
      }
      .step.not-enabled .step-icon { opacity: 0.5; }
      .step-icon {
        color: var(--timeline-ball-color, var(--timeline-color, var(--secondary-text-color)));
        border-radius: var(--ha-border-radius-circle);
      }
      /* Neutral and dimmed by default -- not this step's own
         --timeline-color at all (an active/blocked/upcoming step's own
         line no longer implies "the path ahead already happened", see
         addStep's own .done comment), and opacity-dimmed the same 0.5
         ratio .not-enabled's own icon already uses, not full-strength
         --secondary-text-color -- direct user feedback, 2026-08-14: a
         solid grey line read as more prominent than the dimmed grey
         icons right next to it. */
      .step-line { flex: 1; width: 2px; background-color: var(--secondary-text-color); opacity: 0.5; margin: 4px 0; }
      /* Only a genuinely done step's own line picks up its real
         --timeline-color (success), at full strength -- that segment of
         the journey has actually completed. */
      .step.done .step-line {
        background-color: var(--timeline-line-color, var(--timeline-color, var(--secondary-text-color)));
        opacity: 1;
      }
      /* The real component never renders this element at all for its own
         lastItem (a conditional in its own template, see this rule's own
         intro comment) -- .step-line here is always created regardless
         (addStep doesn't know yet which step will end up last), so it
         needs this explicit suppression instead. */
      .step.last .step-line { display: none; }
      .step-content { margin-top: 2px; }
      .step:not(.last) .step-content { padding-bottom: 16px; }
      /* The custom-message block's own divider (_buildTimeline, between
         that block and the real steps below it) -- .dialog-content
         hr.custom-message-divider, not just .custom-message-divider:
         needs a higher specificity than the plain .dialog-content hr
         rule above (which this overrides on purpose, margin: 0 there)
         to win regardless of declaration order. */
      .dialog-content hr.custom-message-divider { margin: var(--ha-space-3, 12px) 0; }
      /* Experiment, easy to revert (just restore the plain
         "padding-top: var(--ha-space-3, 12px)" declaration this replaced,
         and go back to unconditionally drawing Release notes' own leading
         <hr>, see insertReleaseNotesSection's own skipLeadingHr comment):
         a real box now, same border-radius/padding shape .dialog-header
         already uses, to see whether this reads calmer than the plain
         top-padding version it replaces. A light neutral fill, not a
         border, via --ha-color-fill-neutral-quiet-resting, a real,
         widely-used HA token for exactly this "subtle grey card
         background" look (confirmed against its real source,
         semantic.globals.ts, and against its own real usage: integration
         cards, automation notes, map overlays, suggestion cards).
         margin-bottom: skipping the leading <hr> below also removed one
         of the two .dialog-content flex-gap applications that used to
         sit either side of it, so Release notes ended up only half as far
         from this box as every other section is from its own neighbor. */
      .timeline {
        display: flex; flex-direction: column;
        background: var(--ha-color-fill-neutral-quiet-resting); border-radius: 8px;
        padding: var(--ha-space-4, 16px);
        margin-bottom: var(--ha-space-3, 12px);
      }
      .step-title-row { display: flex; align-items: center; gap: var(--ha-space-2, 8px); flex-wrap: wrap; min-height: 22px; }
      .step-title { font-size: var(--ha-font-size-m, 14px); font-weight: var(--ha-font-weight-medium, 500); }
      .step-time { font-size: var(--ha-font-size-s, 13px); color: var(--secondary-text-color); font-variant-numeric: tabular-nums; }
      .step-detail { margin: var(--ha-space-1, 4px) 0 0; font-size: var(--ha-font-size-s, 13px); color: var(--secondary-text-color); }
      /* Same icon+gap shape as .dialog-community-verdict-line below (the
         standalone Community section, still used by History's own Journey
         B) -- direct user feedback, 2026-08-14: the timeline's own
         community detail needed the same recognizable icon as the
         verdict pill/badge elsewhere in this panel, not plain text alone.
         .step-detail's own font-size/color above still applies (this is
         still a .step-detail), only icon+gap layout is added here. */
      .step-detail-icon { display: flex; align-items: center; gap: var(--ha-space-1, 4px); }
      .step-detail-icon ha-svg-icon { --mdc-icon-size: 16px; flex-shrink: 0; }
      /* addDetailWithIcon's own text wrapper, a flex column, so a caller
         can append further block content (addCommunityDetail's own
         buildReasonList) right after the text and have it line up under
         that text by construction, not via a margin guessed to match the
         icon's width (direct user feedback, 2026-11-29, a fragile fix
         this replaces outright). Icon aligned to the top of this column,
         not vertically centered across however tall it grows once a list
         is inside it, scoped by :has() so addDetailWithInfoButton's own
         single-line span+button row (same .step-detail-icon class, never
         has this wrapper) keeps its own center alignment untouched. */
      .step-detail-icon:has(> .step-detail-icon-content) { align-items: flex-start; }
      .step-detail-icon-content { display: flex; flex-direction: column; gap: var(--ha-space-1, 4px); }
      /* xs, next to 13px .step-detail text, not ha-icon-button's own
         default 48px touch target. --mdc-icon-button-size (tried first)
         is a dead property on this real component, confirmed against
         its real current source: ha-icon-button now wraps ha-button, and
         reads --ha-icon-button-size instead (--mdc-icon-button-size isn't
         read anywhere in it at all), so the 48px default silently stayed
         in effect, leaving a lot of empty space above/below the row's own
         text, confirmed live 2026-11-27. --ha-icon-button-padding-inline
         zeroed too, its own separate horizontal-only padding hook, same
         real source. --mdc-icon-size stays: that one genuinely is read by
         ha-svg-icon itself (confirmed live by the line above this one,
         already working), a different component from ha-icon-button. */
      .step-detail-info-button {
        --ha-icon-button-size: 20px;
        --ha-icon-button-padding-inline: 0;
        --mdc-icon-size: 16px;
        flex-shrink: 0;
      }
      /* This step's own shared action row (getActionsRow) -- its own
         primary action (Force ready/Unskip/Cancel) plus, when present, the
         report/update-report toggle (_buildVoteControls's own toggleBtn,
         handed this same row via addReportControls), main action first. */
      .step-actions { margin-top: var(--ha-space-2, 8px); display: flex; align-items: center; gap: var(--ha-space-2, 8px); flex-wrap: wrap; }
      ha-alert { display: block; }
      .dialog-rows { display: flex; flex-direction: column; }
      /* No gap/padding/font-size overrides -- more-info-update.ts's own
         .row is exactly this and nothing else, confirmed against its real
         static styles, not approximated. */
      .row { margin: 0; display: flex; flex-direction: row; justify-content: space-between; }
      /* Timeline of ha-cards, same building block/spacing as the Settings
         tab's own .settings-cards (direct user feedback: the old plain
         <ul> "felt nothing like HA"). */
      .dialog-history { display: flex; flex-direction: column; gap: var(--ha-space-2, 8px); }
      .dialog-history ha-card { margin: 0; }
      /* padding: 0, not just no extra top override. The shared
         .card-content rule (used by every card in this file, Settings
         included) already sets 0 16px 16px on its own, which must be
         canceled here explicitly, not merely left un-added-to. Changed
         2026-07-22, direct user feedback: "enorme padding om de items".
         ha-list-item-button (every entry now, see _openDetailDialog)
         already carries its own generous, native padding, and 2026-07-23's
         unification means there's no longer a plain-fallback row without
         one to account for separately. */
      .dialog-history-card { padding: 0; font-size: var(--ha-font-size-s, 13px); }
      /* font-size reset, not inherited: .dialog-history-card shrinks its
         whole content area to 13px (a deliberately compact timeline row),
         which would otherwise also shrink ha-list-item-button's own
         headline/supporting-text below the normal size that same
         component uses elsewhere in this file (Updates list), looking and
         feeling noticeably weaker by comparison. Direct user feedback. */
      .dialog-history-card ha-list-item-button { font-size: var(--ha-font-size-m, 14px); }
      /* font-size reset, same reasoning as ha-list-item-button above: the
         community/vote section embedded per entry (2026-07-25) is an
         action, not passive changelog text, and should read the same size
         it does in the pending-update dialog, not shrunk to this card's
         own compact 13px scope. No margin-top here anymore -- see the
         .dialog-history-notes-wrap flex-gap rule further down, which now
         governs spacing between this, the facts block, the divider, the
         heading, and the notes uniformly (2026-08-01, direct user
         feedback: hand-placed margin-top on each of these one at a time,
         every time a gap was found missing somewhere, kept producing a new
         inconsistency each time, wanted fixed properly this time -- a single
         gap on their shared, already-non-flex parent replaces all of that
         with one rule that can't drift out of sync with itself). */
      /* The chevron every history entry now has, expanding its own facts
         block (and changelog, if any) in place (see ICON_CHEVRON_DOWN/
         _openDetailDialog). Rotates on toggle the same way
         ha-expansion-panel's own built-in chevron would, since this row no
         longer uses that component (see this block's own comment above for
         why). */
      .dialog-history-chevron {
        transition: transform 150ms ease-in-out;
      }
      .dialog-history-chevron.open { transform: rotate(180deg); }
      /* Matches ha-list-item-button's own horizontal inset above it, so the
         expanded changelog's left/right edges line up with the row's own
         text instead of sitting flush against the card's true edges.
         display: flex + gap (2026-08-01, direct user feedback, fixed
         properly rather than patched again): every one of the facts block, the Community section, the
         release-notes divider, its heading, and its markdown content is a
         direct child of this element. It used to have no display/gap of
         its own at all, so each of those needed its own hand-placed
         margin-top to get any spacing from whatever came before it --
         found repeatedly missing, one element at a time, each fix
         producing a new inconsistency somewhere else (a 12px gap here, an
         8px gap there, zero gap somewhere no one had checked yet). One
         gap, on the actual shared parent, is the fix that can't drift back
         out of sync with itself the way five separate margin-top rules
         could. Same reasoning applied to font-size here too (found by
         review): .dialog-community-section, .row, and ha-markdown each had
         their own separate "font-size: var(--ha-font-size-m, 14px)" reset
         scattered across this stylesheet -- one on the shared parent,
         inherited by all three (nothing under it sets its own font-size),
         replaces all of them. :not([hidden]), not a bare selector -- same
         reasoning as .dialog-community-section's own guard earlier in this
         file: a bare class selector has the same specificity as the UA's
         own [hidden] rule, and since this one comes later in the
         stylesheet it would otherwise win and keep a collapsed entry's own
         hidden expand area visible. */
      .dialog-history-notes-wrap:not([hidden]) {
        display: flex; flex-direction: column; gap: var(--ha-space-3, 12px);
        padding: 0 var(--ha-space-4, 16px) var(--ha-space-4, 16px);
        font-size: var(--ha-font-size-m, 14px);
      }
      /* The individual fact rows (Update available/Ready to update/
         Installed/Install method/Backup) within that facts block need
         their own, smaller gap between each other -- scoped to History
         specifically, not a bare .dialog-rows rule: the pending-update
         dialog's own top-level facts block (same buildKeyValueRows,
         shared) deliberately has none at all (see .row's own comment
         above -- "more-info-update.ts's own .row is exactly this and
         nothing else"), and this must not change that. */
      .dialog-history-notes-wrap .dialog-rows { gap: var(--ha-space-2, 8px); }
      /* font-size now inherited from .dialog-history-notes-wrap's own rule
         above, not set here directly -- no padding-top either, that used
         to be this element's only source of spacing from whatever came
         before it, now redundant with (and inconsistent next to) the
         uniform flex-gap above. */
      .dialog-history ha-markdown { display: block; }
      /* Same reasoning as .dialog-history's own rule above: ha-markdown
         defaults to inline, custom_message's own block (issue #34/#35)
         needs it laid out as a block like any other .step-detail text. */
      .step-detail ha-markdown { display: block; }
    `;
  }
}

if (!customElements.get("update-manager-panel")) {
  customElements.define("update-manager-panel", UpdateManagerPanel);
}
