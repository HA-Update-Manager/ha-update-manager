/**
 * Update Manager: HA sidebar panel
 *
 * Registered by panel.py via panel_custom, served as a plain ES module --
 * no build step, same convention as this project family's Lovelace cards
 * (cover-media-card.js etc.): a single file, HTMLElement + shadow DOM, no
 * bundler/npm dependency. Uses HA's own frontend components directly via
 * document.createElement + property assignment (no import needed -- they're
 * already globally registered custom elements by the time any panel loads,
 * the same reason a plain Lovelace card can use <ha-icon> unimported):
 * hass-tabs-subpage for the page chrome (the exact component /config/devices
 * and HACS's own panel use -- real per-tab URLs under this panel's own path,
 * not just in-memory tab state) and ha-form for the settings screen.
 *
 * Read-only Updates/History tabs, backed by websocket_api.py's
 * update_manager/updates + update_manager/install_log. Settings
 * replaces the interim config_flow options step (update_manager/get_settings +
 * update_manager/save_settings), which was always meant as a temporary
 * stand-in from before this panel existed.
 *
 * Auto-install never
 * installs anything the instant it becomes eligible: install_manager.py
 * announces it first (a cancellable countdown), and this panel is where
 * that countdown and its cancel button actually live -- deliberately not a
 * HA Repair issue, this isn't a problem to fix. Still no direct "install
 * now" button anywhere: that would be a fully separate, undiscussed step
 * beyond what was agreed.
 */

// Real HA sub-routes (not just in-memory tab state): each tab gets its own
// URL under the panel's own path (e.g. /update-manager/history), navigated
// via hass-tabs-subpage the same way /config/devices etc. do -- so the
// back button, direct links, and page refresh all behave the way you'd
// expect from any other HA settings page (direct user feedback).
//
// hass-tabs-subpage's own tabs[].path must be the *full* absolute path
// (matched directly against route.prefix + route.path, and used as-is for
// the tab <a href>, see hass-tabs-subpage.ts) -- not a path relative to the
// panel, which was the bug found via live testing: tabs navigated to the
// site root (e.g. /updates) instead of /update-manager/updates.
const PANEL_PATH = "/update-manager";
// HA Core's own, fixed, well-known update entity_id -- confirmed against
// real bug reports/service-call examples referencing it, same one
// hacs_identity.py's own _HOME_ASSISTANT_COMPONENT_BY_ENTITY_ID already
// keys off (kept in sync by hand, JS/Python can't literally share a
// constant).
const CORE_UPDATE_ENTITY_ID = "update.home_assistant_core_update";
// _updateAllInGroup's own send-order rank (see that method's own comment
// for the full reasoning): 0 for an ordinary "safe"-tier update, 1 for
// Core itself, 2 for anything with device_class "firmware".
function coreDispatchRank(hass, entityId) {
  if (entityId === CORE_UPDATE_ENTITY_ID) return 1;
  const state = hass.states[entityId];
  return state && state.attributes && state.attributes.device_class === "firmware" ? 2 : 0;
}
// Raw MDI SVG path data, not an icon name -- hass-tabs-subpage's tabs
// render via ha-svg-icon (.path=), unlike <ha-icon icon="mdi:...">
// elsewhere in this file, which resolves a name to a path itself at
// runtime. Copied verbatim from @mdi/js (mdiUpdate/mdiHistory/mdiCog) since
// importing that package would need a build step, same reasoning as
// avoiding Lit everywhere else in this project.
// home-assistant-js-websocket's own Connection.sendMessagePromise (what
// hass.callWS calls into) rejects with its own ERR_CONNECTION_LOST
// constant (lib/errors.ts) when the connection itself drops while a
// command is still in flight. Verified directly against that library's
// real source, 2026-11-09: every actual rejection path wraps it via its
// own connectionLost() helper (messages.error(ERR_CONNECTION_LOST,
// "Connection lost")), never the bare number alone -- so the shape that
// actually reaches here is {type: "result", success: false, error: {code:
// 3, message: "Connection lost"}}, confirmed live too (a real "Couldn't
// load Update Manager" screenshot showing exactly that JSON). Checked the
// same way home-assistant-js-websocket's own isConnectionLost() does: the
// bare number or an object whose .error.code matches, not just one shape.
const WS_ERR_CONNECTION_LOST = 3;

function isConnectionLostError(err) {
  return err === WS_ERR_CONNECTION_LOST || (err && err.error && err.error.code === WS_ERR_CONNECTION_LOST);
}
// A distinct sentinel object, not a plain string -- _loadAll's own catch
// can't look up the actual translated text yet (this._tr may still be
// null at that point, before _translationsReady resolves; see get _tr's
// own comment), so it stores this marker instead and _renderContent
// resolves the real string once translations are guaranteed ready, the
// same point every other piece of this method's own text already comes
// from. A plain string marker (e.g. "connection_lost") risked (however
// unlikely) colliding with a genuine err.message that happened to read
// the same; an object reference never can.
const LOAD_ERROR_CONNECTION_LOST = Symbol("connection_lost");
// _loadAll's own catch used to fall straight through to String(err) for
// anything without a usable err.message, which for a plain object (not an
// Error instance) reads as the literal, meaningless "[object Object]".
// Found live, 2026-11-03, for a hass.callWS rejection shaped like
// {code, message: ""} (an empty message is falsy, same fallthrough as a
// missing one). JSON.stringify at least shows the real shape of whatever
// came back, still far from pretty, but never this literal string.
function describeLoadError(err) {
  if (err && typeof err.message === "string" && err.message) return err.message;
  if (err && typeof err.code === "string" && err.code) return err.code;
  if (typeof err === "string" && err) return err;
  // JSON.stringify(undefined) returns the actual value undefined, not a
  // string, same for a function/symbol. Found by code review, 2026-11-03:
  // a bare `throw;`/empty rejection reached this with none of the guards
  // above matching, so this._loadError ended up undefined, which the
  // `if (this._loadError)` render check then treated as "no error at all",
  // silently hiding the banner instead of showing anything.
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
// Verified against the real @mdi/js package (mdiAutoDownload/mdiClockOutline),
// same approach as the tab icons above -- used on the trailing timer
// badge/pill (see timerBadge), not the ICON_* tab set. mdiAutoDownload, not
// the plain mdiDownload this used to be: every use of this icon means
// specifically "Update Manager's own auto-install did/will do this", not
// just "a download happened": direct user feedback, the generic download
// glyph didn't actually say "automatic" at a glance.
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
// mdiChevronDown: the history dialog's own "expand this entry" chevron
// (see _openDetailDialog), rotated 180deg via .open instead of relying on
// ha-expansion-panel's own built-in one: that component's row looked
// visually distinct from the plain ha-list-item-button used elsewhere in
// this same timeline, which read as inconsistent sitting side by side.
// Direct user feedback. Every history entry now expands the same way
// (changed 2026-07-23: a release_url-only entry used to instead open
// externally on click, and a changelog-less entry couldn't expand at all)
// -- one row shape, one chevron, regardless of what a given entry has to
// show once expanded.
const ICON_CHEVRON_DOWN = "M7.41,8.58L12,13.17L16.59,8.58L18,10L12,16L6,10L7.41,8.58Z";
// mdiThumbUp/mdiAlert, verified against api.iconify.design (2026-07-22): the
// community-verdict badge (see verdictBadge), read-only slice, no vote UI
// yet. Thumb-up for zero problematic reports, alert for one or more.
const ICON_THUMB_UP =
  "M23 10a2 2 0 0 0-2-2h-6.32l.96-4.57c.02-.1.03-.21.03-.32c0-.41-.17-.79-.44-1.06L14.17 1L7.59 7.58C7.22 7.95 7 8.45 7 9v10a2 2 0 0 0 2 2h9c.83 0 1.54-.5 1.84-1.22l3.02-7.05c.09-.23.14-.47.14-.73zM1 21h4V9H1z";
const ICON_ALERT = "M13 14h-2V9h2m0 9h-2v-2h2M1 21h22L12 2z";
// mdiDeleteOutline, verified against @mdi/js 7.4.47's own real source --
// Postponement's own weekday schedule row, its own remove button (see
// _buildPostponementCard). A trash icon, not mdiClose (tried first,
// changed 2026-08-11, direct user feedback: this project's own Trusted
// voters field already uses this same icon for its own per-item remove
// button, ha-input-multi's real source confirms -- matching it here
// instead of a third, different icon for what's functionally the same
// "remove this one item from a list" action).
const ICON_DELETE_OUTLINE =
  "M6,19A2,2 0 0,0 8,21H16A2,2 0 0,0 18,19V7H6V19M8,9H16V19H8V9M15.5,4L14.5,3H9.5L8.5,4H5V6H19V4H15.5Z";
// mdiWrench, verified against @mdi/js 7.4.47's own real source (not
// guessed) -- the "stuck, needs your attention" trailing icon/Repair icon,
// deliberately not ICON_ALERT above (that's specifically for a problematic
// community verdict, a different meaning entirely) and deliberately not a
// plain warning triangle either: nothing here is actually broken, it's
// just taking unusually long and might need a nudge, which is exactly what
// HA's own Repairs page already uses a wrench for.
const ICON_WRENCH =
  "M22.7,19L13.6,9.9C14.5,7.6 14,4.9 12.1,3C10.1,1 7.1,0.6 4.7,1.7L9,6L6,9L1.6,4.7C0.4,7.1 0.9,10.1 2.9,12.1C4.8,14 7.5,14.5 9.8,13.6L18.9,22.7C19.3,23.1 19.9,23.1 20.3,22.7L22.6,20.4C23.1,20 23.1,19.3 22.7,19Z";
// mdiCheckCircleOutline, verified against @mdi/js 7.4.47's own real source
// (not guessed) -- the update-detail dialog's own timeline (_buildTimeline),
// its "Ready to update" step's own fixed icon, every state (upcoming/
// active/done), only its color changes. Direct user feedback, 2026-08-12:
// no two steps shown together may ever share an icon, so unlike every icon
// above this one, this is never swapped for ICON_CLOCK_OUTLINE even while
// that step is still upcoming -- see _buildTimeline's own docstring.
const ICON_CHECK_CIRCLE =
  "M12 2C6.5 2 2 6.5 2 12S6.5 22 12 22 22 17.5 22 12 17.5 2 12 2M12 20C7.59 20 4 16.41 4 12S7.59 4 12 4 20 7.59 20 12 16.41 20 12 20M16.59 7.58L10 14.17L7.41 11.59L6 13L10 17L18 9L16.59 7.58Z";
// mdiCancel, verified against @mdi/js 7.4.47's own real source (not
// guessed) -- the timeline's own "Skipped" rendering of the Ready to
// update step (see _buildTimeline's own docstring), a slashed circle
// reading as "this jump was declined", not ICON_ALERT (a different
// meaning, a problem/blocker) and not ICON_DELETE_OUTLINE (already
// reserved for removing one row from a list, e.g. the postponement
// schedule/trusted voters own remove buttons -- skipping an update isn't
// deleting anything).
const ICON_CANCEL =
  "M12 2C17.5 2 22 6.5 22 12S17.5 22 12 22 2 17.5 2 12 6.5 2 12 2M12 4C10.1 4 8.4 4.6 7.1 5.7L18.3 16.9C19.3 15.5 20 13.8 20 12C20 7.6 16.4 4 12 4M16.9 18.3L5.7 7.1C4.6 8.4 4 10.1 4 12C4 16.4 7.6 20 12 20C13.9 20 15.6 19.4 16.9 18.3Z";
// mdi:information-outline, verified against Templarian/MaterialDesign-SVG's
// own real source (not guessed), the AI safety check's own "why" button
// next to a "Passed" timeline detail, see _openAiCheckReasonModal.
const ICON_INFO =
  "M11,9H13V7H11M12,20C7.59,20 4,16.41 4,12C4,7.59 7.59,4 12,4C16.41,4 20,7.59 20,12C20,16.41 16.41,20 12,20M12,2A10,10 0 0,0 2,12A10,10 0 0,0 12,22A10,10 0 0,0 22,12A10,10 0 0,0 12,2M11,17H13V11H11V17Z";
// mdi:message-text-outline, verified against Templarian/MaterialDesign-
// SVG's own real source (not guessed) -- set_custom_message's own free-
// text block in the detail dialog's own timeline (_buildTimeline's own
// custom_message block), distinct from ICON_INFO above (a "why" button
// next to an existing fact) since this is itself the whole fact being
// shown, not an explanation of one. The outline variant, not the filled
// mdi:message-text: every other .step-icon on this same timeline is a
// thin, linear glyph (ICON_UPDATE/ICON_AUTO_DOWNLOAD/etc.), a solid-
// filled icon stood out as visually heavier than its neighbors.
const ICON_MESSAGE_TEXT =
  "M20,2A2,2 0 0,1 22,4V16A2,2 0 0,1 20,18H6L2,22V4C2,2.89 2.9,2 4,2H20M4,4V17.17L5.17,16H20V4H4M6,7H18V9H6V7M6,11H15V13H6V11Z";

// How long a plain, un-gated entity must stay observed installing before
// _buildUpdatesList promotes it into the "Installing" section -- direct
// user feedback: a custom card update (no progress reporting, installs in
// well under a second) would otherwise flash the whole section in and out
// of existence for a fraction of a second, for no benefit to anyone. Not
// polled on a timer: opportunistically re-checked on whichever hass push
// happens to land next (see this._installingSince's own comment) -- an
// install fast enough to never cross this delay at all is, by definition,
// too fast to be worth showing here in the first place.
const INSTALLING_PROMOTE_DELAY_MS = 1000;

// How long an entity keeps counting as "installing" for display purposes
// after the last time its own in_progress attribute was actually observed
// true, even while it currently reads false -- found live, 2026-08-10: a
// sleepy Zigbee end device's own in_progress genuinely toggles false
// between wake cycles while the install is still ongoing (the exact same
// phenomenon rollout_manager.py's own _FRONT_GRACE, whose value this
// mirrors, already exists to tolerate server-side). Every check here used
// to read in_progress instantaneously, with no memory of "was this true a
// moment ago" -- a render landing during one of those gaps (most visible
// right after a manual refresh, whose own reload skips the reactive
// _updateInstallProgress path entirely and so has nothing to fall back on)
// excluded the entity from the "Installing" section outright, with nothing
// scheduled to look again until some unrelated later push happened to
// catch it awake, which itself could take a while for a device that flips
// true only briefly between longer sleep stretches. Not long enough to
// bridge every real sleep gap (some battery devices sleep for minutes),
// only to stop a single false reading -- however it was observed -- from
// immediately hiding an entity that was, and very likely still is,
// genuinely mid-install.
const INSTALLING_FLICKER_GRACE_MS = 60000;

// How long an entity keeps its spot in the Installing section after the
// last render it was genuinely shown there for (queued, tier-waiting, or
// installing), even once none of those checks confirm it any more --
// direct user feedback, 2026-08-12: whatever an entity was blocked behind
// (a Zigbee queue's own front, or the disruption-order tier gate) can
// finish and release it well before its own in_progress attribute
// actually flips true, a real gap of a few seconds for some devices, and
// with nothing re-triggering a reload in that window it fell out of both
// the "waiting" and "installing" checks at once, vanishing from view
// entirely rather than just looking briefly out of date -- read as
// stuck/broken. Deliberately shorter than INSTALLING_FLICKER_GRACE_MS
// above (that one tolerates a real device's own sleep cycles mid-install,
// a much longer, ongoing concern; this one only bridges the one-time gap
// right after release, not an indefinite excuse to keep showing a stale
// row). See _buildUpdatesList's own installingSectionLastSeenAt for where
// this is spent, and _optimisticallyAdvanceRolloutQueue for the Zigbee
// queue's own more precise fix (that one knows exactly who's next, so it
// promotes them straight to a real "installing" spinner instead of just
// holding their spot).
const INSTALLING_SECTION_GRACE_MS = 15000;

// How long _stateWithRememberedPercentage keeps showing an entity's last
// real update_percentage once a push reports it as null again, while that
// entity still counts as installing -- bridges only a one-off rendering
// race (the original 2026-08-11 bug this exists for: a full rebuild
// landing at the exact unlucky moment a push's own update_percentage was
// momentarily missing, even though the real install hadn't actually
// paused). Deliberately short, not "however long this install takes":
// found live, 2026-11-24, direct user feedback -- a real update entity can
// legitimately clear update_percentage back to null for a genuine,
// possibly long "preparing" sub-phase (confirmed against Home Assistant's
// own real frontend source, more-info-update.ts, which shows its own
// indeterminate spinner the instant update_percentage is null, no memory
// of its own at all), and showing a stale, stuck-looking ring (sometimes
// frozen at 100%) through that whole phase instead would be actively
// misleading, not just cosmetically late.
const REMEMBERED_PERCENTAGE_GRACE_MS = 5000;

// The Updates tab's own vote-nudge section (_buildUpdatesEmptyState),
// shown whenever no actionable update row is on screen: at most this many
// of the user's own install_log entries are actually probed via
// verdict_for_version, stopping at the first one that's both identifiable
// and not yet voted on -- so a long-time user with many already-voted
// entries can't trigger an unbounded burst of websocket calls just
// because the tab happens to be empty right now.
const VOTE_NUDGE_SCAN_LIMIT = 10;

// _buildHistoryList's own "earlier" bucket reveals this many more of its
// own entries per "Toon oudere geschiedenis" click, not a backend page
// size -- found live, 2026-12-17, direct user feedback: a long-running
// instance's this._installLog (already loaded in full, see
// _loadOlderHistory's own comment, including automatically the moment any
// detail dialog ever opens) can hold hundreds of entries, and switching to
// the History tab rebuilt a real ha-list-item-button for every single one
// of them, every single time, including switching right back after only a
// moment away. "Earlier" starts fully hidden behind that button (see
// this._historyRenderLimit's own comment), this is only how big each
// further reveal is, reusing whatever's already in memory first.
const HISTORY_RENDER_PAGE_SIZE = 50;

// Milliseconds between each staggered device-identity/community-
// identifiable warm call in _loadAll's own warming loops below, same
// "stay gentle" reasoning as the backend's own equivalent staggers --
// named, not three independent `20`s, found by /simplify, 2026-12-17.
const WARM_STAGGER_MS = 20;

// Module-level, not this._voteNudge* on the instance -- direct user
// feedback, found live: navigating away to another panel and back still
// showed the loader again. HA's own panel loader doesn't guarantee the
// same UpdateManagerPanel instance survives that (confirmed by set hass's
// own `first = !this._hass` branch running _initialLoad() again), so
// instance state alone doesn't survive it either, unlike a module-level
// value, which does for as long as this script stays loaded (the same
// boundary this._releaseNotesCache's own "cleared only by a full page
// reload" comment already relies on). Reset by _loadAll() only when
// install_log's own newest entry actually changed (see that method's own
// comment) -- not on every call, since _checkForNewUpdateEntities calls
// _loadAll() for *any* update.* entity's signature change anywhere in the
// house, most of which have nothing to do with which History entry
// should be offered here.
// undefined (not yet resolved this snapshot) vs. a real {type: ...} object
// once known -- a single sentinel instead of a separate _voteNudgeResolved
// boolean the two had to be kept in sync by hand (found by /simplify
// review: the reset below used to touch only the boolean, leaving this
// holding a stale object nothing then read without that flag).
let _voteNudgeOutcome;
// A second qualifying candidate, already resolved alongside the one
// actually shown (_voteNudgeOutcome) -- see _advanceVoteNudge's own
// docstring: promoted instantly once a vote lands on the current one,
// instead of falling back to a fresh scan (and its own loader) right at
// the one moment that gap is most noticeable.
let _voteNudgePrefetched = null;
// Every entity_id this session has already resolved an answer for --
// shown, prefetched, or voted on -- so a later background refill
// (_scanVoteNudgeCandidates, which checks this set directly, no explicit
// parameter needed) never re-probes one of them. Found live, direct user
// feedback: each refill used to only ever exclude the single
// just-promoted entity, so every earlier already-voted entity still
// occupied one of VOTE_NUDGE_SCAN_LIMIT's own 10 probe slots on every
// subsequent vote, wasted re-confirming a verdict already known -- after
// only a handful of votes, little to no real budget was left for
// genuinely untried candidates, even with a much
// longer History underneath them.
let _voteNudgeSeenEntityIds = new Set();
// Same idea as _voteNudgeSeenEntityIds above, keyed by real device
// identity instead (manufacturer/model, via _deviceIdentityPromise) plus
// the destination version -- direct user feedback: several identical
// Zigbee devices (via Zigbee2MQTT or ZHA) making the exact same firmware
// jump each get their own entity_id, so entity-level dedup alone still
// asked about each one in turn. Deliberately not just (from_version,
// to_version) alone: two genuinely different products (a Hue E27 bulb
// and a Hue GU10 bulb, direct user feedback) can coincidentally share the
// exact same version string jump, and conflating those would wrongly
// skip a real, distinct candidate -- manufacturer/model is the same real
// identity hacs_identity.py's own ResolvedIdentity already keys a
// "devices"-category vote on server-side (to_version_path's own
// manufacturer_model segment), just resolved client-side here instead of
// waiting on a vote's own (genuinely slow, processed via a GitHub Action)
// propagation back through community-votes.
let _voteNudgeSeenJumps = new Set();
// The _loadAll() comparison baseline for the reset above also has to be
// module-level, not this._installLog -- found live: a fresh instance's
// own this._installLog starts undefined regardless of the module-level
// cache above already holding a real, still-valid outcome, so comparing
// against it made every single fresh instance's first _loadAll() look
// like "the newest entry changed" (anything real vs. undefined), quietly
// invalidating an otherwise-correctly-surviving cache on every single
// panel re-entry -- exactly the case this was meant to survive.
let _lastKnownNewestInstall;

// The one place "problematic -> alert icon, else thumb-up" gets decided --
// found by code review, 2026-07-27: this exact ternary (or its count>0
// equivalent) was independently re-derived at five call sites across this
// file, risking the two spellings silently drifting apart.
function verdictIcon(isProblematic) {
  return isProblematic ? ICON_ALERT : ICON_THUMB_UP;
}

// TRANSLATIONS itself now lives in its own file, translations.js (2026-08-07,
// direct user feedback: wanting all copy, across every project, managed
// centrally per language), loaded dynamically below rather than via a
// plain static `import` -- see _loadTranslations' own comment for why a
// static import would risk exactly the kind of stale-browser-cache bug
// panel.py's own _panel_js_cache_key already exists to prevent for this
// file itself.
//
// Reuses the exact ?v= query string this module itself was loaded with
// (import.meta.url already carries it), so translations.js busts the
// browser's cache in lockstep with this file -- panel.py's own
// _panel_js_cache_key hashes both files' combined content for that same
// query string, see its own docstring.
function _loadTranslations() {
  const panelUrl = new URL(import.meta.url);
  const translationsUrl = new URL(`translations.js${panelUrl.search}`, panelUrl);
  return import(translationsUrl.href).then((module) => module.TRANSLATIONS);
}
const _translationsPromise = _loadTranslations();
// Seconds per unit, in the same order as tr.units -- language-independent,
// kept separate from the translated words themselves.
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

// Native ha-form all the way through (direct user feedback: a hand-rolled
// table, while compact, stopped feeling like standard HA). Postponement's
// own wait_days and Auto-update's own auto_install each get one plain,
// always-visible field per size, not an expandable section (2026-08-11,
// direct user feedback backed by Fitts's Law: the two used to share one
// expandable per size, but once they moved into separate cards each held
// only a single field, and a click-to-reveal that hides exactly one control
// costs more than it saves).
const SIZES = ["small", "medium", "large"];

// Settings > Notifications' own 5 subsections, in this exact order for
// consistency with the blueprint's own input order (notifications.yaml) --
// the two "ready, not yet acted on" categories first, then the three
// post-attempt outcomes, found live to read more logically than grouping
// by channel or alphabetically.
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

// Monday..Sunday, matching const.py's own WEEKDAY_READY_OPTION_KEYS order
// (and so datetime.weekday() on the backend) -- the postponement schedule's
// own per-day rows are built from this the same way per-size sections are
// built from SIZES above.
const WEEKDAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];

// vote_reason_* translation keys, one shared source of truth (see
// _buildVoteControls): found by review, two independently hand-written
// {value, label} arrays used to duplicate this mapping with inconsistent
// relative order. Journey A (pending update, not yet installed) only
// offers a filtered, reordered subset -- breaking change listed first
// there, since a known breaking change (from the release notes) is the
// whole reason that journey exists (direct user feedback, 2026-07-22).
// Journey B (History tab, already installed) offers all five in the same
// order community-votes' own vote.yml dropdown uses.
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

// Found via live testing: a config entry's stored options never get
// automatically cleaned up by HA, so fields from an earlier design (e.g.
// the removed *_blocked/*_mode from before 2026-07-16) can keep sitting in
// there indefinitely. Deriving the known-field list from SIZES itself (not
// a separately maintained list, so it can't drift) and filtering through it
// on both load and save means stale keys just quietly stop being sent,
// instead of silently accumulating.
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

// Fields whose value must always be a real array, never null/undefined --
// ha-form's own multiple:true selector emits null once the last chip is
// removed (found live, 2026-07-27), and save_settings' own schema requires
// a real list for both. Coerced here too, not just at each field's own
// value-changed handler (see _openListModal below): this is the
// one place every settings field already passes through before being sent,
// so a future third list-typed field is covered automatically instead of
// needing to remember this same fix on its own. Blank entries (e.g. a
// trusted-voter row cleared back to "" rather than removed via its own
// trash icon, see _openListModal's own comment) are dropped here too, at save
// time only -- not from _formData/the live widget's own state, which would
// delete ha-input-multi's freshly-added blank row before the user can type
// into it (found live, 2026-08-11).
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

// Ported from home-assistant/frontend's own real copyToClipboard
// (src/common/util/copy-clipboard.ts, confirmed against stable tag
// 20261125.1, not guessed): navigator.clipboard itself is only ever
// available in a secure context, which plain HTTP Home Assistant (the
// common case on a local network, no reverse-proxy TLS) isn't, confirmed
// live, 2026-11-28, "Couldn't copy settings to clipboard" on exactly such
// an instance. The same hidden-textarea + execCommand("copy") fallback
// HA's own frontend already relies on for this. Appended to document.body
// (not this component's own shadowRoot, tried first, confirmed live,
// 2026-11-28: a success toast shown with nothing actually landing on the
// clipboard, execCommand's own return value silently coming back false),
// unlike that file's own rootEl/deepActiveElement handling, which exists
// specifically for a dialog that traps focus inside a shadow root. This
// is a plain button on the main panel page, nothing trapping focus here
// to begin with, so the classic, document-level behavior execCommand was
// always actually built for is the more reliable choice, not a reason to
// reach for that same shadow-root exception.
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

// Status sorts green-orange-red (safest first), requested directly by the
// user. Within "ready", oldest-available first (the longest-
// standing, most "proven" update sinks to the top of its group); within
// "waiting", soonest-to-turn-green first instead (least remaining_seconds)
// -- oldest-available doesn't mean the same thing there (found live: a
// "large" update available 59 days into a 60-day wait sorted above a
// "medium" update 12 hours from ready, since it had simply existed longer,
// not because it was closer to actionable).
const STATUS_SORT_PRIORITY = { ready: 0, waiting: 1, skipped: 2 };

// One shared fallback for an unrecognized/future status value, used by
// every lookup keyed on u.status below (sort priority, grouping) --
// previously each had its own independent hardcoded fallback, silently
// drifting apart whenever only one of them was updated for a new status
// value. "waiting" specifically (removed 2026-12-22, used to be "blocked"
// before that status was retired as unreachable): an unrecognized status
// still deserves to stay visible rather than being silently dropped, and
// "waiting" is the remaining bucket that best fits "something not
// immediately actionable yet" without inventing undue urgency either.
const _FALLBACK_STATUS = "waiting";

// Tier-by-tier, not one packed number -- a single additive key worked while
// every status only ever needed one secondary ordering, but "ready" now
// needs two different ones within the same group (see below), and a raw
// available_since timestamp and a scheduled execute_at time aren't the same
// unit, so packing both into one arithmetic slot doesn't generalize.
function compareUpdates(a, b, settings) {
  const priorityOf = (u) => STATUS_SORT_PRIORITY[u.status] ?? STATUS_SORT_PRIORITY[_FALLBACK_STATUS];
  const pa = priorityOf(a);
  const pb = priorityOf(b);
  if (pa !== pb) return pa - pb;

  // Within "ready": an entity already counting down to a real scheduled
  // auto-install (pending_install -- a failure-driven retry is one too,
  // see install_manager.py's own handle_install_failure) sorts
  // soonest-execute_at-first among others like it, ahead of "ready"
  // entities with nothing scheduled yet -- direct user feedback,
  // 2026-07-27: within "ready to update", scheduled automatic updates were
  // expected to sort soonest-first. Plain ready entities (no pending_install)
  // keep the existing oldest-available-first order below.
  if (a.status === "ready" && b.status === "ready") {
    const aScheduled = a.pending_install != null;
    const bScheduled = b.pending_install != null;
    if (aScheduled !== bScheduled) return aScheduled ? -1 : 1;
    if (aScheduled) {
      return new Date(a.pending_install.execute_at).getTime() - new Date(b.pending_install.execute_at).getTime();
    }
  }

  // Within "waiting": an update blocked on a too-old HA Core sorts below
  // every ordinary staging-wait entry in the same group, direct user
  // feedback, 2026-11-04. There's no countdown ticking toward it (see
  // timerBadge's own icon-only pill for one of these), so letting it sort
  // by whatever leftover staging number it happens to carry would mix it
  // in among entries that genuinely are counting down to something.
  if (a.status === "waiting" && b.status === "waiting") {
    const aBlocked = !!a.postponed_min_ha_version;
    const bBlocked = !!b.postponed_min_ha_version;
    if (aBlocked !== bBlocked) return aBlocked ? 1 : -1;
  }

  const availableSinceSec = (u) => (u.available_since ? Math.floor(new Date(u.available_since).getTime() / 1000) : 0);
  // Same number the badge itself displays, not always plain remaining_seconds
  // -- found live: two auto-install-projected updates sorted apart, with an
  // unrelated manual one in between, because remaining_seconds alone (time
  // to "ready") no longer matches what's shown once projectedAutoInstallTime
  // (remaining_seconds + announce_hours) is what the badge actually counts
  // down to.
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

// Mirrors announcer.py's own effective_auto_install_state (found by code
// review, 2026-07-29): a trusted "healthy" vote overrides a community block,
// same as it does server-side, but otherwise any problematic vote means
// auto-install genuinely won't happen. Shared by autoInstallEnabledFor below
// and _openDetailDialog's own heldBackByCommunity, so the two can't drift
// apart the way they already once did (the Updates-tab list row's own "will
// auto-install at X" pill disagreeing with that same entity's dialog).
// Mirrors announcer.py's own community_blocks_auto_install exactly (same
// whitelist > trusted-healthy > problematic-count precedence), most
// callers read coordinator.py's own held_back_by_community field
// directly instead of calling this at all now (found by code review,
// 2026-07-29, duplicating that same precedence a second time client-side,
// see that Python function's own docstring for the two real bugs it
// already produced). Still needed here, parameterized rather than
// reading a plain `u`, for _openDetailDialog's own optimistic
// heldBackByCommunity right after a vote, before that backend field has
// had a chance to catch up. The override it reflects only ever exists
// client-side.
function communityBlocksAutoInstall(trustedVote, problematicCount, whitelisted) {
  if (whitelisted) return false;
  if (trustedVote === "healthy") return false;
  return (problematicCount || 0) > 0;
}

// Will this update ever auto-install itself, as currently configured?
// Installable, not excluded (hard or user-picked), and the *_auto_install
// setting for its size is on. `settings` is the saved settings object
// (this._settings), not the live-edited form state -- what's actually
// configured backend-side is what install_manager.py will actually act on.
function autoInstallEnabledFor(u, settings) {
  // settings.enabled -- the master pause switch (const.py's CONF_ENABLED) --
  // short-circuits this exactly like every size's own auto_install being
  // off at once, matching install_manager.py's own _async_evaluate_one:
  // showing a "will update automatically" projection while paused would be
  // actively misleading, since nothing will actually happen.
  if (!settings || settings.enabled === false || !u.installable || u.auto_install_excluded || u.native_auto_update) return false;
  // Whitelisted bypasses the size toggle entirely too, same as server-side.
  if (u.auto_install_whitelisted) return true;
  // No override in play here (unlike _openDetailDialog's own
  // heldBackByCommunity below), so the backend's own already-computed
  // field, not a recomputation of it.
  if (u.held_back_by_community) return false;
  return !!settings[`${u.version_size}_auto_install`];
}

// The real moment auto-install would happen for a "waiting" update whose
// size has auto-install enabled, even though no announcement exists yet --
// announcer.py's decide_action is deliberately sequential (2026-07-17,
// direct user feedback): the announcement itself only starts once status
// is actually "ready", so the eventual real install time is exactly
// remaining_seconds (time left until ready) plus the full announce_hours,
// not just remaining_seconds alone. Direct user feedback: once auto-install
// is on for a size, the "waiting" phase isn't really a different outcome
// from "ready and counting down" -- it's the same eventual auto-install,
// just an earlier segment of the same countdown, so it should read that
// way rather than as an unrelated, shorter-looking wait. Returns an ISO
// string (same shape as pending_install.execute_at) so callers can reuse
// relativeTime's formatting, or null when this can't/shouldn't be
// projected (not waiting, or auto-install isn't actually enabled for it).
// auto_install_cancelled (see install_manager.py's own is_cancelled) also
// suppresses this -- cancelling auto-install for a
// still-"waiting" update (before a real, formal announcement even exists)
// already worked server-side, but this function had no way to know that,
// so the dialog kept showing the exact same projection and Cancel button
// right after clicking it, reading as "cancel doesn't do anything".
function projectedAutoInstallTime(u, settings) {
  if (u.status !== "waiting" || u.remaining_seconds == null) return null;
  if (u.auto_install_cancelled) return null;
  if (!autoInstallEnabledFor(u, settings) || settings.announce_hours == null) return null;
  return new Date(new Date(u.ready_at).getTime() + settings.announce_hours * 3600 * 1000).toISOString();
}

// "Ready" (green) covers two different situations: nothing planned yet
// (you'd install it yourself), or an auto-install already counting down --
// status_pending_install makes the difference visible right here, not only
// in a separate scheduled-installs section (direct user feedback: the
// green dot alone didn't hint that a countdown -- and its cancel button --
// existed at all). Plain labels only, no embedded countdown numbers --
// that lives in the trailing timer badge/pill instead (see timerBadge),
// direct user feedback: the badge should carry the "when", this text just
// the "what".
function statusText(tr, u, settings, hass) {
  // Overrides every other status, checked first -- while an install is
  // actually running, whatever "waiting"/"skipped"/etc this entity was
  // classified as a moment ago no longer describes what's happening right
  // now (direct user feedback: seeing a stale "Postponed"/"Skipped" while
  // an install you just started was already running read as wrong).
  if (updateIsInstalling(entityState(hass, u.entity_id))) return tr.status_installing;
  // Checked before the regular status branches below, same reasoning as
  // updateIsInstalling above: an install that already failed once on a
  // too-old HA Core no longer reads as a plain "ready"/"pending_install"
  // update.
  if (u.postponed_min_ha_version) {
    // Found by code review, 2026-11-02: this early return used to skip the
    // auto_install_excluded suffix below entirely. Reachable whenever an
    // entity becomes postponed while auto-install-eligible, then gets
    // excluded afterwards, the postponed marker has no reason to clear
    // just because that setting changed later.
    let text = tr.status_postponed(u.postponed_min_ha_version);
    if (u.auto_install_excluded) text += tr.always_manual_suffix;
    return text;
  }
  let text;
  // status checked first, not pending_install -- announcer.py's
  // decide_action is deliberately sequential (2026-07-17, direct user
  // feedback): the announcement only ever starts once status is actually
  // "ready", never while still "waiting". So these two are mutually
  // exclusive by construction, and the icon/text can just follow status
  // directly instead of needing to guess which one "wins".
  //
  // An absolute clock time throughout (absoluteWhen), not a relative
  // countdown -- direct user feedback (2026-07-17): "Postponed (13 hours
  // left)"/"Expected to update automatically in 4 hours" read as vague.
  // "Will update automatically" is used for both the projected and the
  // already-announced case alike, no separate hedged phrasing for the
  // former -- also direct user feedback, the distinction wasn't worth the
  // extra vagueness it added.
  //
  // absoluteWhen's own result is never capitalized (see its own comment) --
  // it's embedded mid-sentence here, so a capital "Tomorrow" would be wrong.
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

// The Updates list row's trailing badge/pill (see _buildListRow): a
// download icon + real clock time for anything that will end up
// auto-installing itself (whether already announced, or still "waiting"
// but projected -- see projectedAutoInstallTime), a clock icon + time-
// until-ready for anything that still needs a manual click once ready.
// Same status-first reasoning, and same absolute-time preference, as
// statusText above.
// Standalone (a pill of its own, not embedded in a sentence), so its
// absoluteWhen result is capitalized here -- the one place that's correct.
function timerBadge(tr, u, settings, hass, narrow) {
  // Same override as statusText above, checked first here too -- the
  // Updates list row's own spinner (see installingIndicatorNode,
  // _buildListRow) replaces the normal countdown pill entirely while an
  // install is actually running.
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

// Builds the aggregate sentence for a healthy/problematic count pair,
// showing both numbers when genuinely mixed instead of silently dropping
// the minority one -- direct user feedback, 2026-07-27 (found live: 2
// healthy + 1 problematic used to only ever surface as "1... problematic",
// the 2 healthy votes invisible). No "you"/trusted-voter attribution at
// all: the only two remaining callers (verdictBadge's own tooltip, the
// other-jumps rows) are always about a *different* jump than whichever one
// the dialog itself is currently open for, so there's no "you" to name in
// the first place -- see communityVerdictLines below for the attributed,
// per-direction version used everywhere the primary jump's own verdict is
// shown.
function aggregatePlainVerdictText(tr, healthyCount, problematicCount) {
  if (healthyCount > 0 && problematicCount > 0) return tr.community_verdict_mixed(healthyCount, problematicCount);
  if (problematicCount > 0) return tr.community_verdict_problematic(problematicCount);
  if (healthyCount > 0) return tr.community_verdict_healthy(healthyCount);
  return null;
}

// One merged sentence for a single verdict direction (healthy or
// problematic) -- direct user feedback, 2026-08-19: named actors (you,
// configured trusted voters) always come first, everyone else folds into a
// trailing "N others" count, and "others" only ever appears when a named
// actor in this exact direction is already in the sentence -- an anonymous
// "3 others" implies "others than someone already named"; with nobody
// named, it's just "3 people" (aggregatePlainVerdictText's own wording).
// Returns null when this direction has no votes at all -- a direction
// with zero votes never gets a line, not even an empty one.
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
  // count passed through too, not just names -- Dutch conjugates the verb
  // by number ("meldde" vs "meldden"), which the pre-joined names string
  // alone can't tell apart (English's own "reported" doesn't conjugate, so
  // this is a no-op there).
  return direction === "healthy" ? tr.community_verdict_named_healthy(names, count) : tr.community_verdict_named_problematic(names, count);
}

// Both directions at once, healthy first -- the one shared source every
// community-verdict surface in this file (the timeline's own Ready-to-
// update/Skipped steps, and _buildCommunitySection's History card) now
// renders from, replacing the old "trusted-healthy silently hides any
// problematic reports" shortcut entirely -- direct user feedback,
// 2026-08-19: both directions must always render independently, the full
// picture, regardless of which one a trusted voter happened to pick.
function communityVerdictLines(tr, healthyCount, problematicCount, myVerdict, trustedVote, trustedVotersMatched) {
  const lines = [];
  const healthyText = communityDirectionSentence(tr, "healthy", healthyCount, myVerdict, trustedVote, trustedVotersMatched);
  if (healthyText) lines.push({ direction: "healthy", icon: verdictIcon(false), text: healthyText });
  const problematicText = communityDirectionSentence(tr, "problematic", problematicCount, myVerdict, trustedVote, trustedVotersMatched);
  if (problematicText) lines.push({ direction: "problematic", icon: verdictIcon(true), text: problematicText });
  return lines;
}

// problematic_reasons is already capped server-side (MAX_PROBLEMATIC_REASONS,
// community_verdict_payload.py), most recent first, with no signal of its
// own about how many were left out -- the real, uncapped problematicCount
// minus however many the (possibly-capped) reasons list already includes is
// exactly how many aren't shown. My own reason, if any, is already excluded
// from both sides the same way (problematic_reasons_from_payload's own
// exclude_username), so this stays correct whether or not I voted. Shared
// by the timeline and _buildCommunitySection -- found by review, 2026-08-19:
// this exact calculation used to be written out inline at each call site.
function hiddenProblematicReasonsCount(problematicCount, myVerdict, reasons) {
  const othersTotal = Math.max(0, problematicCount - (myVerdict === "problematic" ? 1 : 0));
  return Math.max(0, othersTotal - reasons.length);
}

// Adjusts counts.healthy_count/problematic_count for a vote just cast in
// this session, relative to oldVerdict (whatever previously counted toward
// these same numbers, if anything). Shared by both onVoted closures
// (_openDetailDialog's own addReportControls, and _buildCommunitySection),
// found by review, 2026-08-24: each had its own independent copy of this
// same subtract-then-add arithmetic, neither floored against ever going
// negative if the server's own counts and oldVerdict were ever transiently
// out of step (a vote retracted between fetch and render, or two tabs
// racing each other).
function optimisticVoteCounts(counts, oldVerdict, newVerdict) {
  const adjust = (direction, count) =>
    Math.max(0, count - (oldVerdict === direction ? 1 : 0) + (newVerdict === direction ? 1 : 0));
  return {
    healthy_count: adjust("healthy", counts.healthy_count),
    problematic_count: adjust("problematic", counts.problematic_count),
  };
}

// What a community-verdict detail block needs to show: the merged healthy/
// problematic sentence line(s), your own reason under a problematic vote,
// every other problematic voter's own reason (each flagged as trusted or
// not), and how many more exist beyond that list. Shared by the timeline's
// own addCommunityDetail and _buildCommunitySection's own renderInfo, found
// by review, 2026-08-24: both worked this same decision out independently,
// differing only in which DOM helpers they then called with it. Decides
// *what* to show, never *how*: each caller still renders these facts
// with its own DOM primitives (a timeline step's addDetail/addDetailWithIcon,
// or infoGroup's own buildVerdictLineRow/hint paragraphs).
function communityDetailPlan(tr, counts, myVerdict, myReason, trustedVote, trustedVotersMatched, problematicReasons) {
  const reasons = problematicReasons || [];
  const trustedUsernames = trustedVotersMatched || [];
  // Trusted voters first, everyone else after. Direct user feedback,
  // 2026-11-29: between your own reason (always first, handled by each
  // caller separately) and the rest, a configured trusted voter's own
  // reason belongs right after yours, not buried by whoever happened to
  // vote most recently. Array.prototype.sort is stable (guaranteed since
  // ES2019), so within each of those two groups the server's own most
  // recent first order (see problematic_reasons_from_payload) still holds.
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

// The shared "icon + one line of text" row shape every fact in the
// Community section's own infoGroup uses (the aggregate row, the
// trusted-vote row, each other-jump row) -- found by review: three near-
// identical div/ha-svg-icon/span builds in _buildCommunitySection, now one
// shared builder. `title` (the disclaimer tooltip) is optional: only the
// primary aggregate row carries it, matching the original per-row behavior.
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

// Same icon+text pairing the community verdict pill/badge already uses
// everywhere else in this panel (verdictIcon/verdictBadge, the Updates
// list row's own trailing badge, buildVerdictLineRow above). Direct user
// feedback, 2026-08-14: the timeline's own community detail line showed
// the exact same fact as plain text only, with no icon at all, breaking
// the visual link a user would otherwise recognize from that badge.
// --mdc-icon-size (16px) and .step-detail's own font-size/color still
// apply (this stays a .step-detail at heart), only icon+gap is added.
// The text itself lives in its own .step-detail-icon-content wrapper, not
// directly in this flex row, so a caller can append further block content
// (buildReasonList) right after the text and have it stack naturally
// underneath, left-aligned with that text, direct user feedback,
// 2026-11-29: a sibling element appended to `content` instead needed its
// own margin hand-tuned to match this icon's width, fragile and wrong the
// one time that width changed. Returns the wrapper, not `detail` itself,
// exactly for that reason.
// variant (optional, "healthy"/"problematic"): tints the icon itself with
// the exact same success/warning tokens verdictBadge's own row pill
// already uses (see .verdict-icon-healthy/-problematic), direct user
// feedback, 2026-11-29: shape alone (alert vs. thumb-up) still read as
// unrelated to that colored badge, color is what actually ties the two
// together at a glance.
// title (optional): a hover disclaimer, same purpose as
// buildVerdictLineRow's own `title` param above.
// Module-level (not a timeline-only closure) since direct user feedback,
// 2026-12-06, asked for the timeline's own Nov-29 verdict-line/reason-list
// cleanup to also apply to the History tab's own Community section
// (_buildCommunitySection's own renderInfo), which has no `step` of its
// own to build into -- any element works here, nothing about this
// function assumes a timeline step.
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

// Renders a communityDetailPlan's own plan.lines into `container`: one
// addDetailWithIcon row per line, a trailing colon (not the translation's
// own period) whenever a reason list actually follows, and one real <ul>
// of reasons under a problematic line that has any (yours first, then
// everyone else's, no separate heading) -- see communityDetailPlan's own
// comment for why that list is never shown for a problematic line with
// nothing to list, or for a healthy one at all. Shared by the timeline's
// own addCommunityDetail and the History card's own renderInfo, found by
// review, 2026-12-06: both kept their own copy of this exact loop after
// addDetailWithIcon was hoisted, differing only in which outer variable
// captured its return values. title (optional): passed straight through
// to addDetailWithIcon's own disclaimer tooltip param.
// Returns { problematicWrapper, myReasonEl }, both null when plan.lines
// has no problematic line at all: problematicWrapper is that line's own
// wrapper (addReportControls' own attach point for its form), myReasonEl
// the <li> built for your own reason, if you gave one (addReportControls'
// own viewEl). Only the timeline's own addCommunityDetail uses either.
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

// The one combined "Category: notes" line every reason display shows,
// trusted-prefixed the same way as the standalone "Trusted vote: @name..."
// line above it. Shared by buildReasonItem's own icon row below and
// buildReasonList's own plain <li> text further down. Found by review,
// 2026-11-29: computing this twice would be exactly the kind of near
// identical duplication this file already avoided for buildReasonItem
// itself. `trusted` marks a reason from a configured trusted voter
// (cross-checked against trusted_voters_matched, already available
// client-side, no extra fetch).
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
  // reason.link is whatever the "Issue or changelog link" field on a
  // community-votes vote issue contained, copied verbatim by that repo's
  // own process-vote.yml, so anyone who can open an issue there controls
  // this value, same as update_manager/vote's own `link` field anyone
  // with admin access to this instance controls. A bare `link.href =
  // reason.link` rendered it as a real, clickable anchor regardless of
  // scheme, including javascript:, confirmed real, 2026-10-18, hacs/
  // default PR review (frenck). Only ever rendered as a link when it
  // actually parses as http(s); shown as plain, inert text otherwise, so
  // the value is still visible without being clickable.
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

// One problematic vote's own reported reason (category/notes/link) as a
// single grouped block with its own alert icon. Shared by both the
// History tab's own "Reported reasons" list and the standalone "thanks for
// voting" echo of your own just-submitted reason (_buildVoteControls' own
// showConfirmed/_buildProblematicForm), found by review, 2026-07-29 while
// auditing the whole Community section for overlap/redundancy: this used
// to be built twice with near-identical code. Not used by the timeline's
// own list of several reasons anymore (see buildReasonList below), direct
// user feedback, 2026-11-29: repeating the same alert icon on every one of
// several stacked lines read as odd, a real <ul> already has its own
// bullet marker for that.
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

// A second, independent pill (see _buildListRow's own verdictBadgeInfo
// parameter), read from community_verdict.py's read-only community-votes
// lookup (https://github.com/HA-Update-Manager/community-votes, added
// 2026-07-22). No badge at all when null (not HACS-identified, or not yet
// rated): a neutral pill on every single row would be more clutter than
// signal for the common "nobody's voted yet" case. The pill's own icon/
// digit stay single-number (problematic leads, asymmetric safety) -- a
// badge can't show two counts -- but the hover tooltip gets the fuller
// "both counts when mixed" treatment via aggregatePlainVerdictText.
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

// A link-only row, exactly like more-info-update.ts's own release_url row
// (a .row with just a .key containing an <a>, no .value) -- shared by both
// the pending-update dialog's own Release notes section and History's own
// per-entry one (appendReleaseNotesSection/ensureCommunitySection's own
// sibling code), both of which now render this link as *part of* that
// section instead of off on its own in the facts block, 2026-08-01, direct
// user feedback: when there were no notes, the link ended up sitting
// among the plain details instead of under its own "Release notes"
// heading. null when there's no
// releaseUrl at all -- callers skip inserting it entirely in that case.
// "16784654 → 16786436" on its own, or "16784654 (1.93.7) → 16786436 (1.164.2)"
// once a real, human-readable firmware version is known for either side
// (crowd-sourced, see firmware_version_registry.py) -- same conditional-
// parenthetical idiom already used for the "(skipped)" suffix elsewhere in
// this file, not a new one. The size badge next to this (_buildTimeline's
// own addDetail calls) deliberately uses square brackets instead, direct
// user feedback, 2026-11-25: two different round-parenthetical facts
// stacked right next to each other read as ambiguous. Falsy fromReal/toReal
// (missing, undefined, or null alike) degrades gracefully to the plain
// "from → to" text, never shows "undefined".
function formatVersionJump(from, to, fromReal, toReal) {
  // Attached per side, not joined into one shared "(from → to)" suffix at
  // the end -- direct user feedback, 2026-11-24: the joined form read as
  // "16784654 → 16786436 (1.122.2 → ?)" even when only the *from* side's
  // real version was actually known, misleadingly implying the "?" was a
  // specific missing fact about the *to* side rather than just "not known
  // yet". Each side now only ever shows its own real version, right next
  // to itself, and never shows a bare "?" placeholder at all.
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

// The "hr + Release notes heading + optional markdown + release-
// announcement link" block -- shared by the pending-update dialog's own
// Release notes section and History's per-entry equivalent (both the
// synchronous entry.release_notes path and the async GitHub-fallback
// path), 2026-08-01, replacing three separately hand-rolled copies of the
// same sequence. `before` is the reference node to insert ahead of
// (Node.insertBefore(x, null) already behaves exactly like appendChild, so
// passing null here lets a caller "append" without a separate code path).
// notes may be null/empty -- releaseUrl alone is still reason enough to
// show the section, just with only the link in it; callers must never call
// this at all when both are empty (no empty section).
//
// fromVersion/toVersion, when given, trim `notes` down to just the section
// covering toVersion before anything else happens to it -- direct user
// feedback, 2026-08-02, two real add-ons whose own changelog-based release
// notes dumped their *entire*, years-long history instead of just the
// relevant version(s): see _trimChangelogToVersion's own comment for the
// real root cause (a fragile regex in HA core itself). Safe to always pass
// these through regardless of source -- see that function's own comment
// on why this can't make an already-correct result worse.
//
// linkUrl, when given, is used for the link row instead of releaseUrl --
// found by review, 2026-08-03: a caller whose GitHub-fallback fetch
// corrected the *notes* for a downgrade (see
// _fetchGithubReleaseNotesFallback's own comment) still had no way to also
// correct the link, since this function always built it from the same
// releaseUrl also used for decoration. releaseUrl itself is still used for
// decoration (parsing owner/repo for #issue/@mention links) even when
// linkUrl is given -- both describe the same repo, only the tag differs,
// so there's nothing to correct there.
//
// downloads, when given (Marketplace's own real download count for this
// repository, see _resolveMarketplaceInfo), turns the plain "Release
// notes" heading into "Release notes vX.X.X (⬇ N)": toVersion spelled out
// plus a real mdi:download icon (ICON_DOWNLOAD) and the count. A
// null/undefined downloads value just keeps the plain heading, version
// number included either way once toVersion is known. Callers only ever
// pass a real value once they've also checked !_isPrereleaseVersion
// themselves (see that function's own comment); this function doesn't
// re-check toVersion itself, it just trusts whatever it's handed.
//
// skipLeadingHr defaults to false, drawing this section's own leading
// <hr> as always. The one caller that passes it true (the pending-update
// dialog's own appendReleaseNotesSection) only does so because the
// timeline's own box directly above already supplies that same boundary.
function insertReleaseNotesSection(container, before, tr, notes, releaseUrl, fromVersion, toVersion, linkUrl, downloads, skipLeadingHr) {
  if (!skipLeadingHr) container.insertBefore(document.createElement("hr"), before);
  const heading = document.createElement("h3");
  heading.className = "release-notes-heading";
  const headingText = document.createElement("span");
  // Shown exactly as given, no "v" added or stripped. Found live,
  // 2026-11-09: a leading "v" assumed every version was a GitHub-tag-style
  // semver (prepending one unconditionally after stripping an existing
  // one, to avoid "vv0.8.0"), but Spook's own blueprint-update entities
  // use a bare content-fingerprint version instead (e.g. "08b93043"),
  // which that same unconditional prefix turned into the nonsensical
  // "v08b93043".
  const versionText = toVersion != null ? String(toVersion) : toVersion;
  // Computed once here, reused for both the heading text below and the
  // markdown body further down, found by review, 2026-11-28: this used
  // to call _trimChangelogToVersion a second time just for the body,
  // pure but wasteful, and the heading had no way to know whether the
  // result it was about to show actually spanned more than one version.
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

// Tightens the gap between a version heading and the small grey
// "Released on ... and downloaded ... times." line right under it
// (websocket_api.py's own _release_meta_line) -- direct user feedback on
// issue #37, 2026-12-30: too roomy. That gap is the browser's own default
// h2 margin-bottom (~0.83em of a large heading), which ha-markdown exposes
// no custom property for, and the markdown itself can't carry a style
// attribute past HA's sanitizer. This panel creates these ha-markdown
// elements itself, though, so it can add one rule to their own shadow
// root: only a heading directly followed by that exact meta line is
// touched, every other heading in the notes keeps its normal spacing. If
// ha-markdown's internals ever change, this just stops matching and the
// old spacing comes back; nothing breaks.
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

// A small, centered loading spinner shown right where release notes will
// land once their (possibly slow) fetch resolves -- direct user feedback,
// 2026-08-02, a follow-up to the earlier fixed-delay fix for dialogs
// visibly shifting right after opening. Confirmed against HA core's own
// native more-info dialog (more-info-update.ts's own _renderLoader/
// _markdownLoading, real source): it solves the exact same problem this
// way, not with a fixed delay -- reserving this small, stable amount of
// space the whole time content is still loading, instead of a growing gap
// suddenly appearing once it lands. Callers remove this themselves (see
// each call site's own .remove()) the moment their fetch actually
// resolves, whether or not it found anything worth showing.
function buildReleaseNotesLoader() {
  const wrap = document.createElement("div");
  wrap.className = "release-notes-loader";
  const spinner = document.createElement("ha-spinner");
  spinner.size = "small";
  wrap.appendChild(spinner);
  return wrap;
}

// Matches ha-config-section-updates.ts's real source exactly: an outlined
// ha-card containing a plain .no-updates div. Now only the History tab's
// own empty state (_buildHistoryList) -- the Updates tab's own two empty
// states moved to the celebratory/vote-nudge treatment instead, see
// _buildUpdatesEmptyState.
function buildEmptyStateCard(text) {
  const card = document.createElement("ha-card");
  card.outlined = true;
  const empty = document.createElement("div");
  empty.className = "no-updates";
  empty.textContent = text;
  card.appendChild(empty);
  return card;
}

// "X", "X and Y", "X, Y and Z" -- Oxford "and" join for a list of already-
// formatted display strings, not just usernames (see communityDirectionSentence,
// which mixes "You" and "@name" entries with a trailing "N others" count in
// the same list). `tr.list_and` (not a hardcoded "and"): this joins
// arbitrary language-specific text, not a fixed-language list.
function oxfordJoin(tr, items) {
  if (items.length <= 1) return items[0] || "";
  return `${items.slice(0, -1).join(", ")} ${tr.list_and} ${items[items.length - 1]}`;
}

// "@a", "@a and @b", "@a, @b and @c" -- used wherever more than one trusted
// username can be named at once (the History facts block, the auto-install
// pill's own tooltip, the pending-update "held back" alert).
function joinUsernames(tr, usernames) {
  return oxfordJoin(tr, usernames.map((u) => `@${u}`));
}

// One install_log entry -> its own "how was this installed" sentence, shared
// by the History facts block (always shown) and its card's own auto-install
// pill tooltip (only shown when entry.auto_installed). `auto_install_reason`/
// `trusted_voter_usernames` are both null/empty on a manual install, or on
// any entry logged before this session's trusted-voter feature existed at
// all (see install_log.py's own docstring on this) -- the last `dialog_history_auto`
// fallback covers that older case specifically, distinct from a genuine manual
// install.
function installMethodText(tr, entry) {
  if (!entry.auto_installed) {
    // install_method (added 2026-08-18): absent on any entry logged before
    // this existed, which stays "Manual" exactly as it always has.
    // "external" only ever means no update.install call was observed for
    // this at all -- not a confirmed fact about *where* it happened (a
    // device genuinely self-updating outside Home Assistant, and a real
    // action taken through Home Assistant that just doesn't go through
    // that service call, like reimporting a blueprint, look identical
    // here). Direct user feedback, 2026-11-09, after exactly that second
    // case showed up labeled "External": null (skipped by
    // buildKeyValueRows below, same as every other not-actually-known
    // fact on this card) instead of asserting a method that isn't known.
    return entry.install_method === "external" ? null : tr.dialog_history_method_manual;
  }
  if (entry.auto_install_reason === "trusted_voter") {
    return tr.dialog_history_method_trusted(joinUsernames(tr, entry.trusted_voter_usernames || []));
  }
  if (entry.auto_install_reason === "rules") return tr.dialog_history_method_rules;
  if (entry.auto_install_reason === "whitelist") return tr.dialog_history_method_whitelist;
  return tr.dialog_history_auto;
}

// Grouped by status, not by domain/category (changed 2026-07-16, direct
// user feedback: status is what you actually act on, not which
// integration something came from) -- Ready first, then Postponed, same
// order as the status sort itself.
//
// Two categories pulled out of that ready/waiting bucketing
// entirely, both shown last (direct user feedback: "Skipped" at the top
// read as quite odd -- neither of these is something you act on via
// the usual ready/waiting flow, so both sink below it), in the same
// relative order and with the same precedence rule as HA's own real
// Updates page (ha-config-section-updates.ts, confirmed against its real
// source): "Skipped" first, then "Not installable" last. Critically,
// _filterSkippedUpdateEntities there additionally requires
// supportsFeature(entity, UpdateEntityFeature.INSTALL) -- so an entity
// that's both skipped and not installable counts ONLY as "Not
// installable", never "Skipped" (a real user-initiated skip -- see
// coordinator.py's own is_own_skip distinction; our own staging_skip.py
// auto-skips never show up as this status at all, they just read as
// "waiting").
// showSkipped/showNotInstallable (both default true, matching what every
// existing install already saw before these existed at all) -- the
// Updates tab's own overflow-menu checkboxes (see _ensureShell), backed
// by this._formData.show_skipped_updates/.show_not_installable_updates,
// direct user feedback, 2026-08-07: two independent, saved toggles (not
// HA's own single shared one), living in the same menu/location HA's own
// page puts its own single toggle. Classification itself is unchanged by
// either flag -- hiding a group drops it from the returned list below, it
// never reclassifies those entities into ready/waiting instead.
// Shared with _syncOverflowMenu (see its own comment), so the "what counts
// as skipped/not installable" rule only lives in one place.
function isNotInstallableUpdate(u) {
  return !u.installable;
}
function isSkippedUpdate(u) {
  return u.installable && u.status === "skipped";
}
// A "ready" update whose own auto-install already found out it needs a
// newer HA Core (see install_manager.py's own self._postponed) is still,
// at heart, an update that isn't proceeding right now, exactly what the
// existing "waiting"/group_waiting ("Postponed") bucket already means.
// coordinator.py's own status computation already reports "waiting" for
// one of these (see its own self._is_postponed, 2026-11-02; sensor.py's
// per-status counts and staging_skip.py's hide_postponed eligibility both
// read that same cached status, so they needed to agree without each
// learning about self._postponed separately too), so u.status alone is
// enough here now, no separate check needed. statusText/timerBadge still
// give it its own specific text/icon within the group (see their own
// postponed_min_ha_version checks), so the reason is never ambiguous.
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

// HA's own relative-time display is a live-updating component
// (ha-relative-time), which needs a Lit template to embed -- every other
// file in this project deliberately has no build step/Lit dependency (see
// the module docstring), so this is the same idea (age relative to now,
// "3 dagen geleden") computed once per render instead of ticking up live.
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

// "Today 11:24" / "Tomorrow 11:24" / "Monday 11:24" -- an absolute clock
// time, not a relative countdown. Direct user feedback (2026-07-17):
// "Postponed (13 hours left)"/"Expected to update automatically in 4
// hours" read as vague hedging; a real clock time is unambiguous and lets
// you actually plan around it, the same way a calendar invite would.
// Falls back to a short date once far enough out that "which day" alone
// stops being obviously unambiguous.
function capitalize(s) {
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : s;
}

// hass.locale.time_format -- a real, independent HA profile setting
// (language/system/am_pm/24, see Settings -> General), not implied by the
// display language alone. Same detection HA's own useAmPm() uses
// (confirmed against src/common/datetime/use_am_pm.ts): a fixed 22:00
// timestamp renders with "10" in it when the resolved convention is
// 12-hour. Found live: hardcoding the browser/tr locale's own default
// hour-cycle didn't necessarily match what the user actually configured.
function useAmPm(hass) {
  const timeFormat = hass && hass.locale && hass.locale.time_format;
  if (timeFormat === "am_pm") return true;
  if (timeFormat === "24") return false;
  const testLanguage = timeFormat === "language" && hass && hass.language ? hass.language : undefined;
  return new Date(2023, 0, 1, 22, 0, 0).toLocaleString(testLanguage).includes("10");
}

// Not capitalized here -- most callers embed this mid-sentence ("Ready to
// update {when}", "Will update automatically {when}"), where a capital
// "Tomorrow" would be wrong. The one caller that shows it standalone (the
// Updates list's own trailing pill) capitalizes it itself.
// `compact`, when true, shortens things for the Updates list's own trailing
// timer pill (timerBadge, the only caller that passes this), which sits
// right next to the entity title on the same row and has no room to spare.
// Left off (the default) for the dialog's own status sentence and the
// History detail rows, both of which have the room and genuinely benefit
// from the explicit word regardless of device.
// `narrow`, HA's own narrow-viewport signal (see this panel's own `narrow`
// setter), only changes anything together with `compact`: on an actually
// wide (desktop) viewport that pill has enough room to always spell the day
// out, same as the dialog; only a narrow (mobile) viewport needs the
// shorter forms below (a short weekday abbreviation, e.g. "Sun", same
// treatment for dayDiff 1 through 6 alike -- direct user feedback,
// 2026-12-09, the mobile pill used to keep spelling "Tomorrow" out even
// though every other day already got the short form).
// Midnight of d's own calendar day, as a plain timestamp -- shared by
// absoluteWhen's own day-diff below and daysSince further down (found by
// /simplify review: each had declared its own identical local copy).
const startOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();

function absoluteWhen(tr, iso, hass, compact, narrow) {
  if (!iso) return tr.dash;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  // tr.locale, not undefined -- found live: `undefined` uses the browser's
  // own OS-level locale, which isn't necessarily hass.language (they can
  // easily disagree), producing a mixed-language result (an English
  // "today" from our own tr object right next to a Dutch weekday name
  // from the browser's own locale).
  const locale = tr.locale;
  // Exactly midnight almost always means no specific time was ever set --
  // "any time that day" (see postponement_schedule.py's own DayRule.time
  // being None), not a genuine to-the-minute target -- direct user
  // feedback, 2026-08-11: showing the bare digits "00:00" left it
  // genuinely ambiguous whether that meant the start or the end of that
  // day. Dropped entirely in that case (null, not a "00:00" string) --
  // every when_*/tr string below already knows how to read a null time as
  // "just the day, no time attached".
  const isMidnight = date.getHours() === 0 && date.getMinutes() === 0;
  const time = isMidnight
    ? null
    : date.toLocaleTimeString(locale, { hour: "numeric", minute: "2-digit", hour12: useAmPm(hass) });
  const now = new Date();
  const dayDiff = Math.round((startOfDay(date) - startOfDay(now)) / 86400000);
  if (dayDiff === 0) {
    // A dayDiff of 0 combined with a real future timestamp guarantees this
    // moment is still later today -- the bare time can never be misread as
    // "already happened" or as some other day, so "today" never actually
    // disambiguates anything here.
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
    // Mobile pill: direct user feedback, 2026-12-09 -- same short weekday
    // abbreviation as the dayDiff 2-6 branch below, instead of spelling
    // "Tomorrow" out, for the same room-to-spare reasoning (this is the
    // one dayDiff this function used to special-case away from that
    // treatment; no longer, now that the mobile pill treats every day
    // name the same way). Desktop still always spells "Tomorrow" out.
    if (compact && narrow) {
      const weekday = date.toLocaleDateString(locale, { weekday: "short" });
      return tr.when_weekday(weekday, time);
    }
    return tr.when_tomorrow(time);
  }
  // Past dates (available_since, ready_since, announced_at, ...) reach
  // this function too now, not just future projections -- direct user
  // feedback, 2026-08-13: "Aug 12" showed for literally yesterday, since
  // every branch below this point used to only ever fire for dayDiff > 0.
  if (dayDiff === -1) return tr.when_yesterday(time);
  if (Math.abs(dayDiff) > 1 && Math.abs(dayDiff) < 7) {
    // Mobile pill: a weekday abbreviation ("Sun") instead of the full name
    // ("Sunday"), same room-to-spare reasoning as dayDiff === 1 above.
    const weekday = date.toLocaleDateString(locale, { weekday: compact && narrow ? "short" : "long" });
    return tr.when_weekday(weekday, time);
  }
  return tr.when_date(date.toLocaleDateString(locale, { day: "numeric", month: "short" }), time);
}

// Groups install-log entries (already newest-first) into calendar-relative
// sections for the History tab: Today/Yesterday/This week/This month/
// Earlier, same "relative, not a fixed date" spirit as relativeTime/
// absoluteWhen above. Only returns buckets that actually have something in
// them, in that fixed order, so an instance with only a handful of old
// entries doesn't show four empty "This week"/"This month" headings above
// its one real "Earlier" section.
// Calendar-day difference between `installedAt` and today -- shared by
// historySections' own Today/Yesterday/This week/This month/Earlier
// bucketing below and the vote-nudge's own 30-day relevance cutoff (see
// _scanVoteNudgeCandidates): the same "This month" boundary that groups a
// History entry visually also doubles as the cutoff for whether asking
// someone to rate it still makes sense at all. NaN (unparseable/missing
// installed_at) and a future timestamp (clock skew between this browser
// and whatever wrote the entry) both read as 0 ("just now") -- there's no
// sensible "how long ago" for something that doesn't parse as being in
// the past at all.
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

// HACS's own update entities (custom_components/hacs/update.py's own
// HacsRepositoryUpdateEntity.entity_picture, confirmed against its real
// source) hardcode entity_picture to the legacy, central
// brands.home-assistant.io CDN, never the newer local Brands Proxy API
// (/api/brands/integration/<domain>/icon.png, HA 2026.3+) that actually
// reads a custom integration's own bundled brand/icon.png -- direct user
// feedback: several integrations' own icons (this project's own included)
// genuinely exist but never showed up, in Update Manager's own lists *and*
// HA's native more-info dialog alike, since both read this exact same
// attribute. That central repo has stopped accepting new custom-integration
// registrations, so anything registered before that closure (older,
// established integrations) still resolves there, anything newer never
// will, regardless of how correct its own local brand folder is. The proxy
// is a strict superset of the legacy CDN (falls back to serving the same
// central-repo asset itself whenever there's no local brand folder to
// prefer), so rewriting to it here is safe even for a domain that was never
// affected in the first place. ?placeholder=no (same query param HA core's
// own SupervisorCoreUpdateEntity.entity_picture already uses for exactly
// this reason) asks the proxy for a real 404 on a genuine miss instead of
// its own generic placeholder graphic, so a domain with no brand icon at
// all still falls back to state-badge's normal domain icon instead of a
// wrong, generic one.
const _HACS_BRANDS_ICON_RE = /^https:\/\/brands\.home-assistant\.io\/_\/([a-z0-9_]+)\/icon\.png$/;

// Not an official HACS/Marketplace convention: neither's own update entity
// ever sets entity_picture for anything but an integration-category repo
// (HacsRepositoryUpdateEntity.entity_picture/marketplace's own
// RepositoryUpdateEntity.entity_picture, confirmed against both real
// sources, 2026-11-04: both return None for a plugin/card, no fallback of
// their own). This project's own, optional convention instead: a plugin
// repo that ships the same brand/icon.png shape an integration would, just
// at the repo root since a plugin has no custom_components/ subfolder to
// nest it in. An actual integration-category repo never needs this at all
// (confirmed against home-assistant/brands's own real README, 2026-11-05:
// since HA 2026.3 its own backend serves an installed integration's local
// custom_components/{domain}/brand/ folder directly through this exact
// same /api/brands/integration/{domain}/... path already, and a not-yet-
// installed Marketplace one through its own matching /marketplace/ path,
// both already handled below without this function at all), so this is
// deliberately root-only, no custom_components/ nesting attempted (a
// same-day version of this function that added it was reverted: solving a
// problem HA's own backend already solves for free, for the one category
// of repo, an actual integration, where it could ever have applied).
// Checked with a HEAD request first, never set speculatively: state-
// badge.ts has no onerror fallback of its own (a 404'd entity_picture just
// renders as an empty badge, confirmed against its real source), so
// guessing wrong here would make things look worse than the plain domain
// icon this entity already shows without this at all. Cached for this
// page's own lifetime once resolved, successful or not, so a repeat call
// (every re-render) never re-issues the same request.
//
// dark variant checked first whenever hass.themes.darkMode is on, same
// dark_icon.png naming (and same "falls back to the plain file if the dark
// one is missing") a custom integration's own local brand/ folder already
// uses since Home Assistant 2026.3 (contributors.home-assistant.io's own
// integrations/brands page, not the older home-assistant/brands repo that
// predates it), confirmed against a real integration shipping exactly this
// pair (Clooos/Bubble-Card-Tools's own custom_components/bubble_card_tools/
// brand). Each variant gets its own cache entry: a repo can have one, the
// other, both, or neither.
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

// The update-detail dialog's own header card (_openDetailDialog), a wider
// brand logo instead of the square icon every other badge in this panel
// shows, when one is actually available, direct user feedback, 2026-11-05.
// Only ever called for the "no entity_picture at all" case (a plugin/card
// repo, see _fallbackBrandIconUrl's own comment): the caller handles the
// other case (an actual integration, entity_picture already shaped
// /api/brands/.../icon.png) by swapping straight to logo.png in that same
// URL instead, no existence check of its own at all, relying on HA Core's
// own real server-side fallback to icon.png when logo.png is missing
// (confirmed against its real source) and on state-badge's own already-
// proven-working connection-based signing to load it (confirmed live,
// 2026-11-05: the signed /api/brands/.../token=... URL is literally what
// HA's own integration page already shows for this exact entity), this
// function's own raw.githubusercontent.com fetch has no equivalent signed-
// token mechanism of its own to borrow, and no server-side fallback either,
// so it needs a real existence check first, same as _fallbackBrandIconUrl's
// own icon check right above it. onResolved: re-renders the dialog once
// that check resolves (found live, 2026-11-05: this header is only ever
// built once, right when _openDetailDialog itself runs, so nothing else
// ever re-paints to use a result that only lands after that one render).
const _brandLogoCache = new Map();
// Every render waiting on the same still-in-flight key, not just the one
// that happened to ask first -- found live, 2026-12-04: a *different*
// async check elsewhere in this same dialog (e.g. device-identity)
// resolving first and rebuilding it started a brand-new render that asked
// this same question again while the original fetch was still pending.
// The single-callback version only ever kept the *first* asker's
// onResolved, silently dropping this second render's own -- and once the
// fetch did resolve, the first render's own callback found itself stale
// (isDialogStale(), a later render had since taken over) and skipped its
// rebuild too, so nothing ever told the still-showing dialog the logo was
// ready. Only a manual close+reopen (reading the by-then-resolved cache
// fresh) ever showed it. Same pending-list treatment _makeCachedResolver
// already uses elsewhere in this file, inlined here rather than switching
// to that helper outright: unlike its own fetch contract, a network error
// here deliberately stays cached as "no logo" for this page's lifetime,
// never retried (see this function's own top comment).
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

// The dialog header's own /api/brands/... case (entity_picture already set,
// an actual integration), unlike _fallbackBrandLogoUrl above: a plain
// existence check can't tell a real wordmark logo apart from HA Core's own
// real server-side fallback, which silently serves icon.png's own content
// back for a .../logo.png request whenever a domain has no logo of its own
// (IMAGE_FALLBACKS, confirmed against its real source), the same 200 OK
// either way, found live, 2026-11-05: direct user feedback that two domains
// confirmed to have no logo of their own (Amazon, the core "plant"
// integration) still got stretched into this card's own wide logo
// treatment, because the request it comes back on always succeeds.
// Loading the real image and comparing its own pixel dimensions is the one
// signal this route actually exposes: a real logo.png is documented
// (home-assistant/brands's own real README, "Logo image requirements": "A
// landscape image is preferred") to not be square the way icon.png always
// is ("Icon image requirements": "Aspect ratio needs to be 1:1"). > 1.3,
// not a plain !=: a brand that deliberately reuses its own square icon as
// its logo too (that same README's own "Using the same image for logo &
// icon" section) should still get the icon's own normal square treatment,
// not this card's own wide one, for exactly the same reason a close-to-
// square logo wouldn't need it either.
//
// A signed token on this check's own <img> load specifically, found live,
// 2026-11-05, after a first version without one showed the plain icon
// everywhere again, even for a domain already confirmed to have a real
// logo: this route's own real backend, confirmed against its actual
// source, authenticates every request against either a normal Bearer
// auth header (an <img> tag can never send one of its own) or this one
// query-string token, cookies play no part in it at all, so an unsigned
// request here 401s/403s outright regardless of whether the file exists.
// Fetched through the same real "brands/access_token" WS command HA's own
// frontend itself uses for this (confirmed against its real source,
// brands-url.ts's own fetchBrandsAccessToken), cached module-wide since
// it rotates only every 30 minutes. The *resolved* logoUrl this function
// hands back stays unsigned, on purpose: state-badge's own real
// connection-based signing (already proven working for the icon right next
// to it) adds its own, independently-refreshed token when it actually
// renders the image, same as it always has.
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
// Same lost-callback risk, and same pending-list fix, as
// _fallbackBrandLogoUrl's own _brandLogoPending above -- see that
// comment for the real, confirmed-live scenario (a *different* async
// check elsewhere in the same dialog rebuilding it mid-fetch).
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

// A Supervisor add-on's own update entity ("Apps" in this panel's own
// language), a third, different entity_picture shape again (confirmed
// against its real source, homeassistant/components/hassio/update.py's
// own AddonUpdateEntity.entity_picture: /api/hassio/addons/{slug}/icon,
// never the /api/brands/... shape _resolveBrandApiLogo above handles,
// direct user feedback, 2026-11-05, with two real add-ons confirmed to
// ship their own logo.png this same way an integration's own brand/
// folder does). No token needed here, unlike that one: Supervisor's own
// real http proxy (confirmed against its real source, homeassistant/
// components/hassio/http.py's own NO_AUTH_PATHS regex, which explicitly
// names "(store/)?addons/[^/]+/(logo|icon)", its own comment reading
// "Load Supervisor panel and add-on logo unauthenticated") serves both
// unauthenticated. Same dimension check as that one regardless: never
// independently confirmed whether Supervisor's own backend also falls
// back to icon by itself when logo is missing, and assuming otherwise
// after already being burned exactly once this same session on that
// same assumption would be reckless.
const _addonLogoCache = new Map();
// Same lost-callback risk, and same pending-list fix, as
// _fallbackBrandLogoUrl's own _brandLogoPending above -- see that
// comment for the real, confirmed-live scenario.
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

// Whether entityId's own install attempt just failed, per our own
// sensor.update_manager_failed_installs (install_manager.py's own
// self._failed, the same list the notify Blueprint's own failed_changed
// trigger reads). Used by entityState below to correct a real upstream bug:
// HACS's and Marketplace's own update entities track in_progress/the
// progress percentage through a separate dispatcher signal fired *during*
// the download, not inside the install call itself, so neither has a
// try/finally guaranteeing it gets reset once that call raises (HA core's
// own generic fallback for this, UpdateEntity.async_install_with_progress's
// own finally block, confirmed against its real source, only ever runs for
// an entity that does *not* declare UpdateEntityFeature.PROGRESS, and both
// HACS's and Marketplace's own entities do declare it, so they opt
// themselves out of that exact safety net). Direct user feedback,
// 2026-11-05: a failed install still correctly produced our own "Failed
// updates" notification, but the panel kept showing that same entity as
// "Installing", spinner and all, forever, since updateIsInstalling just
// reads that same stuck attribute straight through.
function _justFailed(hass, entityId) {
  const sensor = hass && hass.states && hass.states["sensor.update_manager_failed_installs"];
  const entities = sensor && sensor.attributes && sensor.attributes.entities;
  return Array.isArray(entities) && entities.some((e) => e.entity_id === entityId);
}

// The device's own real name (name_by_user, falling back to its own set
// name), exactly computeDeviceName's own real logic (home-assistant/
// frontend's own src/common/entity/compute_device_name.ts: "(device.
// name_by_user || device.name)?.trim()", confirmed against its real
// source, 2026-11-05), not the old friendly_name-minus-"Update"-suffix
// guess, direct user feedback the same day: Home Assistant's own current
// naming model (contributors blog, "Naming things in Home Assistant",
// 2026-11-03) composes a displayed name from the device's own name plus
// the entity's own name at render time; friendly_name is the older, frozen-
// at-state-time string that model is explicitly moving away from (kept
// only "for backward compatibility", per that same post). Every one of
// this project's own update entities is its own device's one real entity
// (has_entity_name, no entity name of its own beyond "Update"), so the
// device's own name alone is exactly the right displayed name there --
// but that's not true of every integration's own update entities. Direct
// user feedback, found live: a device exposing several distinct update
// entities (Pi-hole's own Supervisor add-on, for one -- Core/FTL/Web each
// their own update.* entity, one shared device) all collapsed to the
// exact same bare device name, discarding the one thing that actually
// told them apart. Falls back to the entity's own real name instead
// (trailing "Update"/"Update available" stripped, the same words this
// project's own single-entity devices already carry and don't need
// repeated) whenever more than one update entity shares this device --
// and, if that strip would leave nothing left at all, to the raw name
// unstripped rather than an empty string. undefined whenever this entity
// has no device at all (hass.entities/hass.devices are always real HA
// frontend objects, never guessed): callers fall back to the older
// friendly_name-based guess for that case.
// Memoized per hass.entities object reference (a new one every time HA's
// own entity registry actually changes, the same reference otherwise --
// standard HA frontend convention), not recomputed on every _deviceName
// call: that used to do a fresh Object.keys(hass.entities).filter(...) scan
// over *every* entity in the whole instance on every single call, and
// _deviceName itself is reached once per update entity across many
// per-row render paths -- an O(total_entities x update_entities) cost on a
// full Updates-tab render on a large instance. Found by /simplify.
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
  // friendly_name patched to the device's own real name here too (see
  // _deviceName's own comment), not just in friendlyEntityName's own return
  // value, found live, 2026-11-05: the detail dialog's own state-info
  // (_openDetailDialog, stateObj set straight from this function's own
  // return value) has no name override of its own (confirmed against its
  // real source, state-info.ts), it always derives its own displayed name
  // from stateObj.attributes.friendly_name directly, so whenever that raw
  // name happened to still carry its own trailing "Update" suffix, the
  // dialog's own title bar (friendlyEntityName) and its state-info row
  // disagreed right underneath each other. Falls back to the old trailing-
  // "Update" strip only when this entity genuinely has no device at all.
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

// Same three helpers more-info-update.ts itself exports from data/update.ts
// (confirmed against its real source, not guessed) -- reused here so the
// detail dialog's own live install-progress button/bar behave identically:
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

// The Updates list row's own trailing indicator while installing (see
// _buildListRow) -- a percentage ring once the entity reports one *and*
// it's actually above zero, a plain spinner otherwise. Replaces the row's
// normal timer pill + chevron entirely while installing, same as HA's own
// row replaces its trailing chevron with exactly this and nothing else.
// Deliberately NOT the same as ha-config-updates.ts's own real
// _renderUpdateProgress (confirmed against its actual source): that shows
// a ring the instant update_percentage is merely non-null, including a
// literal 0 -- a ring frozen at 0% reads
// as nothing happening at all, not as "just started". A plain spinner
// until the percentage is genuinely > 0 (real download/flash progress)
// reads honestly either way; shouldShowProgressRing below is the one
// place this rule lives, shared with _patchListRowProgress so the two
// can't drift apart.
// A small, self-built SVG ring (track + indicator), not Home Assistant's
// own ha-progress-ring -- found live, 2026-08-11, confirmed directly (not
// guessed) via the browser console: `customElements.get('ha-progress-
// ring')` returned undefined even after 100+ refreshes of a session that
// only ever opened this panel. Confirmed against home-assistant/
// frontend's own source: unlike ha-spinner (used by its own loading
// screen and sidebar, so always loaded before any panel gets a chance to
// render at all), ha-progress-ring is only ever loaded by a handful of
// specific pages (Settings > Updates, a config flow's own progress step,
// zwave_js's own dialogs) -- an external panel script has no import
// relationship with any of those and no reliable way to force one of
// them to load first. A ring this project builds and fully owns has no
// such dependency at all, so it's simply always there.
//
// Every visual/behavioral detail below is taken directly from the real
// source, not approximated: home-assistant/frontend's own
// ha-progress-ring.ts (the "small" = 28px size mapping, --track-width:
// 4px fixed regardless of size, --track-color/--indicator-color falling
// back to --divider-color/--primary-color) layered on top of
// @home-assistant/webawesome's own wa-progress-ring component (the actual
// radius/circumference/offset math in its updated(), and its own
// progress-ring.styles.js: round line cap only on the indicator, a 0.35s
// stroke-dashoffset transition, the whole ring rotated -90deg so the
// indicator starts at 12 o'clock) -- verified against the published
// @home-assistant/webawesome npm package's own dist output directly, not
// guessed from how a progress ring "usually" looks.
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

// The word "update" is baked into most update entities' own friendly_name
// (e.g. "Matter Server Update") by convention -- redundant on a page that's
// entirely about updates, so drop it as a trailing suffix rather than
// showing it on every single row. The stripping itself now lives in
// entityState (see its own comment), this just reads the already-stripped
// name back out, so anything else reading a state through entityState
// (state-info's own stateObj, not guessed through this function at all)
// agrees with this one.
function friendlyEntityName(hass, entityId) {
  const state = entityState(hass, entityId);
  return (state && state.attributes && state.attributes.friendly_name) || entityId;
}

// Whether entityId is specifically Home Assistant's own Backup Manager
// state sensor -- rollout_manager.py's own _backup_in_progress_entity can
// return this as the tier-blocking entity_id, for *any* request, whenever
// a backup is genuinely in progress (see that function's own docstring).
// Checked here so a "waiting for X" badge can say the plain, real reason
// (waiting_for_backup_text below) instead of waiting_for_entity's own
// generic "Waiting for Backup Manager state to finish" phrasing, which
// would read as technical and unclear about what's actually happening.
// hass.entities[id].platform (confirmed against home-assistant/frontend's
// own real source, EntityRegistryDisplayEntry) is this entity's owning
// integration -- "backup" for several sensors that integration sets up
// (state, next/last scheduled backup, and more), not just this one, but
// rollout_manager.py's own _backup_in_progress_entity only ever returns
// this exact one as a tier-blocking entity_id, so matching by platform
// alone is already exact here without needing a narrower, per-entity
// check (unique_id isn't exposed to the frontend at all).
function isBackupManagerEntity(hass, entityId) {
  return !!(hass.entities && hass.entities[entityId] && hass.entities[entityId].platform === "backup");
}

// Shared by the "Installing" section's own stuck row and the detail
// dialog's own stuck alert -- "3h 40m" style, at least 1 minute (never
// "0m", which would read as if nothing at all had happened yet).
function formatStuckDuration(tr, since) {
  const totalMinutes = Math.max(1, Math.round((Date.now() - since.getTime()) / 60000));
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return hours > 0 ? tr.duration_hours_minutes(hours, minutes) : tr.duration_minutes(minutes);
}

// Matches ha-config-updates.ts's own real supporting-text line (confirmed
// against source): the device's area name, via the device registry's own
// area_id, not the entity's -- "service"-type devices (helpers/virtual,
// no physical location) deliberately excluded, same as that component.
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

// Shared by every ha-progress-button click handler below (cancel/skip/
// install/save) -- each one flips the button into its progress state,
// awaits its own action, then reports success/error via the button's own
// real API instead of hand-rolling the same try/catch four times.
//
// progress is reset in a `finally`, always, not only on error -- verified
// against ha-progress-button's own real source (home-assistant/frontend,
// stable tag 20260624.6): actionSuccess()/actionError() only ever toggle a
// temporary 2-second checkmark/alert overlay, they never touch `progress`
// itself, which alone drives the underlying ha-button's own spinner
// (`.loading=${this.progress}`). Every other caller of this helper never
// noticed, since cancel/skip/unskip/link/unlink all rebuild/replace the
// button within that 2-second window -- but a vote button that stays in
// place spun forever once the checkmark faded and `progress` was still
// true underneath it (found live, 2026-07-22).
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

// GitHub's own markdown renderer converts `:shortcode:` text into a real
// emoji glyph (the "gemoji"/gitmoji convention); ha-markdown doesn't know
// this syntax at all and shows the literal `:boom:` text instead -- found
// live, 2026-08-01, fetching home-assistant/supervisor's own real release
// notes (_fetchGithubReleaseNotesFallback below): its own
// .github/release-drafter.yml headers every section with exactly this
// syntax (":boom: Breaking Changes", ":sparkles: New Features", etc.),
// confirmed directly against that file, not guessed. Not exhaustive (real
// gemoji has ~1800 entries, not worth bundling here, this is a vanilla,
// no-build-step file) -- covers home-assistant/supervisor's own full list
// verified live, plus the standard gitmoji.dev set commit-convention
// release notes commonly use across many other repos too. An unmapped
// shortcode is left exactly as written, same graceful "can't improve on
// it, don't break it" treatment as everything else in this fallback.
//
// Mirrored, not shared: custom_components/update_manager/
// release_notes_decoration.py's own _GITHUB_EMOJI_SHORTCODES, used by the
// get_release_notes service so an automation gets the exact same decorated
// text this dialog shows (no shared JS/Python runtime to import this
// table from once, into both). Keep both in sync by hand whenever either
// changes -- that Python module's own tests cover the confirmed real
// cases, not this table's own completeness.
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
  // release-drafter's own default template (not supervisor's/gitmoji's own
  // sets, see this table's own intro comment) headers its own "Thanks to
  // our contributors" section with exactly this shortcode -- direct user
  // feedback, 2026-08-12, a real music-assistant/server release.
  bow: "🙇",
};

function _replaceGithubEmojiShortcodes(text) {
  return text.replace(/:([a-z0-9_+-]+):/g, (match, name) => _GITHUB_EMOJI_SHORTCODES[name] || match);
}

// GitHub's own renderer turns bare #1234 (issue/PR references) and
// @username mentions into real links automatically; ha-markdown has no idea
// these repo-relative conventions exist and just shows the literal text --
// same class of gap as the emoji shortcodes above, direct user feedback
// 2026-08-01 ("1 en 2 klinkt goed"). Needs owner/repo (now returned
// alongside notes by update_manager/github_release_notes, see
// websocket_api.py) since #1234 is only ever meaningful relative to the
// repo the notes came from -- GitHub's own /issues/{n} URL resolves for PRs
// too, no need to know which of the two it actually is.
//
// #1234 -- negative lookbehind on \w and # themselves, so this doesn't
// match in the middle of a longer token (a version like "2026.7.4" has no
// "#" in it so that's not a real risk, but a heading like "### 1234" or an
// already-composed "##1234" would be, without the lookbehind). Also "["
// -- direct user feedback, 2026-08-08, a real Home Assistant Core release
// (2026.8.1): its own notes are written entirely in GitHub's *reference*-style
// link shape ("([@shtefko] - [#177201])", with the actual
// "[#177201]: https://github.com/home-assistant/core/pull/177201" definition
// further down), not the plain inline "#1234" prose this was built for.
// Without excluding a preceding "[", the #1234 *inside* that reference
// label got linkified too, turning "[#177201]: url" into
// "[[#177201](.../issues/177201)]: url" -- no longer a link definition
// ha-markdown's own renderer recognizes at all, so instead of staying
// invisible (as a real reference definition does) the whole block of
// them rendered as a wall of literal link text underneath the notes.
//
// This regex and _GITHUB_MENTION_RE below are mirrored, not shared, in
// custom_components/update_manager/release_notes_decoration.py (see that
// emoji table's own comment above for why) -- keep both in sync by hand.
const _GITHUB_ISSUE_REF_RE = /(?<![\w#[])#(\d+)\b/g;
// @username -- GitHub handles are alphanumeric/hyphen, 1-39 chars, can't
// start or end with a hyphen (not enforced here, a trailing-hyphen handle
// simply doesn't exist to link to, low stakes). Negative lookbehind on
// \w/@/./[ so this doesn't fire mid-email-address (e.g. "user@example.com")
// or inside an existing "[@username]" reference label, same reasoning as
// _GITHUB_ISSUE_REF_RE's own "[" exclusion above.
// Optional trailing "[bot]" captured separately -- found by review,
// 2026-08-02, checking real popular repos for more edge cases: GitHub's
// own auto-generated release notes ("bumped by @dependabot[bot] in #1234")
// are an extremely common shape, confirmed live in several popular HACS
// repos (dependabot, renovate, and this project's own mealie-actions all
// use it). A bot's own real profile lives at github.com/apps/{name}, not
// github.com/{name} (that 404s for most bots) -- without this, the "[bot]"
// suffix was also left dangling as plain text right after the link
// instead of being part of it.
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

// Same shape github_release_notes.py's own _RELEASE_URL_RE matches
// (mirrored here, not shared -- Python and JS can't literally share a
// regex literal across the backend/frontend split). Used only to recover
// owner/repo for _linkifyGithubReferences above, for release notes that
// *aren't* fetched through _fetchGithubReleaseNotesFallback (which already
// gets owner/repo straight from the backend that resolved them) -- found
// by review, 2026-08-01: HA's own native update/release_notes call and
// History's own frozen entry.release_notes snapshot are both real GitHub
// markdown just as often (HACS's own compiled notes, for one), but neither
// went through any decoration at all, so the exact same `:boom:`/`#1234`
// text the fallback path was built to clean up still showed up literally
// whenever the *other* two sources happened to have something.
function _parseGithubReleaseUrl(url) {
  const match = url && /^https:\/\/github\.com\/([^/]+)\/([^/]+)\/releases\//.exec(url);
  return match ? { owner: match[1], repo: match[2] } : null;
}

// The detail dialog's own "Marketplace/Visit/Repository/Issues" menu
// (_openDetailDialog), found entirely from data this panel already has, no
// backend round trip needed.
//
// configuration: any device's own configuration_url, same generic field
// HA's own real device page already turns into a "Visit" action
// (ha-config-device-page.ts, confirmed against its real source, 2026-11-05:
// icon mdiCog, label ui.panel.config.devices.open_configuration_url),
// reused here the same generic way, sanitized/converted to an in-app path
// the same way sanitizeLinkUrl/homeAssistantUrlToPath does in the real
// frontend (src/common/url/sanitize-http-url.ts) for a homeassistant://
// deep link, left as a plain external URL otherwise (e.g. an ESPHome
// device's own local web server, found live, 2026-11-05: a plain
// http://host:port configuration_url, nothing to do with any deep link at
// all). Labeled "Marketplace" specifically only for HACS's/Marketplace's
// own exact shape ("homeassistant://hacs/repository/{id}"/"homeassistant://
// marketplace/repository/{id}", confirmed against both's real source):
// found live, 2026-11-05, a broader "any homeassistant:// link is
// Marketplace" guess offered a "Marketplace" item that actually opened an
// App's own info page or an ESPHome device's own Device Builder app
// instead, for any entity whose device happens to set this field for its
// own, unrelated reason. Every other configuration_url (an App's own
// "homeassistant://config/app/{slug}", confirmed against hassio's real
// coordinator.py, or anything else) gets the same plain "Visit" HA's own
// device page would show it as, rather than this panel needing its own
// special case for every integration that sets this field.
//
// repository/issues: straight from _parseGithubReleaseUrl, same owner/repo
// this panel already relies on elsewhere, null whenever releaseUrl doesn't
// parse as a GitHub one at all.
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

// Shared cache-plus-callback skeleton for a resolver that returns
// whatever's already known synchronously (undefined while still
// resolving), settles once a real fetch resolves, and queues every
// caller's onResolved for the same key until that fetch settles (found by
// /simplify, 2026-12-01: _resolveMarketplaceInfo/_resolveSpookBlueprintInfo/
// _resolveDeviceIdentity below each hand-copied this same skeleton).
//
// pending queues every caller's onResolved for a given key until that
// key's fetch settles, then fires them all together. A second call for
// the same key while the first fetch is still in flight used to see the
// placeholder already in the cache and return immediately, silently
// dropping its own onResolved; if that second call came from a newer
// dialog render, the fetch's result then only ever reached a detached
// render, and the one on screen never got its count.
//
// fetch(hass, key) resolves to the final cacheable value (null for a
// confirmed "nothing to find"), never rejects with something worth
// showing -- a transient failure (network hiccup, backend momentarily
// unavailable) is never cached: caching it would wrongly treat a one-off
// failure as a stable "nothing to find", permanently hiding it for the
// rest of the session even once the backend recovers. fireOnNull: whether
// onResolved should still fire for a confirmed-null settle (most callers
// only care about a real match and skip re-rendering for null, but
// _resolveDeviceIdentity's own vote-nudge caller needs a definite answer
// either way).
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

// Spook's own blueprint-update entities (see https://spook.boo/blueprint/)
// never carry their real source outside their own dialog: release_url
// stays empty (confirmed live, 2026-11-08), so this panel's own normal
// repoLinks (which only ever derives from release_url, see that
// function's own top comment) finds nothing at all for one of these, and
// the header menu doesn't even render in the first place (configuration/
// repository/issues all come up empty). Every Spook-created entity's own
// entity_picture falls back to Spook's own brand icon unless something
// else overrides it, a free, synchronous hint already sitting on the
// entity's own state, worth checking before ever asking the backend.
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
    // Not cached: unlike a real, confirmed backend answer (cached by
    // _makeCachedResolver below), this is a cheap, synchronous read of
    // the entity's own live state -- found live, 2026-11-10, History-
    // dialog screenshot taken 1 minute after a real install:
    // hass.states[entityId] can be transiently stale/absent right around
    // an install's own reload, so a single false reading here isn't a
    // stable fact worth permanently poisoning this entity_id with "not
    // Spook" for the rest of the session. Every later call just
    // re-checks this same cheap read instead.
    return null;
  }
  return _resolveSpookBlueprintInfoCached(hass, entityId, onResolved);
}

// hass.entities[entityId].device_id is a free, synchronous pre-filter (no
// device at all means no manufacturer/model to ever find, see
// device_identity.py's own resolve_device_manufacturer_model) -- settles
// straight to null for the overwhelming majority of entities without ever
// calling the backend, same reasoning as _looksLikeSpookEntity above.
// Unlike that one, this pre-filter result is cached (device_id itself is
// a stable fact about the entity, not a live state read that can be
// transiently stale).
const _deviceIdentityCache = new Map();
const _deviceIdentityPending = new Map();
const _resolveDeviceIdentityCached = _makeCachedResolver({
  cache: _deviceIdentityCache,
  pending: _deviceIdentityPending,
  fetch: (hass, entityId) =>
    hass
      .callWS({ type: "update_manager/device_identity", entity_id: entityId })
      .then((result) => (result && result.manufacturer && result.model ? result : null)),
  // Fires for null too, not just a real match -- the one existing caller
  // (_openDetailDialog's own dialog-header reopen) never needed the null
  // case (nothing new to show, so no need to rebuild), but
  // _deviceIdentityPromise below (the vote-nudge's own scan) needs a
  // definite answer either way, not just "eventually, if it's a real
  // match". Harmless for that existing caller either way: a rebuild
  // triggered by a null resolution just redraws the same content it
  // already had.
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

// Promise-based wrapper around _resolveDeviceIdentity, for a caller that
// genuinely needs to await a definite answer (null included) -- used by
// the vote-nudge's own scan (_scanVoteNudgeCandidates) to tell apart two
// entities that genuinely are different products (e.g. a Hue E27 vs. a
// Hue GU10 bulb) from two that are truly the same device model, without
// waiting on anything external: this is the same local device_identity
// lookup the dialog header already uses, nothing to do with community
// votes' own real (and, for a vote, genuinely slow -- it's processed via
// a GitHub Action) propagation delay.
function _deviceIdentityPromise(hass, entityId) {
  return new Promise((resolve) => {
    const result = _resolveDeviceIdentity(hass, entityId, resolve);
    if (result !== undefined) resolve(result);
  });
}

// { healthy_count, problematic_count, trusted_vote, trusted_voters_matched,
// other_jumps, problematic_reasons, my_verdict, my_reason, identifiable:
// true }, or null (nothing to show/override) -- normalizes
// update_manager/verdict_for_version's own raw response into exactly the
// shape applyLiveVerdict (see _openDetailDialog) expects, factored out so
// that method doesn't repeat this mapping itself. Deliberately NOT cached
// the way _resolveDeviceIdentity/_resolveMarketplaceInfo above are -- see
// this._releaseNotesCache's own constructor comment for why community
// verdicts specifically stay out of that cache: a vote can genuinely
// change between two dialog opens (another tab, the community-votes
// GitHub Action finishing), and the backend's own handler is deliberately
// always-fresh for that exact reason ("the right price for always tell
// the truth right now", websocket_api.py's own _handle_verdict_for_version
// docstring) -- caching this on the frontend would silently undo that.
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

// entity_id::version -> boolean, whether this exact jump has a resolvable
// community-votes identity at all -- unlike the rest of
// _fetchCommunityVerdict's own response (vote counts/other_jumps/my_reason,
// deliberately never cached, see that function's own comment), this one
// field is a structural fact about release_url/device identity resolution
// (websocket_api.py's own _resolve_identity_for_version), not about who
// voted -- it never changes for a fixed (entity_id, version) pair, so
// caching it carries none of the "could show a stale vote" risk the rest
// of the response does. Warmed the same way device identity is (see
// _loadAll's own warming loop), added 2026-12-17, direct user feedback:
// without this, the timeline's own "Report a known issue" button (gated
// on this exact fact, see communityIdentifiable's own comment in
// _openDetailDialog) never exists on the very first render at all -- every
// other field in that section has some cached fallback to show first and
// correct in place later, this was the one with nothing to show instead
// of simply nothing yet, so it visibly popped into existence instead of
// just updating its own counts.
// Built on _makeCachedResolver, not its own bespoke has()-then-fetch --
// found by /simplify, 2026-12-17: the hand-rolled version above had no
// pending-call dedup (unlike every other resolver built on that factory),
// so two warm calls for the same (entityId, version) landing before the
// first's own fetch settled (e.g. two _loadAll refreshes close together)
// fired a second, redundant websocket call for a result already in flight.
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

// Applies both decorations in one place -- shared by every release-notes
// rendering path via insertReleaseNotesSection below, so notes are
// decorated exactly once regardless of which of the three sources (HA's
// own native call, the GitHub fallback, or History's frozen snapshot)
// produced them. Deliberately NOT done inside _fetchGithubReleaseNotesFallback
// itself anymore (moved here, 2026-08-01) -- doing it in two different
// places risked double-decorating whenever one path's already-decorated
// output flowed into another (e.g. re-running the linkify regex on its own
// already-linkified `[#1234](url)` output matches the bare #1234 inside
// the brackets again, since `[` isn't a word character either, producing a
// broken nested link).
// fromVersion (optional, only ever used as a fallback when releaseUrl
// itself doesn't resolve): a Supervisor add-on's own update entity never
// sets release_url at all (confirmed against
// homeassistant/components/hassio/update.py's own
// SupervisorAddonUpdateEntity), so #1234/@username references in its own
// release notes never became clickable links, even though working
// markdown links to the exact same repo already sit right there in the
// same text. _findSelfReferenceRepo below finds that same repo from a
// self-reference link embedded in the notes themselves (a real, existing
// fact about this entity, not a guess), the same self-reference
// _findEmbeddedUpstreamRelease already recognizes and excludes, reused
// here as a positive result instead, not duplicated. Direct user
// feedback, 2026-08-12, confirmed live against Music Assistant Server's
// own real release notes.
function _decorateReleaseNotes(notes, releaseUrl, fromVersion) {
  if (!notes) return notes;
  const parsed = _parseGithubReleaseUrl(releaseUrl) || _findSelfReferenceRepo(notes, fromVersion);
  const linkified = parsed ? _linkifyGithubReferences(notes, parsed.owner, parsed.repo) : notes;
  return _stripImageDimensions(_replaceGithubEmojiShortcodes(linkified));
}

// Confirmed live, 2026-11-27, against a real release (frenck/spook
// v5.12.0): GitHub's own release editor writes a raw <img width="1600"
// height="947" ...> tag for a drag-and-dropped screenshot. ha-markdown's
// own real CSS (confirmed against its actual source) only ever sets
// `max-width: 100%` on img, no `height: auto` alongside it. The width/
// height attributes pass through the sanitizer untouched and still map
// to a real, if low-priority, CSS width/height (the standard HTML
// "presentational hint" mechanism), so the browser shrinks the image's
// width to fit a narrow dialog while its height stays pinned at the
// attribute's own original, unscaled value, stretching/cropping it
// instead of scaling proportionally. Stripped here instead of patching
// ha-markdown's own shadow-DOM CSS (which outside CSS can't reach at all,
// confirmed): with no declared width/height left at all, the image falls
// back to its own real, correct intrinsic aspect ratio once loaded, and
// max-width alone already scales that down correctly. Mirrored, not
// shared, in release_notes_decoration.py's own strip_image_dimensions,
// used by the get_release_notes service/History's own snapshot. Keep
// both in sync by hand, same as _findSelfReferenceRepo above.
//
// Only above _LARGE_ENOUGH_TO_SHRINK px (either dimension): confirmed
// live, 2026-11-27, stripping unconditionally broke a different, real
// case in that exact same release body. Its own row of small social-
// media icons (GitHub's own README-badge convention, <img width="18"
// height="18">) rendered unconstrained-huge once their only sizing hint
// was removed. A small image like that is never actually wide enough for
// max-width:100% to ever shrink it in the first place, so its declared
// size never mismatches anything, there's nothing to fix there, and it's
// the one sizing hint it has (an SVG icon often has no meaningful
// "natural" pixel size of its own to fall back on). 100 is comfortably
// above any real icon convention (GitHub's own badges top out well under
// that) and comfortably below any real screenshot's own typical width.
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

// Finds the one external (not this entity's own repo) GitHub release
// reference embedded in `notes`, if there's exactly one distinct one --
// direct user feedback, 2026-08-02, two real examples: a Zigbee2MQTT
// add-on's own release notes link straight to Koenkk/zigbee2mqtt's exact
// release ("Updated Zigbee2MQTT to version
// [2.13.0](.../Koenkk/zigbee2mqtt/releases/tag/2.13.0)"), a Mealie add-on's
// own release notes link to mealie-recipes/mealie's general releases page
// with no specific tag at all ("changelog :
// https://github.com/mealie-recipes/mealie/releases"). Matches a bare URL,
// not just proper `[text](url)` markdown link syntax -- the Mealie example
// above isn't wrapped in brackets at all, just plain text containing a raw
// URL. `ownOwner`/`ownRepo` (this entity's own repo, parsed from its own
// releaseUrl) are excluded so a repo's own release notes linking back to
// its own earlier release is never mistaken for "an upstream project" --
// `fromVersion` (this entity's own previous version) catches the same
// self-reference a second way, for whenever ownOwner/ownRepo aren't even
// available to check against in the first place (a Supervisor add-on's own
// update entity -- Music Assistant Server among them -- never sets
// release_url at all, direct user feedback, 2026-08-12, see this
// function's own inline comment on that specific check for the full
// story). null whenever no such link is found, or more than one *distinct* repo is
// referenced -- direct user feedback, suggesting this only apply when
// there's exactly one link: several dependency bumps mentioned at once is a
// real, common shape too, and guessing which one is "the" upstream project
// among several would be exactly the kind of unreliable guess this whole
// feature otherwise avoids.
//
// Also recognizes `github.com/OWNER/REPO/blob/BRANCH/CHANGELOG.md`, not
// just `/releases/...` -- direct user feedback, 2026-08-03, a real
// matterbridge-home-assistant-addon example: its own changelog links a
// sub-dependency's changelog this way ("Updated matterbridge-hass to
// [1.4.0](.../matterbridge-hass/blob/main/CHANGELOG.md#140-...)"), a
// different but equally common GitHub link shape. Carries no tag of its
// own (a blob link has no release tag in it at all), so the caller's own
// knownVersion fallback always applies here.
//
// A link that mentions neither GitHub shape (matterbridge's own real
// changelog links its main upstream project to a custom-domain mirror,
// `matterbridge.io/CHANGELOG.html#...`, confirmed to be the exact same
// content as github.com/Luligu/matterbridge's own CHANGELOG.md, just
// HTML-rendered) still can't be resolved to a repo -- there's no reliable,
// general way to turn an arbitrary docs domain into "this is really this
// GitHub repo" without guessing, and a one-off hardcoded domain mapping for
// this single add-on is exactly the kind of per-vendor registry this
// project avoids elsewhere (see package-tracker-card's own carrier
// detection). But it still counts as *a* distinct external reference here
// (keyed by its own URL, unresolved) so an entry mentioning both this kind
// of link and a real, resolvable GitHub one isn't mistaken for "exactly
// one" -- matterbridge's own changelog does exactly this in some entries
// (matterbridge.io alongside matterbridge-hass's real GitHub link), and
// picking the resolvable one anyway would show the *wrong* (less relevant)
// project's notes with no indication anything was left out, worse than
// showing nothing.
//
// Mirrored, not shared, in custom_components/update_manager/
// embedded_upstream_release.py's own find_embedded_upstream_release, used
// by the get_release_notes service -- keep both in sync by hand whenever
// either changes; that Python module's own tests cover the confirmed real
// cases referenced throughout this comment.
// Wrapper firmware projects known to embed another project's firmware
// wholesale, confirmed case by case (not a general name-matching
// heuristic): QuinLED-Firmware's own release notes just say "WLED
// vX.Y.Z release for QuinLED boards", with no link at all to
// Aircoookie/WLED's own, far more detailed release notes for that same
// tag -- direct user feedback, 2026-12-26. Keyed by this entity's own
// (owner, repo), lowercase, so this can never fire for some other,
// unrelated repo that happens to mention "WLED" in passing; only ever a
// fallback once the link-based scan below finds nothing at all (a real
// link, if one existed, would always be a stronger, more specific signal
// than a bare name). Mirrored, not shared, in custom_components/
// update_manager/embedded_upstream_release.py's own
// _KNOWN_WRAPPED_UPSTREAM -- keep both in sync by hand, same as the rest
// of this function.
const _KNOWN_WRAPPED_UPSTREAM = {
  "intermittech/quinled-firmware": { owner: "Aircoookie", repo: "WLED" },
};

function _findKnownWrappedUpstream(notes, ownOwner, ownRepo) {
  if (!ownOwner || !ownRepo) return null;
  const upstream = _KNOWN_WRAPPED_UPSTREAM[`${ownOwner.toLowerCase()}/${ownRepo.toLowerCase()}`];
  if (!upstream) return null;
  // Still requires the upstream project's own bare name to actually
  // appear in this particular release's own notes, as cheap insurance
  // against a future release from this same wrapper repo that, for
  // whatever reason, isn't really a rebuild of the upstream project at
  // that version -- not because the mapping above is itself in doubt.
  const nameRe = new RegExp(`\\b${upstream.repo.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i");
  if (!nameRe.test(notes)) return null;
  return { owner: upstream.owner, repo: upstream.repo, tag: null };
}

function _findEmbeddedUpstreamRelease(notes, ownOwner, ownRepo, fromVersion) {
  if (!notes) return null;
  const linkRe = /https?:\/\/[^\s)]+/g;
  const releaseRe = /^https:\/\/github\.com\/([^/]+)\/([^/]+)\/releases(?:\/(?:tag\/)?([^/]+))?/;
  const changelogBlobRe = /^https:\/\/github\.com\/([^/]+)\/([^/]+)\/blob\/[^/]+\/CHANGELOG\.md/i;
  // "vX" and "X" treated as the same tag -- same normalization principle
  // semver.py's own strip_version_prefix already applies everywhere else in
  // this project (mirrored here, not shared, same reasoning
  // _parseGithubReleaseUrl's own comment gives for github_release_notes.py's
  // _RELEASE_URL_RE).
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
    // A link whose own tag is exactly this entity's own previous version
    // (fromVersion) is a "Changes since {fromVersion}" self-reference to
    // this same entity's own prior release, not a genuine external
    // upstream project -- direct user feedback, 2026-08-12, a real
    // music-assistant/server 2.9.13 release whose only embedded link was
    // exactly this shape ("_Changes since
    // [2.9.12](.../music-assistant/server/releases/tag/2.9.12)_"). Catches
    // this even when ownOwner/ownRepo above can't (this project's own
    // Supervisor add-on entities -- Music Assistant Server included --
    // never set release_url at all, confirmed against
    // homeassistant/components/hassio/update.py's own SupervisorAddonUpdateEntity,
    // so the owner/repo exclusion above had nothing to compare against and
    // silently let this exact self-link through as if it named a real,
    // different upstream repo). No such coincidence is expected from a
    // genuine external project: it would need to happen to tag its own
    // release with this entity's own, unrelated previous version number.
    if (tag && normalizedFromVersion && tag.replace(/^v/i, "").toLowerCase() === normalizedFromVersion) {
      continue;
    }
    const key = `${owner.toLowerCase()}/${repo.toLowerCase()}`;
    // "latest" (github.com/owner/repo/releases/latest, a real, common
    // GitHub URL shape that always redirects to whatever's newest) isn't a
    // real tag at all -- found by review, 2026-08-02, while checking for
    // more edge cases: without this, it would have been tried verbatim as
    // a release tag to fetch (a repo would need to be tagging its own
    // releases with the literal string "latest" for that to ever work).
    // Treated the same as no tag at all, so the caller's own knownVersion
    // fallback kicks in instead.
    const normalizedTag = tag && tag.toLowerCase() !== "latest" ? tag : null;
    if (!seen.has(key)) seen.set(key, { owner, repo, tag: normalizedTag });
  }
  if (seen.size === 0) {
    // No link-based candidate at all, not even an ambiguous one -- only
    // here does the curated wrapper-repo fallback above get a chance,
    // never when the scan above found something (even something
    // ambiguous): a real link is always a stronger signal than a bare
    // name, and an already-ambiguous result shouldn't get a third guess
    // stacked on top of the two it already couldn't choose between.
    return _findKnownWrappedUpstream(notes, ownOwner, ownRepo);
  }
  if (seen.size !== 1) return null;
  return seen.values().next().value;
}

// The index of a markdown heading line that *contains* `version` somewhere
// in it (not necessarily as the entire rest of the line) -- direct user
// feedback, 2026-08-02, two real examples: matterbridge-home-assistant-addon's
// own changelog headings read "## 2026.7.5 - 2026-07-31" (a trailing date)
// and alexbelgium's mealie add-on's own read "## v3.22.0 (2026-08-01)" (a
// trailing date in parens, plus a "v" prefix). Confirmed against HA core's
// own SupervisorAddonUpdateEntity.async_release_notes() source: its own
// regex requires the version to be the *entire* remainder of the heading
// line, so it silently fails to match either of these real, common shapes
// and falls back to returning the whole, unfiltered, often years-long
// changelog file instead -- that's the "belachelijk lange lijst" this
// exists to salvage. null when no heading anywhere mentions this version at
// all (nothing confident to find, not an error -- a raw GitHub release
// body, for one, has no reason to ever contain one).
//
// (?![.\-\d]) after the version, not a trailing \b -- found by review,
// 2026-08-02, confirmed against alexbelgium's real mealie add-on changelog:
// it has both "## v3.17.0-1 (2026-05-10)" and, right below it, "## v3.17.0
// (2026-05-09)" (same shape repeats for v3.9.2-2 through v3.9.2-5 vs plain
// v3.9.2). A trailing \b alone treats the "-" in "v3.17.0-1" as a valid
// boundary (a hyphen is a non-word character, same as a real line end), so
// searching for "v3.17.0" incorrectly matched inside "v3.17.0-1"'s own
// heading first, since that one happens to appear earlier (newer) in the
// text. This negative lookahead only accepts a match when the version
// isn't immediately continued by ".", "-", or another digit -- exactly
// what distinguishes "v3.17.0" on its own from the start of "v3.17.0-1" or
// "v3.17.00". Matterbridge's own "2026.7.5 - 2026-07-31" shape (a space
// before the dash) is unaffected either way, since the character right
// after "5" there is a space, not "-".
//
// A leading "v"/"V" on `version` is stripped before matching, and made
// optional in the heading itself too, so a mismatch between the two
// (entity attribute vs. changelog's own heading convention) still matches
// -- confirmed live, 2026-12-16, ha_washdata: the entity reports
// "v0.6.2"/"v0.6.3" (matching its own GitHub tag names), but its
// CHANGELOG.md headings read "## 0.6.3 - 2026-12-15" with no "v" at all,
// so the unmatched toVersion used to fall through to this function's own
// "return notes unchanged" case, making a plain one-version bump read as
// if it spanned the project's entire history.
// Mirrors semver.py's own strip_version_prefix -- shared by
// _findChangelogHeadingIndex and _countVersionHeadingSections below, both
// of which need to normalize away the exact same "v"/"V" mismatch (see
// each one's own comment for why).
// Only a v/V directly before a digit counts as a version-tag prefix (not
// e.g. a real string that happens to start with a word beginning in v) --
// mirrors semver.py's own strip_version_prefix exactly, found by
// /simplify, 2026-12-17: this used to strip any leading v/V unconditionally,
// a second, subtly looser implementation of the same rule _isPrereleaseVersion
// already had its own correct, digit-gated copy of -- now the one shared
// implementation both call. Coerces to String and trims whitespace first,
// same as semver.py's own str(version).strip() -- found while auditing
// this mirror for drift, 2026-12-22: this used to only coerce at
// _isPrereleaseVersion's own call site below (the one call site that
// needed it, version there can arrive as a non-string), leaving the other
// two call sites further down to assume an already-clean string
// themselves.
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

// The number of leading '#' characters of the heading line starting at
// index in text -- used by _trimChangelogToVersion's own downgrade branch
// to scope "the next heading"/_splitIntoHeadingSections to headings at the
// same depth as a version heading, not any heading at all, see that
// branch's own comment for the bug this fixes.
function _headingLevel(text, index) {
  let level = 0;
  while (index + level < text.length && text[index + level] === "#") level += 1;
  return level;
}

// Splits a block of raw changelog text into one chunk per heading at depth
// <= maxLevel it contains (default 6, i.e. any heading at all -- what
// _countVersionHeadingSections below still wants, since it only cares
// which chunks start with a version-shaped line), each running from that
// heading's own line through just before the next one at that same depth
// (or the end of the block for the last chunk) -- used by
// _trimChangelogToVersion's own downgrade branch to reorder a contiguous
// newest-first block into the oldest-first reading order a downgrade
// wants, without losing or reflowing any of the original text.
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

// How many *distinct* versions a changelog's own top-level headings
// mention, not how many headings look like one -- used to tell a real
// multi-version jump apart from a single release's own internal structure
// (e.g. "## Highlights & Changes", "## Bug Fixes", confirmed live on
// Versatile Thermostat, GitHub issue #24) wrongly being counted as
// separate versions by _splitIntoHeadingSections's own "any heading at
// all" rule. Matches the same real heading shapes
// _findChangelogHeadingIndex's own comment documents ("v3.22.0",
// "2026.7.5"), and the "## {tag_name}" shape compile_release_range itself
// builds for a genuine multi-version jump.
//
// Distinct, not a raw count -- confirmed live, 2026-12-16, ha_washdata:
// HACS's own async_release_notes() wraps a single compiled release as
// "# v0.6.3\n\n{body}", and that body's own first line already restates
// its own version as its own heading ("## 0.6.3 - 2026-12-15"), so a raw
// count saw 2 version-shaped headings for what both name the exact same
// release. A trailing "v"/"V" mismatch between the two is normalized away
// the same way _findChangelogHeadingIndex's own comment explains.
function _countVersionHeadingSections(text) {
  const versionHeadingRe = /^#{1,6}[ \t]+([vV]?\d\S*)/;
  const versions = new Set();
  for (const section of _splitIntoHeadingSections(text)) {
    const match = versionHeadingRe.exec(section);
    if (match) versions.add(_stripVersionPrefix(match[1]));
  }
  return versions.size;
}

// Trims release-notes text down to just the section covering toVersion,
// stopping right before fromVersion's own heading if that's found too --
// same "compile from target down to (not including) from_version" idea as
// github_release_notes.py's own compile_release_range, just for a raw
// changelog file's own loose markdown headings instead of GitHub's
// structured releases list, see _findChangelogHeadingIndex's own comment
// for why HA's own attempt at this regularly fails. Returns `notes`
// completely unchanged whenever toVersion's own heading can't be found at
// all -- never guess, same principle as compile_release_range: this is
// only ever a refinement of already-real content, never a source of new
// content, and applying it uniformly to every release-notes source
// (including ones that were already correctly scoped, like the GitHub
// fallback's own single-release fetch, which has no version heading in it
// at all to begin with) is safe by construction for exactly that reason.
//
// Mirrored, not shared (this function and _findChangelogHeadingIndex/
// _splitIntoHeadingSections above), in custom_components/update_manager/
// changelog_trim.py's own trim_changelog_to_version, used by the
// get_release_notes service -- keep both in sync by hand whenever either
// changes; that Python module's own tests cover the confirmed real cases
// referenced throughout this comment and _findChangelogHeadingIndex's own.
function _trimChangelogToVersion(notes, fromVersion, toVersion) {
  if (!notes || !toVersion) return notes;
  const startIndex = _findChangelogHeadingIndex(notes, toVersion);
  if (startIndex == null) return notes;
  const afterStartLine = notes.indexOf("\n", startIndex);
  const searchFrom = afterStartLine === -1 ? notes.length : afterStartLine + 1;
  // A downgrade (fromVersion newer than toVersion) has fromVersion's own
  // heading appearing *before* toVersion's in this newest-first text, not
  // after -- found by review, 2026-08-02, while checking for more edge
  // cases: the exact same directional assumption already fixed in
  // github_release_notes.py's own compile_release_range (a real 7.1.10 ->
  // 7.1.9 downgrade), missed here at the time. Searching for fromVersion
  // only *after* toVersion's own heading (the plain case further below)
  // never finds it in that case, so this used to fall through to
  // "everything from toVersion's heading to the end of the file" --
  // confirmed live against alexbelgium's real mealie add-on changelog
  // (from=v3.10.1, to=v3.9.2 walked all the way back to its very first,
  // 2021 release). First fixed by only ever showing the one version
  // actually landed on; reconsidered the same day (direct user feedback --
  // a downgrade is really "what am I giving up by stepping back", which is
  // exactly what the versions between toVersion and fromVersion describe)
  // to show all of them instead, same idea as compile_release_range's own
  // downgrade branch: every heading from fromVersion down through
  // toVersion's own section, reordered oldest-first (you land on toVersion
  // first, then read forward through what you're losing, ending on
  // fromVersion, the version you were just on) -- the opposite of this
  // text's own newest-first order, so the matched block is split back into
  // its individual heading sections and reversed, not just sliced.
  // Deliberately NOT the same as the "fromVersion genuinely never given at
  // all" case right below, whose own to-the-end-of-file behavior is correct
  // for that different situation and must stay that way.
  const fromHeadingIndex = fromVersion ? _findChangelogHeadingIndex(notes.slice(0, startIndex), fromVersion) : null;
  if (fromHeadingIndex != null) {
    // Bounded to fromVersion's own heading depth, not any heading at all
    // (found live, 2026-12-22): a Keep-a-Changelog-style file nests its
    // own "### Added"/"### Fixed" sub-headings inside each version's own
    // "## x.y.z" section, and matching any of those as "the next heading"
    // mistook one for the boundary of its own version's section, cutting
    // it off early -- and, via _splitIntoHeadingSections below, also
    // split every version's own sub-headings into chunks of their own
    // before reversing, scrambling the reading order within a single
    // version along with the real cross-version reordering this is meant
    // to do. Mirrors changelog_trim.py's own _heading_level/
    // _next_heading_re, same bug, same fix -- see that module's own
    // comments.
    const level = _headingLevel(notes, fromHeadingIndex);
    const nextHeading = new RegExp(`^#{1,${level}}[ \\t]`, "m").exec(notes.slice(searchFrom));
    const blockEnd = nextHeading ? searchFrom + nextHeading.index : notes.length;
    return _splitIntoHeadingSections(notes.slice(fromHeadingIndex, blockEnd), level).reverse().join("");
  }
  if (!fromVersion) return notes.slice(startIndex);
  // Searched only from just after toVersion's own heading line, not from
  // the very start of `notes` -- fromVersion's own heading must be a later
  // one, never toVersion's own line (a coincidental substring match there
  // would otherwise cut the result down to nothing).
  const relativeEndIndex = _findChangelogHeadingIndex(notes.slice(searchFrom), fromVersion);
  return relativeEndIndex == null ? notes.slice(startIndex) : notes.slice(startIndex, searchFrom + relativeEndIndex);
}

class UpdateManagerPanel extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    // Bound once here (not a fresh closure per connectedCallback), so
    // addEventListener/removeEventListener in connectedCallback/
    // disconnectedCallback below refer to the exact same function --
    // removeEventListener is a no-op for anything else. Arrow function for
    // the same reason HA's own url-sync-mixin.ts does this (confirmed
    // against that real source): `this` has to stay this panel instance,
    // not the window the event actually fires on.
    //
    // Closes the detail dialog on the Android/Companion App back button
    // (GitHub issue #32) -- pressing it otherwise leaves the panel
    // entirely, since this dialog is a plain reused <ha-adaptive-dialog>
    // (not opened via HA's own dialog-manager, which already handles this
    // for every native HA dialog) with no browser-history entry of its
    // own. _openDetailDialog pushes a same-URL, dummy entry
    // ({ umDialogOpen: true }) when it actually opens, not on a same-
    // entity rebuild; this only has to react when that key goes missing
    // from history.state while this panel still thinks the dialog is open
    // -- that's exactly "the back button consumed that entry", regardless
    // of how many entries or which of HA's own dialogs were stacked above
    // it meanwhile. Setting .open = false here (not closing any other way)
    // is the same, already-established way _updateDialogProgress closes
    // this same dialog from application code elsewhere -- the dialog's own
    // "closed" listener (_ensureShell) does the rest of the cleanup, and
    // knows not to call history.back() itself here since the entry this
    // reacts to is already gone.
    this._popstateListener = () => {
      if (this._dialogEntityId != null && !(history.state && history.state.umDialogOpen)) {
        this._dialogEl.open = false;
      }
    };
    this._tab = "updates";
    // tab name -> its own last scrollTop, restored on returning to that tab
    // (see set route below) -- direct user feedback, 2026-08-12: all three
    // tabs share one real scrollable element (hass-tabs-subpage's own
    // internal .content div, confirmed against its real source -- our own
    // this._contentEl is just slotted content inside it, not a scroll
    // container of its own), so switching tabs kept whatever scroll
    // position the *previous* tab happened to be left at instead of each
    // tab remembering its own.
    this._scrollPositions = {};
    // Same idea as this._scrollPositions above, one level down: the detail
    // dialog's own scrollable body (see _dialogScrollContainer) is one
    // real element reused for every entity/History-entry it ever shows,
    // not recreated per open. Direct user feedback, 2026-10-10, after an
    // earlier, narrower fix (reset to the top on anything but a same-
    // entity rebuild) still briefly flashed the *previous* dialog's own
    // scroll position before snapping to the top, and -- the actual
    // question that led here -- why not let each one just remember its
    // own position instead of always restarting at the top. Keyed by
    // _dialogScrollKey (entity_id alone for the live pending view, entity_id
    // + the specific History entry's own identity for a History row's
    // dialog, since the same entity's different past installs can have
    // differently long notes). Populated on every departure from a given
    // dialog (_openDetailDialog's own switch-away save, and the dialog's
    // own "closed" handler below), read back on arrival.
    this._dialogScrollPositions = new Map();
    this._route = null;
    this._updates = null;
    this._rolloutGroups = [];
    this._rolloutStatusByEntityId = new Map();
    // entityId -> the specific other entity_id currently blocking it
    // (rollout_manager.py's own tier_blocked_entity_ids, keyed the same
    // way, value possibly null) -- a Map, not a Set, since 2026-11-13:
    // direct user feedback, this now carries that name instead of just
    // membership, the same "Waiting for X" treatment the Zigbee rollout
    // queue's own badge already had.
    this._tierWaiting = new Map();
    this._tierWaitingBackup = new Set();
    this._stuck = new Map();
    // entityId -> Date.now() it was first observed installing=true, purely
    // client-side (distinct from rollout_manager.py's own server-side
    // per-entity tracking) -- feeds INSTALLING_PROMOTE_DELAY_MS's own
    // debounce, see that constant's own comment.
    this._installingSince = new Map();
    // entityId -> Date.now() it was last observed installing=true, kept
    // separately from _installingSince above (which resets on any false
    // reading) -- feeds INSTALLING_FLICKER_GRACE_MS's own tolerance, see
    // that constant's own comment and _isEffectivelyInstalling below.
    this._installingLastTrueAt = new Map();
    // Set of entityIds, from the server -- see _loadAll's own comment and
    // _isEffectivelyInstalling below.
    this._recentlyInstalling = new Set();
    // entityId -> Date.now() it was last genuinely shown in the Installing
    // section for any reason -- feeds INSTALLING_SECTION_GRACE_MS's own
    // tolerance, see that constant's own comment and _buildUpdatesList.
    this._installingSectionLastSeenAt = new Map();
    // entityId -> { percentage, rememberedAt } for the last real
    // (non-null) update_percentage seen -- feeds
    // _stateWithRememberedPercentage below.
    this._lastKnownPercentage = new Map();
    this._installLog = null;
    // Whether _loadOlderHistory's own "before" call has already run for the
    // currently-loaded this._installLog -- reset on every _loadAll refresh,
    // since that replaces this._installLog with a fresh default (recent)
    // page again. See _buildHistoryList's own "Toon oudere geschiedenis"
    // button and _openDetailDialog's own historyEntry-not-found fallback.
    this._installLogOlderLoaded = false;
    // Guards against a double-click/racing-callers duplicate fetch -- see
    // _loadOlderHistory's own comment.
    this._installLogLoadingOlder = false;
    // How many of this._installLog's own entries _buildHistoryList
    // actually considers at all, newest first -- see
    // HISTORY_RENDER_PAGE_SIZE's own comment. Reset alongside
    // this._installLog itself on a fresh _loadAll, grown by
    // HISTORY_RENDER_PAGE_SIZE at a time by the tab's own "Toon oudere
    // geschiedenis" button. Complements this._historyEarlierRevealed right
    // below, direct user feedback, 2026-12-17: a flat cap alone (bounding
    // every section's combined total) and always hiding "earlier"
    // specifically each guard a different thing, keep both.
    this._historyRenderLimit = HISTORY_RENDER_PAGE_SIZE;
    // Whether the "earlier" bucket (see historySections) has ever been
    // revealed this session -- starts hidden regardless of whether it
    // would already fit within this._historyRenderLimit's own current
    // budget, only the same button that grows that limit also flips this.
    this._historyEarlierRevealed = false;
    this._settings = null;
    this._defaults = null;
    this._dialogEntityId = null;
    this._dialogLastState = null;
    // One-shot: true from the moment "Open update" hands off to HA's own
    // more-info dialog (see that button's own click handler), consumed
    // (set back to false) by _updateDialogProgress itself the first time
    // it sees this exact entity's own not-installing-to-installing
    // transition -- that's the one HA's dialog is already the front-most
    // UI for, by the user's own explicit click, so no redirect there.
    // This dialog deliberately stays open underneath HA's own the whole
    // time -- that handoff is meant to be revealed again by just closing
    // HA's dialog (or genuinely rebuilt, _openDetailDialog, either of
    // which also resets this directly, belt and suspenders).
    //
    // Deliberately not left set until one of those two resets, the way
    // this used to work -- found by code review, 2026-12-21: a handoff
    // that never actually installed (cancelled, or HA's dialog just
    // closed again without installing) left this stuck true forever,
    // since neither of those two resets is ever reached either -- nothing
    // to rebuild, nothing installing to redirect from. A later, unrelated
    // install of this same entity (auto-install, "Update all", the
    // rollout queue) then silently never redirected either, while this
    // same stale dialog was still sitting open.
    this._dialogHandoffActive = false;
    this._dialogActionButtons = [];
    this._installSnapshots = null;
    this._formData = null;
    this._loadError = null;
    // Release notes for an already-published version/entry don't change --
    // direct user feedback, 2026-08-01: re-fetching the same content every
    // single time a dialog reopens was unnecessary. Cleared only by a full page reload (no explicit eviction),
    // shared by _fetchGithubReleaseNotesFallback and
    // _fetchReleaseNotesForPendingUpdate below (different key prefixes, one Map).
    // Deliberately NOT extended to the community verdict fetch
    // (verdict_for_version) -- that one stays uncached on purpose, votes
    // genuinely can change between two dialog opens, see its own
    // websocket_api.py docstring ("the right price for always tell the
    // truth right now").
    this._releaseNotesCache = new Map();
    // translations.js, loaded dynamically (see _loadTranslations' own
    // comment) -- null until _translationsReady resolves. _updateShell/
    // _renderContent below self-guard on this (deferring to
    // _translationsReady rather than rendering with nothing to read text
    // from) since connectedCallback/set hass/set route can each be the
    // very first thing HA's panel resolver calls, in no guaranteed order.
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

  // hass-tabs-subpage's own real scrollable element (.content.ha-scrollbar
  // inside its own shadow root, confirmed against its real source) -- not
  // this._contentEl, which is only slotted *into* it, not a scroll
  // container of its own. No public property/method on hass-tabs-subpage
  // itself for this (confirmed against its real source too -- its own
  // @restoreScroll decorator is private, keyed off browser history in a
  // way this panel's own client-side tab switching doesn't drive), so
  // this reaches into its shadow root directly instead.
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

  // Saves whatever is currently showing's own scroll position under its own
  // key, if the dialog is actually open right now -- shared by
  // _openDetailDialog's own switch-away handling and the dialog's "closed"
  // listener (see _ensureShell), the two moments a dialog is ever actually
  // left.
  _saveDialogScrollPosition() {
    if (!this._dialogEl.open || this._dialogEntityId == null) return;
    const el = this._dialogScrollContainer();
    if (!el) return;
    this._dialogScrollPositions.set(this._dialogScrollKey(this._dialogEntityId, this._dialogHistoryEntry), el.scrollTop);
  }

  // Set by HA's panel resolver on every navigation under this panel's own
  // URL (e.g. /update-manager/history) -- the same mechanism every other
  // HA settings page uses, see hass-router-page.ts/compute-route.ts.
  set route(route) {
    // Remembers the tab being left's own scroll position (see
    // this._scrollPositions's own comment) -- read before this._tab is
    // reassigned below, while it still names the *old* tab.
    const oldScrollContainer = this._scrollContainer();
    if (oldScrollContainer) this._scrollPositions[this._tab] = oldScrollContainer.scrollTop;
    const path = (route && route.path) || "";
    if ((path === "" || path === "/") && route && route.prefix) {
      // Land on the Updates tab by default, same as e.g. /config redirecting
      // to its first sub-page -- don't leave the bare panel URL tab-less.
      //
      // this._route itself is corrected to the redirected path too, not
      // just the visible URL and this._tab -- found by review (this is the
      // real root cause behind two earlier, unsuccessful fix attempts):
      // hass-tabs-subpage's own active-tab matching (willUpdate, confirmed
      // against its real source) compares `route.prefix + route.path`
      // against each tab's own full path. Leaving this._route's path as ""
      // (or "/") meant that comparison never matched any tab at all on the
      // bare panel URL, even though our own _tab/content already corrected
      // themselves -- no tab ever looked active on first opening the panel.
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

  // A Phone push notification's own tap target (notification_dispatcher.
  // py's own _phone_url) links straight to a specific entity's detail
  // dialog, not just the tab it lives on -- ?entity_id=... in the URL,
  // read and consumed here, once, right after the tab's own content has
  // already rendered above (the dialog needs that content's real DOM to
  // open against). Stripped from the URL immediately after, via
  // replaceState: left in place, the same dialog would reopen on every
  // later navigation that happens to run set route() again (an internal
  // tab switch, a scroll-position restore), not just the one tap that put
  // it there. The param is always stripped once seen, even on a tab this
  // doesn't open a dialog for (found by review: returning early on tab
  // before ever touching the URL left it stuck in the address bar
  // indefinitely). A History link resolves its own install-log entry
  // first (see _openPendingDeepLink), since an entity_id alone doesn't say
  // which install to show.
  //
  // Not opened right away, only remembered (this._pendingDeepLink)
  // until _openPendingDeepLink below finds everything the dialog needs
  // actually ready -- found live, 2026-12-30: tapping a notification with
  // the app closed showed a blank screen. On a cold start set route runs
  // before translations.js and _loadAll have resolved, so the dialog build
  // threw on a still-null _tr/_dialogEl, and the param was already gone
  // from the URL by then, so nothing ever retried it.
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

  // Called from both _openEntityFromDeepLink (a warm app, everything
  // already loaded: opens immediately) and the end of _initialLoad (a cold
  // start: opens once the first load has finished). Whichever runs once
  // everything is ready opens it, exactly once.
  //
  // A History link (an "installed" notification) opens that entity's
  // newest install-log entry, matching to_version when the link carries
  // one -- direct user feedback, 2026-12-30: it used to land on the right
  // tab without opening anything. Nothing opens if no such entry is in
  // the loaded page; the tab itself is still right.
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

  // Only ever read for its own config.integration_version (see panel.py's
  // own comment on why that's sourced from the real manifest.json instead
  // of a second, hand-maintained JS constant like the sibling Lovelace
  // cards' own CARD_VERSION) -- _buildVersionLink below is the one reader.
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
    // A second _updateShell() call, not just the one above -- found live:
    // the tab bar's active-tab highlight still didn't show on first load.
    // Whatever the exact property-setter ordering HA's panel resolver uses
    // for hass/narrow/route on first mount, every one of them is
    // guaranteed to have already fired for real by the time this
    // WebSocket round-trip finishes, so re-pushing route here (as its own
    // fresh object, see _updateShell's own comment) is a safe, late
    // catch-up regardless of what raced what earlier.
    this._updateShell();
    // Seeds this._installingSince/this._installSnapshots for the first
    // time -- found live, 2026-08-09: an entity
    // already genuinely installing before this page even loaded rendered
    // under "Ready to update" first, only jumping into the Installing
    // section a few seconds later. Root cause: this._installingSince
    // (INSTALLING_PROMOTE_DELAY_MS's own debounce) is normally seeded by
    // _updateInstallProgress, but that's only ever called reactively (see
    // set hass's own non-first branch) -- never on this very first load,
    // so the very first render here had nothing to debounce from at all.
    // Safe to call this early: on a first-ever call, this._installSnapshots
    // is still empty, so every per-entity diff below short-circuits on its
    // own `if (!prev) continue`, and none of its three trailing render/
    // reload branches can fire -- it only seeds state here, the explicit
    // _renderContent() right after remains the one real render.
    //
    // Backdated past INSTALLING_PROMOTE_DELAY_MS for anything already
    // installing at this exact point, not left at Date.now() the way
    // _updateInstallProgress would otherwise seed it -- that delay exists
    // to avoid a flash-then-vanish for something installing near-instantly
    // (see that constant's own comment), which plainly isn't what's
    // happening for an entity that was already installing before this
    // page even loaded. Set first, so the call below (only ever seeding a
    // still-*unset* entry, see its own `if (!this._installingSince.has(...))`
    // guard) leaves this backdated value alone instead of overwriting it.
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
      // Warms _resolveDeviceIdentity's own cache for every pending update,
      // in the background, as soon as the list itself is known -- same
      // "ready by the time the dialog actually opens" idea as the
      // backend's own release-notes prefetch (release_notes_prefetch.py),
      // just done here instead since this cache is purely a frontend
      // concept with nothing server-side to hook a recompute listener
      // into. Direct user feedback, 2026-12-17, after noticing the first
      // ever open of a given entity's dialog in a session can still pop
      // in a manufacturer/model line and rebuild the whole dialog once
      // this resolves late -- this warming is why _openDetailDialog's own
      // open no longer needs a fixed delay to cover for it (see that
      // method's own comment). No onResolved callback needed: nothing to do with the
      // result here, only the cache it leaves behind for later. A no-op
      // for anything without a device at all (the cheap synchronous
      // pre-filter inside _resolveDeviceIdentity itself, see its own
      // comment), and for anything already cached from a previous refresh
      // this same session.
      //
      // Staggered, not fired in the same synchronous pass -- found by
      // code review, 2026-12-17: on a large instance (dozens of pending
      // updates with a device, none cached yet) this used to queue that
      // many update_manager/device_identity round-trips over the one
      // websocket connection at once, the same kind of burst
      // coordinator.py's own _STARTUP_QUERY_STAGGER and release_notes_
      // prefetch.py's own _PREFETCH_STAGGER were introduced in this same
      // session specifically to avoid on the backend side.
      this._updates.forEach((u, index) => {
        setTimeout(() => _resolveDeviceIdentity(this._hass, u.entity_id), index * WARM_STAGGER_MS);
        // Same staggered warming, for _communityIdentifiableCache above --
        // see that cache's own comment for why only this one field is
        // safe to warm ahead of time.
        if (u.latest_version && u.installed_version) {
          setTimeout(() => _warmCommunityIdentifiable(this._hass, u.entity_id, u.latest_version), index * WARM_STAGGER_MS);
        }
      });
      // Same warming, for every entity the History tab can open a dialog
      // for that *isn't* also pending (so the loop above never reaches
      // it) -- direct user feedback, 2026-12-17: History's own dialog
      // open looked janky/broken in a way the pending-update one never
      // did, even with every scroll/animation-timing theory already
      // ruled out live. Root cause was this exact cold-cache rebuild
      // above, just for the one set of entities the original fix never
      // covered: an already-up-to-date entity, visited only via its
      // History entries, never once passes through this._updates at
      // all. Continues the stagger from where the loop above left off,
      // same reasoning. logResp.entries directly, not this._installLog
      // (not assigned until further down below) -- same data either way.
      const warmedEntityIds = new Set(this._updates.map((u) => u.entity_id));
      const historyOnlyEntityIds = [...new Set(logResp.entries.map((e) => e.entity_id))].filter(
        (id) => !warmedEntityIds.has(id)
      );
      historyOnlyEntityIds.forEach((entityId, index) => {
        setTimeout(() => _resolveDeviceIdentity(this._hass, entityId), (this._updates.length + index) * WARM_STAGGER_MS);
      });
      // Stamped once, right here, not recomputed from Date.now() wherever
      // remaining_seconds is displayed (statusText/timerBadge/
      // projectedAutoInstallTime/projectedAnnouncementTime and the dialog's
      // own Ready alert all used to do that independently) -- found live,
      // 2026-08-11, in two stages. First fix: compute it once here at fetch
      // time instead of on every later render (e.g. _updateDialogProgress
      // firing again on some unrelated hass push, with this._updates itself
      // still the same, not-yet-refetched snapshot) -- that stopped it
      // drifting *within* one fetch, but every fresh fetch still did
      // Date.now() + remaining_seconds using *this* client's clock, and
      // remaining_seconds is a coordinator.py cache snapshot that's only
      // actually re-derived every _RECHECK_INTERVAL (up to 15 minutes
      // stale) -- so every single fetch still overshot the true target by
      // however stale that snapshot already was server-side, and a user
      // watching the pill across a couple of fetches saw it keep creeping
      // forward (10:00 -> 10:01 -> 10:07) even though nothing had actually
      // changed. Second fix, this one: ready_at now comes from the backend
      // directly (coordinator.py's own _cache_timing_fields, computed once
      // from the server's own `now` the moment the underlying facts were
      // actually derived, not reconstructed client-side from a duration
      // whose reference point the client has no way to know) -- read
      // verbatim everywhere from here on, same as pending_install.execute_at
      // already is.
      this._rolloutGroups = updatesResp.rollout_groups || [];
      this._rebuildRolloutStatusMap();
      // Tier-gate equivalent of _rolloutGroups above (see rollout_manager.py's
      // own tier_blocked_entity_ids) -- entity_id -> the specific other
      // entity_id blocking it (or null), a plain object over the wire,
      // rebuilt into a Map here the same way this._rolloutStatusByEntityId
      // already is.
      this._tierWaiting = new Map(Object.entries(updatesResp.tier_waiting || {}));
      // Subset of this._tierWaiting's own keys blocked specifically by
      // Home Assistant's own backup lock (rollout_manager.py's own
      // tier_blocked_due_to_backup_entity_ids) -- consulted alongside it
      // to say "waiting for X's own backup to finish" instead of the
      // more general "waiting for X to finish", direct user feedback,
      // 2026-11-24 ("alleen de backup hoeft klaar te zijn, niet de
      // update").
      this._tierWaitingBackup = new Set(updatesResp.tier_waiting_backup || []);
      // entityIds rollout_manager.py's own periodic tracking has recently
      // (see its own _RECENTLY_INSTALLING_GRACE) observed in_progress true
      // -- consulted by _isEffectivelyInstalling as a source of truth that
      // survives this exact reload/panel re-entry, unlike
      // this._installingLastTrueAt's own client-side memory.
      this._recentlyInstalling = new Set(updatesResp.recently_installing || []);
      // entityId -> { since: Date, isZigbee } (see rollout_manager.py's own
      // stuck_since_snapshot) -- since feeds the row/dialog's own real,
      // live duration text ("Installing for 3h 40m"); isZigbee picks
      // between the dialog's battery-wake-up tip and the neutral "kan nog
      // gewoon goedkomen" text, resolved server-side (see that method's
      // own comment for why, not duplicated here).
      this._stuck = new Map(
        Object.entries(updatesResp.stuck || {}).map(([id, info]) => [
          id,
          { since: new Date(info.since), isZigbee: !!info.is_zigbee },
        ])
      );
      // Compared against the module-level _lastKnownNewestInstall (see its
      // own comment -- not this._installLog, a fresh instance's own copy
      // starts undefined regardless of whether the module-level cache
      // below already holds a real, still-valid outcome from before).
      // Invalidates the vote-nudge's own cached outcome only when a
      // genuinely new install actually landed, not on every call this
      // method gets: _checkForNewUpdateEntities calls this for *any*
      // update.* entity's signature change anywhere in the house, most of
      // which have nothing to do with which History entry should be
      // offered here.
      this._installLog = logResp.entries.slice().reverse();
      // Same "reset on every _loadAll refresh" treatment as
      // this._installLogOlderLoaded right below -- this replaces
      // this._installLog wholesale (the default recent page again, not a
      // merge with whatever _loadOlderHistory had added), so a render cap
      // sized for the previous, possibly much larger array has nothing
      // left to usefully apply to either.
      this._historyRenderLimit = HISTORY_RENDER_PAGE_SIZE;
      this._historyEarlierRevealed = false;
      const newestInstall = this._installLog[0]?.installed_at;
      if (newestInstall !== _lastKnownNewestInstall) {
        _voteNudgeOutcome = undefined;
        _lastKnownNewestInstall = newestInstall;
      }
      // Also true (not just after a real "load older" fetch) when the
      // backend's own default page already covers everything -- a quiet
      // instance where nothing falls outside DEFAULT_PAGE_POLICY has
      // nothing left to fetch, so the button below has no reason to show.
      this._installLogOlderLoaded = !logResp.has_more;
      this._settings = settingsResp.options;
      this._defaults = settingsResp.defaults;
      if (!this._formData) {
        // const.py's own DEFAULT_WAIT_DAYS as the silent fallback for
        // anything not actually stored yet, not an empty object --
        // otherwise a field missing from this._settings (a fresh install,
        // or one of this session's field renames leaving old keys behind)
        // ends up completely absent from _formData, and pickKnownSettings
        // then leaves it out of the save payload entirely: save_settings's
        // vol.Required(...) schema rejected that outright ("required key
        // not provided"), found live. excluded_entities/trusted_voters/
        // notify_targets aren't part of it (plain lists, not wait/auto-
        // install tuning values), so each needs its own explicit empty-
        // array default the same way.
        const fallback = this._defaults || {};
        // The postponement schedule's own 14 fields default to disabled/
        // empty (fully optional, matches coordinator.py's own
        // schedule_from_options default), not part of const.py's
        // DEFAULT_WAIT_DAYS -- those are wait/auto-install tuning values,
        // this is a plain off-by-default behavior toggle, same reasoning
        // hide_postponed/show_skipped_updates above already get their own
        // explicit default here rather than coming from `fallback`.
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
    // Snapshot of every update.* entity_id hass currently considers
    // *available* (state !== "unavailable"/"unknown"), mapped to a short
    // signature of the one fact that actually matters here (its own
    // state, "on" or "off", plus latest_version) -- not merely present,
    // and not just the ones update_manager/updates actually returned (an
    // excluded/hard-excluded entity legitimately never appears in
    // this._updates, but still belongs in this snapshot, see
    // _checkForNewUpdateEntities's own comment for both distinctions).
    // Taken even on a failed load (this._hass is still valid then) so a
    // reconnect-triggered retry doesn't immediately look "new" again.
    if (this._hass) {
      this._knownUpdateEntitySignatures = new Map(
        Object.entries(this._hass.states)
          .filter(([id, s]) => id.startsWith("update.") && s.state !== "unavailable" && s.state !== "unknown")
          .map(([id, s]) => [id, updateEntitySignature(s)])
      );
    }
  }

  // Right after a Home Assistant restart, update.* entities (Zigbee2MQTT's
  // own in particular) can take anywhere from seconds to minutes to report
  // in, well after this panel's own first _loadAll() already ran, direct
  // user feedback: "het duurt ook even na het herstarten voor alle update
  // entities beschikbaar komen... update manager toont die ook niet direct,
  // pas na een refresh". Root cause: every other reactive check in this
  // class (_updateInstallProgress in particular) only ever iterates
  // this._updates, the *already-known* list from the last _loadAll(), so
  // an entity that didn't exist yet at that point is invisible to a loop
  // that never looks past what it already has. There's no server-pushed
  // update channel to lean on instead (websocket_api.py's own commands are
  // all plain request/response, no subscribe), so this fills that gap from
  // the client side: every hass push (already firing constantly, see set
  // hass) is compared against the snapshot _loadAll() itself maintains,
  // and a full reload is triggered the moment something update_manager/
  // updates itself would need to be asked about again shows up.
  //
  // Compares each entity's own updateEntitySignature, not just whether its
  // id is already known, direct user feedback, 2026-08-25: an update
  // entity that was already tracked (already up to date, "off") getting a
  // genuinely new update ("on") while the Updates tab was already open
  // stayed invisible until a manual refresh, the exact same "nothing here
  // noticed it" gap this method was originally built to close, just for an
  // existing entity's own status changing instead of a whole new entity
  // appearing. A plain id-presence check can't tell "off" from "on" for an
  // id it already has a record of; comparing the signature instead catches
  // both this case and a newer latest_version replacing an already-shown
  // one, in addition to the original brand-new-entity case below.
  //
  // Checked by *availability*, not merely by entity_id presence, found
  // live, 2026-08-10, right after the entity_id-only version of this
  // shipped, still missing MQTT-backed entities that took a while to
  // actually report in: Home Assistant registers an MQTT-backed entity's
  // own entity_id in hass.states well before Zigbee2MQTT actually
  // reconnects and reports real data, sitting at state "unavailable" in
  // the meantime, so the entity_id itself was never actually "new" by the
  // time this panel first loaded, only its *availability* was, and the
  // plain key-presence check never once fired for it.
  //
  // Compared against *every available* update.* entity hass knows, not
  // just this._updates's own ids: an entity update_manager itself excludes
  // (const.py's own excluded_entities/hard-excluded list) would otherwise
  // never make it into this._updates at all, and so would look "new"
  // again on literally every single push forever, reloading in an endless
  // loop. Its own signature, once recorded, is stable the same way any
  // other entity's is, so this reload-once-then-settle behavior holds for
  // it too.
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
  // (src/util/toast.ts's showToast, confirmed against source: a bubbling,
  // composed CustomEvent, so dispatching it here reaches HA's real toast
  // manager the same way) -- shared by _refresh's own confirmation and the
  // Install button's error handler below, rather than each building the
  // same CustomEvent by hand.
  _showToast(message) {
    this.dispatchEvent(
      new CustomEvent("hass-notification", {
        detail: { message },
        bubbles: true,
        composed: true,
      })
    );
  }

  // Last-resort release-notes source, shared by both the pending-update
  // dialog and the History section below: GitHub's own release body for
  // this exact release_url, fetched server-side (update_manager/
  // github_release_notes, see websocket_api.py's own docstring on that
  // handler for the full reasoning). null on anything -- no release_url,
  // an unparseable one, a 404, a network error -- same graceful "nothing to
  // add" treatment the other two release-notes sources already get, never
  // surfaced as an error to the user (this is a nice-to-have enrichment,
  // not something a failure here should be loud about).
  //
  // fromVersion, when given, asks the backend to compile notes across every
  // release skipped since that version instead of just the newest one (see
  // compile_release_range's own docstring) -- direct user feedback,
  // 2026-08-01: skipping straight from an old installed version otherwise
  // only ever shows the single newest release's own notes.
  //
  // toVersion, when given, asks the backend to correct releaseUrl's own tag
  // to whatever release actually matches this version before fetching
  // anything -- direct user feedback, 2026-08-01, found on a real downgrade
  // (2.0 -> 1.0): releaseUrl reflects "latest available", not "what was
  // actually installed" (true for HACS specifically), so a downgrade used
  // to show the newer version's own notes instead of the version actually
  // ended up on. Always pass the version this fetch is actually *for*
  // (u.latest_version for the pending dialog, entry.to_version for
  // History) -- never assume releaseUrl's own embedded version already
  // matches it.
  // Cached in this._releaseNotesCache (see the constructor's own comment)
  // -- keyed on every input that can change the result, so a later call
  // with a different fromVersion/toVersion (a newly-available version, a
  // different History entry reusing the same repo) never serves another
  // jump's cached notes. Decoration (emoji/linkify) happens downstream, in
  // insertReleaseNotesSection -- not here, not anymore (found by review,
  // 2026-08-01): doing it in this function only ever decorated *this*
  // source's notes, leaving update/release_notes and History's own
  // entry.release_notes undecorated even though both are just as often
  // real GitHub markdown.
  //
  // A transient failure (network hiccup, rate limit, a 404 on an
  // unexpectedly-renamed repo) is deliberately NOT cached -- found by
  // review, 2026-08-01: caching the promise unconditionally meant a single
  // bad request poisoned this exact cache key for the rest of the panel's
  // lifetime, indistinguishable from a confirmed "this release genuinely
  // has no notes" result. A resolved-but-empty result isn't cached either
  // (see the guard right below, same reasoning as
  // _fetchReleaseNotesForPendingUpdate further down this file) -- a release's own notes can be filled in
  // after the fetch already ran once, so only a call that itself threw or
  // genuinely found something deserves to be remembered.
  // Returns { notes, correctedUrl }, not just notes -- found by review,
  // 2026-08-03: a to_version match corrects the *notes* to the version
  // actually being described (see the backend's own docstring), but the
  // "Read release announcement" link callers build from their own,
  // uncorrected releaseUrl was never updated to match, so it kept pointing
  // at the newest release even once the notes right above it correctly
  // described an older one, for a downgrade. correctedUrl is that match's
  // own html_url, null whenever no correction happened (no to_version, or
  // no match found) -- callers substitute it in place of their own
  // releaseUrl for the link specifically, see insertReleaseNotesSection's
  // own linkUrl parameter.
  // entityId lets the backend re-derive a fresh, correct release_url
  // instead of trusting `releaseUrl` as given -- direct user feedback,
  // 2026-08-08, found on a real History item for a jump landing on Core's
  // own 2026.8.0: a History entry's own release_url is a frozen snapshot,
  // captured once at install time (install_log.py), so one logged before
  // this project's own corrected_release_url fix existed still carries
  // Core's old, broken, non-version-specific native URL -- no heading, no
  // intro, nothing, since that URL was never a real github.com one to begin
  // with. See _handle_github_release_notes's own entity_id comment for why
  // passing it is always safe, not just for Core.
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
      // owner/repo: which project this release_url resolved to -- lets a
      // caller apply its own per-project treatment (e.g. the History
      // card's own Core/ESPHome announcement-link override below) without
      // hardcoding entity_id, same reasoning hacs_identity.py's own
      // _ESPHOME_CHANGELOG_URL_RE comment gives for matching the URL
      // itself instead.
      owner: (result && result.owner) || null,
      repo: (result && result.repo) || null,
    };
    // Only a real result is worth caching, same reasoning and same live
    // bug class as _fetchReleaseNotesForPendingUpdate below (found by
    // /code-review, 2026-12-02): a GitHub release's notes can themselves be filled in
    // after the release/tag already exists, so a resolved-but-empty fetch
    // here isn't necessarily a permanent fact either.
    if (resolved.notes) this._releaseNotesCache.set(cacheKey, resolved);
    return resolved;
  }

  // The pending-update dialog's own release-notes call -- a plain
  // get_release_notes service call (services.py), not a websocket command:
  // that service already does everything this dialog used to separately
  // mirror in JS (GitHub-first, native/zigbee-OTA fallback, trimming, the
  // upstream-release addendum, the Core-announcement link override), see
  // this file's own call site above for why that's now preferred outright.
  // cacheKey shares this._releaseNotesCache with _fetchGithubReleaseNotesFallback
  // above, just under its own "release_notes:" prefix so it can never
  // collide with it.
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
    // HA's own call_service response envelope -- verified against this
    // project's own backend side (services.py registers this with
    // supports_response=SupportsResponse.ONLY) and this file's own existing
    // this._hass.callService(...) precedent above, not against the
    // frontend's own response-unwrapping shape directly (no local access to
    // that source from here) -- worth confirming live after this ships.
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

  // Same cache, a "blog" key prefix so it can never collide with this
  // method's own "github"/"native" siblings -- see blog_announcements.py's
  // own BLOG_ANNOUNCEMENT_FETCHERS for what this actually fetches per
  // project (home-assistant.io's own release-notes blog for Core,
  // esphome.io's own for ESPHome -- never GitHub). Used to override that
  // update's own "Open release announcement" link in History's own per-entry section further
  // down this file, gated on owner/repo rather than entity_id (see that
  // section's own comment) -- the pending-update dialog's own link
  // override now comes from get_release_notes itself, services.py's own
  // final_release_url. Only `url` is used here; the same backend
  // function's own `intro` field is used server-side, embedded straight
  // into a .0 release's own notes section instead (see websocket_api.py's
  // own _async_blog_aware_section), not read here at all. Cached by
  // owner/repo/latestVersion, not per-entity: every install of the same
  // version resolves to the exact same blog post, nothing
  // instance-specific about it.
  //
  // One project-agnostic method, not a separate one per project (used to
  // be _fetchCoreAnnouncement/_fetchEsphomeAnnouncement, identical but for
  // the cache-key prefix and the websocket `type`) -- found by /simplify,
  // 2026-12-17: the backend's own BLOG_ANNOUNCEMENT_FETCHERS dict already
  // makes a third project a one-line addition there; this side needed the
  // same treatment instead of a third copy-pasted method.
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

  // "Also see: OWNER/REPO's own release notes" -- direct user feedback,
  // 2026-08-02: many add-ons are thin wrappers around an external upstream
  // project, and their own release notes are often just a one-line "bumped
  // to X" note pointing at the real, more detailed upstream notes (see
  // _findEmbeddedUpstreamRelease's own comment for the two real examples
  // this was built from). If that embedded link already names a specific
  // tag, that's used directly, no guessing needed; if it's just a bare
  // releases-listing link with no tag, `knownVersion` (whatever version
  // this section already describes) is tried as a candidate tag instead,
  // since an add-on's own version number frequently *is* the upstream tag
  // verbatim (confirmed live for mealie-recipes/mealie). Reuses
  // _fetchGithubReleaseNotesFallback's own cache, so re-opening the same
  // dialog doesn't re-fetch this either. Never chases a second link inside
  // whatever this fetch itself returns (one level deep only), and does
  // nothing visible at all -- no error, no empty section -- whenever no
  // link is found, more than one distinct repo is referenced, or the
  // guessed tag 404s, same graceful "nothing to add" treatment as every
  // other release-notes enrichment in this file.
  //
  // Scanned on the same fromVersion/toVersion-trimmed text the Release
  // notes section itself displays, not the raw, untrimmed `notes` -- found
  // by review, 2026-08-03: an add-on entity's own native release_notes can
  // itself be the *entire*, years-long changelog file (the very fallback
  // _trimChangelogToVersion exists to salvage, see its own comment), which
  // would otherwise let this function's "exactly one distinct reference"
  // check see links from every version ever logged, not just the one jump
  // actually being shown -- both diluting real matches with old, irrelevant
  // ones and risking a false "exactly one" once matterbridge.io-style
  // unresolved links are counted too (see _findEmbeddedUpstreamRelease's
  // own comment).
  async _appendUpstreamReleaseNotes(container, before, tr, notes, releaseUrl, fromVersion, toVersion) {
    const scoped = _trimChangelogToVersion(notes, fromVersion, toVersion);
    const ownRepo = _parseGithubReleaseUrl(releaseUrl);
    const found = _findEmbeddedUpstreamRelease(scoped, ownRepo && ownRepo.owner, ownRepo && ownRepo.repo, fromVersion);
    if (!found) return;
    const tag = found.tag || toVersion;
    if (!tag) return;
    const upstreamUrl = `https://github.com/${found.owner}/${found.repo}/releases/tag/${tag}`;
    // toVersion passed through as the third argument (not null) -- mirrors
    // services.py's own _async_with_upstream_addendum fix, same bug: when
    // found.tag is null (a bare releases-listing link, no specific tag
    // named), `tag` above is our own toVersion string verbatim, which an
    // add-on/entity has no reason to format the same way the upstream
    // project's own real GitHub tag does (e.g. "1.11.0" vs upstream's own
    // "v1.11.0") -- passing null here went straight to a single-tag exact
    // match that silently 404s on that mismatch. Passing it as toVersion
    // instead routes through this same fallback's own from/to-version
    // listing path, which already strips either side's "v" prefix first.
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
    // Re-fetches our own already-computed state (updates/history/settings)
    // and redraws, plus (see the homeassistant.update_entity call below)
    // actually makes every underlying integration poll for a brand new
    // version right now, instead of only ever reflecting whatever this
    // integration's own coordinator already knew, including anything the
    // 15-minute periodic recheck happened to pick up since the page was
    // last loaded. Found live: clicking it gave no visible feedback at all,
    // indistinguishable from doing nothing -- the spin+disable below can
    // still be too brief to notice on a fast connection, so this also
    // fires the same "hass-notification" toast (see _showToast) real HA
    // pages use for their own refresh confirmations.
    const btn = this._subpageEl && this._subpageEl.querySelector(".refresh-btn");
    if (btn) btn.disabled = true;
    const icon = btn && btn.querySelector("ha-icon");
    if (icon) icon.classList.add("spinning");
    try {
      // Same service HA's own Settings > Updates page calls for its "Check
      // for updates" action (verified against home-assistant/frontend's own
      // src/data/update.ts, checkForEntityUpdates) -- forces every update.*
      // entity on the system to actually re-poll its own integration for a
      // new version, not just refresh whatever this integration's own
      // coordinator already had cached. Every entity, not just the ones
      // this integration currently tracks as pending: a brand-new update
      // that just became available wouldn't be "pending" anywhere yet, the
      // whole point of checking. Direct user feedback, 2026-08-01, asking
      // for this button to also do what HA's own "check for updates" does.
      //
      // Excludes anything already installing, unlike HA's own
      // checkForEntityUpdates (confirmed against its real source, it
      // doesn't make this exception either) -- direct user feedback,
      // 2026-08-02: when an update was in progress and a refresh finished
      // before the update itself did, the spinner disappeared prematurely.
      // Forcing a fresh poll on an entity that's busy installing risks the
      // underlying integration reporting a momentarily inconsistent state
      // while it's occupied (integration-specific, outside anything we
      // control), which our own coordinator can misread as "no longer
      // pending" and drop from its cache entirely -- taking this row, and
      // its spinner, down with it. There's no real reason to check for an
      // even newer version on something already mid-install anyway.
      const updateEntityIds = Object.keys(this._hass.states).filter(
        (entityId) => entityId.startsWith("update.") && !this._isEffectivelyInstalling(entityId)
      );
      // Awaited before _loadAll(), not alongside it: direct user feedback,
      // 2026-07-25, wanting the refresh button to also pull in the latest
      // vote data -- community
      // verdicts otherwise stay cached for up to an hour
      // (community_verdict.py's own _REFRESH_INTERVAL), same as any other
      // background-refreshed fact. This forces a fresh fetch for every
      // currently-pending entity and patches the coordinator's own cache
      // *before* _loadAll()'s own update_manager/updates call reads it, so
      // this one manual click is guaranteed to show genuinely current
      // counts, not whatever was last cached. Also reconciles my_votes.py's
      // entire local record against live community-votes data server-side
      // (websocket_api.py's own refresh_community_verdicts handler), an
      // explicit "tell me the truth now" action that bypasses the usual
      // grace period a passive dialog-open respects.
      //
      // Run alongside (not after) the update_entity dispatch + its 15s wait
      // below, not sequentially before _loadAll() the way it first was --
      // found by review, 2026-08-01: the two are otherwise unrelated (one's
      // about newly-available versions, the other about vote data), so
      // there's nothing forcing the verdict refresh to wait for the full
      // 15s update_entity settle time to even start. Both still finish
      // before _loadAll() reads either's result.
      const verdictRefresh = this._hass.callWS({ type: "update_manager/refresh_community_verdicts" });
      // A no-op .catch() here, not the only error handling for this call --
      // found by review, 2026-08-01: without it, a quick rejection (a fast
      // "not_found" from the backend, say) fires the browser's own
      // unhandled-rejection console warning well before the real `await
      // verdictRefresh` below ever runs (that only happens after the
      // update_entity call and its full 15s wait), since no handler was
      // attached yet at the point the engine checks. The real handling
      // (propagating into this method's own try/finally) still happens at
      // that later await -- this only silences the premature warning.
      verdictRefresh.catch(() => {});
      if (updateEntityIds.length) {
        this._showToast(this._tr.refreshing_toast);
        await this._hass.callService("homeassistant", "update_entity", { entity_id: updateEntityIds });
        // There's no reliable way to know when every one of those polls has
        // actually finished (same reasoning HA's own checkForEntityUpdates
        // uses for its own identical wait) -- 15s is a practical, empirical
        // balance between giving slower integrations (a HACS repo's own
        // GitHub API round-trip, for one) time to land, and not leaving the
        // button spinning indefinitely.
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

  // Builds the page chrome once: hass-tabs-subpage, the same layout
  // component /config/devices etc. use (menu button, title, tab bar wired
  // to real HA routing) -- built once and only had its properties updated
  // afterwards, not recreated every render, so it (and any child state like
  // scroll position) survives tab switches and data refreshes.
  _ensureShell() {
    // Deferred, not rendered with nothing to read text from, whenever this
    // fires (via connectedCallback or _initialLoad) before translations.js
    // has actually resolved -- see the constructor's own comment. Re-enters
    // itself once ready; _shellBuilt below still makes the real build run
    // exactly once either way.
    if (!this._translations) {
      this._translationsReady.then(() => this._ensureShell());
      return;
    }
    if (this._shellBuilt) return;
    this._shellBuilt = true;

    this.shadowRoot.innerHTML = `<style>${this._styles()}</style>`;

    const subpage = document.createElement("hass-tabs-subpage");
    subpage.tabs = TAB_DEFS.map((t) => ({ path: t.path, name: this._tr[t.nameKey], iconPath: t.iconPath }));
    // This is a top-level sidebar panel, not a page nested under another
    // one. Without mainPage=true, hass-tabs-subpage's own default
    // (confirmed against its real source) is a back-arrow that navigates
    // browser history, only falling back to the menu icon on its own if
    // history.state?.root happens to be true, which isn't guaranteed for
    // a panel opened directly from the sidebar. Direct user feedback:
    // caught this should be the hamburger/menu icon, like every other
    // top-level HA panel, not a back arrow.
    subpage.mainPage = true;

    // A single wrapping div, not each toolbar icon slotted separately --
    // found live: hass-tabs-subpage's own #toolbar-icon wrapper (confirmed
    // against its real source) has no display:flex of its own for
    // whatever lands in its "toolbar-icon" slot; only its own
    // ::slotted([slot="toolbar-icon"]) rule gives *each* individually
    // slotted element its own display:flex (for centering that one
    // element's own content), which says nothing about how multiple
    // *siblings* stack relative to each other -- with only the refresh
    // button ever slotted before, that ambiguity never surfaced. Now that
    // there are two, they stacked vertically instead of sitting side by
    // side. Slotting one flex-row wrapper instead sidesteps the whole
    // question: hass-tabs-subpage's own rule still applies (to this one
    // wrapper), and this file's own toolbar-icons rule below lays out
    // *its* children in a row itself.
    const toolbarIcons = document.createElement("div");
    toolbarIcons.className = "toolbar-icons";
    toolbarIcons.setAttribute("slot", "toolbar-icon");

    // Overflow (⋮) menu, same underlying component (ha-dropdown/
    // ha-dropdown-item) HA's own real /config/system/updates page uses
    // for its own "Show skipped updates" toggle (ha-config-section-
    // updates.ts, confirmed against its real source), deliberately
    // following its pattern/interaction/placement. Two independent
    // checkboxes (HA's own page shares one toggle for both groups) --
    // unlike HA's own page, which resets its toggle on every visit, both
    // are saved through the normal settings autosave, so the choice
    // sticks across sessions -- see _updateShell's own comment for how
    // their own .checked state stays in sync with that saved value.
    //
    // Placed *before* refreshBtn in this wrapper (left of it, not right
    // like HA's own page), and only ever shown on the Updates tab (see
    // _syncOverflowMenu) so that refresh keeps the same screen position on
    // every tab. This whole icon group sits flush against the toolbar's
    // own right edge (hass-tabs-subpage's own tab bar/title area to its
    // left absorbs all remaining space, confirmed against its real
    // source), so refreshBtn, being *last*, keeps the exact same
    // on-screen position regardless of whether this menu is currently
    // shown or hidden -- putting the menu *after* refreshBtn instead
    // would have made refreshBtn's own position shift sideways every
    // time the menu appears/disappears.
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

    // Own instance fields (not re-queried from the DOM each time), so
    // _updateShell can refresh their own .checked whenever this._formData
    // changes elsewhere -- this menu is built exactly once (see this
    // method's own top-level guard), so nothing else keeps these two
    // elements' own .checked in sync on its own otherwise.
    this._showSkippedMenuItem = showSkippedItem;
    this._showNotInstallableMenuItem = showNotInstallableItem;

    // wa-select bubbles up from whichever ha-dropdown-item was clicked
    // (HA's own real event, confirmed against ha-dropdown.ts's own
    // HaDropdownSelectEvent type) -- same field this project's own
    // settings fields already write straight into this._formData on every
    // change (see e.g. _buildGeneralCard), just triggered from this menu
    // instead of a form. Toggles the clicked field's own current value
    // (checkbox items don't carry their own new value in the event,
    // unlike ha-form's value-changed), immediately re-renders (so the
    // Updates tab reflects the new filter right away, not after the
    // debounced save resolves) and schedules the same autosave every
    // other setting already goes through.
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

    // Built once and reused, not recreated per click -- the per-entity
    // detail dialog (see _openDetailDialog): a real ha-adaptive-dialog,
    // matching how every other HA dialog closes (scrim click, Escape)
    // without wiring that up by hand, and matching HA's own current mobile
    // treatment (a bottom sheet, not the plain ha-dialog's fullscreen
    // fallback) since ha-more-info-dialog uses the same component. Given
    // allow-mode-change so this reused element re-checks the current
    // viewport on every open instead of freezing whatever mode it first
    // mounted in.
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
    // Root cause confirmed live, 2026-08-24, after four earlier height-
    // focused fixes all failed to actually fix this: the sheet's own
    // height was fine, it was sitting shifted down by a stray transform
    // (a different leftover pixel value observed each time, not a fixed
    // miscalculation). Confirmed against ha-bottom-sheet.ts's own real
    // source: its swipe-to-dismiss drag sets a `--dialog-transform` custom
    // property on itself while dragging, and only its own two "snap back,
    // stay open" branches (_animateSnapBack) ever clear it again; both of
    // its "close by swiping down" branches (_handleTouchEnd) set
    // _drawerOpen = false directly, leaving --dialog-transform (and
    // whatever offset it held at that instant) sitting on the host
    // element indefinitely. HA's own usage seems to get away with this,
    // probably because a fresh more-info dialog is a new element each
    // time with no leftover inline style to inherit, but this project's
    // own dialog is deliberately built once and reused for every open
    // (see this method's own docstring), which is exactly what makes a
    // swipe-closed-down session's own leftover residue carry over and
    // visibly offset the next open, until some later, unrelated
    // interaction happens to hit one of the two branches that clears it.
    // Cleared explicitly, ourselves, right before every open, since this
    // component's own source has no such guarantee on our behalf.
    dialog.addEventListener("opened", () => {
      const bottomSheet = this._dialogEl.shadowRoot && this._dialogEl.shadowRoot.querySelector("ha-bottom-sheet");
      if (bottomSheet) {
        bottomSheet.style.removeProperty("--dialog-transform");
        bottomSheet.style.removeProperty("--dialog-transition");
      }
      // A second restore, on top of _openDetailDialog's own single
      // synchronous one: direct user feedback, 2026-11-04, after
      // the scroll-sharing bug this project already fixed once (see
      // _saveDialogScrollPosition's own docstring) came back without any
      // change on this file's own side. ha-bottom-sheet's real source has
      // since been rebuilt on a newer internal library (wa-drawer), a
      // plausible source of some new, not-yet-identified internal reset
      // this project has no visibility into. requestAnimationFrame runs
      // this after that library's own "opened"-triggered layout settles,
      // not on a guessed fixed delay like that other one uses.
      //
      // Delegates to _openDetailDialog's own this._dialogApplyScroll (the
      // exact same decision its own synchronous restore already uses),
      // not its own separate "always the remembered/default position"
      // logic -- found live, 2026-12-17, direct user feedback: this second
      // restore firing its own hardcoded reset straight after the entrance
      // animation was silently undoing the default-expanded-card
      // scrollIntoView the other one had just done moments earlier.
      // Waits for the default-expanded card's own release notes to finish
      // loading first (see defaultExpandedReadyPromise's own comment) --
      // direct user feedback, 2026-12-17: scrolling to that card before a
      // long fetch lands could leave it mispositioned once the real,
      // different-height content replaces the loader placeholder.
      const runScrollRestore = () => {
        const ready = this._dialogDefaultExpandedReady || Promise.resolve();
        // .catch, not left to reject straight through -- a failed fetch
        // (network error, rate-limited, ...) still finishes loading in the
        // sense that matters here (this card's own height has settled, the
        // loader already removed itself either way), it just has nothing
        // to show. Letting a rejection silently skip the .then below would
        // mean the scroll itself never happens at all on that failure.
        ready.catch(() => {}).then(() => {
          // Stopped right before applying this real correction, not
          // after -- see _openDetailDialog's own guardLoop comment for why
          // it exists at all. Stopping first means it can never fight this
          // correction's own scrollIntoView (when a default-expanded card
          // applies) on some later frame. By now the guard has normally
          // already stopped itself (its own short, fixed deadline), so
          // this is mostly a fast path for whenever this promise happens
          // to resolve even quicker than that.
          if (this._dialogScrollGuardStop) {
            this._dialogScrollGuardStop();
            this._dialogScrollGuardStop = null;
          }
          const el = this._dialogScrollContainer();
          // Skip this correction if the user has already scrolled away on
          // their own while still waiting on this fetch -- found live,
          // 2026-12-20, a direct consequence of the guard's own deadline
          // shrinking above: now that manual scrolling can actually happen
          // during that wait, jumping to the default-expanded card
          // afterward would silently undo it. this._dialogRestoreScrollTop
          // is exactly the value this correction (or the guard before it)
          // would have left in place on its own, so anything else there
          // means a real, independent scroll happened since.
          if (el && el.scrollTop !== this._dialogRestoreScrollTop) return;
          if (this._dialogApplyScroll) this._dialogApplyScroll(el, true, true);
        });
      };
      // On the bottom-sheet variant, waits for wa-drawer's own real
      // "wa-after-show" (its genuine animation-complete event, confirmed
      // real and bubbling/composed against this exact component tree, see
      // the repoMenu stopPropagation above) instead of this method's own
      // "opened" + a bare requestAnimationFrame -- found live, 2026-12-17,
      // direct user feedback: the smooth scroll-to-default-card above
      // visibly started while the sheet's own slide-up was still mid-
      // flight, competing with it, so "opened" alone fires too early here.
      // Plain ha-dialog (desktop) has no such drawer/animation-complete
      // event of its own to wait for, so it keeps the immediate timing.
      if (bottomSheet) {
        // Timeout fallback alongside the event, not instead of it -- in
        // case this event turns out not to reach here the way the
        // repoMenu comment above's own confirmed case assumes, this still
        // runs once, just later than ideal, instead of the scroll-to-card
        // silently never happening at all again.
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
      // Before dialog.open flips false below -- _saveDialogScrollPosition's
      // own guard reads that, and this is the one place a real close (not
      // just switching to a different entity's dialog, see
      // _openDetailDialog's own matching save) is ever observed.
      this._saveDialogScrollPosition();
      dialog.open = false;
      this._dialogEntityId = null;
      this._dialogHandoffActive = false;
      // Found by review: this used to leave a stale historyEntry behind,
      // harmless today (every read of it is guarded by _dialogEntityId
      // first) but dead state that's an easy trap for a future reader.
      this._dialogHistoryEntry = null;
      // A real close is one of the two places (besides the next open's
      // own guardLoop replacing it, see _openDetailDialog's own comment)
      // this could still be running -- nothing left to correct once
      // there's no dialog showing at all.
      if (this._dialogScrollGuardStop) {
        this._dialogScrollGuardStop();
        this._dialogScrollGuardStop = null;
      }
      // Both close over _openDetailDialog's own local scope (the entries
      // array, the built DOM nodes, ...) -- found by /simplify,
      // 2026-12-17: left set, they kept all of that reachable from this
      // long-lived panel instance for as long as the dialog stayed
      // closed, not just while it was open.
      this._dialogApplyScroll = null;
      this._dialogDefaultExpandedReady = null;
      // Consumes the history entry _openDetailDialog pushed when this
      // dialog opened -- only if it's still actually there. It's gone
      // already (history.state has moved past it) when this close was
      // itself triggered by the back button in the first place (see
      // this._popstateListener, which flips dialog.open to false but
      // never touches history itself, the browser already did); calling
      // history.back() in that case too would consume a second, unrelated
      // entry and send the user further back than they asked for. Only
      // checking history.state.umDialogOpen (not also e.g. "was this
      // dialog the one HA's own more-info dialog stacked on top of, see
      // _openDetailDialog's own pushState comment") because that's exactly
      // what survives: HA's own history.replaceState merges new keys
      // *into* this object rather than replacing it outright.
      if (history.state && history.state.umDialogOpen) history.back();
    });
    this.shadowRoot.appendChild(dialog);
    this._dialogEl = dialog;
  }

  _updateShell() {
    // Same reasoning as _ensureShell's own guard above -- callers (e.g.
    // connectedCallback) call all three of _ensureShell/_updateShell/
    // _renderContent back to back, synchronously; if translations weren't
    // ready yet, _ensureShell's own deferred re-invocation runs (and
    // resolves _subpageEl) *after* this exact call already returned, so
    // this needs its own deferred re-invocation too, not just the
    // pre-existing !this._subpageEl guard below (that one alone would
    // leave the panel blank forever: nothing else re-triggers this call
    // once _ensureShell finally does build the shell). Promise .then()
    // callbacks fire in registration order, so _ensureShell's own deferred
    // continuation (registered first by every caller) always resolves
    // before this one -- _subpageEl is guaranteed to exist by the time
    // this re-invocation actually runs.
    if (!this._translations) {
      this._translationsReady.then(() => this._updateShell());
      return;
    }
    if (!this._subpageEl) return;
    this._subpageEl.hass = this._hass;
    this._subpageEl.narrow = this._narrow;
    // Only ever forward a real route, never a {prefix:"",path:""} filler --
    // found live: HA's panel resolver sets `hass` before `route`, so
    // _initialLoad's first _updateShell() call used to run before the real
    // route was known yet, handing hass-tabs-subpage an empty route right
    // at first paint.
    //
    // A fresh object every time, not the same this._route reference passed
    // through unchanged -- hass-tabs-subpage only recomputes which tab
    // looks active (its own _activeTab, see its willUpdate) when Lit's
    // default change detection (plain !==) sees its `route` property
    // actually change. _updateShell can run multiple times (hass/narrow/
    // route setters all call it) reusing the same this._route object in
    // between real navigations, which Lit would then treat as "unchanged"
    // and skip -- found live: the tab bar never visibly showed which tab
    // was current at all.
    if (this._route) this._subpageEl.route = { ...this._route };

    // Keeps the overflow menu's own two checkboxes (see _ensureShell)
    // reflecting whatever this._formData actually holds -- that menu is
    // only ever built once, but this._formData itself doesn't exist yet
    // at that exact moment (built later, inside _loadAll, see its own
    // comment) and can also change afterwards from other sources (a
    // fresh _loadAll response). _updateShell already runs after every one
    // of those, so re-applying .checked here (cheap, idempotent) keeps
    // both in sync without needing its own separate refresh mechanism.
    if (this._showSkippedMenuItem && this._formData) {
      this._showSkippedMenuItem.checked = this._formData.show_skipped_updates;
      this._showNotInstallableMenuItem.checked = this._formData.show_not_installable_updates;
    }
  }

  // Keeps the overflow menu (and its own two checkboxes) matching what's
  // actually in the list right now, not just which tab is active. A
  // checkbox for a group that's currently empty toggles nothing visible,
  // which reads as broken -- so each checkbox is hidden while its own
  // group is empty, and the whole menu (trigger included) is hidden too
  // once *both* are empty, rather than opening onto two checkboxes that
  // both do nothing. The saved setting itself is untouched either way
  // (this._formData keeps whatever value it already had, still going
  // through the normal autosave), so it's preserved across that -- once
  // something actually gets skipped again later, the checkbox reappears
  // already set the way it was left.
  //
  // Called from _renderContent only, not _updateShell -- every real trigger
  // for this (a tab switch via the route setter, or this._updates changing
  // via _loadAll) already calls _renderContent right after _updateShell in
  // the same synchronous flow, so a second call from _updateShell would
  // just re-check the same, unchanged inputs (the two setters that call
  // _updateShell alone, hass/narrow, never touch this._tab or this._updates).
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
    // visibility, not display: none -- direct user feedback, 2026-08-12:
    // the tab bar visibly shifted sideways when switching tabs, because
    // hass-tabs-subpage's own #tabbar centers within whatever space is left
    // over between the menu button and this toolbar-icon slot (confirmed
    // against its real source: `#tabbar { flex: 1; justify-content: center
    // }`, no fixed/symmetric width reserved for either side), so a
    // display:none'd menu button shrank this slot and pulled that leftover
    // space, and the centered tabs with it, to the right. Keeping this
    // button's own layout box always reserved (just invisible and
    // non-interactive when hidden) keeps the toolbar-icon slot's width
    // constant across every tab, so the tab bar's position stays put.
    const showOverflowMenu = this._tab === "updates" && (hasSkipped || hasNotInstallable);
    this._overflowMenuEl.style.visibility = showOverflowMenu ? "" : "hidden";
    this._overflowMenuEl.inert = !showOverflowMenu;
  }

  // Fired on every hass push (see set hass), same as more-info-update.ts's
  // own reactive stateObj -- but touches the DOM only when the currently
  // open dialog's own entity actually has a new state object (HA replaces
  // only the changed entity's own nested state, so a cheap !== catches
  // real changes without re-rendering on every unrelated entity's push).
  // Purely the currently-open dialog's own DOM (progress bar, status text,
  // Install/Skip/Cancel/Unskip buttons) -- reloading Updates/History once
  // an install actually finishes is handled globally instead (see
  // _updateInstallProgress below), not duplicated here, since that also
  // has to work when the dialog isn't even open.
  // No progress bar of our own to redraw here anymore (see "Open update",
  // 2026-07-29: the actual install/its live progress happens in HA's own
  // dialog now). Direct user feedback, 2026-08-01: "als hij installing is
  // wil ik niet onze dialog tonen maar direct die van ha waarin de
  // progress zichtbaar is" -- so as of this method's own redirect below,
  // this dialog is never actually left open and visible once an install
  // starts, however it got started (this dialog's own former Install
  // button, "Update all", auto-install, or the rollout queue). What
  // follows the redirect (disabling Skip/Cancel/Unskip, the status alert's
  // own live "Installing…" text) is effectively unreachable for that
  // reason, kept only for the brief window before HA's own dialog-close
  // animation actually finishes and this._dialogEntityId is cleared -- see
  // that redirect's own comment.
  _updateDialogProgress() {
    if (!this._dialogEntityId) return;
    const state = entityState(this._hass, this._dialogEntityId);
    // entity_id is this panel's own identity for "which entity is this
    // dialog about" throughout -- there's no unique_id tracking on this
    // side at all (see this._dialogEntityId's own uses). A rename (e.g.
    // via HA's own more-info dialog, reachable from this same dialog's own
    // "Open" button) makes the old entity_id vanish from hass.states
    // entirely, with nothing here to notice or follow it to its new id.
    // Found live, 2026-08-19: this dialog stayed open underneath, showing
    // stale content, until whatever next tried to rebuild it (e.g.
    // reopening after the more-info dialog closes) failed to find
    // anything for the old entity_id and rendered empty/broken instead.
    // Closing outright here is a deliberate, proportionate choice over
    // trying to make this panel follow the entity to its new id live
    // (which would need its own entity-registry subscription, a real new
    // capability this panel doesn't have today) -- a rename mid-dialog is
    // rare enough that failing silently-but-safely beats a broken-looking
    // dialog. this._dialogLastState is updated here too (not just left for
    // the block below), a real bug found live: the dialog's own "closed"
    // event (which clears this._dialogEntityId, see _ensureShell) only
    // fires after its own close animation, so several more hass pushes
    // can land in that window -- without updating it here, each one
    // re-triggered this exact branch again.
    if (state === undefined && this._dialogLastState !== undefined) {
      this._dialogLastState = state;
      this._dialogEl.open = false;
      return;
    }
    if (state === this._dialogLastState) return;
    const wasInstalling = updateIsInstalling(this._dialogLastState);
    this._dialogLastState = state;

    const installing = updateIsInstalling(state);

    // Same redirect _openDetailDialog itself already does at open time
    // (see its own comment) -- here for the case an install starts (or
    // resumes, e.g. "Update all", auto-install, the rollout queue) while
    // this exact entity's own dialog happens to already be open. Only on
    // the actual not-installing-to-installing transition (wasInstalling
    // guards this), not on every later push while it's still installing --
    // and only for the live pending view, never a History view
    // (_dialogHistoryEntry set): a past, already-completed entry has
    // nothing to do with whatever this same entity might be doing now.
    //
    // installedVersion !== latestVersion -- found live, 2026-12-21: some
    // integrations flip in_progress true again briefly right after an
    // install already finished (a post-install reboot/verification phase),
    // with nothing actually new to install -- installed_version already
    // equals latest_version by then. Without this, that counted as a fresh
    // not-installing-to-installing transition too, bouncing straight back
    // into HA's own dialog right as the user closed it (_afterDialogAction
    // had already taken over and reopened this dialog for the real
    // completion by then, see its own justCompletedInstall comment).
    const installedVersion = state && state.attributes && state.attributes.installed_version;
    const latestVersion = state && state.attributes && state.attributes.latest_version;
    if (installing && !wasInstalling && !this._dialogHistoryEntry && installedVersion !== latestVersion) {
      if (this._dialogHandoffActive) {
        // Consumed here, not just checked -- this dialog isn't the one
        // visibly showing right now (see that flag's own comment), so
        // there's nothing for this one transition to redirect *from*:
        // HA's own dialog is already the one in front, by the user's own
        // explicit "Open update" choice. One-shot: clearing it now (not
        // leaving it set) is what stops a later, unrelated install of
        // this same entity from being silently suppressed too, see that
        // flag's own comment for the bug this fixed.
        this._dialogHandoffActive = false;
        return;
      }
      this._dialogEl.open = false;
      this._openMoreInfo(this._dialogEntityId);
      return;
    }

    for (const btn of this._dialogActionButtons) btn.disabled = installing;
  }

  // Fired on every hass push (see set hass), independent of whether the
  // detail dialog is open -- two things every entity currently in
  // this._updates is checked for: whether it just started/stopped
  // installing (drives the Updates list's own spinner, see
  // installingIndicatorNode/_buildListRow), and whether its
  // installed_version just changed. The latter is the one signal every
  // real install eventually produces, even for entities that never bother
  // reporting in_progress at all -- found live, where Update Manager looked
  // like it was never actually up to date: relying on the in_progress
  // transition alone (the dialog's own former approach) left both the
  // dialog and this list looking stuck on those entities, and the list
  // never refreshed at all unless the dialog happened to be open for that
  // exact entity.
  _updateInstallProgress() {
    if (!this._updates) return;
    const previous = this._installSnapshots || new Map();
    const next = new Map();
    let installingChanged = false;
    let anyVersionChanged = false;
    let dialogEntityVersionChanged = false;
    // Entities whose installed_version just changed to a real, new value --
    // distinct from anyVersionChanged above (which also fires on a bare
    // latest_version discovery, not a completion) -- feeds
    // _optimisticallyAdvanceRolloutQueue below, see that method's own
    // comment.
    const finishedEntityIds = [];
    for (const u of this._updates) {
      const state = entityState(this._hass, u.entity_id);
      // The bare, un-grace-adjusted live reading, tracked separately from
      // `installing` below. Found live, 2026-11-02: a fast-failing
      // manual install (e.g. rejected immediately for needing a newer HA
      // Core) could leave the spinner stuck forever, not just briefly.
      // this._recentlyInstalling is a snapshot from the last _loadAll(),
      // and _isEffectivelyInstalling's own flicker-grace timer (see its
      // own comment) re-arms itself on every call that finds in_progress
      // OR this stale snapshot true, so once a stale recently_installing
      // entry starts stretching `installing` past the real event, nothing
      // ever flips it back on its own: the only thing that could refresh
      // the stale snapshot (a reload, triggered below) never fires,
      // because nothing here looked like it changed. The raw reading has
      // no such memory, so its own true -> false edge still reaches the
      // installingChanged check below even while `installing` itself
      // stays artificially stuck, breaking the deadlock.
      const rawInstalling = updateIsInstalling(state);
      // Handed to _isEffectivelyInstalling so it doesn't recompute the
      // exact same updateIsInstalling(state) reading internally -- this
      // loop runs over every update entity on nearly every hass push.
      const installing = this._isEffectivelyInstalling(u.entity_id, state, rawInstalling);
      const installedVersion = state && state.attributes && state.attributes.installed_version;
      // Direct user feedback, 2026-08-02: "als er op de achtergrond ontdekt
      // wordt dat er een nieuwe update beschikbaar voor is, dan ververst de
      // dialog niet" -- this loop already caught installed_version changing
      // (an install actually finishing), but never latest_version changing
      // on its own (a newer version being discovered while nothing gets
      // installed), so a dialog already open for that exact entity just
      // kept showing the stale "New version" fact indefinitely, with
      // nothing short of closing and reopening it ever re-reading the truth.
      const latestVersion = state && state.attributes && state.attributes.latest_version;
      // Same reasoning as latestVersion just above, same bug shape --
      // direct user feedback, 2026-08-13: clearing "skipped" from HA's own
      // more-info dialog (not through this panel at all) left the page
      // showing stale "Skipped" indefinitely. installed_version/
      // latest_version both stay exactly the same on that transition
      // (only skipped_version, and state.state derived from it, actually
      // change -- see homeassistant/components/update/__init__.py's own
      // UpdateEntity.state), so neither of the two checks below ever
      // caught it; a real skip (this panel's own Skip button, or HA's) has
      // the identical blind spot for the same reason.
      const skippedVersion = state && state.attributes && state.attributes.skipped_version;
      next.set(u.entity_id, { installing, rawInstalling, installedVersion, latestVersion, skippedVersion });
      // Every push while installing, not gated on installingChanged below --
      // see _patchListRowProgress's own comment for why this needs its own,
      // more frequent hook.
      if (installing) this._patchListRowProgress(u.entity_id, state);
      // Feeds INSTALLING_PROMOTE_DELAY_MS's own debounce (see that
      // constant's own comment) -- when this first flips true, not
      // re-touched on every later push while it stays true.
      if (installing) {
        if (!this._installingSince.has(u.entity_id)) {
          this._installingSince.set(u.entity_id, Date.now());
          // Guarantees the promotion itself actually gets (re-)evaluated
          // once the debounce window has genuinely passed, even if
          // nothing else happens to trigger a render in the meantime --
          // found live, 2026-08-09: nothing visibly happened at all,
          // spinner included, until some unrelated event triggered a
          // render. Below,
          // installingChanged only fires a render once, right at this
          // exact instant (elapsed = 0, too early to promote); nothing
          // was otherwise scheduled to look again right as the delay
          // itself elapsed.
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
      // _afterDialogAction already does exactly loadAll + reopen-in-place
      // (if this._dialogEntityId still matches) + renderContent -- direct
      // user feedback, 2026-07-27: after installing an update from a
      // dialog, that entity's own History entry was expected to show up
      // there. The Install button itself is deliberately
      // fire-and-forget (see its own click handler's comment: awaiting it
      // either closed the dialog too early or left it stuck spinning for a
      // slow install), so nothing previously told an already-open dialog
      // its own install had actually finished -- it kept showing the stale
      // pending facts and an enabled Install button indefinitely. Reusing
      // this method rather than re-inlining its own loadAll/reopen/render
      // sequence a second time.
      //
      // justCompletedInstall: true -- found live, 2026-12-21: "Open update"
      // hands off to HA's own more-info dialog without ever closing this
      // one underneath (see _openMoreInfo's own comment), so this reopen
      // still targets the right entity even once an install finished
      // there instead of here. installed_version just changing is already
      // proof enough the install is done, even if this same entity's own
      // in_progress attribute (a separate state write some integrations
      // make slightly later) hadn't cleared yet -- without this,
      // _openDetailDialog's own installing check read that still-stale
      // flag and bounced straight back into HA's more-info dialog, right
      // after the user had just closed it.
      this._afterDialogAction(this._dialogEntityId, true);
    } else if (anyVersionChanged || installingChanged) {
      // A reload, not just a render of whatever this._updates/
      // this._rolloutGroups/this._tierWaiting already happened to have --
      // two independent reasons land here, found live on separate
      // occasions: (1) 2026-08-07, a version changing anywhere in the
      // system used to call _renderContent() unconditionally regardless of
      // which tab was showing, and _renderContent()'s own innerHTML wipe
      // could drop focus mid-word out of the Settings tab's trusted-voters
      // field; (2) 2026-08-09, rollout_manager.py's own queue can advance
      // past a stalled front and dispatch the next device entirely
      // server-side, with nothing client-triggered involved -- a plain
      // render off the still-stale, pre-advance this._rolloutGroups then
      // showed the newly-dispatched device with no progress indicator at
      // all. Gated on the Updates tab either way: the reload itself always
      // happens (Settings' own content never depends on this._updates, so
      // skipping its render there loses nothing, and switching to Updates/
      // History later renders it fresh anyway), the render only when it'd
      // actually be seen.
      //
      // Optimistic promotion (see _optimisticallyAdvanceRolloutQueue's own
      // comment) happens first and gets its own immediate render, ahead of
      // awaiting the reload below -- direct user feedback, 2026-08-12:
      // without this, nothing actually appeared until the reload resolved
      // anyway, defeating the whole point of guessing ahead of it. Only
      // for a real completion, not a bare installingChanged (that already
      // means something's own in_progress just became visible, nothing to
      // optimistically fill in).
      if (finishedEntityIds.length && this._optimisticallyAdvanceRolloutQueue(finishedEntityIds)) {
        if (this._tab === "updates") this._renderContent();
      }
      this._loadAll().then(() => {
        if (this._tab === "updates") this._renderContent();
      });
    }
  }

  // The Updates list row's own progress ring/spinner (installingIndicatorNode,
  // _buildListRow) used to only ever get (re)built when installingChanged
  // fired above, i.e. exactly once per install, right when it *starts* --
  // direct user feedback, 2026-08-07: HA's own more-info dialog showed a
  // correct, live-updating percentage for the same entity at the same time,
  // while our own row's ring stayed frozen at whatever update_percentage
  // happened to be at that first instant (often 0, or not yet reported at
  // all). Not a bad percentage from the entity itself -- update_percentage
  // is read the same way in both places, straight off hass.states, no
  // caching -- purely that nothing here ever told this one row to redraw
  // again while `installing` itself stayed true the whole time. This runs on
  // every hass push for every currently-installing entity instead (see the
  // call site above), a much cheaper live-patch of just this one node
  // rather than a full _renderContent() on every single percentage tick.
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

  // Used to be a single batched update.install *service* call, matching
  // ha-config-section-updates.ts's own _updateAll exactly (HA's own
  // services already support a list target for entity_id). Changed
  // 2026-07-22: that raw service call bypassed update_manager/install
  // entirely, so a Zigbee rollout queue (see rollout_manager.py) had no
  // way to gate "Update all" at all. One update_manager/install call per
  // entity instead: each needs its own independent dispatch-or-queue
  // decision, RolloutManager decides per entity_id, not per batch. Still
  // fire-and-forget beyond a try/catch per entity for the error toast, no
  // loading state of its own, no per-entity clear-skip handling either,
  // since a "ready" entity is never skipped/postponed by our own grouping
  // to begin with.
  //
  // No real client-side tiering here, just a small, deliberately narrow
  // send-order tie-break for two specific pairings rollout_manager.py's own
  // tier gate already decides the real outcome for (see install_tiers.py's
  // own module docstring for the full, reconsidered reasoning): it stays
  // the one place that can see an in-flight entry or a real ZHA network
  // membership, this only nudges which request reaches it first when
  // several are fired in the exact same breath. Every request in the array
  // still fires regardless of rank, let the server decide per entity_id
  // whether to actually dispatch now or hold it back. See
  // _buildUpdatesList's own "ready" row loop (this._tierWaiting/
  // this._stuck) for how the panel shows that back.
  async _updateAllInGroup(group) {
    const entityIds = group.entities
      .filter((u) => !this._isEffectivelyInstalling(u.entity_id))
      .map((u) => u.entity_id)
      // .map(...) below still fires every request in the array's own
      // order (each callWS call itself sends synchronously, before
      // Promise.allSettled awaits any of them), so this rank is also the
      // order each request actually reaches the server in:
      // 0: everything else ("safe"-tier, the overwhelming majority of
      //    real updates) -- sent before Core specifically so
      //    rollout_manager.py's own _pending_safe_tier_entity sees them as
      //    already in-flight and defers Core's own request instead (capped
      //    at 3 minutes there), rather than Core's own backup pausing them
      //    mid-install a moment later. Direct user feedback, 2026-12-08:
      //    most of these need HA to restart to actually finish anyway,
      //    which Core's own update is about to do regardless, so there's
      //    nothing to lose by letting them go first.
      // 1: Core itself.
      // 2: device_class "firmware" -- keeps this pairing's own pre-existing
      //    tie-break (Core reaches the gate first, same as before this
      //    change) intact: a ZHA firmware update shares Core's own
      //    process, the one pairing install_tiers.py's own "zha_firmware"
      //    entry splits out for exactly this reason. Read straight off
      //    hass.states (device_class is already a plain entity attribute,
      //    no extra wiring needed): the real ZHA-specifically check stays
      //    server-side, this only needs to be conservative, not exact.
      .sort((a, b) => coreDispatchRank(this._hass, a) - coreDispatchRank(this._hass, b));
    if (!entityIds.length) return;
    // Fired immediately, before any of the actual dispatch/reload work
    // below -- clicking Update all otherwise showed nothing happening
    // right away, even with the
    // reload below in place (several WS round-trips, not instant). This
    // confirms the click itself registered, independent of how long the
    // real work ends up taking.
    this._showToast(this._tr.update_all_started_toast(entityIds.length));
    const results = await Promise.allSettled(
      entityIds.map((entityId) => this._hass.callWS({ type: "update_manager/install", entity_id: entityId }))
    );
    // Seeded here, optimistically, for every entity the server just
    // genuinely dispatched (`queued: false`, see websocket_api.py's own
    // _handle_install -- update.install itself is fired as a background
    // task there, not awaited, so its own in_progress attribute hasn't
    // necessarily flipped true yet by the time this response comes back)
    // -- found live, 2026-08-10: dispatching two same-network
    // Zigbee devices at once showed the *queued* one jump into Installing
    // immediately ("Waiting for X"), while X itself briefly stayed under
    // Ready to update until its own real state caught up a moment later,
    // reading as broken even though both facts were individually true.
    // Backdated past INSTALLING_PROMOTE_DELAY_MS,
    // same as _initialLoad's own precedent for an entity already installing
    // before the debounce would otherwise apply, so both entities of a
    // pair like this promote into Installing together instead of visibly
    // one after the other.
    results.forEach((result, i) => {
      if (result.status === "fulfilled" && result.value && result.value.queued === false) {
        // _installingLastTrueAt too, not just _installingSince below --
        // found live, 2026-08-11: seeding _installingSince alone stopped
        // being enough once _isEffectivelyInstalling (gating entry into
        // the Installing section at all, see its own comment) started
        // reading _installingLastTrueAt as its own first check. A fresh
        // dispatch's own in_progress genuinely might not have propagated
        // yet by the time this render happens, so without this, this
        // entity's own optimistically-backdated _installingSince below was
        // simply never reached at all -- most visible for a Zigbee
        // network's own new front entity specifically, since every entity
        // actually queued behind it shows immediately regardless (a
        // different, unconditional code path, see _buildUpdatesList's own
        // force-include comment), leaving the front looking like the only
        // one that "didn't start" even though it's exactly the one that
        // did.
        this._installingLastTrueAt.set(entityIds[i], Date.now());
        this._installingSince.set(entityIds[i], Date.now() - INSTALLING_PROMOTE_DELAY_MS);
      }
    });
    // Reloads this._rolloutGroups/this._tierWaiting (and this._updates)
    // right after dispatching, then rebuilds -- found live, 2026-08-09:
    // nothing visibly happened at all, no spinner either.
    // Without this, an entity the server actually *queued*
    // (a Zigbee-model sibling asked to install while one's already in
    // flight, or a tier-blocked one) never showed up as queued at all --
    // its own real HA state never changes while merely queued, so nothing
    // reactive (_updateInstallProgress, driven by real state_changed
    // pushes) ever had anything to react to for it. Fires regardless of
    // whether any install actually succeeded: the tier/rollout picture can
    // have shifted either way, and the panel should reflect the real,
    // current one either way.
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

  // Postponed group's own header button -- same action as the per-entity
  // "Ready" button in the dialog (update_manager/force_ready, see that
  // addAction's own comment for why it only ever shows for a "waiting"
  // entity), just fired for every entity in this group at once instead of
  // one at a time. Direct user feedback, 2026-10-10: "alles in postponed
  // moet als ready gemarkeerd worden, zoals de Ready-knop in de dialoog,
  // maar dan voor alle tegelijk" -- every entity group.key === "waiting"
  // already is a postponed one by construction (see groupUpdates), so no
  // extra status filter is needed here, only the same effectively-
  // installing exclusion _updateAllInGroup above already uses (defensive;
  // a genuinely "waiting" entity is never also installing in practice).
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

  // Reloads our own data and rebuilds this same dialog in place, instead
  // of closing it -- direct user feedback: closing after Cancel/Skip/Clear
  // skipped hid the very confirmation that the action actually took
  // effect (and needed a manual page refresh before the underlying list
  // caught up too, on top of that). _openDetailDialog itself already
  // tolerates the entity's status having changed (or even not being
  // tracked at all anymore) since it always rebuilds from fresh data, and
  // re-setting dialog.open to the value it already has is a no-op, not a
  // close/reopen flicker.
  async _afterDialogAction(entityId, justCompletedInstall = false) {
    // INSTALLING_SECTION_GRACE_MS's own holdover is only meant to bridge a
    // server-driven release (a queue advancing, a tier gate opening up on
    // its own) through to its own in_progress actually flipping true --
    // direct user feedback, 2026-08-12: Cancel/Leave queue reaching this
    // same method is the *opposite* case, an explicit, deliberate exit
    // with no install about to follow at all, and this entity's own grace
    // timestamp from the render right before this action (when it was
    // still genuinely shown waiting) would otherwise keep holding its
    // spot in the Installing section for up to that same grace window
    // regardless, undoing the very reload below and needing an
    // unrelated later refresh (once the window happened to lapse) to
    // finally show it back in its real group.
    this._installingSectionLastSeenAt.delete(entityId);
    await this._loadAll();
    // this._dialogHistoryEntry, not a bare entityId re-open: preserves
    // which History entry's card should stay expanded across this refresh
    // (see _openDetailDialog's own entries.forEach/defaultExpandIndex,
    // matched by installed_at+to_version, not object identity -- the
    // this._loadAll() above just replaced this._installLog with a fresh
    // array of fresh objects). Without this, any action button (Cancel/
    // Skip/Unskip/etc succeeding) would silently reset back to the most
    // recent entry instead of whichever one the user actually had open.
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
    // See _syncOverflowMenu's own comment -- this is the one place reliably
    // re-run every time this._updates itself changes (a refresh, an
    // install/skip/unskip finishing, etc.), not just on a tab switch.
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
    // All three tabs now share the same centered/padded page grid (changed
    // 2026-07-21, direct user feedback: History used to be a bare, edge-to-
    // edge list, unlike the other two, and Settings used a narrower column
    // than Updates for no real reason). Each still keeps its own class for
    // the tab-specific content inside it (grouped cards, date-sectioned
    // item cards, or a settings form), see _styles' shared content--*
    // rule for the actual shared width/padding values.
    this._contentEl.className =
      this._tab === "settings"
        ? "content content--form"
        : this._tab === "updates"
          ? "content content--groups"
          : "content content--list";

    if (this._loadError) {
      // A real ha-alert, not bare colored text -- a load error used to
      // show as plain, unstyled red text in the corner of the page.
      // Matches how every other warning/error in this
      // panel already looks (the paused banner, the stuck alert, the held-
      // back alert), instead of a one-off, unstyled treatment nothing else
      // here uses. this._tr guaranteed non-null here: _renderContent's own
      // caller already waits on _translationsReady before ever reaching
      // this point (see its own guard near the top of this method).
      const connectionLost = this._loadError === LOAD_ERROR_CONNECTION_LOST;
      const errorAlert = document.createElement("ha-alert");
      // A dropped connection is expected and self-resolving (HA
      // restarting, a brief network blip), not a real load failure -- a
      // red "Couldn't load Update Manager" title over it reads as more
      // broken than it is. Shown as a plain warning with just the
      // "reload once it's back" text instead, no alarming title.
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

  // Opens HA's own more-info dialog for the entity -- the same one you'd
  // get by clicking it anywhere else in HA. Only reachable now via the
  // per-entity detail dialog's own "more info" button (see
  // _openDetailDialog): clicking a row itself opens that dialog instead,
  // since it can show our own staging status/countdown/history, which
  // HA's native more-info never can.
  _openMoreInfo(entityId) {
    if (!entityId) return;
    this.dispatchEvent(
      new CustomEvent("hass-more-info", { detail: { entityId }, bubbles: true, composed: true })
    );
  }

  // The icon(+time) pill (see timerBadge), shared between the Updates
  // list rows and the detail dialog's status alert, so "when does this
  // actually happen" reads identically in both places. Also reused by
  // History's own auto-install badge, which passes no `text` at all
  // (icon-only, changed 2026-07-21, direct user feedback: the "Automatically
  // updated" label next to every auto-installed row added up to a lot of
  // repeated text down a long list). The title attribute stands in for
  // that dropped label so the meaning isn't lost, just not spelled out inline.
  //
  // A real ha-badge now, not a hand-rolled div+ha-svg-icon+span.
  // .iconOnly is ha-badge's own real property for exactly the "no text"
  // case above (confirmed against its real source, ha-badge.ts: hides the
  // text block, drops the horizontal padding, zeroes the icon's own
  // negative margins), so that branch needs no CSS of its own. `title`
  // sits on the badge host itself, a native tooltip over the whole pill,
  // not just its icon half. `timerBadgeInfo.variant` ("healthy"/
  // "problematic", see verdictBadge below) is an optional CSS class for
  // the two colored variants (.timer-pill-healthy/-problematic below);
  // every other caller passes no variant and gets this pill's plain,
  // neutral default coloring.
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

  // Both the Zigbee rollout queue and the disruption-order tier gate name
  // the one specific entity_id they're each waiting on (tr.waiting_for_entity,
  // shared text -- see that key's own comment), falling back to the
  // plain tr.tier_waiting_text only for the tier gate's own rare "nothing
  // currently blocks it, by this exact snapshot" case (see
  // rollout_manager.py's own tier_blocked_entity_ids). Shared by
  // _buildInstallingCard's own timer badge and _buildTimeline's own Step 4
  // detail line, which otherwise each hand-copied this same decision tree
  // (found by /simplify, 2026-12-01).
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

  // One row, reused for both the Updates and History lists (see
  // _buildUpdateRow/_buildHistoryRow) -- state-badge as the real entity
  // icon (slot="start"), name as the headline, a single supporting-text
  // line for the rest, a chevron signalling "tap for more". Clicking opens
  // the per-entity detail dialog, not HA's native more-info directly (see
  // _openMoreInfo's comment). `timerBadgeInfo` (see timerBadge) is the
  // optional trailing icon+time pill, left of the chevron -- direct user
  // feedback: the supporting-text line got simplified down to just the
  // version, so the "when does this actually happen" information needed
  // somewhere else to live, not just dropped.
  // verdictBadgeInfo (see verdictBadge) is a second, independent trailing
  // pill, left of timerBadgeInfo's own pill, so a row can show both a
  // community verdict and a timer countdown at once instead of one
  // replacing the other, read-only slice added 2026-07-22.
  //
  // timerBadgeInfo.statusIcon/statusText (see the "Installing" section's
  // own _buildInstallingCard) is a third, mutually-exclusive shape --
  // "Waiting for other updates to finish first"
  // simply doesn't fit in a pill sized for a short countdown ("Tomorrow
  // 14:00"). The trailing chevron is replaced entirely by statusIcon, same
  // "no chevron while something else needs to say its piece" precedent as
  // the installing spinner above; the second, wrapping subtitle line is
  // where the actual explanation lives instead of squeezed into the pill.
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
    // Installing overrides the normal pill+chevron entirely -- matches
    // ha-config-updates.ts's own row exactly (confirmed against its real
    // source): its trailing chevron is *replaced* by the spinner/ring
    // while installing, never shown alongside it.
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

  // One card per active Zigbee rollout group (see rollout_manager.py's own
  // docstring: only ever appears once a second device on the same Zigbee
  // network is asked to install while one is already in flight, reactive not
  // proactive: an untouched sibling still sitting in "Ready to update"
  // shows no queue card at all). Same building blocks as the normal
  // ready/waiting cards below (_buildListRow, installingIndicatorNode),
  // just a different trailing state per row: the front entity gets the
  // usual installing spinner, the rest get a "waiting for X" pill instead
  // of a countdown, since there's nothing to count down, only "not yet".
  // Shared by this and _buildUpdatesList's own group-card loop below
  // (found by review, 2026-07-22: the two had independently duplicated the
  // exact same ha-card/.card-content/.card-header/.title shell). Callers
  // append their own body content to the returned `content`, and any extra
  // header content (e.g. an "Update all" button) to `header`.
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

  // One unified card for everything currently installing or held back
  // behind something else -- generalizes what used to be a per-Zigbee-
  // group-only card to also cover the tier gate (install_tiers.py) and
  // plain, un-gated installs (a solo "safe" update, dispatched
  // immediately, never gated by anything). A section named "Installing"
  // that only shows one of the three kinds of in-progress install isn't
  // self-explanatory -- the section name has to mean what it says.
  // Pulled entirely out of "Ready to update" (see _buildUpdatesList's own
  // _installingEntityIds), never reordered there, same principle the
  // rollout-queue-only version already established.
  //
  // What this is actually waiting on (the timer badge's own statusText
  // below) is decided by _describeWaitingFor, shared with _buildTimeline's
  // own Step 4 detail line.
  _buildInstallingCard(entityIds) {
    const tr = this._tr;
    const { card, content } = this._buildCardShell(tr.installing_section_title);
    const list = document.createElement("ha-list-base");

    // Genuinely installing first, then stuck, then merely waiting/queued
    // (never yet dispatched at all) -- found live, 2026-08-11: entityIds
    // itself carries no ordering of its own (this._updates' own order,
    // essentially arbitrary), so a device that's actually installing right
    // now could land anywhere, including dead last, below several that
    // aren't doing anything yet. A stable sort (JS's own Array.sort
    // guarantee), so entities within the same group keep whatever order
    // they already had.
    const priority = (entityId) => {
      if (this._stuck.get(entityId)) return 1;
      if (this._isEffectivelyInstalling(entityId)) return 0;
      return 2;
    };
    // Secondary key, within the same priority tier only: a rollout queue's
    // own members sorted by their real queue position, so each one prints
    // directly below the entity its own "Waiting for X" badge names, not
    // scattered through the list in whatever arbitrary order entityIds
    // itself happens to carry (see this method's own comment above). A
    // tier-blocked entry has no equivalent real "position" of its own to
    // sort by (_tier_blocking_entity's own docstring: more than one
    // entity can genuinely block at once, this just names one of them) --
    // grouped by its own blocking entity_id instead, direct user
    // feedback, 2026-11-13: not positioned relative to that entity's own
    // exact place in this same list the way a rollout queue member is,
    // but every entry waiting on the same thing at least prints together
    // now, instead of scattered arbitrarily the way it was before this
    // existed. null (left in its existing relative order, same
    // stable-sort guarantee as before) only for an entry with neither --
    // genuinely nothing to group by.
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
        // "installed → latest", matching the main Updates list's own rows
        // right above this card (_buildUpdatesList) and the History tab's
        // own (_buildHistoryList), direct user feedback, 2026-11-05.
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
          // this._rolloutStatusFor already walks this._rolloutGroups to
          // answer "who's in front of me" for the dialog's own Install-button
          // swap -- found by review: this used to be a second, independent
          // walk of the same groups, built fresh here just to get the same
          // predecessor's name. Genuinely queued-behind-someone (status
          // !== "installing") gets that entity's own name; anything else
          // reaching this branch is either genuinely tier-waiting (now
          // also named, via this._tierWaiting -- see this method's own
          // comment above), or an entity INSTALLING_SECTION_GRACE_MS is
          // still holding a spot for after it was actually released (see
          // _buildUpdatesList's own comment), which has no name of its
          // own either way.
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

  // The tolerant "does this entity still count as installing, for display
  // purposes" check -- see INSTALLING_FLICKER_GRACE_MS's own comment for
  // why a bare, instantaneous in_progress read (what a plain
  // updateIsInstalling(entityState(...)) call gives) isn't enough on its
  // own for every place that decides whether an entity belongs in the
  // "Installing" section. Also true for anything rollout_manager.py's own
  // recently_installing (this._recentlyInstalling, see _loadAll's own
  // comment) still vouches for -- found live, 2026-08-10: leaving and
  // re-entering the panel (or a plain refresh) creates a brand new
  // instance of this class with nothing in this._installingLastTrueAt yet,
  // so a render landing exactly when a sleepy device's own in_progress
  // happened to read false had no history of its own to fall back on
  // either -- unlike the server side, which doesn't reset just because the
  // browser tab did. Updates this._installingLastTrueAt itself whenever it
  // finds in_progress genuinely true (from either source), so every call
  // site shares the exact same record of "when was this last actually
  // seen installing" from here on, without needing to keep re-consulting
  // the server. `state`, if the caller already has it, saves a redundant
  // entityState() lookup.
  // rawInstalling: lets a caller that already computed updateIsInstalling(state)
  // for its own purposes (_updateInstallProgress's own rawInstalling, see its
  // comment) pass that reading straight in instead of this method quietly
  // redoing the same state check a second time.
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

  // Fills in the last known real update_percentage when the live state
  // doesn't currently have one, for an entity that still counts as
  // installing (_isEffectivelyInstalling, same reasoning) -- shared by
  // every place that decides spinner-vs-ring (installingIndicatorNode via
  // _buildListRow, and _patchListRowProgress), so a fresh full rebuild
  // (_refresh's own reload, leaving and re-entering the panel, any of the
  // other renders that don't go through the reactive live-patch path)
  // doesn't throw away real, recent progress just because this one
  // particular push happens to be missing it -- found live, 2026-08-11,
  // right after the live-patch-only version of this fix: percentage
  // showed correctly only sometimes, and specifically reverted again after
  // a refresh, because that path rebuilds the indicator from scratch with
  // no memory of its own to fall back on.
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

  // Rebuilds this._rolloutStatusByEntityId from this._rolloutGroups --
  // shared by _loadAll (fresh server data) and
  // _optimisticallyAdvanceRolloutQueue (a local guess ahead of the next
  // server round trip), so the two never drift into two different ways of
  // deriving the same map. waitingForEntityId is each entry's own
  // immediate predecessor in the queue (group.entities[i - 1]), not
  // always group.entities[0] -- direct user feedback, 2026-08-12: a
  // three-deep Zigbee queue had every entry naming the same front device,
  // reading as if they'd all install right after it, when the third
  // entry actually still has to wait for the second to finish too.
  _rebuildRolloutStatusMap() {
    this._rolloutStatusByEntityId = new Map();
    for (const group of this._rolloutGroups) {
      group.entities.forEach((entry, i) => {
        const waitingForEntityId = i > 0 ? group.entities[i - 1].entity_id : null;
        // groupKey/position: read by _buildInstallingCard's own sort, so a
        // group's members always print in actual queue order, one above
        // the next -- direct user feedback, 2026-11-08: entityIds' own
        // order (see that method's own comment) is essentially arbitrary,
        // so a "Waiting for X" badge routinely named an entity nowhere
        // near it in the printed list, several rows away or even below it.
        this._rolloutStatusByEntityId.set(entry.entity_id, {
          status: entry.status,
          waitingForEntityId,
          groupKey: group.key,
          position: i,
        });
      });
    }
  }

  // Optimistically promotes a Zigbee queue's own next entry the moment its
  // current front finishes (installed_version actually changing, passed in
  // as finishedEntityIds), instead of waiting for the next _loadAll() round
  // trip to confirm it server-side -- direct user feedback, 2026-08-12: a
  // freshly-promoted device's own in_progress can take a real few seconds
  // to flip true, and nothing else re-triggers a reload in that gap (see
  // INSTALLING_SECTION_GRACE_MS's own comment), so it fell out of both the
  // "waiting" and "installing" checks at once and looked stuck. Seeds
  // this._installingLastTrueAt for the new front exactly as if it had
  // already been observed installing once -- reuses
  // _isEffectivelyInstalling's own existing INSTALLING_FLICKER_GRACE_MS
  // tolerance rather than adding a second, parallel "is this optimistic"
  // flag, and self-corrects the same way a real flicker would: the very
  // next _loadAll() this same call already schedules (see
  // _updateInstallProgress) overwrites this guess with confirmed server
  // data regardless of whether it turned out right. Returns whether
  // anything actually changed, so the caller knows whether an immediate
  // render is worth it ahead of that reload.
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
    // rollout_groups_snapshot's own "2+ entries" rule (a lone entry isn't
    // a queue worth showing) -- mirrored here so a two-entry group that
    // just lost its front doesn't keep rendering its last remaining
    // member as "waiting for" anyone.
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

  // Default sort: safest first (green, then orange, then red), see
  // compareUpdates's own comments for the secondary ordering -- requested
  // directly by the user. No interactive sort/filter controls (HA's own
  // /config updates list doesn't have them either); this whole page is a
  // short, at-a-glance list, not a big searchable table anymore.
  // Grouped into cards (see groupUpdates), the same shape as HA's own
  // updates page -- direct user feedback/idea. No "update all" button per
  // group yet (deliberately deferred: it would need to decide whether it
  // only touches entities already "ready", or bulldozes the staging status
  // entirely, which is a real design conversation, not a display detail).
  // Card structure copied from ha-config-section-updates.ts's real render
  // template, not ha-card's own built-in `.header` -- that page builds its
  // own .card-content > .card-header > .title, with the group title and
  // (there, an "Update all" button) side by side, so it does the same even
  // without that button yet. Same reasoning for max-width/padding: matches
  // that page's real static styles exactly, down to the --ha-space-*
  // tokens, not approximated pixel values.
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

    // Everything currently installing or held back (tier gate or Zigbee
    // model gate) goes into one "Installing" card above the normal
    // ready/waiting groups (see _buildInstallingCard); any entity
    // shown there is excluded from its normal group in the same pass
    // below, no duplicate row for the same entity in two places at once.
    // A plain, un-gated install only joins after INSTALLING_PROMOTE_DELAY_MS
    // (see this._installingSince's own comment) -- queued entries (already
    // committed to a real, multi-item wait) show immediately, no debounce.
    const installingEntityIds = [];
    const now = Date.now();
    this._updates.forEach((u) => {
      const entityId = u.entity_id;
      // Only a genuinely queued-behind-someone entity (or a tier-waiting
      // one) is included unconditionally here -- a Zigbee queue's own
      // *front* entity is deliberately NOT force-included just because
      // rollout_groups still lists it as such: found live, 2026-08-09,
      // expected it to revert back to the "ready" group instead --
      // a front entity that's stopped actually
      // installing (about to be advanced past server-side, see
      // rollout_manager.py's own _async_advance_past_stalled_front) has
      // no business still looking like it's installing here just because
      // this._rolloutGroups hasn't caught up to that yet. Falling through
      // to the plain updateIsInstalling check below instead means: still
      // genuinely installing -> shown normally (debounced); not -> not
      // shown here at all, reverting to wherever its own real status
      // (still "ready" from before it was dispatched) already puts it.
      const rolloutStatus = this._rolloutStatusFor(entityId);
      if (this._tierWaiting.has(entityId) || (rolloutStatus && rolloutStatus.status !== "installing")) {
        this._installingSectionLastSeenAt.set(entityId, now);
        installingEntityIds.push(entityId);
        return;
      }
      if (!this._isEffectivelyInstalling(entityId)) {
        // Neither confirmed waiting nor confirmed installing -- but shown
        // here very recently? Whatever this entity was blocked behind (the
        // tier gate especially, which has no single deterministic "next"
        // the way a Zigbee queue does, see
        // _optimisticallyAdvanceRolloutQueue's own comment for that more
        // precise case) can release it before its own in_progress actually
        // flips true, so keep its spot for a short grace window instead of
        // letting it vanish from view entirely and look stuck/broken in
        // the meantime -- see INSTALLING_SECTION_GRACE_MS's own comment.
        const lastSeen = this._installingSectionLastSeenAt.get(entityId);
        if (lastSeen != null && now - lastSeen < INSTALLING_SECTION_GRACE_MS) installingEntityIds.push(entityId);
        return;
      }
      // Seeded here too, not only reactively by _updateInstallProgress --
      // found live: the progress spinner still didn't always show on an
      // installing update item. A render triggered by a
      // path that never goes through _updateInstallProgress first (e.g.
      // _afterDialogAction's own _loadAll()+_renderContent(), right after
      // a server-side Zigbee queue advance dispatches the next device on
      // its own) could reach here for a genuinely, already-installing
      // entity this._installingSince had simply never seeded yet -- since
      // stayed null forever, so this entity never promoted into the
      // Installing section at all, spinner or otherwise, until some
      // unrelated later event happened to also flip its own in_progress
      // (re-triggering _updateInstallProgress's own seeding instead).
      // Same seed-then-schedule-a-followup-render pattern as that method's
      // own, so the debounce window still gets a guaranteed second look.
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

    // remainingUpdates is non-empty (checked above) but groups came back
    // empty -- every one of them is skipped/not-installable and both of
    // the overflow menu's own toggles happen to be off right now. Direct
    // user feedback: without this, the tab silently rendered nothing at
    // all here, indistinguishable from updates_empty's own genuine
    // "nothing to do" case above, which said something completely
    // different (and wrong) about the actual state.
    //
    // Also requires !installingEntityIds.length -- tried without it first,
    // direct user feedback, 2026-08-14: the message reads "Every update is
    // currently hidden", but the Installing card (appended just above,
    // unconditionally whenever it has entries) was visibly right there on
    // the page whenever something was also actively installing/queued at
    // the same time -- not every update, contradicting its own wording.
    if (!groups.length && !installingEntityIds.length) {
      outer.appendChild(this._buildUpdatesEmptyState(tr.updates_empty_title, tr.updates_hidden_by_filter));
      return outer;
    }

    const wrap = document.createElement("div");
    wrap.className = "update-groups";

    groups.forEach((group) => {
      const { card, content, header } = this._buildCardShell(group.title);
      // Only the "ready" group -- matches real HA's own placement
      // (ha-config-section-updates.ts's own showUpdateAll), and direct
      // user feedback specifically asked for it there, not for postponed/
      // skipped/not-installable groups where bulk-installing
      // isn't the point. Plain ha-button, not ha-progress-button -- real
      // HA's own button here has no loading state of its own either
      // (confirmed against its exact source): _updateAll doesn't gate
      // anything on the service call's own promise beyond a try/catch for
      // the error toast, same as this._updateAllInGroup below.
      if (group.key === "ready") {
        const updateAllBtn = document.createElement("ha-button");
        updateAllBtn.appearance = "plain";
        updateAllBtn.size = "s";
        updateAllBtn.textContent = tr.update_all;
        updateAllBtn.disabled = group.entities.every((u) => updateIsInstalling(entityState(this._hass, u.entity_id)));
        updateAllBtn.addEventListener("click", () => this._updateAllInGroup(group));
        header.appendChild(updateAllBtn);
      } else if (group.key === "waiting") {
        // Same placement/style precedent as "ready" above, just the
        // group this action actually belongs to -- see
        // _markAllReadyInGroup's own comment.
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
          // The version to install, plus the device's area (confirmed
          // against ha-config-updates.ts's real source -- "AreaName ⋅
          // version") and a "(skipped)" annotation whenever this specific
          // entity is currently skipped, matching that component's own
          // unconditional "(skipped)" suffix regardless of which group a
          // row ends up in. Direct user feedback (2026-07-xx): this row
          // used to be a whole sentence (size, both versions, full status
          // text), simplified down to just the latest version to match real
          // HA, the status/countdown live in the group heading and the
          // trailing timer badge instead (see timerBadge). Brought back to
          // "installed → latest" (not the full old sentence) direct user
          // feedback, 2026-11-05: matches the History tab's own row format
          // (_buildHistoryList's own "from_version → to_version"), and real
          // HA doesn't have an equivalent "still waiting to update" list to
          // begin with, so there's no native convention this was actually
          // matching for this tab specifically.
          // The "(skipped)" annotation is suppressed while actually
          // installing -- direct user feedback: clicking Install on a
          // postponed/skipped update should stop looking postponed/skipped
          // right away, not keep that label until the install finishes.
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

  // The Updates tab's own two empty states -- genuinely nothing left to
  // update (tr.updates_empty) and everything hidden by the overflow
  // menu's own filters (tr.updates_hidden_by_filter) -- share this one
  // builder: either way, no actionable row is actually on screen right
  // now, so both get the same celebratory icon/color treatment and the
  // same vote-nudge opportunity underneath, just with their own already-
  // distinct primaryText. Two stacked cards, deliberately unequal in
  // weight: this page exists to update things, so the primary card's own
  // text stays primary; the vote-nudge underneath is secondary, both
  // visually (the .hint-styled intro text, no heading of its own) and in
  // when it appears -- only once resolved async, well after the primary
  // card is already on screen.
  _buildUpdatesEmptyState(title, text) {
    const tr = this._tr;
    const wrap = document.createDocumentFragment();

    // Same visual recipe as the detail dialog's own .dialog-header
    // (_buildDialogHeaderShell) -- big centered icon, bold title, text
    // below -- but its own dedicated classes, not literally shared ones:
    // that header's real markup is built around a live entity's
    // state-badge, which doesn't apply here at all.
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

    // Resolved once per _loadAll() snapshot (_voteNudgeOutcome itself,
    // reset to undefined there -- see that method's own comment), not
    // once per render --
    // direct user feedback: switching tabs away and back re-ran the whole
    // github_link_status + verdict_for_version scan from scratch every
    // single time, which read as broken/reloading rather than just
    // genuinely new data.
    //
    // Nothing of the vote-nudge section itself (not even its own heading)
    // is built here until the outcome is actually known, unlike an
    // earlier version of this that showed the heading + a loading spinner
    // immediately -- direct user feedback: when that resolved to "nothing
    // to show" (the common case for most visits), the whole section
    // flashed in as a loader and then vanished again, reading as broken
    // rather than "turns out there's nothing right now". Built by
    // _buildVoteNudgeSection and inserted right after the primary card
    // above (`card`, still in scope) only once resolved, and only if
    // outcome.type isn't "none" -- this page's own layout never reserves
    // space for it in the meantime.
    if (_voteNudgeOutcome) {
      if (_voteNudgeOutcome.type !== "none") wrap.appendChild(this._buildVoteNudgeSection(tr, _voteNudgeOutcome));
      return wrap;
    }

    // Guarded the same isStale() shape the detail dialog's own async
    // sections already use against a closed/reopened dialog -- scoped
    // here to "did this exact empty-state build get superseded" instead
    // (tab switched away, or _renderContent ran again, e.g. a new update
    // just got announced, before this resolved).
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
      // No GitHub account linked: nothing shown at all, same as "none"
      // below -- direct user feedback, removing the earlier link-nudge
      // variant that prompted toward Settings instead.
      if (status.status !== "linked") {
        _voteNudgeOutcome = { type: "none" };
        return;
      }

      // Finds up to 2 qualifying candidates, not just 1 -- the first is
      // shown now, the second is kept in reserve (_voteNudgePrefetched)
      // so a vote on the first can promote it instantly afterward, no
      // spinner, see _advanceVoteNudge's own docstring for why.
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

  // The vote-nudge section itself (.history-section-heading + its body),
  // only ever built once the outcome is already known -- see
  // _buildUpdatesEmptyState's own comment for why nothing is built
  // speculatively ahead of that. Only ever called for outcome.type
  // "candidate" -- "none" (no GitHub account linked, or genuinely nothing
  // left to rate) never calls this at all.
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

  // Deduped to each entity's own single newest entry first (walking
  // this._installLog in its own newest-first order for that part
  // specifically) -- an entity that's since moved on to a newer version
  // has no business surfacing an older, still-unvoted jump here, only its
  // latest one ever counts (if that one isn't itself within the last 30
  // days -- same "This month" cutoff historySections' own bucketing
  // already uses, see daysSince -- this entity is skipped entirely, not
  // fallen back to an older entry of its own). Direct user feedback:
  // rating a jump that old doesn't tell anyone currently deciding whether
  // to install a *recent* update anything useful, and left unbounded,
  // this would otherwise keep reaching further back through the entire
  // History for as long as the user kept voting, well past the point of
  // being relevant to anyone. Any History entry is eligible here, not
  // just a manual install -- direct user feedback, overriding this
  // feature's own earlier manual-only design: "rate the jump", not "rate
  // something you personally clicked Install on".
  //
  // Shuffled before probing, not left in that same newest-first order --
  // direct user feedback, discussed and settled on over sorting oldest-
  // first (more "soak time" to notice a problem, but risks aging back out
  // of the 30-day window before ever being offered) or newest-first
  // (topical, but not always enough time to have an opinion yet): no
  // deliberate preference either way, every eligible candidate gets an
  // equal shot. Shuffled before the VOTE_NUDGE_SCAN_LIMIT slice below, not
  // after -- a shuffle-then-cap over the whole eligible pool is a real
  // random sample of it; capping to the newest 10 first and only
  // shuffling *within* that subset would still have been recency-biased
  // in disguise.
  //
  // _voteNudgeSeenEntityIds (module-level, see its own comment): every
  // entity already resolved this session -- shown, prefetched, or voted
  // on -- excluded here too, so _advanceVoteNudge's own background refill
  // actually advances to the next untried entities on every vote instead
  // of re-probing ones already known, which otherwise kept the same
  // handful occupying VOTE_NUDGE_SCAN_LIMIT's own probe window call after
  // call.
  //
  // Probes at most VOTE_NUDGE_SCAN_LIMIT entries past both of those
  // exclusions, stopping once `limit` qualifying (identifiable, not yet
  // voted) ones are found -- returns fewer than `limit` (down to none) if
  // that many simply don't exist within that probe budget.
  async _scanVoteNudgeCandidates(limit) {
    const seenEntities = new Set();
    const candidates = [];
    for (const entry of this._installLog) {
      if (seenEntities.has(entry.entity_id)) continue;
      seenEntities.add(entry.entity_id);
      if (_voteNudgeSeenEntityIds.has(entry.entity_id)) continue;
      if (daysSince(entry.installed_at) < 30) candidates.push(entry);
    }
    // Fisher-Yates, in place -- candidates is this scan's own fresh local
    // array, never read elsewhere, nothing else depends on its order.
    for (let i = candidates.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [candidates[i], candidates[j]] = [candidates[j], candidates[i]];
    }
    const found = [];
    for (const entry of candidates.slice(0, VOTE_NUDGE_SCAN_LIMIT)) {
      if (found.length >= limit) break;
      // Local, instant, no round trip to anything external -- see
      // _voteNudgeSeenJumps' own comment for why this is real device
      // identity (manufacturer/model), not just the version string.
      // Entries with no device at all (identity resolves to null -- a
      // HACS/Core/app entity, not a physical device) have no sibling to
      // worry about, so they're never excluded by this check.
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
        // Not marked seen -- a transient failure to resolve this entry
        // shouldn't permanently exclude it, unlike every outcome below,
        // which all resolved successfully.
        continue;
      }
      // Marked seen for every resolved outcome, not only "identifiable and
      // not yet voted" -- this entity's own verdict is now a known, stable
      // fact for this session either way (unidentifiable, already voted,
      // own_repo, or a genuine new candidate), so none of those should be
      // re-probed on a later refill either. Found by /code-review: this
      // used to only mark the two cases below, silently contradicting this
      // method's own opening comment ("every entity already resolved this
      // session... excluded here too") for an unidentifiable or
      // already-voted entry, wasting part of every scan's fixed probe
      // budget re-querying the same ones indefinitely.
      _voteNudgeSeenEntityIds.add(entry.entity_id);
      if (jumpKey) _voteNudgeSeenJumps.add(jumpKey);
      // restart_pending: installed but not running yet (HACS's own
      // "restart required" repair issue still active), so there's nothing
      // to rate -- left out of the nudge entirely, direct user feedback,
      // 2026-12-30, same as any other not-yet-rateable entry. Marked seen
      // above like the rest; a restart reloads the panel anyway.
      if (result.identifiable && !result.my_verdict && !result.own_repo && !result.restart_pending) {
        // own_repo (direct user feedback, 2026-11-13: nudging someone to
        // vote on their own release is pointless, that vote is accepted
        // server-side -- see websocket_api.py's own
        // _handle_verdict_for_version -- but never counts toward the
        // public tally) is excluded from `found` here, already marked seen
        // just above like every other resolved outcome.
        found.push({ entry, counts: result.verdict || { healthy_count: 0, problematic_count: 0 } });
      }
    }
    return found;
  }

  // Called once a vote on the currently-shown candidate actually lands
  // (healthy here, problematic via _openReportDialog's own onVoted).
  // Promotes the already-prefetched next candidate instantly if one's
  // ready -- no spinner, no round trip -- direct user feedback: voting
  // used to always fall back to a full rescan, which, even fast, still
  // showed the loader again right after the one moment it mattered most
  // to feel instant. Silently refills the prefetch slot in the background
  // afterward (already excluded from that scan via _voteNudgeSeenEntityIds,
  // added the moment it was first found, see _scanVoteNudgeCandidates'
  // own comment), so the *next* vote after this one gets the same
  // instant treatment too, not just this one time.
  //
  // _voteNudgePrefetched is only ever null here because an earlier scan
  // (the initial one, or a prior call to this same method) already
  // looked and found nothing else, never because nothing's been checked
  // yet -- a candidate only ever gets shown at all once that same scan
  // has already run (see _buildUpdatesEmptyState). So null means "there
  // genuinely isn't a next one", not "unknown" -- no rescan, no spinner,
  // the whole section just hides, direct user feedback: showing a loader
  // for an answer this already had was pure theater.
  //
  // Trusted as-is, no re-verify round trip before showing it -- tried
  // that first, direct user feedback: a vote's own real propagation back
  // through community-votes (it's processed via a GitHub Action) takes
  // real minutes, nowhere near fast enough for a re-check run moments
  // after voting to ever catch anything useful; it only added a pointless
  // round trip in the one case (an identical sibling device) this file
  // actually needs instant handling for. That case is instead prevented
  // from ever being prefetched in the first place, by
  // _scanVoteNudgeCandidates' own local, instant device-identity dedup
  // (_voteNudgeSeenJumps) -- no vote, no propagation, no round trip
  // needed to tell two identical devices apart from one already shown.
  // Re-finds the live .vote-nudge-body fresh from this._contentEl rather
  // than taking one as an argument -- confirmed live, 2026-11-24: voting
  // from the full report dialog (_openReportDialog, which can stay open
  // for as long as filling in a reason takes) left the nudge showing its
  // old candidate, since a background refresh in the meantime (any
  // _renderContent() rebuild, e.g. a routine _updates refresh) replaces
  // the whole Updates tab's DOM, detaching whatever container a caller
  // captured earlier. Bails out quietly if the Updates tab isn't even
  // showing, or that refresh already removed the section on its own.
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

  // Linked branch: one qualifying History entry, never a carousel/queue --
  // deliberately: paging through several without having actually
  // experienced each one would dilute the trust signal the whole
  // community-verdict system leans on. The row is the exact same
  // _buildListRow/ha-card shape a real History entry already uses
  // (including its own click-to-dialog), not a hand-rolled lookalike.
  // "Mark as healthy" votes immediately, same single-click weight
  // _buildVoteControls' own healthyBtn already has (no extra fields a
  // healthy vote could even use); on success _advanceVoteNudge takes
  // over (see its own docstring), promoting an already-prefetched next
  // candidate instantly whenever one's ready, no gap. "Report as
  // problematic" instead opens _openReportDialog, landing directly on
  // the real reason/notes/link form -- a useful vote needs that reason,
  // so this section never submits one on its own without it;
  // _advanceVoteNudge runs there too, once the report itself actually
  // succeeds.
  // Shared by every "submit a vote" call site (the vote-nudge card's own
  // healthy button, _buildVoteControls' healthy button, and
  // _buildProblematicForm's submit button), which each used to repeat this
  // exact try/catch by hand -- an earlier, single submitVote helper
  // covering (at least) two of these was lost somewhere along the way.
  // Found by /simplify. Raises on failure, same as before: callers each
  // decide their own post-success behavior (a toast, an onVoted/onSubmitted
  // callback), only the request + error-toast is shared here.
  async _submitVote(payload) {
    try {
      return await this._hass.callWS({ type: "update_manager/vote", ...payload });
    } catch (err) {
      this._showToast(describeLoadError(err));
      throw err;
    }
  }

  // What tapping a greyed-out "Mark as healthy" does while the installed
  // version isn't running yet (see _buildVoteControls): explain why, with
  // a shortcut to Repairs, where HACS's own "restart required" issue
  // offers the restart. A toast rather than a tooltip, direct user
  // feedback, 2026-12-30: a tooltip never shows on a touchscreen. Repairs
  // itself, not that one issue: a custom panel can't open HA's own repair
  // dialog for a specific issue.
  _showRestartToRateToast(tr) {
    this.dispatchEvent(
      new CustomEvent("hass-notification", {
        detail: {
          message: tr.community_vote_restart_first,
          // HA's own "Repairs" label, in the user's own language, rather
          // than a translation of our own that could drift from it.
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

    // Part of this same card, right under the row it's about -- not a
    // free-floating pair of buttons below it. Icon-only (verdictIcon(),
    // the exact same healthy/problematic pairing the read-only verdict
    // badge elsewhere on this tab already uses), labeled with the real
    // existing vote count for each side instead of a text label -- a real
    // label ("Mark as healthy"/"Report as problematic") made these far
    // too big for a secondary, compact nudge, and this data (result.verdict,
    // from the same verdict_for_version call that already found this
    // candidate) was otherwise being thrown away. aria-label (the full
    // sentence, reusing community_verdict_healthy/problematic -- not just
    // the visible count) carries the accessible name/native tooltip.
    const actions = document.createElement("div");
    actions.className = "vote-nudge-actions";
    card.appendChild(actions);
    container.appendChild(card);

    const healthyBtn = document.createElement("ha-progress-button");
    healthyBtn.appearance = "filled";
    healthyBtn.size = "s";
    healthyBtn.iconPath = verdictIcon(false);
    // Zero stays icon-only (centered, no "0" reading like an error) --
    // only a real count earns a visible label. vote-nudge-icon-only drives
    // the CSS rule that zeroes the icon/label gap, but only for this
    // no-label case -- see that rule's own comment.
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
    // Zero stays icon-only (centered, no "0" reading like an error) --
    // only a real count earns a visible label. Set before the icon below
    // (appended after, not wiped by it) -- see that append's own comment.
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

  // Own card per entry, not one shared list (changed 2026-07-21, direct
  // user feedback: wanted the same "white card, border, breathing room
  // between rows" look the per-entity dialog's own history cards already
  // have, applied to this top-level tab too). Grouped into the same
  // Today/Yesterday/This week/... sections as historySections, each with
  // its own plain-text heading: a real ha-card per group (like the
  // Updates tab's status groups) would be one card per row *inside* another
  // card, which HA's own design language doesn't do.
  // The default install_log fetch (_loadAll) only returns recent entries
  // plus each entity's own per-entity floor -- see websocket_api.py's own
  // DEFAULT_PAGE_POLICY -- so HA's ~4MB websocket message ceiling can never
  // be approached by one response. This fetches everything older, once, in
  // a single follow-up call: either the History tab's own "Toon oudere
  // geschiedenis" button, or _openDetailDialog's own historyEntry-not-found
  // fallback below.
  async _loadOlderHistory() {
    // _installLogLoadingOlder closes a real race: without it, a double-
    // click on the button, or the button racing with _openDetailDialog's
    // own historyEntry-not-found fallback (both call this method), could
    // both pass the _installLogOlderLoaded check while the first call is
    // still awaiting its own response -- two identical websocket round-
    // trips, then two .then handlers each concatenating the same older
    // entries onto this._installLog, producing duplicate History rows.
    if (this._installLogOlderLoaded || this._installLogLoadingOlder || !this._hass) return;
    this._installLogLoadingOlder = true;
    try {
      // `all: true` returns the exact complement of the default page
      // already loaded (see websocket_api.py's own _handle_install_log),
      // not a date-cursor query -- a cursor anchored to "the oldest entry
      // currently loaded" had a real gap (found by code review,
      // 2026-08-18): a different entity's own older per-entity-floor pick
      // could sit newer than that cursor while still never having been
      // sent in either response, permanently unreachable.
      const resp = await this._hass.callWS({ type: "update_manager/install_log", all: true });
      // A plain concat would NOT stay newest-first overall: the complement
      // can include an entry newer than some entry already loaded (e.g.
      // another entity's own much-older per-entity-floor pick that WAS in
      // the default page) -- each side is individually sorted, but
      // interleaved wrong relative to each other. Re-sorting the merged
      // result is simpler and safer than hand-merging two sorted arrays,
      // and cheap: at most MAX_ENTRIES entries, done once.
      this._installLog = this._installLog
        .concat(resp.entries.slice().reverse())
        .sort((a, b) => (a.installed_at < b.installed_at ? 1 : a.installed_at > b.installed_at ? -1 : 0));
      this._installLogOlderLoaded = true;
      this._renderContent();
    } catch (err) {
      // Best-effort -- the button stays visible either way, so the user
      // can just try again.
    } finally {
      this._installLogLoadingOlder = false;
    }
  }

  _buildHistoryList() {
    const tr = this._tr;
    if (!this._installLog.length) {
      // buildEmptyStateCard matches ha-config-section-updates.ts's real
      // source exactly -- direct user feedback, 2026-07-27: a bare,
      // cardless line of text here read as inconsistent with every other
      // section on this same tab, which is always its own ha-card.
      return buildEmptyStateCard(tr.history_empty);
    }

    const outer = document.createElement("div");
    outer.className = "history-sections";
    // One shared ha-card/ha-list-base per section, not one of each per
    // entry (same grouped shape _buildUpdatesList's own per-group list
    // already uses) -- found live, 2026-12-17, direct user feedback: a
    // History tab with many entries (so many separate ha-card/ha-list-base
    // custom elements, each with their own shadow root/ripple/focus
    // machinery) left enough ambient main-thread weight sitting on this
    // page that the detail dialog's own entrance animation, right after
    // tapping a row, consistently never got a frame of its own to play at
    // all on mobile Safari -- confirmed by temporarily capping this tab to
    // 3 rendered entries total, which made the animation reappear.
    // Two complementary caps, direct user feedback, 2026-12-17, each
    // guarding a different thing: this._historyRenderLimit bounds every
    // section's combined total (today/yesterday/this week/this month are
    // all naturally date-bounded already in practice, but nothing stops
    // one of them from being huge too, e.g. a single mass-upgrade day);
    // this._historyEarlierRevealed additionally hides "earlier"
    // specifically on top of that, since it's the one bucket that just
    // keeps growing for as long as the instance has existed, regardless of
    // whether it would already fit within the flat budget above.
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
        // Only "Today" spells out a relative time in the subtitle itself
        // (still useful there: "3 hours ago" vs. "just now" is real
        // information within a single day). Every other section's own
        // heading already places it roughly in time, so repeating that in
        // every single row under it was redundant. Direct user feedback.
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
    // Same button/label either way -- found live, 2026-12-17: from here,
    // "show more" and "show older" are the same request (see
    // moreAvailableLocally's own comment), no reason to make the user
    // care which one this happens to be this time.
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

  // A real ha-adaptive-dialog (built once, see _ensureShell), repopulated
  // per click, not HA's native more-info, which has no notion of Update
  // Manager's own staging status, pending-install countdown/cancel, or
  // per-entity install history (direct user feedback/idea: a custom detail
  // page or dialog per update entity). A button at the bottom still opens
  // the real more-info, for the entity's raw attributes and its own native
  // controls.
  //
  // Structure verified against HA's own more-info dialogs, not guessed:
  // the header bar is title-only (headerTitle, same property name on
  // ha-adaptive-dialog, confirmed against ha-more-info-dialog.ts, whose own
  // header has no icon either),
  // the icon lives in the content area instead (confirmed against
  // ha-more-info-state-header.ts's layout), status uses ha-alert (real
  // color/left-border treatment, not a plain paragraph), and version facts
  // use the same key/value ".row" pattern more-info-update.ts itself uses.
  // communityOverride ({ healthy_count, problematic_count, other_jumps,
  // problematic_reasons, my_reason, my_verdict, trusted_vote,
  // trusted_voters_matched, identifiable }), when given, replaces
  // u.community_verdict/u.trusted_vote/u.trusted_voters_matched (the
  // coordinator's own cache, up to an hour old) for this one build -- see
  // applyLiveVerdict below, which re-invokes this whole method with its
  // own live verdict_for_version fetch once it disagrees with what's
  // currently shown. Found by review,
  // 2026-08-08: heldBackByCommunity (and the Cancel button/"will update
  // automatically" alert it gates) used to be computed once, purely from
  // that stale cache, and never revisited -- casting a vote in this same
  // dialog session (or just opening it while the cache and the live
  // aggregate already disagreed, no voting needed) left a contradictory
  // alert/Cancel button in place until the dialog was closed and reopened
  // by hand.
  // Replaces the old readyAlert/statusAlert/heldBackAlert stack with one
  // visual timeline for the whole lifecycle of this one pending update --
  // see the approved plan (deep-painting-willow.md) for the full design
  // reasoning (validated through an HTML mockup and direct reasoning
  // against announcer.py/rollout_manager.py). Every fact this needs was
  // already derived by _openDetailDialog itself (isQueuedInRollout/
  // isTierWaiting/rolloutStatus/heldBackByCommunity) -- passed in as one
  // options object rather than recomputed here, so there's only ever one
  // place deciding each of those facts. Deliberately doesn't take
  // effectiveTrustedVote/effectiveTrustedVotersMatched: the "held back"
  // step below is a short pointer at the Community section further down,
  // not a restatement of its own specific reasoning (see this method's
  // own comment on that step).
  //
  // Steps, in order, each optional except the first two:
  // 1. Update available -- absorbs the postponement wait itself (no real
  //    gap between an update becoming available and its own wait period
  //    starting). "Ready now" (force_ready) lives here while waiting.
  // 2. Ready to update (group_ready) -- absorbs Announcement as a quiet
  //    annotation line, not its own step (decide_action in announcer.py
  //    always announces on the very first tick that sees is_ready=True,
  //    provably the same instant).
  // 3. Auto-install -- omitted entirely when auto-install doesn't apply
  //    to this size/entity at all (no pending_install and no projected
  //    time either). Absorbs "Installed" once it actually fires: this
  //    dialog already hands off to Home Assistant's own more-info dialog
  //    the moment a real install starts (updateIsInstalling redirect,
  //    this method's own top guard, and _updateDialogProgress live), so
  //    there's no state of our own left to show once that happens -- by
  //    the time this would-be "Installed" step matters, u itself is gone
  //    (installed_version changed) and this whole timeline stops
  //    rendering at all, replaced by a fresh History entry instead.
  // 4. Installing -- only while genuinely blocked by the Zigbee network
  //    gate or the disruption-order tier gate, reachable either straight
  //    from Ready to update (a manual install click) or from Auto-install
  //    (its own timer firing into a blocked gate).
  // DOM/CSS shape lifted directly from Home Assistant's own real
  // ha-timeline component's actual template/styles (confirmed against its
  // real source, src/components/trace/ha-timeline.ts -- the same one the
  // automation trace/logbook pages use: .timeline-start > icon + .line,
  // .content, raised/not-enabled/last modifiers, the exact same
  // --timeline-color custom property), not the element itself -- found
  // live, 2026-08-12: that real component only turns out to be registered
  // once the browser has separately loaded the Automation Trace panel's
  // own JS chunk at least once in the same session (nothing in this
  // project ever does), so `<ha-timeline>` rendered as an unrecognized,
  // un-upgraded element with none of its own shadow-DOM template (the
  // icon/line), just this method's own slotted content showing through.
  // Reproducing its real markup/CSS as plain elements gets the same
  // native look without depending on another panel happening to have
  // been visited first. Wrapped in a plain outlined container (direct
  // user feedback) -- not a nested ha-card, this dialog's own body is
  // otherwise a flat stack of plain sections, a second elevated surface
  // inside it would look like a card-within-a-dialog.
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
    // The specific entity_id isTierWaiting is actually waiting on (or
    // null for the tier gate's own rare "nothing currently blocks it, by
    // this exact snapshot" case, see rollout_manager.py's own
    // tier_blocked_entity_ids) -- derived here rather than passed in,
    // isTierWaiting/entityId/this._tierWaiting already say the same thing.
    const tierBlockingEntityId = isTierWaiting ? this._tierWaiting.get(entityId) : null;
    const wrap = document.createElement("div");
    wrap.className = "timeline";
    // set_custom_message's own free-text slot (services.py), direct user
    // feedback, 2026-12-22: shown at the very top of the card, above the
    // real timeline, not below it -- a step-shaped block reusing .step-
    // icon/.step-content/.step-title/.step-detail for the same look, but
    // with no .step-line element at all (this isn't a link in the real
    // chain below it, so there's nothing to connect it to), followed by
    // its own full-width <hr> divider before the first real step begins.
    // Never pushed into `steps`, so it plays no part in that array's own
    // .last/.done look-ahead passes further down.
    if (u.custom_message) {
      const block = document.createElement("div");
      // .last too, not just .step -- same "no connector below, so no
      // reserved min-height/padding for one" treatment .last already
      // gives a real last step (see .step:not(.last) rules further down):
      // this block has no .step-line of its own either way, regardless
      // of where it sits.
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
      // Its own class, not the bare .dialog-content hr rule everyone else
      // uses (that one is margin: 0 on purpose) -- this divider sits
      // inside the timeline card itself, between this block and the real
      // timeline below it, so it gets its own breathing room instead.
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
    // colorVar is a full var(--token) expression (or null to leave the
    // default secondary-text-color styling untouched, e.g. for an
    // "upcoming" step -- .not-enabled's own 0.5 opacity is dimming
    // enough of its own, no extra color override needed on top).
    const addStep = (colorVar, iconPath, titleText, timeText, { notEnabled = false } = {}) => {
      const step = document.createElement("div");
      step.className = "step";
      if (notEnabled) step.classList.add("not-enabled");
      if (colorVar) step.style.setProperty("--timeline-color", colorVar);
      // .step-line (the connector to the *next* step) only ever picks up
      // this step's own --timeline-color once this step is truly done --
      // success-color is the one color every actually-done step in this
      // method already uses (never for active/blocked/upcoming), so that's
      // the one reliable signal, not a separate flag every call site would
      // otherwise have to remember to pass correctly. Direct user
      // feedback, 2026-08-14: the active step's own line used to show that
      // step's own active color, reading as "the path ahead already
      // happened" when it hasn't -- only a truly completed segment should
      // look traveled. Provisional here -- revoked below (see the
      // look-ahead pass right before .last is applied) whenever the very
      // next step turns out to be .not-enabled, i.e. nothing has actually
      // happened beyond this step either, same reasoning one level over.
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
    // The step's own shared action row -- every button belonging to this
    // step (its own primary action, plus the report/update-report toggle,
    // see addReportControls) lands in this one row together, main action
    // first -- confirmed live, 2026-08-19: a top-right title-row
    // placement (tried first) didn't work at all, reverted in favor
    // of this, closer to how it looked before the community content moved
    // in. Created lazily, on first use, so a step with only one action (or
    // none at all) never gets an empty row.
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
    // Trailing (not leading, unlike addDetailWithIcon above) xs info
    // button, opening a modal with the AI safety check's own real reason
    // text. Direct user feedback, 2026-11-26: a real "passed" verdict
    // looked questionable against the actual release notes, and a real
    // "failed" one gave no clue what had actually gone wrong (a real
    // provider outage, in that case). Both cases only ever called when
    // a reason actually exists (see this method's own aiCheckText/
    // ai_check_reason branch), not a general-purpose helper.
    // retryAction, when given (only for a "failed" result still worth
    // retrying, see this method's own "failed" branch below), is threaded
    // straight through to the modal itself -- direct user feedback,
    // 2026-12-03: "Try again" belongs right in this same reason dialog,
    // the one place that already shows the raw provider error worth
    // retrying for, not off on its own elsewhere in the page.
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
    // Same construction (ha-progress-button) every action button in this
    // dialog already used before this method existed, placed in the step's
    // own shared action row (getActionsRow above) -- main action first,
    // since every call site calls this before addReportControls (see that
    // function's own comment). No --wa-color-on-normal override (found by
    // review, 2026-08-19, direct user feedback -- "zwarte tekst?! Dat doet
    // ha nooit"): that override was only ever a real fix for a button
    // sitting inside ha-alert's own tinted slot="action" (see 8082810's own
    // commit message -- HA's legacy --mdc-theme-primary convention that
    // slot expects, which this project's actual ha-progress-button never
    // reads, so it fell back to plain link-blue regardless of the alert
    // color underneath it), copied here unquestioned when the old alert
    // stack became this timeline (2026-08-14) -- these buttons haven't sat
    // inside a colored alert since, so the override just forced HA's
    // normal blue plain-button text to a flat, disabled-looking neutral
    // color for no reason anymore.
    // Default changed from "plain" to "filled", direct user feedback,
    // 2026-11-05: a plain button's own lack of fill/border left visible
    // empty space to its left, reading as misaligned rather than as a real
    // button, aware this cuts against HA's own real design guidance
    // (contributors.home-assistant.io/design/components/button: plain is
    // for "cancel and dismiss actions" specifically, Cancel auto-install
    // among them), flagged and still chosen deliberately anyway. appearance
    // stays overridable per call either way: Force ready already passes
    // its own "filled" explicitly (now the same as this default, left
    // explicit rather than quietly relying on it matching by coincidence).
    const addAction = (content, label, onClick, { appearance = "filled" } = {}) => {
      const btn = document.createElement("ha-progress-button");
      btn.appearance = appearance;
      // "s", not the default "m", direct user feedback, 2026-11-05, same
      // pass as the appearance change just above.
      btn.size = "s";
      btn.label = label;
      btn.disabled = updateIsInstalling(this._dialogLastState);
      btn.addEventListener("click", () => _runProgressAction(btn, onClick));
      getActionsRow(content).appendChild(btn);
      this._dialogActionButtons.push(btn);
    };

    // Step 1 + Step 2 merge: when this size's own wait (plus any
    // postponement schedule) never actually created a real gap --
    // u.ready_since (coordinator.py's own deterministic wait_deadline/
    // schedule-target resolution, not the possibly tick-lagged
    // announced_at) lands on the *exact* same instant as u.available_since
    // -- showing "Update available" and "Ready to update" as two separate
    // steps just repeats the same fact/time twice in a row. Direct user
    // feedback, 2026-08-13: "Update available en Ready to update
    // samenvoegen tot één stap zodra ze feitelijk hetzelfde moment blijken
    // te zijn". Deliberately compared against ready_since, not
    // announced_at: the question is whether a real *wait* existed by
    // design, not whether this coordinator happened to observe the
    // transition a few seconds later than available_since on some
    // particular tick -- announced_at can lag available_since even with
    // zero configured wait, and that lag isn't a real gap worth its own
    // step. Exact string equality is safe here: both are ultimately the
    // same available_since value with nothing (a zero timedelta) added,
    // not two independently-rounded computations that could differ by a
    // fraction of a second. Never true while "waiting" (evaluate_staging's
    // own `elapsed >= wait` already means a zero wait is "ready" from the
    // very first tick, so "waiting" and "merged" can't both apply) or
    // "skipped" (that status gets its own distinct Step 2 rendering
    // below, unrelated to this timing question).
    const mergeAvailableAndReady = u.status !== "waiting" && u.status !== "skipped" && u.available_since && u.available_since === u.ready_since;

    // The community verdict's own full picture -- summary sentence(s),
    // reported reasons, and the report/update-report action -- on whichever
    // step currently represents "Ready to update" (merged-in or its own
    // step, upcoming or done), and on the "Skipped" step too. Direct user
    // feedback, 2026-08-19: everything that used to live in a separate,
    // compact widget next to Release notes (_buildReportButton, now
    // removed) or the standalone History-only Community section belongs
    // right here instead -- the fact and the action to report an issue
    // both belong at the exact decision point, not scattered across the
    // dialog. Also shown on the "skipped" step now (see that branch's own
    // call below), unlike before this change.
    //
    // communityVerdictLines renders both directions independently, with no
    // suppression -- direct user feedback, 2026-08-19: a trusted voter's
    // own "healthy" used to hide any other, non-trusted "problematic"
    // reports outright (heldBackByCommunity, just below this method's own
    // scope, still uses effectiveTrustedVote to decide whether auto-install
    // actually proceeds -- that's a real, deliberate override of *behavior*;
    // hiding the other reports from *view* was never intentional, just a
    // side effect of the old single-sentence shortcut).
    // Handed to addReportControls below so its own toggle can hide this
    // element while its edit form is open -- direct user feedback,
    // 2026-08-19: shown together, the two read as duplicated (same
    // category/notes/link visible twice) even though they're conceptually
    // different (this one is community-votes' own last-confirmed record on
    // GitHub, the form is your own local, still-editable draft, which only
    // happen to already match). Rather than conflate the two into one
    // element, they simply take turns occupying the same spot -- view mode
    // shows the confirmed record, edit mode shows the draft, never both.
    let myReasonEl = null;
    // Returns the problematic line's own wrapper (or null, e.g. nobody's
    // voted problematic at all), so each call site can hand it straight to
    // addReportControls below instead of sharing one mutable variable
    // across every step this method builds, direct user feedback,
    // 2026-11-29: the AI-cancelled step's own addReportControls call never
    // calls this function for its own step at all, so a shared variable
    // here would still be holding Step 1/Ready's own leftover wrapper from
    // earlier in this same method, a real risk of appending that step's
    // form into a different, wrong step entirely.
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

    // The report/update-report action itself, moved here from the old
    // compact _buildReportButton widget (see that method's own removal
    // comment) -- same hidden-until-identifiable gate it used (an
    // unidentifiable jump, e.g. a Zigbee device firmware update with no
    // resolvable release_url, gets no report action at all, same as
    // before). allowHealthy is always false here (Journey A, not yet
    // installed) -- see _buildVoteControls's own docstring for why a
    // "confirm healthy" button never belongs before actually installing
    // anything. Its own toggle button joins this step's shared action row
    // (getActionsRow) -- direct user feedback, 2026-08-19, "alle acties in
    // dezelfde rij" -- always called after this step's own main action (see
    // every call site below), so it lands second/last in that row. The
    // form itself (revealed by the toggle) stays a separate element right
    // here in the step's own content instead, below the row -- only the
    // button belongs in the shared row, not the whole revisable form.
    // onVoted rebuilds this whole dialog with an optimistic override
    // (applyLiveVerdict, see _openDetailDialog's own comment) -- a full
    // rebuild instead of _buildCommunitySection's own in-place re-render,
    // since this step's own DOM has no persistent handle back to itself
    // the way that section's closure does.
    // aiPrefillReason (optional): a draft reason to open the form with when
    // nothing's been voted yet, used by the auto_install_cancelled branch
    // below to carry the AI safety check's own reasoning straight into the
    // notes field, direct user feedback, 2026-11-29: that reasoning already
    // identified a likely problem, retyping it by hand into the same form
    // right next to it added nothing. Never overrides a real, already-cast
    // communityMyReason, that's still your own prior report, not a draft.
    // wrapperEl (optional): addCommunityDetail's own returned problematic-
    // line wrapper for this exact step, when it has one. Appending there
    // instead of straight into `step` lines this button (and its form) up
    // under the verdict sentence's own text, not its icon, direct user
    // feedback, 2026-11-29: a sibling of that icon+text row sat flush
    // with the icon instead. Falls back to `step` itself when there's no
    // such line to attach to (nobody's voted problematic at all yet, or
    // this call site never had one to begin with, e.g. the AI-cancelled
    // step's own plain, icon-less detail line).
    const addReportControls = (step, aiPrefillReason = null, wrapperEl = null) => {
      if (!communityIdentifiable) return;
      const target = wrapperEl || step;
      // dialog-vote, same class _buildCommunitySection's own controlsContainer
      // uses -- found by review, 2026-08-19: without it, none of that
      // class's own field spacing (ha-form's own margin-top once it isn't
      // the form's first child, full-width form fields) applied here, only
      // in Journey B.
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

    // "Other jumps landing on this same destination version" -- one
    // addDetailWithIcon line per jump (capped at MAX_OTHER_JUMPS
    // server-side already, see other_jumps_from_payload) plus its own
    // leading (icon-less, it's a section label not a verdict) heading
    // line, reusing verdictBadge/community_other_jump_line verbatim.
    // Nothing at all when communityOtherJumps is still empty (either
    // genuinely no other jumps yet, or _openDetailDialog's own live
    // verdict fetch hasn't resolved yet) -- same "only real facts" rule as
    // addCommunityDetail just above.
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
    // The report controls below move to that step instead of Step 1/Ready
    // only while nothing's been voted yet (see its own comment further
    // down), direct user feedback, 2026-11-29: the AI already surfaced a
    // likely problem, the obvious next action ("report this as a known
    // issue") belongs right next to its own reasoning, not on a separate
    // step with a blank form. Once a problematic vote already exists,
    // "Update your report" stays put on Step 1/Ready instead, direct user
    // feedback, 2026-11-29: that's also where the vote tally itself
    // (addCommunityDetail) lives, revising an existing report belongs next
    // to the counts it affects, not detached onto the cancellation step.
    const moveReportControlsToCancelStep = aiCancelledAutoInstall && communityMyVerdict !== "problematic";

    if (mergeAvailableAndReady) {
      // tr.group_ready, not dialog_timeline_update_available -- the more
      // actionable of the two labels wins once merged, same as
      // Announcement already being folded into this step silently rather
      // than getting a combined title of its own.
      const step = addStep("var(--success-color)", ICON_CHECK_CIRCLE, tr.group_ready, absoluteWhen(tr, u.version_available_since || u.available_since, this._hass));
      addDetail(step, `${formatVersionJump(u.installed_version_display, u.latest_version_display, u.installed_version_real, u.latest_version_real)} [${size}]`);
      const problematicWrapper = addCommunityDetail(step);
      addOtherJumpsDetail(step);
      if (!moveReportControlsToCancelStep) addReportControls(step, null, problematicWrapper);
    } else {
      // Step 1: Update available. Fixed icon (ICON_UPDATE) regardless of
      // waiting/done -- direct user feedback, 2026-08-12: no two steps
      // shown together may ever share an icon, so unlike an earlier
      // version of this method, state (waiting/active/done) is expressed
      // only through --timeline-color and the .not-enabled dimming, never
      // by swapping in ICON_CLOCK_OUTLINE. version_available_since is a
      // real, stable fact (coordinator.py's own cache entry, set once per
      // exact version and never recomputed for that same version) known
      // from the very first tick this version was ever seen -- shown
      // regardless of waiting/done, not only once done. Deliberately not
      // available_since: that's the wait-period anchor, which a patch-level
      // follow-up release can leave pointing at an older, superseded
      // version (issue #17's own fix) -- showing that one here looked like
      // a stale/wrong date next to the version actually named in the
      // version-jump detail right below (issue #17 follow-up, found live
      // 2026-12-08). Falls back to available_since only for a cache entry
      // read before the first refresh after upgrading to the version that
      // added this field. The version jump itself (installed -> latest,
      // plus size) lives here too, replacing the old "Postponed for N
      // days" wording -- direct user feedback, 2026-08-12: that sentence
      // stated a policy, not a fact about this specific update, and
      // duplicated the version/size fact row that used to sit below the
      // whole timeline (removed, this is now that fact's only home).
      const step1 = addStep(
        u.status === "waiting" ? "var(--primary-color)" : "var(--success-color)",
        ICON_UPDATE,
        tr.dialog_timeline_update_available,
        absoluteWhen(tr, u.version_available_since || u.available_since, this._hass)
      );
      addDetail(step1, `${formatVersionJump(u.installed_version_display, u.latest_version_display, u.installed_version_real, u.latest_version_real)} [${size}]`);
      // Moved here from each individual status branch below (skipped/
      // waiting/ready/postponed each used to carry their own copy).
      // Direct user feedback, 2026-11-02: this is about the version jump
      // itself (shown right above, on this exact step), not about
      // whatever status this entity currently happens to be in, and Step 1
      // is the one step that always renders regardless of status, so one
      // copy here covers every case instead of four duplicated ones.
      const problematicWrapper1 = addCommunityDetail(step1);
      addOtherJumpsDetail(step1);
      if (!moveReportControlsToCancelStep) addReportControls(step1, null, problematicWrapper1);

      // Step 2: Ready to update (absorbs Announcement as an annotation).
      // Fixed icon (ICON_CHECK_CIRCLE) regardless of upcoming/done, same
      // reasoning as Step 1 above -- this step never shows
      // ICON_CLOCK_OUTLINE even while still upcoming, since Step 1 (or
      // Step 4, once queued) may already be showing a clock of their own
      // elsewhere in the same timeline. u.ready_at is only ever populated
      // while still "waiting" -- once ready, coordinator.py's own
      // _cache_timing_fields nulls it out along with remaining_seconds
      // (nothing left to count down to), so the DONE branch below can't
      // use it either. pending_install.announced_at, when it exists, is
      // the closest real fact to "when this became ready" (decide_action's
      // own design starts announcing on the very first tick that sees it,
      // provably the same instant) -- preferred over u.ready_since
      // (coordinator.py's own purely-derived wait_deadline/schedule-target
      // resolution, see _resolve_ready_since's own docstring) whenever
      // both exist, since announced_at is a recorded real event, not a
      // recomputation. u.ready_since is what fills in for a manual-only
      // entity (auto-install off, so never announced) that's already
      // ready -- both are still None for the rare genuine gap (an
      // always-blocked size, or a "Ready now" override recorded before
      // ready_since existed), where the raw iso is checked before calling
      // absoluteWhen (which would otherwise fall back to tr.dash) --
      // direct user feedback, 2026-08-13: an unknown time shows nothing at
      // all, not a "-" placeholder standing in for it. No separate
      // "Announced" annotation repeating the exact same value right
      // underneath it either way.
      // "skipped" checked first, its own distinct rendering entirely --
      // direct user feedback, 2026-08-13: this step used to fall straight
      // into the plain DONE branch below for a skipped entity too
      // (u.status is never "waiting" once skipped, see coordinator.py's
      // own _cache_skipped -- it bypasses staging entirely, this dialog's
      // own header text already gets this right via headerStateText, only
      // the timeline itself didn't), showing the exact same green
      // checkmark as a genuinely completed step -- reading as "this
      // succeeded" for an update the user explicitly declined.
      //
      // --primary-color, not --disabled-text-color (tried first, direct
      // user feedback, 2026-08-13: read as inactive/de-emphasized instead
      // of as the item's own actual current status) -- primary is what
      // every other "this is where this update currently stands" step
      // already uses throughout this method (Step 1 while waiting,
      // Auto-install while counting down, Installing while queued), and
      // skipped is exactly that: not a lesser fact, the current,
      // deliberate state of the whole item, same weight as any other
      // "active" step. Own icon (ICON_CANCEL) and own title
      // (tr.status_skipped, not group_ready) still keep it visually
      // distinct from those other active steps. Unskip moved here from
      // the footer (was its own separate ha-progress-button there before
      // this fix) -- same "the button belongs on the step it actually
      // unlocks" reasoning already applied to Force ready above.
      if (u.postponed_min_ha_version) {
        // Nothing here, Step 3b below already covers this entity's
        // current state. Neither the "ready, Install now" step nor the
        // "waiting, Force ready" one make sense while genuinely blocked on
        // a too-old HA Core, 2026-11-02: both offer an action that would
        // just fail again with the exact same error.
      } else if (u.status === "skipped") {
        const step = addStep("var(--primary-color)", ICON_CANCEL, tr.status_skipped, null);
        // Community content/report controls moved to Step 1 (see its own
        // comment, 2026-11-02). Unskip is this step's own, status-
        // specific action, the only thing still needed here.
        addAction(step, tr.dialog_unskip, async () => {
          await this._hass.callWS({ type: "update_manager/unskip", entity_id: entityId });
          await this._afterDialogAction(entityId);
        });
      } else if (u.status === "waiting") {
        const step = addStep(null, ICON_CHECK_CIRCLE, tr.group_ready, absoluteWhen(tr, u.ready_at, this._hass), { notEnabled: true });
        // Community content/report controls moved to Step 1 (see its own
        // comment, 2026-11-02). Force ready unlocks this step specifically
        // (skips straight to "ready"), not "Update available" above it.
        // Direct user feedback, 2026-08-12: the button belongs on the step
        // it actually unlocks.
        addAction(
          step,
          tr.dialog_force_ready,
          async () => {
            await this._hass.callWS({ type: "update_manager/force_ready", entity_id: entityId, to_version: u.latest_version });
            await this._afterDialogAction(entityId);
          },
          // filled, not accent -- tried accent first (reasoning: matches
          // "Open update"'s own use of it for the ready state's one
          // recommended action), direct user feedback, 2026-08-14: "te
          // prominent... het is een optionele actie, niet een actie die je
          // nu MOET ondernemen". Unlike Install (the actual point of the
          // whole dialog once ready), skipping the wait is a genuine
          // shortcut, never the expected default path -- accent (the
          // loudest real tier, ha-button.ts's own "loud" fill) overstates
          // that. filled (real, distinct middle tier, same real source) is
          // still visually a step above Cancel/Unskip/Report a known
          // issue's own plain -- enough to read as "the more inviting of
          // the two actions here", not "the one thing you're expected to
          // do".
          { appearance: "filled" }
        );
      } else {
        const readySince = (u.pending_install && u.pending_install.announced_at) || u.ready_since;
        addStep("var(--success-color)", ICON_CHECK_CIRCLE, tr.group_ready, readySince ? absoluteWhen(tr, readySince, this._hass) : null);
      }
    }

    // Step 3b: Postponed (needs a newer HA Core), shown before Step 3
    // below, not after, matching the natural order these actually happen
    // in. Its own, independent condition, not nested in Step 3: a
    // postponed entity has neither a real pending_install (deliberately
    // never created for this, see install_manager.py's own
    // self._postponed) nor a *meaningful* autoInstallProjected preview
    // (see Step 3's own comment on why that projection is shown with no
    // date while postponed). Shows the running Core version alongside the
    // required one, the required version alone doesn't say how far off
    // you actually are. No Cancel action here: there's no countdown to
    // interrupt, and update_manager/cancel_pending_install works by
    // recording self._cancelled[entity_id] = to_version, which suppresses
    // auto-install for that exact to_version until a newer one appears.
    // HA Core updating doesn't change to_version, so clicking it would
    // permanently break the dialog's own "becomes a normal update again"
    // promise.
    //
    // Suppressed for a native_auto_update entity (even though this can
    // genuinely still happen: that entity's own auto-install never
    // reaches here at all, see effective_auto_install_state's own hard
    // gate, but a manual Install click isn't gated on it, and that click
    // can itself fail with the exact same too-old-HA-Core error, see
    // websocket_api.py's own async_mark_postponed call). Found by code
    // review, 2026-11-03: both this step and Step 3c below used to render
    // unconditionally and independently, showing two contradictory
    // explanations ("blocked, waiting on HA Core" and "Home Assistant is
    // managing this on its own schedule") for the same entity at once.
    // Step 3c wins here: native_auto_update is the standing, structurally
    // important fact (it's still true regardless of this one past manual
    // attempt), while the postponement was only ever about that one
    // attempt, something Update Manager was never going to retry on its
    // own for this entity anyway.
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
        // Direct user feedback, 2026-11-02: this is a genuine "don't
        // auto-install this version at all" choice, same as the plain
        // projected-preview branch further down already offers, unlike
        // the Postponed step's own (deliberately removed) Cancel, this one
        // isn't about the HA Core requirement, it's about whether this
        // to_version should auto-install once that's no longer a blocker.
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
          // Not --primary-color/"active" while merely counting down to
          // execute_at (tried first, direct user feedback, 2026-08-14:
          // "Auto install is helemaal niet actief op dit moment. Hij is
          // gewoon ready. En we wachten op het auto install moment" --
          // primary is reserved for a step that matches the entity's own
          // *actual current status* right now, e.g. Step 1 while u.status
          // really is "waiting", Step 4 while the header really does say
          // "Installing" -- here the real status is still "ready" (see
          // headerStateText/the Ready to update step, both already say
          // so), and a scheduled future execute_at doesn't change that,
          // same as the not-yet-announced preview branch below it. Same
          // neutral/not-enabled treatment as that branch now, not a
          // separate, more prominent one just because this one happens to
          // have a real PendingAnnouncement instead of a projection --
          // both are equally "nothing happening yet".
          const step = addStep(
            done ? "var(--success-color)" : null,
            ICON_AUTO_DOWNLOAD,
            tr.dialog_timeline_auto_install,
            absoluteWhen(tr, u.pending_install.execute_at, this._hass),
            { notEnabled: !done }
          );
          // AI safety check outcome (direct user feedback, 2026-11-26):
          // only ever set once a real PendingAnnouncement exists (the
          // check only runs after EVENT_ANNOUNCED fires, see
          // install_manager.py's own _fire_announced), so this is the one
          // branch it can show up in. "passed"/"failed" don't remove the
          // step itself, the install still proceeds as scheduled either
          // way, unlike the "blocked" outcome (see the new step below,
          // where pending_install has already been cleared instead).
          // "failed" also has its own info button, same as "passed"
          // (direct user feedback, 2026-11-26: a real provider outage
          // left no way to tell what actually went wrong), *except* for
          // the two known, standard failure reasons (no release notes /
          // couldn't fetch them): direct user feedback, 2026-11-27, those
          // can just say what happened directly, right in the timeline,
          // no tap needed. ai_check_reason_code picks which (see
          // websocket_api.py's own comment); None means the generic
          // fallback label + info button, same as before.
          if (u.ai_check_result === "passed") {
            // ai_check_notable (direct user feedback, 2026-11-27): the
            // AI's own call on whether its reason actually adds anything
            // beyond this generic label, not just whether reason happens
            // to be set (it's always set, see ai_safety_check.py's own
            // AiSafetyCheckResult comment, kept for the debug log either
            // way).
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
        // Cancellable even here, before a real announcement/pending_install
        // exists yet -- direct user feedback (predates this method):
        // seeing "will update automatically" with no way to act on it read
        // as a real gap. install_manager.py's own async_cancel already
        // supports this (records the cancellation regardless of whether a
        // PendingAnnouncement exists yet), so only the to_version to send
        // needs picking -- u.latest_version, the same one this projection
        // is itself for.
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
      // New (direct user feedback, 2026-11-26): the branch above only ever
      // triggers while pending_install/autoInstallProjected are truthy,
      // and both are cleared/suppressed the moment a cancellation happens
      // (install_manager.py's own async_cancel; projectedAutoInstallTime's
      // own auto_install_cancelled check), so without this, Auto-install
      // simply vanished with no trace once cancelled, for a plain manual
      // Cancel click same as an AI-driven one. Reason-less for a manual
      // cancel (install_manager.py never passes one for that path), a
      // short explanation for an AI-driven one.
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

    // Step 4: Installing -- only while genuinely blocked by the Zigbee
    // network gate or the disruption-order tier gate, reachable either
    // straight from Ready to update (a manual install click) or from
    // Auto-install (its own timer firing into a blocked gate).
    if (isQueuedInRollout || isTierWaiting) {
      const step = addStep("var(--primary-color)", ICON_CLOCK_OUTLINE, tr.installing_section_title);
      addDetail(step, this._describeWaitingFor(tr, entityId, isQueuedInRollout, rolloutStatus, tierBlockingEntityId));
      addAction(step, tr.cancel_auto_install, async () => {
        await this._hass.callWS({ type: "update_manager/cancel_queued", entity_id: entityId });
        await this._afterDialogAction(entityId);
      });
    }

    // .last suppresses this step's own connecting line (see .step-line
    // CSS below) -- set after the fact, not known at the point each step
    // above was added (steps 3/4 are conditional, so which one ends up
    // last isn't fixed).
    steps[steps.length - 1].classList.add("last");

    // A done step's own line only stays colored if the step it actually
    // leads into also continues that same "real progress" story -- direct
    // user feedback, 2026-08-14: "Ready to update" showed a green line
    // right above a neutral, not-yet-active Auto-install step, implying
    // progress toward it that hasn't actually happened (the exact same
    // "active" vs "merely scheduled" mixup just fixed one step over, one
    // level removed). .not-enabled already marks every "nothing's
    // actually happening here yet" step consistently (Ready to update
    // while still waiting, Auto-install both while merely projected and
    // while genuinely counting down) -- done only wins when the very next
    // step isn't one of those. A one-pass look-ahead, not decided inside
    // addStep itself: which step ends up adjacent to which isn't known
    // there either, same reason .last above is applied after the fact.
    for (let i = 0; i < steps.length - 1; i++) {
      if (steps[i].classList.contains("done") && steps[i + 1].classList.contains("not-enabled")) {
        steps[i].classList.remove("done");
      }
    }

    return wrap;
  }

  // The .dialog-header/.dialog-header-info/.dialog-header-name skeleton
  // shared by _openDetailDialog's own two header branches (a real entity,
  // or one that no longer exists at all), which used to hand-build the
  // same four elements independently. Each branch builds its own
  // stateBadgeEl/statusBadgeEl fully configured (logo/classList, or
  // textContent/type/click-listener) before calling this, since that part
  // genuinely differs between the two.
  // identityEl (optional, only the real-entity branch below ever builds
  // one): sits between the name and the status badge, see
  // _buildDeviceIdentityLine's own top comment for what it shows and why.
  // Returns the info column itself, not void -- a device-identity line
  // that only resolves after this header is already built (see
  // _openDetailDialog's own deviceIdentity call site) needs somewhere to
  // insert itself in place later, found live, 2026-12-17: reopening the
  // whole dialog for that instead, as this used to, fired a visible
  // *second* full open whenever _resolveDeviceIdentity's cache was still
  // cold for the clicked entity, confirmed via a live Safari Web Inspector
  // trace on an iPhone 15 Pro (a stack trace straight into that resolver's
  // own settle() callback).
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

  // skipScrollSave: only the older-history backfill's own reopen (further
  // down) passes true -- that reopen fires moments after the dialog's
  // first-ever render this session, often before the scroll-to-default-
  // card logic below has even run yet (see defaultExpandedCardEl's own
  // comment), so saving "whatever's currently scrolled" right now would
  // capture a stale near-top position and make this reopen wrongly treat
  // that as a real remembered position to restore, instead of letting the
  // same scroll-to-card decision run again cleanly. Found live, 2026-12-17,
  // direct user feedback: the dialog sometimes landed back at the top
  // instead of on the right History item, exactly this reopen's doing.
  _openDetailDialog(entityId, historyEntry = null, communityOverride = null, skipScrollSave = false, skipInstallingRedirect = false) {
    // While an update is actually installing, HA's own more-info dialog
    // already has the real thing (a live progress bar, a real percentage)
    // -- direct user feedback, 2026-08-01: "als hij installing is wil ik
    // niet onze dialog tonen maar direct die van ha waarin de progress
    // zichtbaar is". Only for the entity's own live pending view
    // (!historyEntry) -- a History row is always a *past*, already-
    // completed install, irrelevant to whatever this same entity might be
    // doing right now. See _updateDialogProgress's own matching guard for
    // the case an install starts while this dialog is already open.
    //
    // skipInstallingRedirect: _afterDialogAction's own justCompletedInstall
    // passes true here -- that caller already knows the install just
    // finished (installed_version itself changing is what triggered this
    // rebuild), so a still-stale in_progress reading here must not bounce
    // this straight back into HA's more-info dialog.
    if (!historyEntry && !skipInstallingRedirect && updateIsInstalling(entityState(this._hass, entityId))) {
      this._openMoreInfo(entityId);
      return;
    }
    // This dialog is genuinely being (re)shown now, so any earlier "Open
    // update" handoff (see that flag's own comment) is resolved -- past
    // this point, _updateDialogProgress's own redirect is relevant again
    // if a fresh install starts while this rebuilt dialog is the one
    // actually showing.
    this._dialogHandoffActive = false;
    const tr = this._tr;
    const dialog = this._dialogEl;
    // Read before anything below touches the dialog -- distinguishes a
    // genuine fresh open (push a history entry so the Android back button/
    // Companion App closes this instead of leaving the panel entirely, see
    // this._popstateListener) from a same-entity rebuild while it's
    // already open (_afterDialogAction, a live-verdict disagreement, the
    // Spook/device-identity/community-verdict reopens below), which must
    // not push a second entry.
    const wasAlreadyOpen = dialog.open;
    // Each entity/History-entry gets its own remembered scroll position
    // now (this._dialogScrollPositions), not just "restore it for a
    // same-entity rebuild, reset to the top for anything else" -- direct
    // user feedback, 2026-10-10, after that narrower approach still
    // visibly flashed the *previous* dialog's own position for a moment
    // before snapping to the top when switching quickly between two
    // entities, and the actual question that led here: why not let each
    // one just remember its own position instead. Saved under whatever
    // was showing before this call, if the dialog was already open --
    // covers both a same-entity rebuild (_afterDialogAction, a live-
    // verdict disagreement, see their own comments: saves then
    // immediately reads its own position straight back, a no-op net
    // change) and switching straight to a different entity/entry without
    // closing first (the "closed" listener, _ensureShell's own, never
    // fires for that, only a real close does).
    if (!skipScrollSave) this._saveDialogScrollPosition();
    const dialogScrollKey = this._dialogScrollKey(entityId, historyEntry);
    const restoreScrollTop = this._dialogScrollPositions.get(dialogScrollKey) || 0;
    // Tracks which entity the dialog is currently showing -- lets an
    // in-flight release-notes fetch (see below) recognize itself as stale
    // if the dialog closes or gets reopened for a different entity before
    // it resolves.
    this._dialogEntityId = entityId;
    this._dialogHistoryEntry = historyEntry;
    // Bumped on every single call to this method, including a same-entity
    // reopen -- found live, 2026-12-02: _resolveDeviceIdentity/
    // _resolveSpookBlueprintInfo below both reopen this exact dialog for
    // this exact entityId once their own backend call resolves (the only
    // way either has to patch a brand-new header/menu item in), and the
    // entityId-only check above never caught that a newer render for the
    // *same* entity had since replaced this one's own body/loader/
    // releaseNotesAnchor elements out from under it -- the still-in-flight
    // release-notes fetch then kept writing into a detached tree once it
    // finally resolved, invisible, while the spinner the user actually saw
    // (the newer render's own) never got removed by anything.
    this._dialogRenderGeneration = (this._dialogRenderGeneration || 0) + 1;
    const myRenderGeneration = this._dialogRenderGeneration;
    // Shared by every async fetch this method kicks off (release notes,
    // verdict_for_version, github_link_status) instead of each repeating
    // the same staleness check inline.
    const isDialogStale = () => this._dialogEntityId !== entityId || this._dialogRenderGeneration !== myRenderGeneration;
    // Live-updated by _updateDialogProgress (see set hass) as real
    // state_changed pushes stream in, exactly like more-info-update.ts's
    // own reactive stateObj -- not something this one-shot render call
    // itself keeps current. No `|| null` fallback: entityState() returns a
    // genuine `undefined` for an entity that's already gone at open time,
    // but coercing that to `null` made _updateDialogProgress's own
    // `this._dialogLastState !== undefined` guard (meant only to catch a
    // live entity vanishing after the dialog opened, e.g. a rename via
    // HA's own more-info dialog) fire anyway, since `null !== undefined`,
    // closing the dialog right back out for an entity that was never
    // there to begin with. Plain `undefined` matches entityState()'s own
    // return, so a still-missing entity reads `state ===
    // this._dialogLastState` (both undefined) and stays open, as it
    // should for a purely historical entry.
    this._dialogLastState = entityState(this._hass, entityId);
    this._dialogActionButtons = [];
    dialog.innerHTML = "";
    // A slotted span (slot="headerTitle"), not the plain dialog.headerTitle
    // string property, found live, 2026-11-05, compared directly against
    // HA's own real more-info dialog (ha-more-info-dialog.ts's own
    // slot="headerTitle" span): ha-adaptive-dialog's own bare-string path
    // renders a <span slot="title"> with no overflow/text-overflow of its
    // own (only ha-dialog-header's .header-content, the flex *column*
    // wrapper around it, sets those, which has no real effect on its own
    // block children), so a long title just got hard-clipped, no visible
    // "...". ha-more-info-dialog's own .title p rule (min-width: 0; width:
    // 100%; overflow: hidden; text-overflow: ellipsis) is the one that
    // actually produces the ellipsis seen in HA's own real dialog, mirrored
    // here via .dialog-title instead.
    const titleSpan = document.createElement("span");
    titleSpan.className = "dialog-title";
    titleSpan.slot = "headerTitle";
    titleSpan.textContent = friendlyEntityName(this._hass, entityId);
    dialog.appendChild(titleSpan);

    const body = document.createElement("div");
    body.className = "dialog-content";

    const state = entityState(this._hass, entityId);
    const u = this._updates.find((x) => x.entity_id === entityId);
    // Named once, used at both spots that gate the pending-update block
    // (body content and its own action buttons). Simplified, direct user
    // feedback, 2026-11-25: this used to also require !historyEntry,
    // hiding this section whenever the dialog was opened for one specific
    // History entry, even when the entity also genuinely had a current,
    // unrelated pending update. Two different things to decide ("which
    // History card auto-expands" vs. "is there a pending update to show
    // at all") tangled into one flag. The embedded History section below
    // already auto-expands the right card on its own (defaultExpandIndex,
    // matched by historyEntry), independent of this, so dropping
    // !historyEntry here just means the dialog always looks the same
    // regardless of which row was clicked to open it, same as the
    // Updates tab's own row always would.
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
    // about's own destination is fixed and never depends on the backend
    // call below, so it's set the moment the cheap, synchronous
    // _looksLikeSpookEntity check alone says yes. The menu then always
    // renders with at least this one item for a genuine Spook blueprint
    // entity, even before (or if) the backend call below ever resolves.
    // Previously waited on spookInfo too, same as repository/automations
    // still do: confirmed live, 2026-11-08, that left the whole menu
    // (About included) simply missing whenever that call failed (the
    // backend not yet deployed/restarted, say), worse than showing one
    // useful item with nothing to patch in yet.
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
      // A filtered dashboard with nothing to show isn't useful, the
      // native Blueprints page instead, search-prefilled with this
      // blueprint's own name (confirmed live, the same friendly_name
      // Spook itself sets, see this entity's own entity_picture comment
      // above) so this still lands on roughly just this one, not an
      // unrelated full list.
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
    // Patches the header's own identity line in place once this resolves
    // late, rather than reopening (rebuilding) the whole dialog the way
    // this used to -- found live, 2026-12-17, same fix already applied to
    // the header's own logo check right below (see applyResolvedLogo's
    // own comment): a History open (which, unlike the Updates tab, has no
    // guarantee this was warmed ahead of time for every single entity
    // involved, only a staggered best-effort -- see _loadAll's own
    // comment) visibly flickered, the entire dialog wiped and rebuilt,
    // just to patch in one line of text. onDeviceIdentityResolved itself
    // is only assigned below, once headerInfo/headerName/stateValue exist
    // (the real-entity branch further down) -- this resolver can settle
    // at any point after this call, including before that assignment
    // ever runs, so it reads through this indirection rather than closing
    // over variables that don't exist yet.
    let onDeviceIdentityResolved = null;
    const deviceIdentity = _resolveDeviceIdentity(this._hass, entityId, (resolvedIdentity) => {
      if (isDialogStale() || !onDeviceIdentityResolved) return;
      onDeviceIdentityResolved(resolvedIdentity);
    });
    let marketplaceInfo = null;
    // null until known, see maybeShowMarketplaceDownloads's own comment
    // right below -- direct user feedback, 2026-12-27: once a GitHub
    // account is linked, the per-version download counts embedded in the
    // notes themselves (websocket_api.py's own _release_meta_line) take
    // over, so this repo-wide Marketplace figure is a linked account's own
    // less precise duplicate, not an addition to show alongside it.
    let githubLinked = null;
    // Both assigned later, once the menu/release-notes section below is
    // built, and read by the resolve callback right below, which only
    // runs later still (after this whole synchronous dialog build has
    // finished), so both are guaranteed to already hold their real
    // elements whenever that callback fires.
    let issuesMenuItemEl = null;
    let liveReleaseNotesHeading = null;
    // Computed once, here, rather than inline at each of the two spots
    // that need it below: both must agree on the exact same answer for
    // the exact same version, see _isPrereleaseVersion's own comment for
    // why a pre-release is excluded from the download count at all.
    // Guarded by showPendingUpdate the same way effectiveTrustedVote
    // below already is -- found live, 2026-12-02, same bug class as that
    // one's own 2026-08-09 fix: u is undefined for the overwhelmingly
    // common History-entry case, and this line threw synchronously for
    // every one of them, before dialog.open was ever reached -- no
    // History dialog could open at all. Both of this value's own
    // downstream uses already live inside code that only ever runs once
    // showPendingUpdate is true, so false is never actually acted on for
    // a historyEntry-only open -- it only needs to not throw here.
    const toVersionIsPrerelease = showPendingUpdate && _isPrereleaseVersion(u.latest_version);
    // Only worth asking for a confirmed Marketplace repository, re-derived
    // from the device's own configuration_url (via repoLinks above) so a
    // legacy-HACS-custom-repo/Core/OS/Supervisor-add-on entity never
    // triggers a network request for a stat it can't have.
    if (repoLinks.configuration && repoLinks.configuration.marketplace) {
      const parsedForInfo = _parseGithubReleaseUrl(releaseUrlForRepo);
      if (parsedForInfo) {
        // Shared by both async resolutions below (marketplaceInfo and
        // githubLinked race each other; either can settle last) -- only
        // actually applies the pill once both are in: a linked account
        // suppresses it entirely (see githubLinked's own comment above),
        // so showing it the instant marketplaceInfo alone resolves, then
        // having to hide it again a moment later once githubLinked
        // catches up, would read as the count flickering in and out for
        // no reason.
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
          // A failed fetch (status undefined, the .catch below) must not
          // permanently hide this pill -- fails open to "not linked",
          // today's own behavior before this check existed, rather than
          // a transient network blip silently suppressing it forever.
          githubLinked = !!status && status.status === "linked";
          maybeShowMarketplaceDownloads();
        };
        this._hass.callWS({ type: "update_manager/github_link_status" }).then(onLinkStatusSettled, () => onLinkStatusSettled(undefined));
      }
    }

    // Hoisted here, 2026-08-10, so a queued entity's own dialog explains
    // what it's waiting for and offers a way to leave the queue, going
    // back to ready, instead of just a plain, uninformative status alert
    // (see below). A queued entity's own staging status is
    // already "ready" (rollout_manager.py's own pacing is a completely
    // separate gate, see _buildUpdatesList's own force-include comment) --
    // statusText/timerBadge below have no rollout awareness of their own
    // (correct for the list row/pill, which already gets this from
    // _buildInstallingCard's own separate handling), so without this the
    // dialog fell straight through to a plain "Ready to update" alert, no
    // explanation of what it's actually waiting for and no way to leave
    // the queue.
    const rolloutStatus = showPendingUpdate ? this._rolloutStatusFor(entityId) : null;
    const isQueuedInRollout = !!(rolloutStatus && rolloutStatus.status === "queued");
    // Same underlying question as isQueuedInRollout above, same "same
    // scalable principle" answer -- see this._tierWaiting's own comment
    // (install_tiers.py's disruption-order gate, entirely separate from
    // the Zigbee-network one): this entity's own staging status is
    // "ready" here too, so it needs the exact same dialog treatment
    // (explains what it's waiting for, "Open update" stays clickable as a
    // deliberate override, see that button's own comment) -- just no
    // Cancel equivalent, since tier-blocking is a live, continuously
    // re-evaluated gate, not a queue position to leave.
    const isTierWaiting = !!(showPendingUpdate && this._tierWaiting.has(entityId));

    // Hoisted above the header, direct user feedback 2026-07-29: the
    // header's own brief .state value always shows the plain status
    // (ready/waiting/skipped) regardless of what the alert below
    // says -- it's the one place answering "which group is this filed
    // under", not something to hide just because the alert repeats the
    // same word. `heldBackByCommunity` is still used to gate the plain
    // status alert (and Cancel inside it, see below): a real community
    // block means auto-install genuinely won't run, so "ready"/"will
    // update automatically at X" would be flatly false regardless of
    // which staging status this happens to be in right now -- not just
    // "ready" specifically (found by a follow-up screenshot, 2026-07-29:
    // a "waiting" entity with a projected auto-install time and a
    // negative vote showed both "will update automatically" *and* "held
    // back" side by side, and a Cancel button for an install that was
    // never actually going to run).
    // communityOverride, once the Community section's own live fetch is in
    // (see this method's own doc comment above), replaces the coordinator's
    // stale cache values below -- effectiveTrustedVote is what actually
    // drives heldBackByCommunity itself. Guarded by showPendingUpdate the
    // same way communityProblematicCount below already is, not just
    // `u.trusted_vote` directly -- found live, 2026-08-09: `u` is
    // undefined for the overwhelmingly common History-entry case (an
    // already-installed entity with no *current* pending update to match
    // in this._updates), and this line threw synchronously for every one
    // of them, before dialog.open was ever reached -- no History dialog
    // could open at all.
    const effectiveTrustedVote = communityOverride ? communityOverride.trusted_vote : showPendingUpdate ? u.trusted_vote : undefined;
    // Same shape as effectiveTrustedVote just above -- coordinator.py's own
    // cache already carries this (community_verdict.py's own
    // peek_cached_trusted_vote), same as trusted_vote itself. Needed so the
    // timeline's own merged verdict sentence (communityVerdictLines) can
    // name a trusted voter by @username, not just say "healthy"/"problematic".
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
    // Same no-cached-fallback shape as communityOtherJumps just above --
    // only ever known once the live fetch resolves. Used so the timeline's
    // own community-verdict line (see addCommunityDetail) can say "You
    // reported..." instead of a generic "1 person reported..." when that
    // one person is the viewer -- direct user feedback, 2026-08-19: it
    // showed the anonymous count right next to a correctly "you"-aware
    // confirmation elsewhere in the same dialog, reading as if they
    // disagreed about the same fact.
    const communityMyVerdict = communityOverride ? communityOverride.my_verdict : undefined;
    // Same no-cached-fallback shape again -- feeds the timeline's own
    // reasons list and "your own reason" detail (addCommunityDetail),
    // moved there from the old standalone Community section, 2026-08-19.
    const communityProblematicReasons = communityOverride ? communityOverride.problematic_reasons || [] : [];
    const communityMyReason = communityOverride ? communityOverride.my_reason : undefined;
    // Gates the timeline's own report-controls form (addReportControls) --
    // same "never offer a report action that would always fail" gate the
    // old _buildReportButton widget used, just no longer tied to a
    // visible widget of its own. Seeded from _communityIdentifiableCache
    // when already warm (see that cache's own comment for why this one
    // fact, unlike the rest of communityOverride, is safe to reuse across
    // opens) -- direct user feedback, 2026-12-17: without this, the
    // report button never existed on the very first render at all (every
    // other field below has a cached fallback to show first and correct
    // in place later; this one had nothing, so it visibly popped into
    // existence once the live fetch further down resolved, instead of
    // just updating in place like the rest). Still re-confirmed by that
    // same live fetch regardless -- this is only ever a head start on the
    // first render, never a replacement for it.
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
    // isQueuedInRollout/isTierWaiting checked first: u.status itself is
    // still "ready" for a queued/tier-blocked entity (the real staging
    // verdict, unaffected by a rollout gate it hasn't even reached yet),
    // so falling through to status_ready would say "Ready to update" right
    // above a timeline whose own active step already says "Installing"
    // (installing_section_title -- also this entity's own section name on
    // the Updates tab, see _buildInstallingCard's own docstring: "Installing"
    // deliberately covers queued/blocked entities too, not just a real
    // install in progress) -- direct user feedback, 2026-08-12: the two
    // disagreeing read as a real inconsistency, not two true statements.
    // Matching installing_section_title here instead of inventing a third
    // "Waiting to update" wording keeps every surface (list section,
    // dialog header, timeline step) using the exact same word for this
    // exact state.
    const headerStateText = showPendingUpdate
      ? isQueuedInRollout || isTierWaiting
        ? tr.installing_section_title
        : (u.status === "waiting" ? tr.status_waiting_short : tr[`status_${u.status}`]) || u.status
      : null;

    // A plain state-badge + our own name/status text, not state-info
    // (which this used until now), direct user feedback, 2026-11-05:
    // state-info forces its own name onto one single ellipsized line (its
    // own real .name CSS, confirmed against its real source, state-info.ts:
    // white-space: nowrap; overflow: hidden; text-overflow: ellipsis, no
    // ::part or CSS custom property exposed to override it from outside),
    // so a long device name here always got cut off, no way to let it wrap
    // instead short of dropping the component entirely. Shown whenever the
    // entity still exists at all, even for a purely historical entry
    // (opened from the History tab) with no currently pending update,
    // this reflects the entity's real current state, not just whatever
    // Update Manager still happens to be tracking; the status line below
    // only applies when there's an actual pending update, though.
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
      // Patches stateBadge directly once a check below resolves late,
      // rather than reopening (rebuilding) the whole dialog the way this
      // used to -- found live, 2026-12-17, direct user feedback: a
      // History open (which, unlike the Updates tab, never has anything
      // else warming this exact check ahead of time) visibly flickered,
      // the entire dialog wiped and rebuilt from scratch, just to patch
      // in a logo check this minor. The resolved URL only ever changes
      // this one element; there was never a need to rebuild anything
      // around it.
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

      // The status (e.g. "Ready to update"), not available_since (how long
      // ago the update appeared), direct user feedback, 2026-11-05: moved
      // into this same subtitle spot, replacing the separate right-aligned
      // .state column entirely rather than showing both. A real ha-badge
      // now (direct user feedback the same day, a further revision), not a
      // plain secondary-text line, HA's own small rounded-pill component for
      // exactly this (confirmed against its real source, ha-badge.ts), fully
      // themeable from outside via its own real exposed custom properties
      // (--ha-badge-size et al, no shadow-DOM-encapsulation fight the way
      // state-info's own name truncation was). Shown whenever the entity
      // still exists at all (same `state` guard as the name/icon above it),
      // not just when showPendingUpdate, direct user feedback, 2026-11-05:
      // the History dialog (a purely historical entry, u falsy or
      // historyEntry set) had no badge at all before this, the simple
      // "Up to date"/"Update available" pair below reads `u` (Update
      // Manager's own tracking), not the entity's own raw state.state. A
      // postponed/held-back entity that this project's own "hide
      // postponed" feature has set skipped_version == latest_version on
      // (so HA Core's own default updates-available count doesn't nag
      // about something that can't install yet) reports state=off by HA
      // Core's own real, documented skip semantics (confirmed against its
      // real source, same one latestVersionIsSkipped above already
      // accounts for), even though there's a real, currently-tracked
      // pending version. `u` is never fooled by that; it's this project's
      // own independent, authoritative "is anything actually pending
      // right now" signal everywhere else in this panel. state.state ===
      // "on" is kept only as a fallback for the one case `u` can't cover:
      // an entity genuinely not tracked in this._updates at all (not
      // supposed to happen, kept defensive rather than assumed).
      const stateValue = document.createElement("ha-badge");
      stateValue.className = "dialog-header-status";
      const hasPendingUpdate = !!u || state.state === "on";
      // No longer ever clickable, direct user feedback, 2026-11-25: back
      // when showPendingUpdate could be false for an entity that still
      // genuinely had a pending update (hidden purely because this was
      // opened via a specific History entry), this badge was the one way
      // to actually get to it. Now that showPendingUpdate is simply `!!u`,
      // that case can't happen any more. Whenever there's something
      // pending, this section is already showing it, nowhere left to
      // navigate to from here.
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

    // A purely historical entity (no pending update at all) no longer gets
    // a top-level community section here -- voting now lives inside each of
    // its own History entries below instead (see the entries.forEach loop
    // further down), consistently, whether or not something's pending.

    // showPendingUpdate (`!!u`): whenever the entity genuinely has a
    // pending update, this section shows it, regardless of which row was
    // actually clicked to open this dialog (an entity's own row, a
    // rollout-queue entry, or a specific History entry). The embedded
    // History section further down (its own defaultExpandIndex) is what
    // actually responds to a specific historyEntry, by auto-expanding
    // the matching card, entirely independent of this section.
    if (showPendingUpdate) {
      // No progress bar of our own here anymore (see "Open update",
      // 2026-07-29): live install progress now lives entirely in HA's own
      // more-info dialog, reached via that button below, instead of being
      // mirrored here too.

      // The entity's own "title" attribute (e.g. "Frontend") used to be
      // shown here as its own heading, matching more-info-update.ts --
      // removed, direct user feedback, 2026-08-14: only some entities
      // report this attribute at all, so it showed up inconsistently
      // (present above the timeline for some updates, absent for others)
      // with no equivalent to fall back on for the rest.

      // The whole alert stack (statusAlert/readyAlert/heldBackAlert) this
      // comment block used to introduce is now one timeline instead (see
      // _buildTimeline's own docstring) -- kept the exact same
      // communityProblematicCount/heldBackByCommunity/isQueuedInRollout/
      // isTierWaiting facts, hoisted above the header, just handed to that
      // method instead of driving alert construction directly here.
      // Announced/expected-to-be-announced is no longer its own fact row --
      // absorbed into the Ready to update step itself. Current/latest
      // version + size (formerly a buildKeyValueRows fact table here too)
      // are now the Update available step's own detail line instead --
      // direct user feedback, 2026-08-12: that table only ever restated
      // what the timeline already showed a few pixels above it (see
      // _buildTimeline's own docstring).
      //
      // Corrects effectiveTrustedVote/the timeline's own community content
      // in place -- but only once live data (the verdict_for_version fetch
      // just below, or a vote cast in the timeline's own report-controls
      // form) actually disagrees with what this exact dialog was built
      // with, avoiding a rebuild on every routine open where the two
      // already agree. problematic_reasons/other_jumps/identifiable have
      // no cached fallback at all (see communityOtherJumps's own comment
      // above), so any change in those always counts as a disagreement
      // worth rebuilding for, not just a changed count.
      // Holds the timeline's own current DOM element, reassigned every
      // time applyLiveVerdict below patches it in place -- declared here
      // (not just inside _buildTimeline's own call further down) since
      // applyLiveVerdict's closure needs to reference whichever element is
      // currently live, including a second, later correction (e.g. a vote
      // cast in the timeline's own report-controls form, after an earlier
      // verdict_for_version correction already replaced the original one).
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
          // Revising an already-problematic vote's own category/notes/link
          // keeps every field above identical (same verdict, same counts,
          // same list lengths) -- found by review, 2026-12-06: without this,
          // that edit silently skipped the rebuild below, leaving the
          // timeline's own "Your reason" line stuck on the pre-edit text
          // until the dialog was closed and reopened.
          JSON.stringify(live.my_reason || null) !== JSON.stringify(communityMyReason || null) ||
          !!live.identifiable !== communityIdentifiable;
        if (!changed) return;
        // Patches just the timeline (and, if it exists, the Open-update
        // button's own accent -- see heldBackByCommunity's own comment on
        // that button below) in place, instead of the full
        // _openDetailDialog rebuild this used to do -- found live,
        // 2026-12-17: a visible pop-in shortly after opening the dialog.
        // A disagreement here is actually common, not a rare edge case:
        // other_jumps/problematic_reasons/my_reason have no cached
        // fallback at all (see communityOtherJumps's own comment above),
        // so any entity that genuinely has one of those disagreed on
        // every single open, and the full rebuild this replaces visibly
        // snapped the timeline/button right after the dialog had just
        // finished opening -- same class of jump already fixed for
        // marketplaceInfo's own resolve callback above, same fix applied
        // here.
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
      // Community verdict data for this exact pending jump: other_jumps,
      // problematic_reasons and my_reason have no cached fallback at all
      // (only this live fetch ever knows them), so the timeline above
      // first renders with whatever's already known (the coordinator's own
      // cached counts/trusted_vote, no reasons/other-jumps/my_reason yet)
      // and corrects itself via applyLiveVerdict once this resolves, the
      // same mechanism the old _buildReportButton widget used before it
      // was retired in favor of putting this content and its own action
      // together directly in the timeline, 2026-08-19, direct user
      // feedback, rather than split across two separate spots in the
      // dialog.
      //
      // Only on the very first render (communityOverride still null) --
      // found by review, 2026-08-19: a dialog reopened with a fresh,
      // already-known communityOverride (Skip/Unskip/Force ready,
      // _afterDialogAction's own reopen) never needs to ask again, it
      // already carries the live answer it needs.
      //
      // Deliberately an uncached fetch every single time this guard lets
      // it through (_fetchCommunityVerdict, see that function's own
      // comment for why: a vote can genuinely change between two dialog
      // opens) -- applyLiveVerdict itself used to always follow this with
      // a full _openDetailDialog rebuild whenever the answer disagreed,
      // which (see that method's own comment, 2026-12-17) turned out to
      // be the common case, not rare, and visibly snapped the timeline/
      // Open-update button right after the dialog had just opened.
      // applyLiveVerdict now patches just those two spots in place
      // instead -- this fetch itself is unchanged, only what happens once
      // it resolves.
      if (!communityOverride && u.latest_version && u.installed_version) {
        _fetchCommunityVerdict(this._hass, entityId, u.latest_version).then((live) => {
          if (isDialogStale() || !live) return;
          applyLiveVerdict(live);
        });
      }

      // Shown once this entity has crossed rollout_manager.py's own
      // _STUCK_THRESHOLD (see this._stuck's own comment) -- direct user
      // feedback: "We zijn de update manager, dat betekent dat we de
      // gebruiker moeten helpen". Icon is the same wrench the row/Repairs
      // already use, via ha-alert's own real icon slot (not a hack --
      // ha-alert's own source has <slot name="icon"> for exactly this).
      // Action lives in the alert itself (ha-alert's own action slot too),
      // not the footer among Skip/Cancel/Close -- that disconnected the
      // action from its own explanation. Deliberately
      // not called "Skip" -- that already exists and means something else
      // (stop suggesting this version); this doesn't cancel the install,
      // which may still finish on its own, it only stops this entity from
      // holding anything else back (see RolloutManager.async_stop_waiting_for's
      // own docstring).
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

      // Not rendered here -- moved into the Release notes section below
      // (appendReleaseNotesSection), 2026-08-01, direct user feedback:
      // "Read release announcement" read oddly once the actual notes were
      // sitting right above it, and when there were no notes, the link
      // ended up among the plain details instead of under its own
      // "Release notes" heading. Kept
      // here only as the plain attribute read.
      //
      // u.release_url (coordinator.py's own cache, via update_manager/updates),
      // not state.attributes.release_url directly, 2026-08-07: for a Core
      // update specifically, the entity's own native release_url is a real
      // bug (always "https://www.home-assistant.io/latest-release-notes/",
      // never version-specific, see hacs_identity.py's own
      // corrected_release_url docstring) -- the backend already corrects
      // this once, for every entity, so the frontend just uses that instead
      // of re-reading (and getting wrong) the raw attribute itself.
      const releaseUrl = u.release_url;

      // Release notes -- get_release_notes (services.py), see this
      // section's own call site further down for why this dialog defers to
      // that one real pipeline entirely now, instead of fetching/choosing
      // a source itself. The `<hr>` + markdown block is only ever appended
      // once real content is in hand -- not upfront, so a reply with
      // nothing to show never leaves a bare `<hr>` with nothing under it.
      // An anchor, placed right here synchronously, so appendReleaseNotes
      // below can always insert *before* the History section further down
      // (also appended synchronously, right after this whole block) no
      // matter how long the actual fetch takes -- direct user feedback,
      // 2026-08-01, seen on a real browser_mod pending update: a plain
      // trailing body.appendChild landed release notes after History
      // instead, since History's own synchronous append always finished
      // first whenever the notes took a moment longer to resolve.
      // A separate, earlier anchor than releaseNotesAnchor below, so a
      // message alert always lands above the notes content, regardless of
      // where in the DOM each one happens to get inserted.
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
      // notes may be null/empty here -- releaseUrl alone is still reason
      // enough to show the section, just with only the link in it. Never
      // called at all when both are empty, same "no empty section"
      // treatment as before -- unrelated to the timeline's own report
      // controls now (see addReportControls), which no longer depend on
      // this section existing at all. messages are no longer handled here
      // (see insertReleaseNotesMessages above) -- the one caller below
      // reads them off the same service response notes itself came from.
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
          // _display, not the raw installed_version/latest_version --
          // found live, 2026-12-17 (Scrypted): a known add-on's own raw
          // version still carries its Docker-image-tag suffix ("v0.150.0-
          // noble-full"), which this section's own heading showed
          // verbatim even though every other version-jump display
          // already uses the stripped _display pair (coordinator.py's own
          // _addon_display_versions) -- always a safe, real pair here too
          // (unchanged from raw for anything not a known add-on), and
          // also what the compiled GitHub notes' own headings actually
          // look like, so this fixes trimming/matching for this section
          // the same way, not just the heading text.
          u.installed_version_display,
          u.latest_version_display,
          linkUrl,
          // githubLinked === false, not just truthy marketplaceInfo --
          // see maybeShowMarketplaceDownloads's own comment above: a
          // linked account suppresses this pill in favor of the
          // per-version counts embedded in the notes themselves. Almost
          // always still null at this exact synchronous point either way
          // (the fetch above hasn't resolved yet), same as marketplaceInfo
          // itself usually is here -- that async callback's own
          // maybeShowMarketplaceDownloads call is what actually applies
          // this once both are genuinely known.
          !toVersionIsPrerelease && githubLinked === false && marketplaceInfo && marketplaceInfo.downloads,
          timelineImmediatelyAboveReleaseNotes
        );
      };
      // One single call for everything this section needs (content,
      // messages, and the correct link -- Core's own announcement override
      // included, see services.py's own final_release_url), not three
      // separately-maintained fetch/priority/fallback paths of our own:
      // get_release_notes (services.py) already does GitHub-first-then-
      // native-fallback, trimming, the embedded-upstream-release addendum,
      // and the Core-announcement link override, all server-side -- the
      // exact same pipeline automations and the AI safety check already
      // use, so "what this dialog shows" and "what that service returns"
      // can never drift apart again (services.py's own module docstring
      // requires exactly this). release_notes_cache.py/
      // release_notes_prefetch.py already ran this exact call in the
      // background the moment this update first became pending, so this is
      // very often an instant, in-memory hit, not a live fetch at all --
      // added 2026-12-16 so opening the dialog never has to wait on it.
      // Includes installed_version, not just latest_version -- found by
      // code review: get_release_notes (services.py) compiles its range
      // from the entity's *current* installed_version, read server-side,
      // not a value this cache key otherwise pins down. Without it, a
      // second dialog open later in the same session, after
      // installed_version has since changed while latest_version stayed
      // the same, would wrongly serve back notes compiled for the old
      // range. Every sibling key in this file already includes its own
      // from-version component for the exact same reason.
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

    // The default install_log page (see _loadAll) only carries recent
    // entries plus each entity's own per-entity floor -- opening this
    // dialog the normal way (no historyEntry, just an entity's row
    // clicked) used to silently show that partial slice with no
    // indication more history existed (found by code review, 2026-08-18).
    // Backfilling in the background on every open, not just reactively for
    // a specific missing historyEntry (see defaultExpandIndex below),
    // keeps this section always complete once it resolves -- this fetch
    // only ever happens once per panel session, guarded by
    // _installLogOlderLoaded, so opening a dialog is not a repeated cost.
    //
    // Reopens only once _installLogOlderLoaded has actually become true --
    // found live, 2026-08-19 (a real, permanent page freeze, reproduced and
    // root-caused via the browser's own debugger, not this project's usual
    // "direct user feedback" wording since no console error was ever
    // printed): _loadOlderHistory's own fetch can fail (its own try/catch
    // swallows the error, "best-effort", see that method's own comment),
    // in which case _installLogOlderLoaded never becomes true -- but this
    // callback used to reopen unconditionally regardless, and the reopened
    // _openDetailDialog would see the exact same still-false flag and
    // immediately re-trigger another _loadOlderHistory/reopen round, with
    // nothing anywhere to ever stop it: a permanent, page-freezing loop
    // out of a single failed fetch, no external re-trigger needed to keep
    // it going once started. Checking the flag here means a failure is
    // simply a silent no-op (same as the "Show older history" button's own
    // "best-effort" contract already promises) instead of an infinite retry.
    if (!this._installLogOlderLoaded) {
      this._loadOlderHistory().then(() => {
        if (!isDialogStale() && this._installLogOlderLoaded) this._openDetailDialog(entityId, historyEntry, communityOverride, true);
      });
    }

    // entries (History entries for this entity) and repoLinks (its own
    // Marketplace/Repository/Issues links) are both computed once, up near
    // the top of this method now, see their own comments there.

    // The header's own "Marketplace/Repository/Issues" menu, direct user
    // feedback, 2026-11-05: HA's own native more-info dialog already has a
    // Repository/Issue tracker menu for a HACS/Marketplace entity (its own
    // ⋮ button), this is the same convenience on our own dialog, plus a
    // link back to this exact repo's own Marketplace page (which the
    // native dialog doesn't offer at all). Lives here, not inside the
    // showPendingUpdate block above, specifically so a History-only dialog
    // (no current pending update, u is undefined) still gets one, found
    // live, 2026-11-05: the first version only ever built this when u was
    // truthy, so opening the dialog from the History tab for an
    // already-up-to-date entity silently had no menu at all, even though
    // the repository is
    // exactly as real either way. Appended to `dialog` (slot=
    // "headerActionItems", see ha-adaptive-dialog's own real source) right
    // here rather than up where the title span is appended, simply because
    // append order among differently-slotted light-DOM children doesn't
    // affect where they're rendered. Omitted entirely (not an empty/
    // disabled menu) when none of the three links resolve, e.g. Core/
    // Supervisor/OS, which have no repository at all, or a brand-new
    // entity with no History yet and no current pending update either.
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
        // Same two icons HA's own real Marketplace repository-overflow menu
        // uses for "repository"/"issue_tracker" (ha-marketplace-repository-
        // overflow-menu.ts: mdiGithub/mdiBug, confirmed against its real
        // source, 2026-11-05). The configuration item's own icon/label
        // depends on what it actually resolves to, see _repoMenuLinks's own
        // top comment: mdi:store/"Marketplace" for that one specific known
        // shape, mdi:cog/"Visit" (HA's own real ui.panel.config.devices.
        // open_configuration_url wording, ha-config-device-page.ts) for
        // anything else.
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
    // Declared out here, not inside the `if` below -- applyDialogScroll
    // further down (outside that block) needs to read it regardless of
    // whether this dialog actually has any history entries at all.
    let defaultExpandedCardEl = null;
    // Resolves once the default-expanded card's own release notes have
    // actually finished loading (see ensureReleaseNotesSection's own
    // comment on the promise it returns) -- starts pre-resolved since most
    // opens have nothing async to wait for at all (no entries, or the
    // matched entry's own notes were already in hand). Direct user
    // feedback, 2026-12-17: a long release-notes fetch changes this card's
    // own height once it lands, so scrolling to it before that fetch
    // settles can leave it mispositioned by the time it does.
    let defaultExpandedReadyPromise = Promise.resolve();
    if (entries.length) {
      // Missing entirely before this fix, direct user feedback, 2026-07-30:
      // whatever renders above (Community section, or the changelog block
      // right before this one) ran straight into the "History" heading with
      // no visual boundary at all. Only when something actually did render
      // above (showPendingUpdate), direct user feedback, 2026-11-05: a
      // History-only dialog (no pending update at all) has nothing between
      // .dialog-header and here, that header is its own bordered box now
      // (see its own comment), so this divider drew a second, redundant
      // boundary right underneath it for exactly that case.
      if (showPendingUpdate) body.appendChild(document.createElement("hr"));
      const historyHeading = document.createElement("h3");
      historyHeading.textContent = tr.dialog_history_heading;
      body.appendChild(historyHeading);

      // One ha-card per entry, not a plain <ul>. Direct user feedback
      // (2026-07-17): felt "spuug lelijk", didn't read as HA at all. Same
      // outlined-card building block the Settings tab already uses, read
      // top-to-bottom as a timeline (newest first, same order the log
      // itself is already in). Each card is fully clickable when there's
      // anywhere to go (release notes to expand, or a release page to
      // open). Only the version jump + when + auto/manual pill is always
      // visible, matching direct user feedback that a card should open to
      // show its details rather than dumping everything inline.
      //
      // At most one entry starts expanded. Opened for one *specific* entry
      // (historyEntry, from the History tab's own list): that one, matched
      // by installed_at+to_version, not object identity -- _afterDialogAction
      // reloads this._installLog (a fresh array of fresh objects) before
      // re-opening the dialog with the same old historyEntry reference, so
      // `===` would silently fail to re-match a structurally-identical entry
      // after that reload. Otherwise: the most recent entry (entries[0] --
      // this._installLog is already loaded newest-first, see _loadAll's own
      // .slice().reverse()), but only when there's no pending update of its
      // own already drawing attention via the Journey A Community section
      // above (`u`, in scope from earlier in this method) -- direct user
      // feedback, 2026-07-27: opening the dialog from the Updates tab (or
      // the rollout-queue row -- both always have `u` truthy) shouldn't also
      // auto-expand History. `-1` never matches a real `index`, so every
      // card stays collapsed in that case. `_afterDialogAction`'s own
      // self-refresh re-evaluates `u` fresh each time, so once an Install
      // finishes and `u` becomes falsy, the newest entry (the install that
      // just completed) auto-expands on the refreshed dialog -- correct by
      // construction, not a case needing its own handling here.
      const defaultExpandIndex = (() => {
        if (historyEntry) {
          // If this isn't found because the backfill above hasn't resolved
          // yet, that same backfill's own .then() already reopens this
          // dialog once it does -- no separate retry needed here.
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
      // Set below, once the matching entry's own card is actually built --
      // used by applyDialogScroll further down (defaultExpandedCardEl
      // itself declared above this `if`, see that declaration's own
      // comment) to scroll straight to it, brought back (simply, just
      // scrollIntoView, no MutationObserver) direct user feedback,
      // 2026-12-17, now that the real cause of this dialog's own jank
      // (the History tab's per-entry ha-card count, see
      // _buildHistoryList's own comment) is fixed, not the earlier, far
      // more involved version of this that was removed for fighting the
      // entrance animation for the main thread.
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

        // Every entry expands the same way now, regardless of whether it
        // has release notes, a bare release_url, or neither (changed
        // 2026-07-23, direct user feedback: install method + timing is
        // worth showing even for an entry with no changelog at all, the
        // same way the pending-update dialog above already shows installed/
        // latest version and impact as plain fact rows).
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

        // Toggled by hand (not ha-expansion-panel's own built-in toggle,
        // see ICON_CHEVRON_DOWN's own comment) -- just a hidden attribute
        // and a rotated icon, not a new component of its own. Collapsed by
        // default, except for whichever one entry defaultExpandIndex above
        // picked.
        const expandWrap = document.createElement("div");
        expandWrap.className = "dialog-history-notes-wrap";
        expandWrap.hidden = !isDefaultExpanded;

        // Same buildKeyValueRows the pending-update section above already
        // uses for installed/latest version + impact -- plain label/value
        // rows, same styling as before this fix, only the content changed
        // (direct user feedback, 2026-08-13: "ik wilde gewoon de platte
        // tekst behouden... alleen de inhoud vervangen" -- an earlier
        // version of this restyled these as the pending dialog's own
        // .step-title-row instead, which wasn't what was asked). Two
        // labels now match the pending timeline's own step vocabulary
        // instead of History's former, separate wording: "Update
        // available" (was "Available since") and "Ready to update" (was
        // "Announced" -- announced_at is the exact same fact the live
        // timeline's own DONE-state Step 2 already shows under that name,
        // see _buildTimeline's own comment; not "Auto-install", that step
        // means something else there, the execute_at countdown). Any fact
        // this exact entry doesn't have (available_since/announced_at are
        // both null on a manual install, or on any entry logged before
        // this session's own audit-trail fields existed at all) is skipped
        // entirely, not shown as "unknown".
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
            // null (not just false) on a manual install: install_log.py's
            // own backup_used field is only ever a sure fact for an
            // auto-install (its own dispatch unconditionally requests a
            // backup whenever the entity supports it); a manual install
            // could equally have gone through HA's own native dialog and
            // its own separate checkbox, entirely invisible to us, so this
            // row is left out rather than guessing. Also null (not the old
            // "Not supported by this entity") for a real false now too,
            // direct user feedback, 2026-11-27: there's nothing to act on
            // or even note about an entity that was simply never capable
            // of a backup to begin with, same as any other not-actually-
            // relevant fact already left off this card entirely.
            [tr.dialog_history_backup_label, entry.backup_used ? tr.dialog_history_backup_yes : null],
          ])
        );

        // Marks where the changelog/release-notes block below starts, so
        // the (lazily-built, see ensureCommunitySection below) Community
        // section can always be inserted right before it -- direct user
        // feedback, 2026-07-27: votes used to render after the changelog,
        // at the very bottom, easy to miss on an entry with long release
        // notes, when spotting a reported problem before reading the notes
        // is exactly the point. An invisible, empty comment node, not a
        // real element: nothing to style or accidentally match a CSS rule.
        const changelogAnchor = document.createComment("changelog");
        expandWrap.appendChild(changelogAnchor);

        // No release_summary fallback here (unlike the pending-update
        // section above, which reads it live off the entity's current
        // state): direct user feedback, 2026-07-29, seeing a red "Restart
        // of Home Assistant required" alert permanently frozen into an
        // already-completed History entry. Confirmed against HACS's own
        // update.py source -- for a HACS-managed entity this attribute
        // isn't release content at all, it's `repository.pending_restart`
        // rendered as a one-off HTML snippet, true only for the brief
        // window right after that specific install before HA gets
        // restarted. install_log.py's own _on_install freezes whatever
        // that snippet said at the exact moment install finished (when
        // it's almost always still true), so History would otherwise show
        // this as if still outstanding long after the restart it was
        // warning about already happened. release_notes (the real,
        // durable changelog) has no such problem and stays.
        // The release_url link now renders as *part of* this section (see
        // buildReleaseUrlLinkRow's own comment), not off on its own further
        // down -- 2026-08-01: when there were no notes, the link ended up
        // among the plain details instead of under its own "Release notes" heading.
        // entry.release_notes, when present, is normally trusted as-is --
        // except when it looks like HACS's own compile is anchored to
        // completely the wrong end, not just imprecisely scoped (which
        // insertReleaseNotesSection's own trim step already handles safely
        // on its own). Direct user feedback, 2026-08-02, a real downgrade
        // (7.1.10 -> 7.1.9): HACS's own async_release_notes() (see its own
        // docstring, "Compile release notes from installed version up to
        // the latest") has no concept of a downgrade at all -- it always
        // walks from whatever it still considers "latest" down to
        // installed_version, so for a downgrade this produces a real,
        // non-empty compiled result that describes entirely different
        // (newer) versions than what actually got installed, with
        // from_version's own heading right at the top and to_version's own
        // heading never included at all (the compile loop breaks the
        // moment it reaches that tag, before ever appending anything for
        // it). Detected the same way the trim step finds headings at all:
        // from_version's own heading present but to_version's own absent
        // is specific enough to this exact failure mode that it doesn't
        // false-positive on a normal upgrade either (whose own compiled
        // range never reaches back far enough to include from_version's
        // heading at all, upgrade or downgrade -- see
        // _findChangelogHeadingIndex's own comment).
        const releaseNotesLooksWrongForThisJump =
          !!entry.release_notes &&
          _findChangelogHeadingIndex(entry.release_notes, entry.from_version) != null &&
          _findChangelogHeadingIndex(entry.release_notes, entry.to_version) == null;
        // Same last-resort GitHub fallback as the pending-update section
        // above (_fetchGithubReleaseNotesFallback) -- entry.release_notes is
        // only ever install_log.py's own snapshot of whatever the entity's
        // release_notes/release_summary happened to say *at install time*,
        // which HACS entities regularly have nothing for (see that method's
        // own docstring), or (releaseNotesLooksWrongForThisJump) have the
        // wrong thing for.
        //
        // Lazy, same reasoning as ensureCommunitySection right below --
        // found by review, 2026-08-01: this used to fire its own live
        // GitHub fetch unconditionally in this forEach, for every entry
        // lacking entry.release_notes, directly contradicting the reasoning
        // ensureCommunitySection's own comment already gives for why that's
        // wasteful (N live outbound requests per dialog-open, most for
        // entries nobody ever expands).
        //
        // The already-available-text branch below (entry.release_notes
        // already good, no fetch needed) used to build eagerly right here,
        // for every entry regardless of expansion state, on the reasoning
        // that "no fetch involved" meant no real cost to defer. Direct user
        // feedback, 2026-12-17, confirmed live with real timing numbers (a
        // History open measured at 275ms of synchronous work, for an entry
        // whose own stored release_notes/upstream-addendum text had grown
        // long -- not something a fixed 4-13 entries alone would explain):
        // insertReleaseNotesSection/_appendUpstreamReleaseNotes decorate
        // that text with real, text-length-proportional work (trimming,
        // heading-matching, markdown rendering), same cost whether or not a
        // network call is involved, and it was happening for every single
        // collapsed card nobody had even looked at yet. Folded into this
        // same lazy closure instead -- one "built once, only once actually
        // expanded" rule for both the free (already-available-text) and the
        // fetched case, not two different cost models depending on which
        // this entry happens to need.
        // Returns a promise that resolves once this card's own release-
        // notes section has actually finished building, including the
        // async GitHub-fallback fetch below when that's the path taken --
        // read by the default-expanded card's own scroll-to-card timing
        // (see defaultExpandedReadyPromise's own comment), so a long fetch
        // that changes this card's height doesn't shift it out from under
        // an already-finished scroll. Cached (not just releaseNotesSectionBuilt
        // itself) so a second call (the row's own manual expand-toggle
        // click, further down) returns the exact same promise instead of a
        // fresh `undefined`.
        let releaseNotesSectionPromise = null;
        const ensureReleaseNotesSection = () => {
          if (releaseNotesSectionPromise) return releaseNotesSectionPromise;
          if (entry.release_notes && !releaseNotesLooksWrongForThisJump) {
            // No downloads count here, unlike the pending-update section's
            // own call below: marketplaceInfo.downloads is the repository's
            // all-time total, not a per-version figure, and this card is
            // about whichever past version entry.to_version names, almost
            // never the repo's current latest.
            // _display with a raw fallback, same pattern formatVersionJump's
            // own callers already use everywhere else -- see
            // insertReleaseNotesSection's own pending-update call above for
            // why the raw from_version/to_version alone isn't enough for a
            // known add-on (Scrypted's own Docker-tag suffix).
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
          // Same "reserve the space instead of leaving a sudden gap"
          // treatment as the pending-update section's own release notes
          // (see buildReleaseNotesLoader's own comment) -- relevant here
          // too, even though this card is only ever fetched once actually
          // expanded (lazy, see this closure's own comment above): the
          // fetch itself can still take a moment after that click.
          const loader = buildReleaseNotesLoader();
          expandWrap.insertBefore(loader, changelogAnchor.nextSibling);
          // Same fromVersion/toVersion range for Core as for any other
          // entity -- see the pending-update section's own comment above
          // this same call.
          releaseNotesSectionPromise = this._fetchGithubReleaseNotesFallback(
            entry.release_url,
            entry.from_version_display || entry.from_version,
            entry.to_version_display || entry.to_version,
            entry.entity_id
          ).then(async ({ notes, correctedUrl, owner, repo }) => {
            // Known-blog-project-only link override -- see
            // _fetchBlogAnnouncement's own comment. Gated on owner/repo
            // (this release_url's own resolved GitHub identity), not
            // entity_id: there's no fixed, finite set of ESPHome device
            // entity_ids to check against, same reasoning
            // hacs_identity.py's own _ESPHOME_CHANGELOG_URL_RE comment
            // gives. entry.to_version (the version this History entry
            // actually installed), not entry.from_version: the
            // announcement link describes what was *installed*, same as
            // entry.release_url itself already does. No intro override
            // here anymore -- a .0 release anywhere in `notes` already
            // carries its own intro, embedded server-side under its own
            // heading (see websocket_api.py's own _async_blog_aware_section).
            //
            // Checked here, client-side, before ever calling
            // _fetchBlogAnnouncement at all -- that method's own backend
            // handler already returns the same graceful "nothing to
            // override" shape for any owner/repo it doesn't recognize
            // either, but skipping the round trip entirely for the
            // overwhelming majority of entries (anything that isn't one
            // of these two projects) is free and avoids firing an
            // unconditional, almost-always-useless websocket call on
            // every single History-entry expand.
            let linkUrl = correctedUrl;
            if (_BLOG_ANNOUNCEMENT_PROJECTS.has(`${owner}/${repo}`)) {
              const announcement = await this._fetchBlogAnnouncement(owner, repo, entry.to_version);
              linkUrl = announcement.url || correctedUrl;
            }
            loader.remove();
            if (isDialogStale()) return;
            // changelogAnchor.nextSibling evaluated fresh right here (not
            // captured any earlier) -- whatever else has landed right after
            // changelogAnchor by the time this actually resolves (e.g. the
            // Community section below, if that happened to finish first)
            // stays exactly where it is, now that the loader right above
            // this comment has already removed itself from that same spot.
            // Captured once into a local, not re-evaluated for the
            // _appendUpstreamReleaseNotes call below -- insertReleaseNotesSection's
            // own insertions already moved what used to be right after
            // changelogAnchor, so a second, fresh read at that point would
            // find the wrong node (its own just-inserted <hr>, not the
            // original insertion point).
            const insertionPoint = changelogAnchor.nextSibling;
            // No downloads count here either, same reasoning as this
            // card's other insertReleaseNotesSection call above.
            // _display with a raw fallback -- same reasoning as this
            // card's other insertReleaseNotesSection/_appendUpstreamReleaseNotes
            // call above.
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

        // Built lazily, once, the first time this entry's card is expanded
        // -- not eagerly for every entry when the dialog opens. Direct user
        // feedback, 2026-07-25: voting moves here from a single fixed
        // section elsewhere in the dialog, but websocket_api.py's own
        // verdict_for_version handler is deliberately never cached ("one
        // extra live HTTP GET... the right price for always tell the truth
        // right now" -- see that handler's own docstring), so building this
        // for every entry unconditionally would turn one dialog-open into N
        // live outbound requests for an entity with N history entries.
        // Always Journey B (allowHealthy=true): every entry here is, by
        // definition, already installed. Never rebuilt again once built --
        // re-collapsing and re-expanding the same entry just shows/hides
        // the same content, no refetch.
        let entryCommunitySection = null;
        const ensureCommunitySection = () => {
          if (entryCommunitySection) return;
          entryCommunitySection = this._buildCommunitySection(
            tr, entityId, entry.from_version, entry.to_version, true, isDialogStale
          );
          // Inserted right before changelogAnchor, not appended at the end
          // -- puts it between the plain facts above and the changelog/
          // release notes below, regardless of how long the notes are (see
          // changelogAnchor's own comment). No extra <hr> before the
          // section itself -- _buildCommunitySection already adds its own
          // leading divider (that's the facts/votes boundary). No trailing
          // <hr> added here either (removed 2026-08-01, direct user
          // feedback -- "tussen community en release notes 2 dividers?"):
          // the release-notes section (insertReleaseNotesSection, wired up
          // above) now always adds its own leading <hr> right before its
          // own "Release notes" heading whenever it actually has content
          // (both the synchronous entry.release_notes path and the async
          // GitHub-fallback path), so a second,
          // separately-added one here just duplicated it. That also fixes
          // the same edge case the old comment here used to guard for a
          // different way (an entry.release_url whose async fallback fetch
          // never actually resolves any notes) -- the old check only ever
          // looked at entry.release_url being *present*, not whether notes
          // were actually found, so it could still add a boundary divider
          // with nothing below it to divide.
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

    // slot="footer" -- the dialog's own real footer area (confirmed against
    // both ha-dialog's and ha-bottom-sheet's current, WebAwesome-based
    // implementation: ::slotted([slot="footer"]) already gives it the right
    // flex/gap/padding, nothing to add here), not an unslotted div. That
    // was the actual bug behind broken scrolling and cramped-looking
    // buttons: an unslotted sticky-positioned div was landing inside the
    // dialog's own scrollable body alongside everything else instead of in
    // its dedicated footer slot. Same real
    // update.clear_skipped service HA's own dialog calls (verified
    // against update/services.yaml, not guessed) -- Skip is plain/text-
    // style (secondary), Open update is the one filled (primary) action
    // when it's actually the recommended next step (see canOpenUpdate
    // below). Unskip itself no longer lives here -- moved onto the
    // timeline's own Step 2 rendering for a skipped entity (see
    // _buildTimeline's own docstring), same "the button belongs on the
    // step it actually unlocks" reasoning already applied to Force ready.
    const actions = document.createElement("div");
    actions.slot = "footer";

    // Same showPendingUpdate guard as the body content above. Only shown as a
    // reaction to our own community-verdict signal (found by review,
    // 2026-07-29, part of handing Install off to HA's own dialog below):
    // shown unconditionally, Skip was just as much "namaak" of HA's own
    // generic skip capability as Install was, now that "Open update"
    // below gives access to HA's own Skip too -- it earns its place here
    // specifically as a reaction to a reported problem on this exact
    // jump, not as a bare, context-free convenience. Deliberately not the
    // same condition as the "held back" alert above (which also checks
    // auto_install_excluded/trusted_vote): Skip is a personal decision
    // independent of whether auto-install would have happened anyway --
    // even an always-manual Core/Supervisor/OS update, or one with a
    // trusted-healthy override in play, can still be worth skipping
    // yourself over a reported problem.
    // Reuses communityProblematicCount (hoisted near the top of this
    // method, alongside heldBackByCommunity) instead of re-deriving the
    // same u.community_verdict.problematic_count independently a second
    // time (found by code review, 2026-07-29) -- one shared fact, not two
    // copies that could silently drift apart.
    const hasProblematicVote = communityProblematicCount > 0;
    if (showPendingUpdate && u.status !== "skipped" && hasProblematicVote) {
      const skipBtn = document.createElement("ha-progress-button");
      skipBtn.appearance = "plain";
      skipBtn.label = tr.dialog_skip;
      skipBtn.disabled = updateIsInstalling(this._dialogLastState);
      skipBtn.addEventListener("click", () =>
        _runProgressAction(skipBtn, async () => {
          // update_manager/skip, not a plain hass.callService -- this
          // entity might already be auto-skipped by our own
          // hide_postponed feature (staging_skip.py), in which case a
          // bare update.skip service call is a genuine no-op (skipped_
          // version already equals latest_version) and nothing would
          // visibly change. The websocket command also relinquishes
          // staging_skip.py's own record first, so this explicit,
          // user-initiated skip is actually reflected.
          await this._hass.callWS({ type: "update_manager/skip", entity_id: entityId });
          await this._afterDialogAction(entityId);
        })
      );
      actions.appendChild(skipBtn);
      this._dialogActionButtons.push(skipBtn);
    }

    // The primary action: hand off to HA's own real more-info-update
    // dialog (its own Install button, live progress, and backup
    // checkbox) instead of mimicking it ourselves -- direct user
    // feedback, 2026-07-29: our own copy was "namaak", not a real
    // addition, and re-implementing it is exactly what both real bugs
    // this session (release_summary rendering raw HTML as literal text,
    // a [hidden] CSS-specificity bug) had in common. "Open update" only
    // when there's an actual pending, installable update to open (same
    // condition the old Install button used); otherwise -- opened
    // directly from the History tab, or a pending update that isn't
    // installable at all, e.g. manual-flash-only firmware -- falls back
    // to a plain, generic "More info", since there's nothing specific to
    // "open" in either of those cases.
    //
    // Doesn't close this dialog first (changed from this button's own
    // previous "More info" behavior -- no reason found in this file's
    // history for why it used to): closing HA's own dialog should
    // naturally reveal this one again underneath, instead of leaving the
    // user back at the bare Updates list.
    const canOpenUpdate = !!(showPendingUpdate && u.installable);
    const openBtn = document.createElement("ha-progress-button");
    if (canOpenUpdate) {
      // "accent" (not "filled") for the genuinely strong/primary look --
      // confirmed against ha-button's own real source: "filled" uses the
      // softer --wa-color-fill-normal, "accent" the bolder --wa-color-
      // fill-loud, exactly the "loud" variant meant for a page's one
      // primary action. Direct user feedback, 2026-07-29, after "filled"
      // rendered as a pale, secondary-looking blue that felt secondary
      // rather than primary. Only "accent" once this is actually ready,
      // when the open-update button can just be primary -- while still waiting/skipped,
      // encouraging manual install with the loudest button in the dialog
      // would work against the whole point of staging in the first
      // place. Still the exact same button either way, just quieter
      // until there's actually something to act on now. Also plain, not
      // accent, whenever heldBackByCommunity (found by code review,
      // 2026-07-29): a "ready" update the community has flagged still had
      // its loudest button inviting exactly the manual install the
      // warning right above it is discouraging.
      openBtn.appearance = u.status === "ready" && !heldBackByCommunity ? "accent" : "plain";
      // Kept as the plain, standard "Open update" label even while queued/
      // tier-waiting -- the "waiting for X" fact is already shown in the
      // status alert right above this button, so repeating it as the
      // button's own label was redundant, just longer. Left clickable
      // either way, deliberately: this entity's own staging status is
      // already "ready" regardless of queue/tier position (see
      // rollout_manager.py's own docstring), and clicking through to HA's
      // own dialog from here (see this button's own click handler below,
      // reached for a tier-waiting entity too, since it never had a
      // rolloutStatus-based safe path to begin with) is a real, explicit
      // choice to install ahead of its own turn, not an accident --
      // someone doing that on purpose is accepting whatever disruption/
      // mesh-instability risk that carries themselves.
      openBtn.label = tr.dialog_open_update;
      openBtn.disabled = updateButtonIsDisabled(this._dialogLastState);
    } else {
      openBtn.appearance = "plain";
      openBtn.label = tr.dialog_more_info;
    }
    // Always opens HA's own more-info dialog -- confirmed live,
    // 2026-08-19. This used to have one exception (a Zigbee rollout-group
    // member not yet queued installed via update_manager/install directly
    // instead, to preserve rollout_manager.py's own mesh-instability-
    // preventing pacing, which HA's own dialog has no awareness of at all
    // -- found by code review, 2026-07-29). Confirmed, deliberate
    // tradeoff: that one narrow case now bypasses rollout pacing the same
    // way every other path through HA's own dialog always has, in
    // exchange for one single, predictable button behavior everywhere.
    //
    // Deliberately doesn't close this dialog first: HA's own more-info
    // dialog opens on top of it, so closing that one again is meant to
    // reveal this one still sitting underneath, now showing whatever
    // changed in the meantime. this._dialogHandoffActive is a one-shot
    // flag, consumed by _updateDialogProgress itself the first time it
    // sees this -- see that flag's own comment.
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
    // scrollToCard: only the "opened" listener's own call (see that
    // listener's own comment) passes true -- found live, 2026-12-17,
    // direct user feedback: the one synchronous call below (right after
    // dialog.open=true, nothing async happens before then so there is
    // nothing earlier worth also resetting) exists specifically to stamp
    // out the reused dialog element's own stale scroll position (left
    // over from whatever entity it last showed) before any paint can show
    // it, a plain, reliable el.scrollTop assignment that works regardless
    // of whether the dialog is even visible yet. scrollIntoView, unlike
    // that, depends on real, already-committed layout to compute anything
    // at all -- calling it this early silently did nothing, so the stale
    // position stayed visible until the much-later "opened" correction
    // finally landed, reintroducing the exact scroll-sharing flash this
    // synchronous call is already here to prevent.
    const applyDialogScroll = (el, scrollToCard, smooth) => {
      if (!el) return;
      if (scrollToCard && defaultExpandedCardEl && !hasRememberedScroll) {
        defaultExpandedCardEl.scrollIntoView({ block: "start", behavior: smooth ? "smooth" : "instant" });
      } else {
        el.scrollTop = restoreScrollTop;
      }
    };
    // Read back by _ensureShell's own "opened" listener, its own second
    // restore -- see that listener's own comment for why it defers to
    // this instead of carrying its own copy of the same decision.
    this._dialogApplyScroll = applyDialogScroll;
    // Read back the same way, by the same listener, before it actually
    // calls _dialogApplyScroll -- see defaultExpandedReadyPromise's own
    // comment.
    this._dialogDefaultExpandedReady = defaultExpandedReadyPromise;
    // Read back by the same listener's own deferred correction, to tell a
    // scroll it caused itself (the guardLoop below, or this exact value
    // already in place) apart from a real scroll the user did on their own
    // while still waiting on that promise -- see that listener's own
    // comment for why this matters now.
    this._dialogRestoreScrollTop = restoreScrollTop;

    // No deferred setTimeout/rAF before this point (tried, then removed,
    // 2026-12-17): once the real cause of a skipped entrance animation
    // from History was found (too many separate ha-card/ha-list-base
    // elements on that tab itself, see _buildHistoryList's own comment)
    // and fixed there, nothing about this open itself ever needed its own
    // artificial delay -- same as the Updates tab's own open (this exact
    // method, no separate code path) never needed one either.
    if (!isDialogStale()) {
      // Cleared here too, not just in the "opened" listener below (see
      // that listener's own comment -- it already explains the real bug,
      // a swipe-to-dismiss on ha-bottom-sheet leaving a stray
      // --dialog-transform/--dialog-transition inline style behind, and
      // already claims to clear it "right before every open", but the
      // actual code only ever did that *after* opening, once this
      // reused element's own entrance transition had already played
      // through whatever leftover value was still sitting on it from
      // last time). Direct user feedback, 2026-12-17: a History open,
      // closed by swiping it away (a mobile-only gesture -- ha-bottom-
      // sheet, the component this residue lives on, isn't even used on
      // desktop at all, confirmed against that same comment, which is
      // exactly why this never reproduced there), carried that residue
      // straight into the next entrance, looking exactly like a skipped
      // animation regardless of anything else this dialog did or didn't
      // do differently. No-op (bottomSheet is null) outside the mobile
      // breakpoint, same guard the "opened" listener already uses.
      const bottomSheet = dialog.shadowRoot && dialog.shadowRoot.querySelector("ha-bottom-sheet");
      if (bottomSheet) {
        bottomSheet.style.removeProperty("--dialog-transform");
        bottomSheet.style.removeProperty("--dialog-transition");
      }
      if (!wasAlreadyOpen) {
        // A same-URL, dummy history entry -- the exact trick HA's own
        // dialog-manager uses (make-dialog-manager.ts's showDialog/
        // history.pushState with no url argument), reimplemented locally
        // since a custom panel has no access to that internal module (same
        // reasoning as _navigate's own comment). umDialogOpen deliberately
        // isn't one of HA's own reserved state keys (dialog/dialogData/
        // opensDialog, see url-sync-mixin.ts's _popstateChangeListener) --
        // confirmed against that real source, HA's own global popstate
        // listener only acts on those three, so this entry is invisible to
        // it and never collides with its own dialog-closing logic, even
        // with one of HA's real dialogs (e.g. the "more info" button
        // below) stacking on top of this one.
        history.pushState({ umDialogOpen: true }, "");
      }
      dialog.open = true;
      applyDialogScroll(this._dialogScrollContainer());
      // Found live, 2026-12-17, by instrumenting every read/write of this
      // container's own scrollTop: the synchronous reset right above
      // *does* land correctly (confirmed: still correct right as "opened"
      // fires), but ha-bottom-sheet's own internal library (wa-drawer,
      // see the --dialog-transform residue comment above for its other
      // known quirk) then overwrites it back to this reused element's
      // previous scrollTop itself, within a single frame -- confirmed by
      // logging one rAF later. That happens well before wa-after-show (or
      // even "opened" in some runs), long before the "opened" listener's
      // own late correction below ever gets a chance to run, so the stale
      // value still painted for real frames in between. Rather than
      // guessing yet another fixed delay to race against an internal
      // reset this project has no visibility into (the same mistake
      // the first two attempts at this both made), this keeps stamping
      // the correct value back in on every single frame until that late
      // correction actually takes over, so nothing in between ever gets
      // a chance to paint.
      if (this._dialogScrollGuardStop) this._dialogScrollGuardStop();
      let scrollGuardActive = true;
      this._dialogScrollGuardStop = () => {
        scrollGuardActive = false;
      };
      // Bounded by a short, fixed deadline of its own, not by
      // runScrollRestore's own call to _dialogScrollGuardStop (still
      // called there too, as a fast path, but no longer relied on as the
      // only way this ever stops) -- found live, 2026-12-20, direct user
      // feedback: that correction's own timing is tied to
      // defaultExpandedReadyPromise, a real network fetch for this card's
      // release notes, so on a cache miss (a slow or just-cold fetch) this
      // loop kept fighting every manual scroll attempt, frame after frame,
      // for however long that fetch took -- right as the dialog actually
      // became tall enough to need scrolling, since the release notes
      // landing is what makes it that tall in the first place. The actual
      // quirk this guards against (wa-drawer's own internal scrollTop
      // reset) is confirmed live to settle within a single frame of open,
      // so 500ms is already a generous multi-frame margin for a slower
      // device, nowhere close to a real fetch's own timing.
      const guardDeadline = performance.now() + 500;
      // Resolved once, not re-queried through two shadow roots on every
      // single frame -- found by /simplify, 2026-12-17: this reused
      // dialog's own container doesn't change identity for the lifetime
      // of this loop, only re-resolved below if it wasn't available the
      // very first time (the synchronous reset just above already found
      // it in every observed run; this is just a safety net for that).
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

  // Debounced, not fired on every single value-changed event -- ha-form's
  // number selector (wait_days/announce_hours) fires that on every
  // keystroke while typing, and saving mid-edit would recompute staging
  // rules against a half-typed number each time. 800ms of no further edits
  // before it actually saves.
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
      // Re-fetch Updates/History too, not just settings -- new rules can
      // change an entity's ready/waiting verdict immediately (see
      // coordinator.py's async_update_rules). Doesn't re-render (this only
      // updates the background data model): the Settings tab is what's
      // open right now, and rebuilding its own form mid-edit would drop
      // focus/cursor position out from under the user.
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
    // ha-settings-row's own control slot has min-width: 0 (confirmed
    // against its real source), with no nowrap protection of its own --
    // found live, 2026-10-10: "3 entities" wrapped to "3" / "entities" on
    // two lines once the row ran short on space, instead of this button
    // just keeping its own text on one line like every other row's control
    // already does.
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
            // Never both at once -- see const.py's own
            // CONF_WHITELISTED_ENTITIES comment for why this is prevented
            // here rather than resolved by some precedence rule later.
            exclude_entities: this._formData[otherKey] || [],
          },
        },
      },
    ];
    form.data = this._formData;
    form.computeLabel = () => "";
    form.computeHelper = () => "";
    form.addEventListener("value-changed", (e) => {
      // `|| []`, same reasoning as every other multiple:true entity/text
      // selector in this file (see e.g. entitiesForm's own historical
      // comment, now this method) -- ha-form emits null once the last
      // chip is removed. Blank entries (trusted_voters' own text-chip
      // "add" button fires this immediately, before any typing) aren't
      // filtered here either, same reasoning this exact field's own old
      // inline version already settled on: dropped at save time instead
      // (pickKnownSettings' own LIST_SETTINGS_FIELDS handling), not here,
      // or the add flow itself looks broken.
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
      // Refreshes the count only, not a full _renderContent -- same
      // mid-edit-focus-loss reasoning _saveSettingsNow's own caller
      // comment already gives for Settings in general.
      button.textContent = countText((this._formData[key] || []).length);
    });

    this.shadowRoot.appendChild(modal);
    modal.open = true;
  }

  // Plain, read-only info modal for the AI safety check's own reason text
  // (direct user feedback, 2026-11-26). Same bare ha-dialog construction
  // as _openListModal above, much simpler content (no form, no Save, just
  // a close button), nothing to revert on close either.
  //
  // retryAction, when given (a failed check still worth retrying, see
  // _buildTimeline's own call site), adds a "Try again" button as plain
  // body content, below the reason text -- direct user feedback,
  // 2026-12-03: not the footer, that's Close's own spot already, and this
  // is the one place that already shows the raw, unpredictable provider
  // error (a 503 "high demand", say) worth retrying for.
  _openAiCheckReasonModal(tr, reason, retryAction) {
    const modal = document.createElement("ha-dialog");
    modal.headerTitle = tr.ai_safety_check_reason_title;
    const body = document.createElement("p");
    body.className = "hint";
    body.textContent = reason;
    modal.appendChild(body);
    if (retryAction) {
      // ha-progress-button, same _runProgressAction idiom as every other
      // action button in this dialog (see addAction's own comment) --
      // direct user feedback, 2026-12-03: closing this modal immediately
      // on click, with the real retry still running in the background,
      // gave no sign anything was happening at all, and the timeline kept
      // showing the stale pre-retry failure until manually reopened. The
      // backend call is now awaited all the way through (see
      // install_manager.py's own async_retry_ai_check), so the spinner
      // stays up for exactly as long as the real check takes, and this
      // modal only closes once _afterDialogAction (inside retryAction)
      // has already rebuilt the dialog with the fresh result.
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
  // row across General/Postponement/Auto-update below (2026-08-11 code
  // review: five call sites were hand-copying the same heading/description/
  // selector/value-changed/autosave wiring with only the field name and
  // selector config actually varying). The weekday schedule rows
  // (_buildPostponementCard's own renderSchedule) don't go through this --
  // those need a second control (the remove button) alongside the
  // selector, not just one.
  // disabled/disabledReason: same convention package-tracker-card.js/
  // slideshow-card.js's own _mkFormRow already use (ported from
  // cover-media-card.js originally). disabledReason replaces
  // descriptionText while disabled, control.disabled is set directly
  // (ha-selector already supports this natively), and the row gets a
  // shared dimmed/non-interactive class. Those cards recompute `disabled`
  // fresh on every full-form rebuild; this card doesn't rebuild on every
  // change, so a caller that needs this to react live to another row's
  // own value re-calls this same logic itself (see the AI entity-picker
  // row below) instead of that happening automatically here.
  // draft: the Notifications dialog's own 5 toggle rows (see
  // _openNotificationsModal) want the same checkbox-row shape as every
  // autosaving row elsewhere, but deferred to its own Save button instead
  // -- same reasoning _openListModal's own draft-until-Save already uses
  // for its one field. Reads/writes a plain local object instead of the
  // live, shared this._formData (found by review: writing noAutosave
  // edits straight into this._formData still left them exposed to an
  // unrelated field's own autosave timer firing while the modal was still
  // open, persisting an unsaved toggle the user never confirmed).
  // slim: ha-settings-row's own built-in [slim] attribute (confirmed
  // against its real source), for a tight group of rows (the Notifications
  // dialog's own category rows, Auto-update's own size toggles).
  // Found live: slim alone didn't fix the actual visual gap direct user
  // feedback (screenshots) flagged, because the real culprit is a level
  // deeper -- ha-selector-boolean.ts's own shadow CSS hardcodes a 56px
  // min-height on its internal ha-switch, with no exposed CSS hook at all
  // (confirmed against its real source), so nothing outside that
  // component's own shadow root can ever shrink it. For a slim boolean row
  // specifically, this renders a bare <ha-switch> directly instead of
  // going through <ha-selector>, the same minimal element ha-selector-
  // boolean itself wraps internally, just without that forced height --
  // now a genuine, direct slotted child of this row, so ha-settings-row's
  // own ::slotted(ha-switch) padding rule (zeroed by slim) finally applies
  // too. Left as ha-selector for every non-slim boolean row on this page
  // (the lone master switch, hide_postponed, etc.) -- nothing flagged
  // those, and switching them over too would add this same ::slotted
  // padding somewhere it was never accounted for before.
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
    // Found live, 2026-08-11: ha-input's own real source always renders a
    // hint-line slot, only visually collapsed (its own "hint-hidden" class)
    // when there's no hint text *and* required is false among other
    // conditions -- ha-selector's own required defaults to true. Nothing
    // built through this helper is ever genuinely "required" in the HTML-
    // validation sense (a real value/default is always already in
    // _formData), so this is safe everywhere.
    control.required = false;
    control.disabled = disabled;
    control.value = coerce(store[key]);
    control.addEventListener("value-changed", (e) => {
      // undefined -> null (direct user feedback, 2026-11-26, a real "Settings
      // saved" failure): a single, clearable entity selector (the AI
      // safety check row, the first field through this helper that can
      // ever be emptied back out) fires value-changed with detail.value
      // undefined once cleared, not null. Left as undefined, the key
      // survives in _formData/pickKnownSettings (the key itself is still
      // present), but JSON.stringify drops any key whose value is
      // undefined when callWS serializes the save payload, so the schema
      // then sees the key missing entirely, not a real None, and rejects
      // it as "required key not provided" even though None is explicitly
      // an accepted value. Normalized here, in the one shared place every
      // field's own value-changed already passes through, instead of
      // coercing it separately in each call site that happens to need it.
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

  // "General": just the master pause switch (const.py's CONF_ENABLED) now --
  // "Hide postponed updates" moved out into "Postponement" (issue #4's
  // schedule feature, 2026-08-11): it's about postponed updates
  // specifically, not a general behavior, same reasoning that already took
  // the old intro paragraph explaining "postponed" out of this card back on
  // 2026-07-21 (see that same day's own history: the word belongs with
  // "Postponement period", not here). No longer a "two merged toggles"
  // card -- a single genuinely general, instance-wide toggle stands fine on
  // its own.
  // Plain ha-form, the field's label and helper fully native (reverted
  // 2026-07-21, direct user feedback after trying both a hand-built
  // ha-settings-row version and a split-per-field manual-.hint version:
  // neither was wanted, this plain ha-form rendering is "how it was" and
  // should stay that way).
  // The master switch as one ha-settings-row (heading + its own full
  // explanation + the switch), same shape every setting on this page uses
  // now -- switched from ha-list-item-base to ha-settings-row entirely
  // (2026-08-11, direct user feedback pointing at /profile/general's own
  // real "Number format" row as a reference that looks right, unlike ours):
  // confirmed against ha-settings-row.ts's own real source, this is the
  // older, far more established HA component for exactly this "label +
  // description + arbitrary end control" shape (35 real usages across the
  // frontend, vs. ha-row-item's own 26, and specifically the one real HA
  // code uses whenever the end control isn't just a plain button/switch).
  // Two real, load-bearing differences from ha-row-item found by reading
  // its own static styles: its own supporting text genuinely wraps
  // (`.secondary { white-space: normal }`, confirmed -- ha-row-item's own
  // equivalent is nowrap-only), so the master switch's own helper text
  // moves back into the row itself instead of a separate paragraph; and
  // its own content slot gets real breathing-room padding (--settings-row-content-padding-
  // block, 16px top+bottom) around whatever control sits in it, rather
  // than tightly centering it -- exactly what a full-height ha-input
  // (56px + 8px own bottom padding, confirmed against its own real source)
  // needs to not look cramped/misaligned next to a couple of text lines.
  // "General" as a real card.header again (direct user feedback,
  // 2026-08-12): the brand logo moved up into its own page-level header
  // above every card (_buildPageHeader), matching how Home Assistant's own
  // /config/integrations/integration/<domain> page puts the logo/title/
  // version above its own cards rather than inside the first one -- this
  // card goes back to a plain header string like every other card on this
  // page. The master switch itself keeps its own outlined sub-row
  // (.general-enabled-row) so it stays visually singled out from the sizes
  // explanation below it, which lives in this same card (2026-08-12,
  // direct user feedback: the separate "Update sizes" card folded back in
  // here) -- both Postponement's own wait_days and Auto-update's own
  // auto_install toggle still depend on this same size concept, but it's
  // read often enough on its own (right when someone's first getting
  // oriented, alongside the master switch) to earn top billing over living
  // only in a card of its own further down. A plain <ul> bullet list for
  // the size explanations themselves was tried once (cloud-companion-
  // pref.ts's own real shape for similar enumerable content) and reverted
  // the same day, confirmed live: it read as inconsistent with every
  // other card's own settings-row rows --
  // .size-examples below reintroduces bullets, but only for the short,
  // concrete version-jump examples themselves (custom-marked, not a bare
  // <ul>'s own default styling, the specific thing that read as
  // inconsistent that time), under each size's own lead sentence rather
  // than replacing it.
  _buildGeneralCard(tr) {
    const card = document.createElement("ha-card");
    card.outlined = true;
    card.header = tr.enabled_section_title;

    const body = document.createElement("div");
    body.className = "card-content";

    // A static sentence describing what the switch *does*, regardless of
    // its own current value, read as odd while it was already off (direct
    // user feedback, 2026-08-12): nothing about it reflected the actual
    // current state. enabledDescription below picks the right one of the
    // two real sentences (field_enabled_helper_on/_off) for whichever
    // state this control is actually in right now, live -- _buildSettingsRow
    // itself only wires its own control's value-changed to
    // this._formData/autosave (see that method's own listener), not
    // anything about this row's own text, and _saveSettingsNow deliberately
    // never re-renders the whole Settings tab after a save (would drop
    // focus out of an unrelated field mid-edit), so this needs its own
    // second listener on the same control to update live instead of only
    // catching up whenever some other reason happens to rebuild this card.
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

    // Each size down to two compact lines now (2026-08-12, direct user
    // feedback: the earlier stacked label/lead/bullet-list version took up
    // too much height) -- label and lead share one line (.size-row), the
    // examples join onto a second, smaller/secondary-colored one
    // (.size-examples-line, middot-separated) instead of their own
    // multi-line bullet list. Still grouped in its own sub-div, not
    // appended straight to .card-content -- same reasoning as every other
    // grouped-pair block this session: .card-content's own generic 16px
    // top-margin would otherwise separate a size's own two lines from each
    // other exactly as much as it separates one size from the next.
    const sizesGroup = document.createElement("div");
    sizesGroup.className = "sizes-group";
    for (const size of SIZES) {
      const sizeBlock = document.createElement("div");
      sizeBlock.className = "size-block";
      const row = document.createElement("p");
      row.className = "size-row";
      // .subsection-label reused inline here (font-size: inherit scopes
      // it back down to .size-row's own smaller size, see that rule's own
      // comment) -- same class Postponement/Auto-update's own group
      // headings use, direct user feedback 2026-08-11 on why this reads
      // as a heading rather than more body text.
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

  // Simplified 2026-08-12, direct user feedback: just the logo, centered,
  // no separate title/version text -- the wide icon+wordmark logo.png
  // (not icon.png, back to the same file _buildGeneralCard used to show
  // inside its own card) already carries the name on its own, and the
  // version already lives at the bottom of this same page
  // (_buildVersionLink), no need to repeat it up here too.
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

  // ha-card + ha-progress-button, the same building blocks (and .card-content/
  // .card-actions convention) /config/general's own settings cards use --
  // verified against that page's actual source, not guessed, per direct user
  // feedback that a hand-rolled settings block didn't feel HA-native either.
  // Two cards, not one long one -- direct user feedback. "Update rules" (the
  // per-size wait/auto-install rules) and "Auto-install" (announcement +
  // always-manual entities) are two different concerns that only sometimes
  // both apply, and splitting them means the always-manual entity list
  // (which can grow long) no longer pushes the announcement setting further
  // down the page. Both still write into the same shared this._formData and
  // save through one shared button below both cards -- it's still one
  // underlying settings payload, just two visual groups of it.
  _buildSettingsCard() {
    const tr = this._tr;
    const wrap = document.createElement("div");
    wrap.className = "settings-cards";

    // Above every card, not inside the first one -- direct user feedback,
    // 2026-08-12, inspired by Home Assistant's own real
    // /config/integrations/integration/<domain> page putting its own logo
    // above its cards rather than inside one, simplified down from that
    // page's own logo+title+version header to just the logo, centered
    // (see _buildPageHeader's own comment). Same 600px-max-width column as
    // every card below it though (see .settings-cards .page-header's own
    // CSS, sharing the exact values .settings-cards ha-card already uses).
    wrap.appendChild(this._buildPageHeader());

    // First card: the settings that apply regardless of size, plus the
    // size explanations themselves -- see _buildGeneralCard's own comment
    // for why both live in this one card.
    wrap.appendChild(this._buildGeneralCard(tr));

    wrap.appendChild(this._buildPostponementCard(tr));
    // Always rendered now (changed 2026-07-23): used to only appear once
    // some size's own auto_install toggle was on, but the trusted-voter
    // override living in this same card (see _buildAutoInstallCard) works
    // independently of any size toggle -- always trusting a specific
    // person's healthy verdict, regardless of your own size rules, makes
    // no sense to hide
    // behind a size setting that isn't otherwise involved.
    wrap.appendChild(this._buildAutoInstallCard(tr));
    // No explicit Save button -- every field autosaves itself (debounced,
    // see _scheduleAutosave), direct user feedback: a separate Save button
    // added nothing over saving on every edit directly.

    // Its own small card, not folded into Auto-update above: 10 toggles
    // across 5 categories is its own self-contained concern, opened in a
    // dialog rather than shown inline (same "compact row + modal" shape as
    // _buildListSummary above, see _openNotificationsModal).
    wrap.appendChild(this._buildNotificationsCard(tr));

    wrap.appendChild(this._buildCommunityCard(tr));

    // Always last, below every card -- same "Slideshow Card vX.Y.Z" link
    // this project's own sibling Lovelace cards already put at the bottom
    // of their editor, direct user feedback: that same versioned GitHub
    // link belongs at the very bottom of Update Manager's own Settings
    // page too. Now a row, not just that one link: "Copy settings" sits
    // to its left, same footer, so both end up in the one spot someone
    // scrolling to "the bottom of Settings" already expects to check.
    wrap.appendChild(this._buildSettingsFooter(tr));

    return wrap;
  }

  _buildSettingsFooter(tr) {
    const footer = document.createElement("div");
    footer.className = "settings-footer";

    // A plain <button>, not ha-button, direct user feedback, 2026-11-28:
    // this is a debug aid, not something that should stand out next to
    // the version link it now sits beside, same muted, unobtrusive
    // treatment as that link, not a real call-to-action's own visual
    // weight.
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

  // For pasting into a GitHub issue, direct user feedback, 2026-11-28: a
  // bug report's own back-and-forth usually needs the exact same settings
  // questions asked every time, this skips that round trip. Plain
  // pickKnownSettings (the same filtered shape save_settings itself
  // sends), not a prettier, hand-built shape of its own: no second form to
  // keep in sync with the real settings, and this is already exactly what
  // a later "paste to import" would need to read back in too. No access
  // token in here (that lives entirely in github_auth_manager, never in
  // entry.options/_formData at all), only the plain linked username, the
  // one part of that genuinely worth knowing for a bug report (an expired
  // link still counts as "linked" here, same as the Settings card itself
  // still shows that username rather than treating it as unlinked).
  //
  // this._linkedGithubUsername read directly here, not a fresh
  // update_manager/github_link_status call: confirmed live, 2026-11-28,
  // failing specifically in Safari (both the Companion App's own webview
  // and plain mobile Safari) even after the execCommand fix. Safari is
  // markedly stricter than Chrome about "this click still counts as a
  // trusted user gesture". An await before the actual clipboard call,
  // even a single fast local round trip, was enough to lose it there,
  // where Chrome tolerated the exact same gap without issue. This method
  // now does nothing async at all before _copyTextToClipboard itself, so
  // that call is the first (and only) await in the whole chain, same
  // "right at the click, nothing in between" shape _buildCommunityCard's
  // own renderLinked/renderNotLinked/renderExpired already keep this
  // field updated for.
  async _copySettingsToClipboard(tr) {
    const settings = pickKnownSettings(this._formData);
    const payload = { ...settings, github_username: this._linkedGithubUsername || null };
    try {
      await _copyTextToClipboard(JSON.stringify(payload, null, 2));
      this._showToast(tr.copy_settings_toast);
    } catch (err) {
      // Logged, not just toasted: a generic "couldn't copy" toast alone
      // gave no way to tell why, found live, 2026-11-28, repeated failures
      // across a reload and a full restart with no clearer picture either
      // time. This is the one thing that actually says what the real
      // browser/webview did (navigator.clipboard missing entirely,
      // writeText's own rejection reason, or execCommand genuinely
      // returning false), console-visible for whoever's debugging this
      // live rather than guessed at blind from the outside.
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

  // "Notifications": Sidebar toggles for 5 categories (install_manager.py's/
  // rollout_manager.py's own self._notify_settings), plus a pointer at the
  // separate mobile-app blueprint. Activity logging isn't configurable here
  // at all -- it always happens, see notification_dispatcher.py. Its own
  // small card rather than a row folded into Auto-update above it: this is
  // its own self-contained concern, same rhythm as every other card on this
  // page.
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

  // The modal _buildNotificationsCard's own Configure button opens. Same
  // "its own dedicated ha-dialog, snapshot-and-revert-unless-Save" shape as
  // _openListModal above -- the only real difference is 5 plain boolean
  // rows instead of one list field, so there's a real Save button in the
  // footer (not autosave-per-row, see _buildSettingsRow's own draft param).
  // All 5 keys live in a local draft object, not this._formData, while
  // the modal is open (found by review: writing straight into this._
  // formData left an unsaved toggle exposed to an unrelated field's own
  // autosave timer firing while this modal was still open) -- only merged
  // into this._formData right when Save is actually pressed.
  _openNotificationsModal(tr) {
    const modal = document.createElement("ha-dialog");
    modal.headerTitle = tr.notifications_section_title;

    const keys = NOTIFICATION_CATEGORIES.flatMap((c) => [c.sidebarKey, c.phoneKey]);
    const draft = Object.fromEntries(keys.map((key) => [key, this._formData[key]]));
    draft.notify_targets = this._formData.notify_targets || [];

    // .card-content, same as every ha-card's own body elsewhere on this
    // page (see _buildAutoInstallCard) -- reuses its own generic 16px/24px
    // spacing as-is. .notifications-body on top of that tightens a
    // category's own label+description so they read as one unit (same "a
    // label and its own description read as one unit" reasoning
    // .field-label + .hint already uses elsewhere on this page). See that
    // rule's own CSS comment.
    const body = document.createElement("div");
    body.className = "card-content notifications-body";

    // Hidden by default, not just absent: direct user feedback, 2026-12-26,
    // this is a migration notice for someone still on the old blueprint, not
    // something every user needs to see. Shown (as a real ha-alert, warning,
    // not a muted .hint paragraph) only once the lookup below actually finds
    // an automation using it -- nothing at all otherwise, since there's
    // nothing to migrate from.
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

    // The Phone targets field: always visible (unlike the migration alert
    // above), since it's the one thing every Phone toggle below actually
    // depends on to do anything at all. Same "known options, but a custom
    // value is also accepted" selector shape as ha-notify-dashboard's own
    // near-identical mirror_dismiss_to field -- a notify *entity* and a
    // legacy notify *service* both work (see notify_phone.py's own
    // is_notify_entity), and custom_value covers a target that hasn't
    // registered yet (e.g. a phone that's about to be set up) without
    // blocking on it.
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

    // One heading for the whole group of 5 categories below, same
    // "_buildAutoInstallCard's own Small/Medium/Large rows share one
    // label, rows below it carry none of their own" pattern -- direct
    // user feedback (design critique), 2026-12-27: each category used to
    // carry its own .subsection-label, which is a *group* heading's own
    // weight (see that class's own comment), making all 5 read as
    // independent top-level sections instead of one group of 5. Each
    // category's own name is .field-label below instead -- normal
    // weight, matching a row's own heading slot, one level under this.
    const categoriesLabel = document.createElement("p");
    categoriesLabel.className = "subsection-label subsection-gap";
    categoriesLabel.textContent = tr.notifications_categories_label;
    body.appendChild(categoriesLabel);

    // A real grid, categories as rows and Phone/Sidebar as columns --
    // direct user feedback, 2026-12-27: the previous per-category pair of
    // ha-settings-rows (each repeating the words "Phone"/"Sidebar" as its
    // own heading, 5 times each) still didn't read as one shared channel
    // axis, even once a group heading and per-row icons were tried above
    // it. A column only ever needs its own header once; not cramped on
    // mobile either, since only the label column is actually flexible --
    // both switch columns stay a small fixed width regardless of screen
    // width, no wider here than a switch already was inside each of
    // those old per-category rows.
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
      // A wrapping div, not the ha-switch itself, is the actual grid cell --
      // ha-switch has its own fixed intrinsic height, so centering it
      // directly as a grid item (align-items: center) shrinks its own
      // border box to that height, leaving its border-bottom higher than
      // neighboring cells with taller content (found live, 2026-12-27). This
      // div stretches to the row's full height like every other cell, and
      // centers the switch inside itself instead.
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
      // Only merged into the live, shared this._formData right here, not
      // on every toggle -- see this method's own comment above for why.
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

    // Its own footer, a sibling of .card-content (not nested inside it) --
    // confirmed against home-assistant/frontend's own real
    // cloud-account-overview.ts (its own "Manage account"/"Sign out"
    // buttons live in exactly this shape, class="card-actions" directly
    // under ha-card): ha-card's own native styles already give a slotted
    // ".card-actions" child a divider/padding for free, no CSS of our own
    // needed for that part. Right-aligned (this card only ever has one
    // action showing at a time, unlike the reference's own two side by
    // side) -- direct user feedback: Unlink used to sit directly under
    // "Linked as X" in the same flow as the informational text above it,
    // instead of reading as a distinct action the way it does here.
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
      // The card's own intro (`hint`, still in scope) otherwise kept
      // saying "link your GitHub account" even once already linked --
      // direct user feedback, 2026-11-27, a stale call-to-action for
      // someone who's already done exactly that. renderNotLinked/
      // renderExpired below keep the original text, that CTA is still
      // exactly right there.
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
      // Own small stats line, direct user feedback, 2026-11-27:
      // community-votes' own analysis/voters.json already tracks this
      // across the whole repo (a single, no-auth, no-API-rate-limit
      // static file, see voter_stats.py's own docstring), this username's
      // own entry picked out of it server-side. Resolved async, appended
      // on top of (never instead of) linkedText above, same "the primary
      // fact stays on screen immediately, this is purely supplementary"
      // reasoning as the vote-nudge section's own comment. null whenever
      // there's nothing to show (genuinely never voted yet, or a fetch
      // failure), no stats line at all then, rather than a confusing
      // "0 votes" that can't tell the two apart.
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

    // Distinct from renderLinked (found live, 2026-08-15: a refresh
    // failure -- see github_auth.py's own link_status docstring --
    // used to still report plain "linked", so Settings kept showing
    // "Linked as X" with only Unlink, no way to actually fix it short of
    // unlinking first and then starting a whole new link from scratch).
    // Re-link reuses the exact same device-flow start/poll as a fresh
    // link (renderPending below), just from an already-linked-but-broken
    // starting point instead of never-linked.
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

  // The dialog's own Community section: a compact verdict readout plus
  // vote controls, scoped to the exact (fromVersion, toVersion) jump the
  // caller supplies. Only ever called for Journey B (`allowHealthy=true`,
  // one specific, already-installed History entry's own jump, from that
  // entry's own expandable card, see the entries.forEach loop further
  // down) -- Journey A (the entity's own current pending jump) has its own
  // equivalent directly on the timeline instead (_buildTimeline's own
  // addCommunityDetail/addReportControls). Returns null (nothing to build
  // or insert) if either version is missing. Built as a standalone element
  // rather than appended inline, so each caller can insert it wherever it
  // belongs (inside one History entry's own expanded card) instead of this
  // method deciding that itself.
  //
  // Hidden until the identifiable check below resolves, so an
  // unidentifiable entity (e.g. a Zigbee device update with no release_url
  // and no recognized vendor device firmware) never flashes content it's
  // then immediately hidden again.
  //
  // Renders from communityVerdictLines -- the exact same merged-per-
  // direction sentence builder the timeline's own addCommunityDetail uses,
  // 2026-08-19, direct user feedback: History and Pending must show
  // identical content for the exact same facts, no separate, simpler
  // treatment for either. Replaces the old three-way "you row / aggregate
  // row / separate trusted-vote row" split entirely.
  _buildCommunitySection(tr, entityId, fromVersion, toVersion, allowHealthy, isDialogStale) {
    if (!toVersion || !fromVersion) return null;

    const section = document.createElement("div");
    section.className = "dialog-community-section";
    section.hidden = true;
    section.appendChild(document.createElement("hr"));
    // Added 2026-08-01, direct user feedback: History already had its own
    // "History" heading, this section and release notes didn't, reading as
    // inconsistent once pointed out.
    const heading = document.createElement("h3");
    heading.textContent = tr.dialog_community_heading;
    section.appendChild(heading);

    // The verdict fact rows share their own tight-gapped group, separate
    // from the section's own wider gap to the action controls below --
    // direct user feedback, 2026-07-22: uniform spacing throughout made the
    // whole section read as one dense stack, with no visual cue that the
    // top lines are "information" and what's below is "things you can do
    // about it".
    const infoGroup = document.createElement("div");
    infoGroup.className = "dialog-community-info";
    section.appendChild(infoGroup);

    // Its own sibling group, not part of infoGroup. Found by review,
    // 2026-08-24: renderInfo below rebuilds infoGroup from scratch on
    // every vote, but a vote never changes which other jumps landed on
    // this same destination version (see this section's own comment
    // further down), so that content is built once, right after the
    // initial fetch resolves, and never touched again.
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
      // Stale by the time it resolves (dialog closed, or reopened for a
      // different entity) -- same staleness guard the release-notes fetch
      // uses.
      if (isDialogStale() || !result.identifiable) return;
      section.hidden = false;

      const trustedUsernames = result.trusted_voters_matched || [];

      // Rebuilt in place (not a full dialog rebuild, unlike the timeline's
      // own applyLiveVerdict) on both the initial resolve and again after a
      // vote cast in this same session -- same deliberately optimistic
      // principle the vote confirmation text itself already uses:
      // community-votes' own external aggregate can take a moment to
      // actually reflect a vote just cast, so a fresh re-fetch right after
      // voting would often still show the stale, pre-vote picture.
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
        // Same icon+colon+merged-reason-list layout the timeline's own
        // addCommunityDetail already uses, direct user feedback, 2026-12-06:
        // this card used to build its own, separate, uncolored version of
        // the exact same facts (a plain alert icon regardless of direction,
        // your own reason as one block, then a second, separately-headed
        // list of everyone else's), reading visibly messier right next to
        // the timeline's already-cleaned-up one. Shares the actual loop too
        // (renderCommunityVerdictLines), not just its addDetailWithIcon
        // leaf call -- found by review, 2026-12-06: a first pass here only
        // shared that one helper and left the ~25-line loop around it
        // copy-pasted a second time.
        renderCommunityVerdictLines(infoGroup, tr, plan, tr.dialog_community_verdict_disclaimer);
      };

      // Other jumps landing on this same destination version, if any,
      // direct user feedback, 2026-07-24, wanting the dialog to also show
      // which other jumps to this same target version were rated safe or
      // not, with my own jump's own line(s) above always shown first/
      // primary. Nothing rendered at all when there simply aren't any yet
      // (no empty-state message), this data is inherently sparse early on,
      // and a "nothing here" line would just be noise for the common case.
      // Built once, into its own sibling group (see otherJumpsGroup's own
      // comment above), not inside renderInfo: unaffected by a vote cast
      // in this session (an other jump's own counts are never this jump's
      // own to bump), so re-running it on every vote only ever produced
      // the exact same output again, for no reason.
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
        // counts itself stays frozen at the original fetch, never
        // reassigned -- a vote cast just now in this session isn't
        // reflected in it yet, so its own contribution is added/removed
        // here the same optimistic way, always relative to that same
        // original result.my_verdict baseline, correct regardless of how
        // many times you re-vote in one session, since it's always
        // compared against that one fixed point.
        const optimisticCounts = optimisticVoteCounts(counts, result.my_verdict, verdict);
        renderInfo(verdict, verdict === "problematic" ? reason : null, optimisticCounts);
      }, null, null, null, result.restart_pending);
    })();

    return section;
  }

  // The dialog's own vote controls (see _openDetailDialog's Community
  // section), only ever built once the caller already confirmed the
  // account is linked and this exact version is identifiable. Two journeys,
  // asked for by direct user feedback (2026-07-22) after a careful think-
  // through of the actual user flows involved:
  //
  // - Journey A, allowHealthy=false (opened from the Updates tab, for a
  //   still-*pending* update): there's no firsthand experience to report
  //   yet, so no "healthy" button, and the mini-form is collapsed behind a
  //   toggle (same collapse mechanism Journey B's own "problematic" form
  //   already uses, see toggleBtn below) -- direct user feedback,
  //   2026-07-22: an always-open 3-field form made this dialog feel
  //   cluttered for what's a rare, optional action. Limited to the three
  //   reasons knowable before installing at all -- already-documented
  //   release-notes issues (breaking change, requires a newer HA version,
  //   a dev/pre-release build). Letting someone warn others about a known
  //   breaking change before anyone actually has to eat it was the whole
  //   point of adding this: direct user feedback was that requiring an
  //   install-first, break-first, warn-only-after approach would be a
  //   strange way to handle a problem that's already documented in the
  //   release notes ahead of time.
  // - Journey B, allowHealthy=true (opened from the History tab, for a
  //   specific *installed* -- or downgraded-to -- version): full voting,
  //   "healthy" is a single click, "problematic" expands the same mini-form
  //   with all five reasons, matching the real community-votes issue
  //   form's own full set.
  //
  // A successful vote used to replace `container`'s own contents with a
  // plain confirmation line instead of a toast -- direct user feedback,
  // 2026-07-22: community-votes' own verdict count only updates once its
  // Action has actually processed the new issue, which can take a moment,
  // and re-fetching right after voting almost always still showed the
  // pre-vote count/"not yet rated" text, reading as if the vote hadn't
  // registered at all. That staleness gap is now closed elsewhere though:
  // onVoted (always called right before showConfirmed below, see both call
  // sites) already updates the verdict/reason facts shown above this
  // widget optimistically, so showConfirmed's own job shrinks to "confirm
  // this one action", exactly what a toast is for -- direct user feedback,
  // 2026-12-06, the frozen confirmation text read as inconsistent with the
  // Nov-29 timeline cleanup, and silently left the just-used button/form in
  // place with no visible change otherwise. Every failure still surfaces
  // the backend's own specific reason via _showToast (not_linked/
  // not_identifiable/vote_failed, see websocket_api.py's own _handle_vote)
  // the same way it already did.
  //
  // `onVoted(verdict, reason)`, called the same optimistic way right
  // before showConfirmed: direct user feedback, 2026-07-27, found live --
  // Row 1 above this (see _buildCommunitySection) kept showing "No one's
  // reported on this jump yet." right next to this exact confirmation text
  // after a successful vote, a flat contradiction. Updates that row
  // locally too, same "don't wait on the real external count" principle as
  // showConfirmed itself already uses. `reason` (the submitted
  // {reason_category, notes, link}, or null for a healthy vote) lets both
  // callers show your own reason right away too, not just the verdict
  // count -- added 2026-08-19 alongside communityVerdictLines.
  // myVerdict: your own already-cast verdict for this exact jump, if any
  // (found by review, 2026-07-29, direct user feedback: "waarom zie ik
  // dan nog steeds de 'mark as healthy' knop? Dat heb ik toch al gedaan" --
  // this method used to always build both options fresh, with no idea
  // whether you'd already voted at all). The button matching your current
  // vote is omitted (re-submitting the exact same verdict has nothing to
  // add); the other one stays, so changing your mind is still one click.
  // myReason: your own already-submitted { reason_category, notes, link }
  // for a prior problematic vote, if any (community_verdict_payload.py's
  // own my_reason, same shape already used to render the "your own reason"
  // line above this section) -- used to pre-fill the form below instead of
  // handing back a blank one when you're only here to revise it.
  // actionsRow, when given (only ever the timeline's own shared action row,
  // see _buildTimeline's own addReportControls), is where healthyBtn/
  // toggleBtn land instead of container, direct user feedback, 2026-08-19,
  // wanting every action for one step in a single shared row: this
  // method's own buttons join that step's other action(s) (Force ready/
  // Unskip/Cancel) in one row, main action first (addReportControls is
  // always called after this step's own primary action). formContainer,
  // the revisable form itself, only ever relevant once toggled open,
  // always stays in container regardless, right where it already was:
  // only the button belongs in the shared row, not the whole form. null
  // for every other caller (_buildCommunitySection's own Journey B),
  // unaffected, everything
  // still lands in container exactly as before.
  //
  // viewEl, when given (only ever the timeline's own static "my reason"
  // display, see addCommunityDetail's own myReasonEl), takes turns with
  // formContainer occupying the same spot -- direct user feedback,
  // 2026-08-19: shown together, the two read as duplicated (identical
  // category/notes/link visible twice), even though they're conceptually
  // different -- viewEl is community-votes' own last-confirmed record,
  // formContainer is your own local, still-editable draft, which only
  // happen to already match right after a fresh open. View mode (default)
  // shows viewEl; toggling open hides it and shows the form instead, never
  // both. null for every other caller (_buildCommunitySection's own
  // Journey B, which has no such separate static element to begin with).
  // toggleLabelOverride (optional): replaces tr.community_report_toggle
  // specifically, only reachable while nothing's been voted yet and
  // allowHealthy is false (Journey A). An already-cast problematic vote
  // always keeps tr.community_vote_problematic_update regardless, that
  // label is about revising your own existing report, not about this
  // particular opening action.
  _buildVoteControls(container, tr, entityId, version, allowHealthy, myVerdict, myReason, onVoted, actionsRow = null, viewEl = null, toggleLabelOverride = null, restartPending = false) {
    // Toast for the one-off "it registered" feedback (see this method's own
    // comment above for why that's now safe); container itself is rebuilt
    // with a fresh _buildVoteControls call, not frozen into a confirmation
    // line -- the just-submitted verdict/reason already live above this
    // widget (onVoted, called right before this in both call sites below),
    // so all that's left stale otherwise is the buttons themselves (e.g.
    // "Mark as healthy" still sitting there right after you clicked it).
    // Rebuilding lands on the exact same state a closed-and-reopened dialog
    // would show, just without requiring the reopen. container.isConnected
    // guards that rebuild (not the toast, always real regardless): found
    // by review, 2026-12-06, the timeline's own onVoted (addReportControls)
    // already triggers a full dialog rebuild (applyLiveVerdict) that detaches
    // this exact container first, so rebuilding it here too was pure wasted
    // work (a fresh form, selectors and listeners, immediately discarded)
    // every single time a vote was cast from the timeline.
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
      // Same size as the Updates tab's own vote-nudge card (_renderVoteNudgeCandidate's
      // own healthyBtn) -- direct user feedback: these two buttons answer
      // the exact same question, so they should read as the same size of
      // action wherever either one shows up.
      healthyBtn.size = "s";
      // Same verdictIcon() the read-only verdict badge elsewhere on this
      // tab already uses for this exact healthy/problematic pairing (thumb
      // up vs. alert) -- ha-progress-button's own real source (verified)
      // exposes iconPath as a plain reactive property, not a slotted
      // child, unlike toggleBtn's own plain ha-button below.
      healthyBtn.iconPath = verdictIcon(false);
      healthyBtn.label = tr.community_vote_healthy;
      healthyBtn.addEventListener("click", () =>
        _runProgressAction(healthyBtn, async () => {
          const result = await this._submitVote({ entity_id: entityId, version, verdict: "healthy" });
          onVoted?.("healthy", null);
          showConfirmed(tr.community_vote_confirmed_healthy(result.updated, result.own_repo_healthy_vote), "healthy");
        })
      );
      // Installed but not running yet (HACS's own "restart required"
      // repair issue still active, see websocket_api.py's own
      // _is_restart_pending): a healthy vote would rate code that never
      // ran. Truly disabled, so HA draws it with its own disabled style
      // rather than an approximation -- direct user feedback, 2026-12-30.
      // A disabled button swallows the tap though, and the tap is what
      // explains why (_showRestartToRateToast), so a transparent layer on
      // top catches it instead. The backend rejects such a vote on its own
      // too.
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

    // Always available, regardless of myVerdict -- unlike healthyBtn above
    // (reverted 2026-07-29, direct user feedback: hiding this once already
    // problematic blocked updating the reason/notes/link, or switching
    // from healthy to problematic, with no way back in either case). A
    // problematic vote always has real fields worth revisiting; a healthy
    // one never does, hence the difference in treatment.
    //
    // Filled when allowHealthy (Journey B, History's own already-installed
    // entry): matches healthyBtn's own visual weight right next to it,
    // changed 2026-07-29, direct user feedback -- "an action we genuinely
    // want people to take, a soft-background button reads as more
    // inviting/actionable than a bare text link". Outlined instead for
    // Journey A's own "Report a known issue" (_buildTimeline's own
    // addReportControls, before installing anything), direct user
    // feedback, 2026-11-05: visible shape without matching healthyBtn's
    // own full weight, now that addAction's own buttons right next to it
    // (see that method's own comment) are filled too.
    //
    // No --wa-color-on-normal override, in Journey A (actionsRow) or
    // Journey B alike -- see addAction's own comment for why that override
    // doesn't belong anywhere in this dialog anymore (it was only ever
    // correct for a button inside ha-alert's own tinted action slot, gone
    // since 2026-08-14).
    const toggleBtn = document.createElement("ha-button");
    toggleBtn.appearance = allowHealthy ? "filled" : "outlined";
    // "s" everywhere now, not just Journey A -- matches healthyBtn right
    // next to it (both journeys) and the Updates tab's own vote-nudge
    // card, direct user feedback: same size wherever this same action
    // shows up.
    toggleBtn.size = "s";
    // GitHub issue #7: this button stays visible even after an already-cast
    // problematic vote (see the comment block above), but it used to keep
    // showing the exact same "not yet voted" label, giving no sign the vote
    // had registered. Reachable via either journey now, 2026-08-19: Journey
    // A's own addReportControls hands its own already-cast my_verdict/
    // my_reason straight through instead of intercepting a problematic
    // verdict with its own separate quiet confirmation the way the old,
    // now-removed _buildReportButton widget used to.
    toggleBtn.textContent =
      myVerdict === "problematic"
        ? tr.community_vote_problematic_update
        : allowHealthy
        ? tr.community_vote_problematic
        : toggleLabelOverride || tr.community_report_toggle;
    // No icon in Journey A (direct user feedback, 2026-11-29): there, this
    // button lives right under the verdict sentence's own colored icon
    // (see addReportControls' own wrapper handling), so a second alert icon
    // right next to its label was redundant, that sentence already carries
    // the same icon once. Journey B's own verdict sentence doesn't
    // reliably carry that same icon though (found live, 2026-12-02): a
    // jump nobody's voted on yet shows a plain, icon-less "not yet rated"
    // line instead, and an already-healthy-only verdict shows a thumb-up
    // icon, neither one actually duplicating an alert icon this button
    // would otherwise add, so it keeps its own icon there, matching
    // healthyBtn right next to it.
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

  // The reason/notes/link mini-form for a "problematic" vote, plus its
  // submit wiring straight to update_manager/vote -- shared by
  // _buildVoteControls' own inline toggle (Journey A/B, above) and
  // _openReportDialog's own standalone view (the Updates tab's vote-nudge,
  // below), the two different places this exact form actually shows up.
  // onSubmitted(formData, result) only runs once that call actually
  // succeeds; what happens next (an inline confirmation replacing the
  // whole section, or closing a dedicated dialog) is each caller's own
  // call, not this method's.
  // actionsContainer (optional): where the submit button itself lands,
  // separate from the rest of the form (container) -- null for
  // _buildVoteControls' own inline toggle (the button stays right under
  // the form, inside the same collapsible formContainer, unchanged);
  // _openReportDialog instead hands its own dialog footer (slot="footer"),
  // so Submit sits in the dialog's real footer area, not the page content.
  // onCancel (optional): renders a Cancel button right next to Submit,
  // found by /code-review, 2026-12-02 -- without it, a user who opens this
  // form and changes their mind has no way back to the toggle button short
  // of closing and reopening the whole dialog, discarding the draft either
  // way. Omitted entirely wherever a caller has no sensible "back" action
  // of its own to run.
  _buildProblematicForm(container, tr, entityId, version, allowHealthy, myReason, onSubmitted, actionsContainer = null, onCancel = null) {
    if (!allowHealthy) {
      const intro = document.createElement("p");
      intro.className = "hint";
      intro.textContent = tr.community_report_intro;
      container.appendChild(intro);
    }

    // Reason options limited to the three release-notes-knowable ones
    // for Journey A (see _buildVoteControls' own docstring) -- "broken
    // functionality" and "other" both require having actually run the
    // version, which Journey A's caller never has.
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

  // A minimal, standalone view in the shared dialog element -- just the
  // entity/version being judged plus the real reason/notes/link form
  // (_buildProblematicForm), no toggle needed since arriving here already
  // means "report a problem". Content-swap, not a second, stacked dialog
  // on top of the normal one: this panel reuses one single
  // ha-adaptive-dialog throughout (see _ensureShell), and a real second
  // dialog instance would need its own backdrop/focus handling built from
  // scratch for no clear benefit here (HA's own frontend does support
  // stacking dialogs, but only through its separate showDialog() manager,
  // which this hand-built panel never uses). Built as its own callable
  // method specifically so it can be reused from elsewhere later
  // (Journey A's timeline, Journey B's History rows, both of which still
  // use their own inline toggle today), not just the Updates tab's
  // vote-nudge, its only caller for now. onVoted (optional) runs once the
  // report actually succeeds, letting the caller clean up its own UI
  // (the nudge removes itself) without this method needing to know
  // anything about where it was opened from.
  _openReportDialog(entityId, entry, onVoted = null) {
    const tr = this._tr;
    const dialog = this._dialogEl;
    // Invalidates any in-flight async work tied to whatever the shared
    // dialog element was last showing (the normal detail dialog's own
    // release-notes/community-section fetches, see _openDetailDialog's
    // own isDialogStale) -- the same reset _ensureShell's own "closed"
    // listener already does for a real close, needed here too since this
    // view replaces that content without ever going through that listener.
    this._dialogEntityId = null;
    this._dialogHistoryEntry = null;
    this._dialogHandoffActive = false;
    dialog.innerHTML = "";

    // The action itself, not the entity name -- the entity/jump is shown
    // again, in full, right below (the same .dialog-header shape the real
    // detail dialog's own header already uses, see below), so opening
    // this view always answers "what am I reporting, and on what action"
    // at a glance, not just one or the other.
    const titleSpan = document.createElement("span");
    titleSpan.className = "dialog-title";
    titleSpan.slot = "headerTitle";
    titleSpan.textContent = tr.community_vote_problematic;
    dialog.appendChild(titleSpan);

    const body = document.createElement("div");
    body.className = "card-content";

    // The exact same .dialog-header/-info/-name/-identity classes the
    // real detail dialog's own header already uses (_buildDialogHeaderShell) --
    // a real entity is genuinely involved here, so literal class reuse
    // applies this time, not just a matching recipe the way
    // _buildUpdatesEmptyState's own dedicated classes do. Not built via
    // that shell method directly: it always requires a statusBadgeEl,
    // which has no equivalent here. -identity (small secondary text under
    // the name) fits the version jump perfectly as-is, not repurposed.
    // Not clickable, direct user feedback: unlike the nudge's own row,
    // this is purely "what you're reporting on" context, not a navigation
    // affordance.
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

    // Real footer (slot="footer"), not inline page content -- same
    // mechanism _openDetailDialog's own actions row already uses for its
    // Skip/Open update buttons.
    const footer = document.createElement("div");
    footer.slot = "footer";

    // allowHealthy=true, myReason=null: same Journey B reason set as
    // History's own already-installed entries (this always is one), and
    // nothing to pre-fill -- the nudge only ever offers an entry with no
    // my_verdict at all yet (see _buildUpdatesEmptyState's own scan).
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

  // "Update rules": plain and functional -- the earlier traffic-light
  // framing (and its emoji-dot legend) was dropped entirely
  // (direct user feedback: the emoji looked bad throughout, and the
  // metaphor wasn't pulling its weight). The community layer now has its
  // own separate card (_buildCommunityCard below), not folded into this one.
  // "Postponement": per-size wait_days, "Hide postponed updates" (moved in
  // from General, 2026-08-11, issue #4 -- it's about postponed updates
  // specifically, not a general behavior), and the new optional schedule of
  // allowed ready days/times. The per-size auto-install toggle moved *out*
  // of here into "Auto-update" the same day: installing automatically is a
  // different concern from postponing, and now shares a card with the
  // announcement-notice/always-manual/trusted-voter settings that already
  // only matter once auto-install is in play.
  _buildPostponementCard(tr) {
    const card = document.createElement("ha-card");
    card.outlined = true;
    card.header = tr.settings_header;

    const body = document.createElement("div");
    body.className = "card-content";

    // Normal body size (see _buildGeneralCard's own comment on
    // .section-intro -- real HA reference pages use plain body text for
    // their actual explanation, not a smaller secondary style).
    const hint = document.createElement("p");
    hint.className = "section-intro";
    hint.textContent = tr.settings_hint;
    body.appendChild(hint);

    // ha-settings-row for every row here, not ha-row-item/ha-list-item-base
    // (switched entirely 2026-08-11, direct user feedback pointing at
    // /profile/general's own real "Number format" row -- see
    // _buildGeneralCard's own comment for the full reasoning: ha-settings-
    // row's own content slot gives a control real breathing-room padding
    // instead of tightly centering it, and its own description genuinely
    // wraps). Also fixes the earlier Fitts's-Law problem (an expand-click
    // hiding a single field) for free -- these rows were never expandable
    // to begin with. What each size actually means lives in General's own
    // intro paragraph, not a per-row tooltip (tried, reverted the same
    // day: confirmed live they weren't worth keeping).
    // A real heading over this group of rows, not just settings_hint's own
    // paragraph above -- direct user feedback, 2026-08-11: within-card
    // hierarchy needed the same treatment the page's own card-level
    // structure already had. .subsection-label, not .field-label -- this
    // heads a *group* of rows, not one row's own label+description pair.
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

    // A real divider, not just extra whitespace, ahead of the schedule
    // section below -- direct user feedback, 2026-08-11 ("dividers met 16px
    // padding aan beide kanten?"): the wait-days mechanism above and the
    // schedule below are genuinely separate concerns (the schedule is an
    // optional extra layer on top, see next_allowed_ready's own docstring),
    // worth a harder visual break than a subsection-label alone gives.
    // Styled from ha-form-divider.ts's own real, verified source (a plain
    // <hr>, no dedicated HA component for this outside ha-form itself) --
    // used at every genuine subsection boundary on this page (direct user
    // feedback, 2026-08-11), not between every row within one.
    body.appendChild(document.createElement("hr")).className = "divider";

    // The optional schedule itself (issue #4) -- fully off by default (see
    // coordinator.py's own schedule_from_options). Redesigned 2026-08-11
    // (twice the same day): first pass used a single multi-select for every
    // day (Hick's/Miller's/Jakob's Laws: 7 always-visible expandables gave
    // a rarely-used, fully optional feature far more visual weight than it
    // deserves) with a separate time row appearing underneath once a day
    // was picked -- direct user feedback found the split itself confusing
    // ("waarom moet ik maandag op een andere plek weghalen dan waar ik het
    // instel"): removing a day and configuring its own time lived in two
    // different controls. Now each added day is one self-contained row
    // (name, time, its own remove button) -- add and configure and remove
    // all happen in the same place. The add-control itself only lists days
    // not yet added (so it can't ever need a "remove" of its own), and
    // disappears entirely once all seven are -- nothing left to add.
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

        // Time + remove grouped in their own inner row -- keeps them
        // close together, appended into ha-settings-row's own default
        // (content) slot as a single unit.
        const controls = document.createElement("div");
        controls.className = "schedule-time-row-controls";

        // No .label of its own (direct user feedback: "At" rendered as a
        // second label stacked above the field, redundant with the day
        // name already right next to it) -- field_ready_time_helper above
        // already explains what an empty value means.
        const timeSelector = document.createElement("ha-selector");
        timeSelector.hass = this._hass;
        timeSelector.selector = { time: { no_second: true } };
        timeSelector.required = false;
        timeSelector.value = this._formData[`${day}_ready_time`] || undefined;
        timeSelector.addEventListener("value-changed", (e) => {
          // ha-selector's time value is always "HH:MM:SS" (ha-time-input
          // appends ":00" regardless of no_second, which only hides the
          // seconds field itself) -- truncated to "HH:MM" here since that's
          // what the backend's save schema validates against.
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
      // mode: "dropdown" pinned explicitly -- ha-selector-select's own
      // default heuristic (confirmed against its real source) switches to
      // a radio-button list once fewer than 6 options remain, which here
      // meant the widget's own presentation kept changing shape as days
      // got added. Direct user feedback: keep it a dropdown throughout.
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

    // Moved to the bottom, not the top (reverted 2026-08-11, direct user
    // feedback: "voelt hierarchisch logischer") -- it's a display
    // preference that applies regardless of *which* mechanism above (wait
    // days or the schedule) is currently the binding one, so it reads
    // better as a trailing toggle under both than as the card's own lead
    // setting ahead of the mechanics it modifies the display of. A divider
    // ahead of it too now (direct user feedback, 2026-08-11), not just
    // .subsection-gap -- every subsection boundary on this page gets the
    // same divider treatment, not just the two biggest ones.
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

  // Its own card, always rendered regardless of whether any size's own
  // auto-install toggle is on (see _buildSettingsCard's own comment on
  // this: the trusted-voter override living here is reachable independent
  // of any size toggle, so hiding this card behind one made no sense).
  // Per-size auto-install toggle moved *in* here from "Postponement"
  // (2026-08-11, issue #4): installing automatically is this card's own
  // concern, postponing is Postponement's. No size_*_desc repeated here --
  // that explanation (what each size actually means) lives in Postponement
  // only, whichever card someone opens first.
  // Announcement above the entities list, not below (direct user feedback:
  // that list can grow long and would push the announcement setting
  // further down the page).
  _buildAutoInstallCard(tr) {
    const card = document.createElement("ha-card");
    card.outlined = true;
    card.header = tr.auto_install_section_title;

    const body = document.createElement("div");
    body.className = "card-content";

    // No intro paragraph here (removed 2026-08-11, direct user feedback:
    // "erg overbodig") -- the card header ("Auto-update") and each row's
    // own label already say what this section is, unlike Postponement,
    // which genuinely needs its own lead-in to explain *why* postponing
    // is worth it at all (not something the header alone conveys).

    // Never/always auto-update, first in this card, not after the size/
    // announce rows below, 2026-10-10: these two override everything else
    // in this card (see effective_auto_install_state's own precedence), so
    // reading top to bottom should hit them before the rules they
    // override, not after. Plain stacked ha-settings-rows, same shape as
    // every other row here -- an outlined border per row (tried first) put
    // an outline inside this already-outlined ha-card (card.outlined above),
    // reading as a nested card rather than two more rows of it.
    // Home Assistant Core/Supervisor/OS's own update entities start out as
    // ordinary, pre-populated members of excluded_entities (see
    // __init__.py's own _migrate_default_excluded_entities), not a
    // separate hard-coded exclusion -- removing one of these chips is a
    // real, persisted choice, same as removing anything else from it.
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

    // ha-settings-row for every row here, same real HA settings-row
    // pattern Postponement's own rows use (see that method's own
    // comment) -- no more expandables, no more hand-rolled flex CSS.
    // Same subsection-label treatment as Postponement's own size-rows
    // group -- see that card's own comment.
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
          // Direct user feedback (screenshot): the same drifting-switch
          // misalignment the Notifications dialog's own Sidebar rows had,
          // same cause -- a boolean ha-selector's own internal
          // control, uncontained by this method's own now-zeroed .content
          // padding (see .card-content ha-settings-row's own CSS comment).
          slim: true,
        })
      );
    }
    body.appendChild(autoInstallRows);

    // Same divider treatment as every other subsection boundary on this
    // page now (direct user feedback, 2026-08-11) -- announce_hours is its
    // own concern (when to warn before an auto-install), not another
    // per-size row belonging to the group above it.
    body.appendChild(document.createElement("hr")).className = "divider";

    // New "Announcement" subsection label (direct user feedback,
    // 2026-11-26): announce_hours never had one of its own before, just
    // sitting between two dividers. Now grouped with the new AI
    // entity-picker row below it, same subsection-label treatment as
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

    // Same ha-settings-row shape as every other row on this page now
    // (2026-08-11, direct user feedback, "wees consistent" -- this field
    // was still on the older manually-drawn label+hint+ha-form pattern
    // from before today's redesign). unit_of_measurement gives the field
    // its own "hours" suffix directly, same fix wait_days already got,
    // so the label itself no longer needs "(hours)" spelled out too. Its
    // own description genuinely wraps here (confirmed against
    // ha-settings-row's own real source), no title-attribute fallback
    // needed.
    const announceHoursRow = this._buildSettingsRow(tr, {
      headingText: tr.announce_hours_label,
      descriptionText: tr.announce_hours_helper,
      // min: 0, not 1: issue #19, 0 skips the notice and installs as
      // soon as it's otherwise allowed (announcer.py's own decide_action).
      selector: { number: { min: 0, max: 336, mode: "box", unit_of_measurement: tr.announce_hours_unit } },
      key: "announce_hours",
    });
    body.appendChild(announceHoursRow);

    // AI safety check entity-picker (direct user feedback, 2026-11-26).
    // Optional, never pre-filled (see its own key's default in _loadAll,
    // null until a user picks one by hand), disabled whenever
    // announce_hours is 0, since that already means no cancel-window for
    // anyone (issue #19), the AI included. No ai_task entity at all in
    // this HA instance simply omits the row instead of showing a selector
    // no one could ever use.
    const hasAiTaskEntity = Object.keys(this._hass.states).some((id) => id.startsWith("ai_task."));
    if (hasAiTaskEntity) {
      // narrow (direct user feedback, 2026-11-26, confirmed live on a real
      // phone-width screenshot): every other row through _buildSettingsRow
      // has always had a narrow control of its own (a switch, a number
      // box, see this card's own --settings-row-prefix-flex comment further
      // down for why that 75/25 split was tuned around exactly that), so
      // this is the first row wide enough (an entity selector, especially
      // once it holds a chip) to actually overflow .content and overlap
      // the heading/description instead of just sitting a bit snug.
      // ha-settings-row's own real source (home-assistant/frontend,
      // confirmed directly) has exactly one built-in answer for this: its
      // `narrow` property, which stacks prefix above content instead of
      // splitting them side by side. Nothing sets it automatically, a
      // consumer has to. this._narrow is this panel's own real, HA-
      // provided narrow-viewport signal (see its own narrow setter further
      // up), not a new one invented for this.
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
        // ha-settings-row's own [narrow] state also draws its own
        // border-top (confirmed against its real source, the same pass
        // that found the narrow property itself), meant for its usual
        // case: a genuinely separate settings row of its own further down
        // a long list, not a control stacked under its own label/
        // description right below the row above it. Direct user feedback,
        // 2026-11-26: read as an unwanted divider between Announcement
        // notice and this row. --divider-color is the one and only thing
        // that border reads from (confirmed against the same real
        // source), so overriding it locally, just for this row, removes
        // exactly that line without touching ha-settings-row's divider
        // anywhere else on the page.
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
    // Same typography tokens (--ha-font-*) this project family's other
    // cards already migrated to (see cover-media-card.js) -- so text here
    // matches HA's own scale/weight instead of arbitrary pixel values.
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
