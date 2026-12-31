/**
 * Update Manager panel: all user-facing copy (English and Dutch), kept in its
 * own file so it is easy to find and edit.
 *
 * Loaded with a dynamic import from update-manager-panel.js (see the comment
 * there) rather than a static `import`, so it reuses the panel's `?v=`
 * cache-busting query string (through import.meta.url) and an edit here isn't
 * hidden by the browser cache.
 */

// The real current year and month, so the calendar-versioning examples in
// size_small_desc and size_medium_desc never go stale. month is 1-indexed
// (getMonth() + 1). Also gives the following month and year, so both locales
// use the same rollover.
function currentCalendarVersion() {
  const now = new Date();
  const year = now.getFullYear();
  const month = now.getMonth() + 1;
  const nextMonth = month === 12 ? 1 : month + 1;
  const nextYear = month === 12 ? year + 1 : year;
  return { year, month, nextYear, nextMonth };
}

// Picked by hass.language, like this project family's other files (see
// cover-media-card.js's TRANSLATIONS and _tr): flat keys, with English as the
// fallback.
export const TRANSLATIONS = {
  en: {
    // An explicit BCP-47 locale for absoluteWhen's toLocaleDateString and
    // toLocaleTimeString calls, because `undefined` uses the browser's locale,
    // which can differ from hass.language and mix languages.
    locale: "en",
    tab_updates: "Updates",
    tab_history: "History",
    tab_settings: "Settings",
    refresh: "Refresh",
    // "Checking for updates" (its own name until now) undersold what this
    // button's own single click actually triggers these days: community
    // verdicts, firmware versions, pruning a removed entity's own stale
    // record, AI-check retries, and more, not just a fresh update poll.
    refreshing_toast: "Refreshing Update Manager…",
    refreshed_toast: "Update Manager refreshed",
    // Settings' own footer, for pasting into a GitHub issue (see
    // _copySettingsToClipboard's own comment).
    copy_settings_button: "Copy settings",
    copy_settings_toast: "Settings copied to clipboard",
    copy_settings_failed_toast: "Couldn't copy settings to clipboard",
    // The "Update all" button's click confirmation (see _updateAllInGroup),
    // shown immediately before the dispatch and reload.
    update_all_started_toast: (count) => (count === 1 ? "Installing 1 update…" : `Installing ${count} updates…`),
    // The Updates tab's overflow (⋮) menu next to the refresh button,
    // following HA's own /config/system/updates page
    // (ha-config-section-updates.ts). menu_show_skipped_updates matches HA's
    // string ("Show skipped updates"); menu_show_not_installable_updates has
    // no HA equivalent, because HA uses one toggle for both, so it follows the
    // same "Show ... updates" shape and HA's "not installable" wording.
    menu_show_skipped_updates: "Show skipped updates",
    menu_show_not_installable_updates: "Show not installable updates",
    dash: "–",
    // Generic on purpose: "Small/Medium/Large" fits semver, calendar
    // versioning and commit hashes alike (see semver.py). The _lead and
    // _examples text explains each size in the General card
    // (_buildGeneralCard); the dialog's "Jump" row shows only the _short word.
    size_small_short: "Small",
    // Functions, not strings, for the two with a calendar-version example
    // (currentCalendarVersion), so the date is always current.
    // size_large_examples is a function too, so every size_*_examples is
    // called the same way (see computeHelper). A short lead plus an examples
    // array, one bullet per example.
    size_small_lead: "A patch release, or an update within the same calendar month.",
    size_small_examples: () => {
      const { year, month } = currentCalendarVersion();
      return ["1.0.0 → 1.0.1", `${year}.${month}.0 → ${year}.${month}.1`];
    },
    size_medium_short: "Medium",
    size_medium_lead: "A minor release, a new calendar month or year, or a commit-hash update.",
    size_medium_examples: () => {
      const { year, month, nextYear, nextMonth } = currentCalendarVersion();
      return ["1.0.0 → 1.1.0", `${year}.${month}.0 → ${nextYear}.${nextMonth}.0`, "7sg82tw → 8dhw8wg"];
    },
    size_large_short: "Large",
    size_large_lead: "A major release, a recognized pre-release, or a jump too different to classify.",
    size_large_examples: () => ["1.0.0 → 2.0.0", "1.2.3 → 1.3.0-beta.1"],
    // Used in the dialog's status alert (see statusText and
    // _openDetailDialog), without an emoji, because the ha-alert's colour and
    // icon already carry it. Green means the wait is over (it may already be
    // auto-installing, see status_pending_install and timerBadge); orange
    // means still waiting.
    status_ready: "Ready to update",
    status_waiting_manual: (when) => `Ready to update ${when}`,
    status_waiting_soon: "Postponed (almost ready)",
    // Short form for the dialog header's .state value, like
    // state-card-update.ts; the countdown is in the alert body (statusText).
    status_waiting_short: "Postponed",
    status_skipped: "Skipped",
    // The detail dialog's header badge, opened for a purely historical
    // entry (no pending update being tracked right now at all, so none of
    // the status_* strings above apply): the entity's own real current
    // state.state, "on"/"off", in plain words.
    status_update_available: "Update available",
    status_up_to_date: "Up-to-date",
    // The same dialog header badge, for a History entry whose entity no
    // longer exists at all. Distinct from both strings above, which imply
    // a real, currently-known entity.
    status_unavailable: "Unavailable",
    // Lowercase, unlike the group heading above, matching
    // ha-config-updates.ts's row template: `${title} ${latest_version}
    // (${localize("ui.panel.config.updates.skipped")})`.
    status_skipped_suffix: "skipped",
    // Overrides every other status while attributes.in_progress is true (see
    // statusText and timerBadge). HA only uses
    // ui.panel.config.updates.update_in_progress as an accessibility label;
    // this is our dialog's visible status text.
    status_installing: "Installing…",
    status_pending_install: (when) => `Will update automatically ${when}`,
    // Same "Postponed" group as status_waiting_soon/status_pending_install
    // above, just a different, known reason (see install_manager.py's own
    // self._postponed): a first install attempt already found out this
    // needs a newer HA Core than what's running, no further install
    // attempt happens until that changes.
    status_postponed: (version) => `Postponed until Home Assistant ${version} or newer`,
    timer_postponed: (version) => `HA ${version}+`,
    // A plain " ⋅ " separator, as elsewhere in this file, to combine two
    // independent facts.
    always_manual_suffix: " ⋅ Always manual",
    field_excluded_entities: "Never auto-update",
    // "your other auto-update settings" rather than "what's configured above",
    // because this string is also used in the modal (_openEntityListModal),
    // where nothing is above it.
    field_excluded_entities_helper:
      "Still shown normally in Updates and History. Update Manager just never auto-installs these, regardless of your other auto-update settings.",
    // The instant-install allow list (#10).
    field_whitelisted_entities: "Always auto-update",
    field_whitelisted_entities_helper:
      "Installs the instant a new version is available, skipping the wait and the community vote check entirely, regardless of your other auto-update settings.",
    entity_list_configured_count: (count) => (count === 1 ? "1 entity" : `${count} entities`),
    save: "Save",
    close: "Close",
    field_wait_days_unit: "days",
    field_auto_install: "Update automatically",
    auto_install_section_title: "Auto-update",
    // Like postponement_sizes_label: a heading over its group of size rows.
    auto_install_sizes_label: "Which sizes install automatically?",
    field_hide_postponed: "Hide postponed updates",
    field_hide_postponed_helper: "Hides it from Home Assistant's own update count until it's ready.",
    field_ready_days_add: "Add a day",
    field_ready_remove: (day) => `Remove ${day}`,
    settings_schedule_hint: "Optional: only let an update become ready on specific days.",
    weekday_monday_short: "Monday",
    weekday_tuesday_short: "Tuesday",
    weekday_wednesday_short: "Wednesday",
    weekday_thursday_short: "Thursday",
    weekday_friday_short: "Friday",
    weekday_saturday_short: "Saturday",
    weekday_sunday_short: "Sunday",
    field_trusted_voters: "Trusted voters",
    field_trusted_voters_helper:
      "GitHub usernames you trust more than your own rules. A healthy vote from any of them auto-installs that jump immediately, even over someone else's problematic report.",
    // _buildListSummary's own countText override: the row's own heading
    // already says "Trusted voters", so this just counts usernames
    // instead of repeating it.
    trusted_voters_configured_count: (count) => (count === 1 ? "1 username" : `${count} usernames`),
    announce_hours_label: "Announcement notice",
    announce_hours_unit: "hours",
    // "That window" echoes announcement_section_intro, because the rows below
    // build on what it introduces.
    announce_hours_helper: "How long that window lasts.",
    // The "Announcement" subsection label, grouping announce_hours with the AI
    // entity picker below.
    announcement_section_label: "Announcement",
    // "Ready" alone reads as "already updated", so this says "Ready to install
    // automatically" (echoing status_ready and group_ready) and that it still
    // waits before doing so. The two rows below explain how to act on it.
    announcement_section_intro:
      "An update that's ready to install automatically still waits before it actually does. This is your window to step in.",
    // Kept short, because a longer helper overlapped the entity selector on
    // narrow screens.
    ai_safety_check_entity_label: "AI safety check (optional)",
    ai_safety_check_entity_helper: "Reviews the release notes during that window and cancels the install if it finds a concrete reason to.",
    ai_safety_check_entity_disabled_reason: "Needs an announcement notice above 0 hours to have time to run.",
    // The "why" info button next to a "Passed" timeline detail, and its modal.
    ai_safety_check_reason_button_label: "AI safety check details",
    ai_safety_check_reason_title: "AI safety check",
    // Timeline steps (_buildTimeline). Ready to update and Installing reuse
    // group_ready and installing_section_title, which must match the Updates
    // tab's card names; these two have no equivalent elsewhere.
    dialog_timeline_update_available: "Update available",
    dialog_timeline_auto_install: "Auto-install",
    // set_custom_message's free-text slot (services.py), shown as a block
    // below the timeline steps rather than as a step, so without "Step N".
    dialog_custom_message_heading: "Custom message",
    // Points to the Community section further down the dialog; shown on the
    // Auto-install step when heldBackByCommunity is true.
    dialog_timeline_held_back_pointer: "Held back by the community verdict.",
    // AI safety check outcomes on the Auto-install step. Passed and failed
    // stay short and neutral, next to a countdown that continues either way;
    // cancelled is its own step (see u.auto_install_cancelled), without a
    // reason for a manual cancel. "found no breaking changes" states the usual
    // outcome directly; the AI's own reason is one tap away through the info
    // button.
    dialog_timeline_ai_check_passed: "AI safety check found no breaking changes.",
    // Fallback only, for the one "failed" case with no known, standard
    // shape (an ai_task call itself failing after retries: a raw,
    // unpredictable provider error), still paired with the info button.
    // The two standard failures below show their own sentence directly
    // instead, no button needed (ai_check_reason_code picks which, see
    // websocket_api.py's own comment).
    dialog_timeline_ai_check_failed: "AI safety check failed, update proceeds as scheduled.",
    dialog_timeline_ai_check_failed_no_release_notes: "AI safety check failed because no release notes were available.",
    dialog_timeline_ai_check_failed_fetch_error: "AI safety check failed because the release notes could not be fetched.",
    dialog_timeline_cancelled: "Cancelled.",
    dialog_timeline_cancelled_reason: (reason) => `Cancelled by AI safety check: ${reason}`,
    // Its own step (see Step 3b in the dialog's own build method), title
    // kept short, the actual explanation (with the version comparison)
    // lives in dialog_timeline_postponed_detail below.
    dialog_timeline_postponed: "Postponed",
    dialog_timeline_postponed_detail: (required, current) =>
      `Requires Home Assistant ${required}. You're currently on ${current}.`,
    dialog_timeline_native_auto_update: "Managed by Home Assistant",
    dialog_timeline_native_auto_update_detail:
      "Home Assistant's own “Auto update” toggle is on for this entity, so it installs this update itself, on its own schedule.",
    dialog_community_verdict_disclaimer:
      "A collected opinion from other users, not a guarantee. Be extra careful with safety-relevant devices (locks, alarms, smoke detectors).",
    // Also the "nothing at all" row of the Community section (see
    // _buildCommunitySection), with the same wording.
    community_not_yet_rated: "No one's reported on this jump yet.",
    community_vote_link_prompt: "Link your GitHub account in Settings to vote.",
    // Marks a reason in the reported-reasons list as coming from a configured
    // trusted voter (see buildReasonItem), because their vote changes
    // auto-install behaviour (see announcer.py's
    // effective_auto_install_state). Trusted voters are also named in the
    // merged verdict sentence (community_verdict_named_healthy and
    // _problematic).
    community_trusted_voter_label: "Trusted voter",
    community_other_jumps_heading: "Other jumps to this version",
    community_other_jump_line: (fromVersion, badgeTitle) => `From ${fromVersion}: ${badgeTitle}`,
    // Shown after the server-capped reasons list when more exist than were
    // sent (see _buildCommunitySection's hiddenReasonsCount).
    community_problematic_reasons_more: (count) => (count === 1 ? "+1 more" : `+${count} more`),
    community_report_toggle: "Report a known issue",
    // Shown instead of community_report_toggle only where the AI safety
    // check's own reason is already visible right above this button and
    // gets prefilled into the form it opens (the auto_install_cancelled
    // branch of _buildTimeline's own addReportControls): the action here
    // is sharing that specific reason as a known issue, not reporting an
    // issue in general.
    community_report_toggle_ai_reason: "Report as a known issue",
    community_report_intro:
      "Already know this update will cause problems, e.g. from the release notes? Report it before installing, so others are warned before they update too.",
    community_vote_healthy: "Mark as healthy",
    community_vote_restart_first: "Restart Home Assistant to vote on this update.",
    community_vote_problematic: "Report as problematic",
    // Shown instead of community_vote_problematic once you've already voted
    // problematic on this jump (GitHub issue #7: the button stays visible on
    // purpose, so a problematic vote's reason/notes/link stay editable, but
    // showing the exact same label/appearance as before voting gave no sign
    // the vote had registered, reading as if it had silently failed).
    community_vote_problematic_update: "Update your report",
    community_vote_submit: "Submit",
    // Collapses the form back to the toggle button, which hides itself while
    // the form is open.
    community_vote_cancel: "Cancel",
    // `updated` (see websocket_api.py's is_vote_update): a repeat vote on the
    // same version replaces your earlier one, so this says so instead of a
    // first-time confirmation. ownRepoHealthyVote (see websocket_api.py's
    // is_own_repo_healthy_vote): a maintainer's healthy vote on their own
    // release is recorded but doesn't count, so this explains why the tally
    // doesn't move.
    community_vote_confirmed_healthy: (updated, ownRepoHealthyVote) => {
      if (ownRepoHealthyVote) {
        return "Marked as healthy. As the maintainer, this doesn't count toward the community tally, but thanks!";
      }
      return updated ? "Vote updated to healthy." : "Marked as healthy. Thanks for helping others.";
    },
    community_vote_confirmed_problematic: (updated) =>
      updated ? "Vote updated to problematic." : "Marked as problematic. Thanks for helping others.",
    community_vote_reason_required: "Pick a reason first.",
    vote_field_reason_category: "Reason",
    vote_field_notes: "Notes (optional)",
    vote_field_link: "Issue or changelog link (optional)",
    vote_reason_broken: "Broken functionality",
    vote_reason_requires_newer: "Requires a newer HA version",
    vote_reason_dev_build: "Dev/pre-release build",
    vote_reason_breaking_change: "Breaking change",
    vote_reason_other: "Other",
    // "Open" rather than HA's "Read release announcement", because this link
    // can sit right below notes we already show, where "Read" reads oddly.
    dialog_release_announcement: "Open release announcement",
    dialog_history_heading: "History",
    // The same "Auto-update (...)" shape as the three below; "Install method"
    // already says it is about installing. No reason recorded at all: an entry
    // from before this field existed, so the generic fallback rather than
    // "unknown".
    dialog_history_auto: "Auto-update",
    dialog_history_changelog: "View changelog",
    dialog_history_installed_at: "Installed",
    dialog_history_method_label: "Install method",
    dialog_history_method_manual: "Manual",
    dialog_history_method_rules: "Auto-update (your rules)",
    dialog_history_method_trusted: (names) => `Auto-update (trusted vote from ${names})`,
    dialog_history_method_whitelist: "Auto-update (always)",
    dialog_history_backup_label: "Backup",
    dialog_history_backup_yes: "Taken before installing",
    dialog_release_notes_heading: "Release notes",
    // toVersion spelled out, once known. See insertReleaseNotesSection's own
    // comment; the download-count suffix is built separately, right next
    // to this text, not part of this string.
    dialog_release_notes_heading_version: (v) => `Release notes ${v}`,
    // Used instead of the plain version form above whenever the compiled
    // notes actually span more than one version (an intermediate patch
    // between what you're on and the target), same formatVersionJump
    // arrow format History's own subtitle already uses elsewhere. See
    // insertReleaseNotesSection's own spansMultipleVersions comment.
    dialog_release_notes_heading_jump: (jump) => `Release notes ${jump}`,
    dialog_upstream_release_notes: (repo) => `${repo}'s own release notes:`,
    dialog_community_heading: "Community",
    list_and: "and",
    dialog_more_info: "More info",
    dialog_menu_marketplace: "Marketplace",
    dialog_menu_visit: "Visit",
    dialog_menu_repository: "Repository",
    dialog_menu_about: "About",
    // Spook's own blueprint-update entities only (see
    // _resolveSpookBlueprintInfo's own top comment), always has a real
    // count by the time this shows at all, no plain, countless fallback
    // needed the way dialog_menu_issue_tracker_count below has one.
    // dialog_menu_scripts_count is the same thing for a script Blueprint,
    // not an automation one, a genuinely different count, so its own
    // label rather than reusing the automations one for both.
    dialog_menu_automations_count: (n) => `Automations (${n})`,
    dialog_menu_scripts_count: (n) => `Scripts (${n})`,
    // Count is 0 above: no real list to land on, so this instead points
    // at the Blueprints page itself (search-prefilled), a genuinely
    // different destination that needs its own label, not "Automations
    // (0)"/"Scripts (0)" pointing somewhere that isn't automations or
    // scripts at all. Same plain-page-name style as dialog_menu_repository/
    // dialog_menu_about above, not a verb like the earlier "Find
    // blueprint" draft read as.
    dialog_menu_blueprints: "Blueprints",
    dialog_menu_issue_tracker: "Issues",
    // Marketplace's own real open-issue count, resolved async
    // (_resolveMarketplaceInfo). Only shown once that's actually known; see
    // dialog_menu_issue_tracker above for the plain fallback.
    dialog_menu_issue_tracker_count: (n) => `Issues (${n})`,
    paused_banner: "Update Manager is paused. Nothing below will be updated, announced, or hidden automatically.",
    // "General": the settings that aren't tied to one size, as opposed to
    // "Update rules" (per size) and "Auto-update" below, and now also
    // hide_postponed.
    notifications_section_title: "Notifications",
    notifications_section_desc: "Choose what shows up in the Sidebar and on your phone.",
    notifications_configure_button: "Configure",
    notifications_blueprint_title_migrating: "Still using the old push-notification blueprint",
    notifications_blueprint_intro_migrating: (count) =>
      count === 1
        ? "You have 1 automation using it. Support for it ends around February 2027. Set up Phone below, then remove the automation, so you don't get everything twice in the meantime."
        : `You have ${count} automations using it. Support for it ends around February 2027. Set up Phone below, then remove the automation, so you don't get everything twice in the meantime.`,
    notifications_blueprint_edit_link: "Edit the automation",
    notifications_channel_sidebar: "Sidebar",
    notifications_channel_phone: "Phone",
    notifications_targets_title: "Phone",
    notifications_targets_hint: "Who would you like to notify when a Phone toggle below is on?",
    notifications_categories_label: "Notify me when",
    notifications_category_scheduled: "Auto-install scheduled",
    notifications_category_scheduled_desc: "An update is counting down to an automatic install.",
    notifications_category_manual: "Needs manual install",
    notifications_category_manual_desc: "An update is ready, but won't install itself.",
    notifications_category_installed: "Installed",
    notifications_category_installed_desc: "An update finished installing.",
    notifications_category_failed: "Failed",
    notifications_category_failed_desc: "An install attempt failed.",
    notifications_category_stuck: "Stuck",
    notifications_category_stuck_desc: "An install started but stopped making progress.",
    community_section_title: "Help others",
    community_section_desc:
      "Become part of the community: link your GitHub account to vote on whether an update turned out healthy or problematic.",
    // Shown instead of community_section_desc once an account is linked.
    community_section_desc_linked: "Thanks for being part of the community. Vote on whether an update turned out healthy or problematic whenever you get the chance.",
    community_link: "Link GitHub account",
    community_unlink: "Unlink",
    community_linked_as: (username) => `Linked as @${username}`,
    voter_stats_summary: (count) => (count === 1 ? "1 vote cast so far" : `${count} votes cast so far`),
    community_relink: "Re-link",
    community_link_expired_as: (username) =>
      `Your GitHub link (@${username}) is no longer valid. Re-link your account to keep voting.`,
    community_link_instructions: "Go to the page below and enter this code:",
    community_link_waiting: "Waiting for you to approve on GitHub...",
    community_link_timed_out: "The linking code expired before it was approved, try again.",
    community_link_failed: "Linking failed or was declined, try again.",
    enabled_section_title: "General",
    field_enabled: "Update Manager",
    // Short, because the master switch only needs "everything pauses, nothing
    // is lost". An on and off pair, so the text reflects the current state.
    field_enabled_helper_on: "Turning this off pauses every automatic action. Nothing you've configured is lost, it just won't apply until you turn it back on.",
    field_enabled_helper_off: "Every automatic action is currently paused. Nothing you've configured was lost, turn this back on to resume.",
    // Lead-in only: the explanations of Small, Medium and Large are composed
    // in JS from size_*_short, size_*_lead and size_*_examples, which carry
    // live calendar examples (currentCalendarVersion). Shown in the General
    // card (_buildGeneralCard).
    sizes_intro_lead:
      "Postponement and Auto-update let you set separate rules per size. Every update is grouped into one of these three sizes, based on how big the version jump is:",
    settings_header: "Postponement",
    settings_hint:
      "Postponing is worth it: it gives a release with a bug time to be noticed and fixed before you commit to it.",
    // A real heading over the size rows, so they read as one group, like
    // excludedLabel and trustedLabel in Auto-update.
    postponement_sizes_label: "How long do you want to postpone?",
    save: "Save",
    settings_saved_toast: "Settings saved",
    cancel_auto_install: "Cancel",
    // The pending-update dialog's button next to Cancel, shown only while a
    // failed AI safety check hasn't blocked or executed yet (see
    // install_manager.py's async_retry_ai_check).
    retry_ai_check: "Try again",
    // The pending-update dialog's button next to Cancel: makes this jump ready
    // immediately, skipping the rest of its postponement. Not "Ready" (reads
    // as a status) nor "Ready to install" (clashes with the timeline's "Ready
    // to update" step); "Ready now" shares its core word with mark_all_ready's
    // "Ready all".
    dialog_force_ready: "Ready now",
    dialog_open_update: "Open update",
    dialog_skip: "Skip",
    dialog_unskip: "Clear skipped",
    group_ready: "Ready to update",
    group_waiting: "Postponed",
    update_all: "Update all",
    // The Postponed group's header button (see _markAllReadyInGroup):
    // dialog_force_ready for every postponed update at once. "Ready all"
    // matches update_all's "<verb> all" shape.
    mark_all_ready: "Ready all",
    mark_all_ready_started_toast: (count) => (count === 1 ? "Marking 1 update ready…" : `Marking ${count} updates ready…`),
    // The "Installing" section's own title (see _buildInstallingCard) --
    // everything currently installing or held back (the tier gate or the
    // Zigbee model gate, both server-side in rollout_manager.py), pulled
    // out of "Ready to update" entirely rather than reordered there.
    // Generalizes what used to be a per-Zigbee-group-only card.
    installing_section_title: "Installing",
    // Shown instead of the timer badge for an entity held back by
    // install_tiers.py's tier gate. Generic, because the tier ahead can be
    // several entities at once, unlike the Zigbee queue's single "waiting for
    // X".
    tier_waiting_text: "Waiting for other updates to finish first",
    // Shown instead of waiting_for_entity when the blocking entity is HA's
    // Backup Manager sensor (see rollout_manager.py's
    // _backup_in_progress_entity), because "Waiting for Backup Manager state
    // to finish" would be unclear.
    waiting_for_backup_text: "Waiting for backup to finish",
    // Shown instead of waiting_for_backup_text once rollout_manager.py's
    // _entity_likely_causing_backup can name whose backup it is. Not
    // waiting_for_entity, because only X's backup is being waited on, not its
    // whole install.
    waiting_for_entity_backup_text: (name) => `Waiting for ${name} to finish backing up`,
    // Shown once an entity crosses rollout_manager.py's _STUCK_THRESHOLD (a
    // Repair issue is raised then too, see _async_maybe_raise_stuck_issue).
    // Different from tier_waiting_text: this entity is the obstacle, not the
    // one waiting.
    stuck_waiting_text: (duration) => `Installing for ${duration}, longer than usual`,
    duration_hours_minutes: (hours, minutes) => `${hours}h ${minutes}m`,
    duration_minutes: (minutes) => `${minutes}m`,
    // The dialog's stuck alert (the stuckInfo block): states the fact without
    // guessing a cause; dialog_stuck_body_zigbee and _neutral carry the
    // per-entity explanation.
    dialog_stuck_title: (duration) => `Taking longer than usual (${duration})`,
    dialog_stuck_body_zigbee:
      "Is this a battery-powered device? It may need to be woken up first (for example by pressing a button on the device) before the update can actually start.",
    dialog_stuck_body_neutral: "This can still finish on its own. If you'd rather not wait, the rest of the queue can continue.",
    // Not called "Skip", which already means something else. It doesn't cancel
    // the install; it only stops this entity from holding others back.
    dialog_stop_waiting: "Stop waiting",
    // Rollout pacing (see rollout_manager.py): one Zigbee firmware install at
    // a time per network, only relevant once a second device on the network is
    // asked to install while one is in flight (see _buildInstallingCard's
    // rolloutStatus). Also used for the dialog's Install button while an
    // entity is queued, with no override, so the queue stays authoritative.
    // "...to finish", because the bare name was ambiguous. The tier gate's
    // "waiting" badge (install_tiers.py) uses it too.
    waiting_for_entity: (name) => `Waiting for ${name} to finish`,
    // Community-verdict rows (see communityVerdictLines; data from
    // https://github.com/HA-Update-Manager/community-votes). A "_mixed"
    // variant shows both numbers when both directions have votes, instead of
    // dropping one. Used when nobody named (you, a trusted voter) voted in
    // this direction; see community_verdict_named_healthy and _problematic for
    // the attributed version.
    community_verdict_healthy: (count) =>
      `${count} ${count === 1 ? "person" : "people"} reported this jump as healthy.`,
    community_verdict_problematic: (count) =>
      `${count} ${count === 1 ? "person" : "people"} reported this jump as problematic.`,
    community_verdict_mixed: (healthyCount, problematicCount) =>
      `${healthyCount} reported this jump as healthy, ${problematicCount} as problematic.`,
    // The word used as the first item in communityDirectionSentence's name
    // list ("You, @colfin and 2 others reported..."), always capitalised
    // because it always comes first.
    community_you_label: "You",
    // The trailing "N others" item in that list, only once someone is named;
    // "others" never appears alone.
    community_n_others: (count) => (count === 1 ? "1 other" : `${count} others`),
    // One sentence per direction: named actors first (you, then trusted voters
    // by @name), then "and N others". `names` arrives already joined
    // (oxfordJoin, communityDirectionSentence). `count` (named plus the rest)
    // is unused in English, because "reported" doesn't change with number, but
    // other languages need it (see the Dutch block).
    community_verdict_named_healthy: (names) => `${names} reported this jump as healthy.`,
    community_verdict_named_problematic: (names) => `${names} reported this jump as problematic.`,
    // Counted and pluralised, matching ha-config-section-updates.ts's
    // title_skipped and title_not_installable ("3 skipped updates", "1 not
    // installable update").
    group_skipped: (count) => `${count} ${count === 1 ? "skipped update" : "skipped updates"}`,
    group_not_installable: (count) => `${count} ${count === 1 ? "not installable update" : "not installable updates"}`,
    // Shared by both empty states below (nothing left, or everything hidden by
    // choice): hiding updates is a choice, so "done" is still the headline;
    // the body text carries the difference.
    updates_empty_title: "All caught up!",
    updates_empty: "You're all caught up, nothing needs your attention right now.",
    // Shown instead of updates_empty when updates exist but the overflow (⋮)
    // menu's toggles hide them all, so the tab isn't silently blank.
    updates_hidden_by_filter: "Every update is currently hidden. Open the ⋮ menu to show skipped or not installable updates.",
    // The vote nudge below either empty state (see _buildUpdatesEmptyState and
    // _renderVoteNudgeCandidate): a question about the user's experience,
    // matching the buttons under it.
    vote_nudge_heading: "How did this update treat you?",
    // Skips to the next candidate without voting (see _advanceVoteNudge) --
    // a plain, no-opinion way out for whoever genuinely doesn't know/care
    // about this specific jump, distinct from either vote button above it.
    vote_nudge_skip: "Skip",
    history_empty: "No updates logged yet.",
    // History's own date sections (see historySections), relative rather
    // than a fixed calendar date range in the heading itself, same spirit
    // as relativeTime/absoluteWhen elsewhere in this file: "This week"
    // stays true and readable all week, a literal date range would need
    // recomputing (and re-reading) every single day.
    history_section_today: "Today",
    history_section_yesterday: "Yesterday",
    history_section_this_week: "This week",
    history_section_this_month: "This month",
    history_section_earlier: "Earlier",
    // The History tab's click-to-load button, shown until older history was
    // fetched once (see _loadOlderHistory), so a single websocket response
    // stays well below HA's ~4MB message limit.
    history_load_older: "Show older history",
    loading: "Loading…",
    load_error_title: "Couldn't load Update Manager",
    // home-assistant-js-websocket's ERR_CONNECTION_LOST (see
    // WS_ERR_CONNECTION_LOST): a dropped connection, not a backend error, so
    // this says so and suggests the fix instead of a numeric code.
    load_error_connection_lost: "Connection to Home Assistant was lost. Reload the page once it's back.",
    units: [
      ["year", "years"],
      ["month", "months"],
      ["week", "weeks"],
      ["day", "days"],
      ["hour", "hours"],
      ["minute", "minutes"],
    ],
    relative_ago: (n, unit) => `${n} ${unit} ago`,
    relative_future: (n, unit) => `in ${n} ${unit}`,
    relative_just_now: "just now",
    relative_soon: "very soon",
    // `time` is null when the target is exactly midnight (see absoluteWhen),
    // so "00:00" with its start-or-end ambiguity is never shown.
    when_today: (time) => (time ? `Today ${time}` : "Today"),
    when_tomorrow: (time) => (time ? `Tomorrow ${time}` : "Tomorrow"),
    when_yesterday: (time) => (time ? `Yesterday ${time}` : "Yesterday"),
    when_weekday: (weekday, time) => (time ? `${weekday} ${time}` : weekday),
    when_date: (date, time) => (time ? `${date}, ${time}` : date),
  },
  nl: {
    locale: "nl",
    tab_updates: "Updates",
    tab_history: "Historie",
    tab_settings: "Instellingen",
    refresh: "Vernieuwen",
    refreshing_toast: "Update Manager wordt ververst…",
    refreshed_toast: "Update Manager ververst",
    copy_settings_button: "Instellingen kopiëren",
    copy_settings_toast: "Instellingen gekopieerd naar klembord",
    copy_settings_failed_toast: "Kopiëren naar klembord mislukt",
    update_all_started_toast: (count) => (count === 1 ? "1 update wordt geïnstalleerd…" : `${count} updates worden geïnstalleerd…`),
    menu_show_skipped_updates: "Overgeslagen updates tonen",
    menu_show_not_installable_updates: "Niet-installeerbare updates tonen",
    dash: "–",
    size_small_short: "Klein",
    size_small_lead: "Een patch-release, of een update binnen dezelfde kalendermaand.",
    size_small_examples: () => {
      const { year, month } = currentCalendarVersion();
      return ["1.0.0 → 1.0.1", `${year}.${month}.0 → ${year}.${month}.1`];
    },
    size_medium_short: "Middel",
    size_medium_lead: "Een minor-release, een nieuwe kalendermaand of -jaar, of een commit-update.",
    size_medium_examples: () => {
      const { year, month, nextYear, nextMonth } = currentCalendarVersion();
      return ["1.0.0 → 1.1.0", `${year}.${month}.0 → ${nextYear}.${nextMonth}.0`, "7sg82tw → 8dhw8wg"];
    },
    size_large_short: "Groot",
    size_large_lead: "Een major-release, een herkende pre-release, of een sprong die niet te classificeren is.",
    size_large_examples: () => ["1.0.0 → 2.0.0", "1.2.3 → 1.3.0-beta.1"],
    status_ready: "Klaar om te updaten",
    status_waiting_manual: (when) => `Klaar om te updaten ${when}`,
    status_waiting_soon: "Uitgesteld (bijna zo ver)",
    status_waiting_short: "Uitgesteld",
    status_skipped: "Overgeslagen",
    status_skipped_suffix: "overgeslagen",
    status_update_available: "Update beschikbaar",
    status_up_to_date: "Up-to-date",
    status_unavailable: "Niet beschikbaar",
    status_installing: "Bezig met installeren…",
    status_pending_install: (when) => `Wordt automatisch geüpdatet ${when}`,
    status_postponed: (version) => `Uitgesteld tot Home Assistant ${version} of nieuwer`,
    timer_postponed: (version) => `HA ${version}+`,
    always_manual_suffix: " ⋅ Altijd handmatig",
    field_excluded_entities: "Nooit automatisch updaten",
    field_excluded_entities_helper:
      "Blijven gewoon zichtbaar bij Updates en Historie. Update Manager installeert ze alleen nooit automatisch, ongeacht je overige auto-update-instellingen.",
    field_whitelisted_entities: "Altijd automatisch updaten",
    field_whitelisted_entities_helper:
      "Installeert direct zodra er een nieuwe versie beschikbaar is, en slaat daarbij de wachttijd en de community-stemcontrole helemaal over, ongeacht je overige auto-update-instellingen.",
    entity_list_configured_count: (count) => (count === 1 ? "1 entiteit" : `${count} entiteiten`),
    save: "Opslaan",
    close: "Sluiten",
    field_wait_days_unit: "dagen",
    field_auto_install: "Automatisch updaten",
    auto_install_section_title: "Auto-update",
    auto_install_sizes_label: "Welke groottes installeer je automatisch?",
    field_trusted_voters: "Vertrouwde stemmers",
    field_trusted_voters_helper:
      "GitHub-gebruikersnamen die je meer vertrouwt dan je eigen regels. Een probleemloze stem van een van hen installeert die sprong meteen automatisch, ook als iemand anders 'm als problematisch meldde.",
    trusted_voters_configured_count: (count) => (count === 1 ? "1 gebruikersnaam" : `${count} gebruikersnamen`),
    field_hide_postponed: "Uitgestelde updates verbergen",
    field_hide_postponed_helper: "Verbergt 'm uit Home Assistants eigen update-telling tot 'ie klaar is.",
    field_ready_days_add: "Dag toevoegen",
    field_ready_remove: (day) => `${day} verwijderen`,
    settings_schedule_hint: "Optioneel: laat een update alleen op specifieke dagen ready worden.",
    weekday_monday_short: "Maandag",
    weekday_tuesday_short: "Dinsdag",
    weekday_wednesday_short: "Woensdag",
    weekday_thursday_short: "Donderdag",
    weekday_friday_short: "Vrijdag",
    weekday_saturday_short: "Zaterdag",
    weekday_sunday_short: "Zondag",
    announce_hours_label: "Aankondigingstermijn",
    announce_hours_unit: "uur",
    announce_hours_helper: "Hoelang dat venster duurt.",
    announcement_section_label: "Aankondiging",
    announcement_section_intro:
      "Een update die klaarstaat om automatisch te installeren, wacht nog even voordat dat echt gebeurt. Dit is je venster om in te grijpen.",
    ai_safety_check_entity_label: "AI-veiligheidscheck (optioneel)",
    ai_safety_check_entity_helper: "Beoordeelt de release notes binnen dat venster en annuleert de installatie als daar een concrete reden voor is.",
    ai_safety_check_entity_disabled_reason: "Vereist een aankondigingstermijn hoger dan 0 uur om tijd te hebben om te draaien.",
    ai_safety_check_reason_button_label: "Details AI-veiligheidscheck",
    ai_safety_check_reason_title: "AI-veiligheidscheck",
    dialog_timeline_update_available: "Update beschikbaar",
    dialog_timeline_auto_install: "Auto-install",
    dialog_custom_message_heading: "Aangepast bericht",
    dialog_timeline_held_back_pointer: "Tegengehouden door het communityoordeel.",
    dialog_timeline_ai_check_passed: "AI-veiligheidscheck vond geen breaking changes.",
    dialog_timeline_ai_check_failed: "AI-veiligheidscheck mislukt, update gaat door zoals gepland.",
    dialog_timeline_ai_check_failed_no_release_notes: "AI-veiligheidscheck mislukt: er waren geen release notes beschikbaar.",
    dialog_timeline_ai_check_failed_fetch_error: "AI-veiligheidscheck mislukt: de release notes konden niet worden opgehaald.",
    dialog_timeline_cancelled: "Geannuleerd.",
    dialog_timeline_cancelled_reason: (reason) => `Geannuleerd door AI-veiligheidscheck: ${reason}`,
    dialog_timeline_postponed: "Uitgesteld",
    dialog_timeline_postponed_detail: (required, current) =>
      `Vereist Home Assistant ${required}. Jij hebt nu ${current}.`,
    dialog_timeline_native_auto_update: "Wordt beheerd door Home Assistant",
    dialog_timeline_native_auto_update_detail:
      "Home Assistant's eigen “Auto update” staat aan voor deze entiteit, dus hij installeert deze update zelf, op zijn eigen moment.",
    dialog_community_verdict_disclaimer:
      "Een verzamelde mening van andere gebruikers, geen garantie. Wees extra voorzichtig bij veiligheidsgevoelige apparaten (sloten, alarmen, rookmelders).",
    community_not_yet_rated: "Niemand heeft nog iets over deze sprong gemeld.",
    community_vote_link_prompt: "Koppel je GitHub-account in Instellingen om te stemmen.",
    community_trusted_voter_label: "Vertrouwde stemmer",
    community_other_jumps_heading: "Andere sprongen naar deze versie",
    community_other_jump_line: (fromVersion, badgeTitle) => `Van ${fromVersion}: ${badgeTitle}`,
    community_problematic_reasons_more: (count) => (count === 1 ? "+1 meer" : `+${count} meer`),
    community_report_toggle: "Meld een bekend probleem",
    community_report_toggle_ai_reason: "Meld als bekend probleem",
    community_report_intro:
      "Weet je al dat deze update problemen gaat geven, bijvoorbeeld via de release notes? Meld dat vast voordat je 'm installeert, zodat anderen gewaarschuwd zijn voordat ze zelf updaten.",
    community_vote_healthy: "Markeer als probleemloos",
    community_vote_restart_first: "Herstart Home Assistant om op deze update te stemmen.",
    community_vote_problematic: "Meld als problematisch",
    community_vote_problematic_update: "Werk je melding bij",
    community_vote_submit: "Versturen",
    community_vote_cancel: "Annuleren",
    community_vote_confirmed_healthy: (updated, ownRepoHealthyVote) => {
      if (ownRepoHealthyVote) {
        return "Gemarkeerd als probleemloos. Als maker telt dit niet mee voor de community-telling, maar toch bedankt!";
      }
      return updated ? "Stem gewijzigd naar probleemloos." : "Gemarkeerd als probleemloos. Bedankt dat je anderen hiermee helpt.";
    },
    community_vote_confirmed_problematic: (updated) =>
      updated ? "Stem gewijzigd naar problematisch." : "Gemarkeerd als problematisch. Bedankt dat je anderen hiermee helpt.",
    community_vote_reason_required: "Kies eerst een reden.",
    vote_field_reason_category: "Reden",
    vote_field_notes: "Toelichting (optioneel)",
    vote_field_link: "Issue- of changelog-link (optioneel)",
    vote_reason_broken: "Functionaliteit kapot",
    vote_reason_requires_newer: "Vereist nieuwere HA-versie",
    vote_reason_dev_build: "Dev/pre-release-build",
    vote_reason_breaking_change: "Breaking change",
    vote_reason_other: "Anders",
    dialog_release_announcement: "Release-aankondiging openen",
    dialog_history_heading: "Geschiedenis",
    dialog_history_auto: "Auto-update",
    dialog_history_changelog: "Changelog bekijken",
    dialog_history_installed_at: "Geïnstalleerd",
    dialog_history_method_label: "Installatiemethode",
    dialog_history_method_manual: "Handmatig",
    dialog_history_method_rules: "Auto-update (eigen regels)",
    dialog_history_method_trusted: (names) => `Auto-update (vertrouwde stem van ${names})`,
    dialog_history_method_whitelist: "Auto-update (altijd)",
    dialog_history_backup_label: "Back-up",
    dialog_history_backup_yes: "Gemaakt voor het installeren",
    dialog_release_notes_heading: "Release notes",
    dialog_release_notes_heading_version: (v) => `Release notes ${v}`,
    dialog_release_notes_heading_jump: (jump) => `Release notes ${jump}`,
    dialog_upstream_release_notes: (repo) => `Eigen release notes van ${repo}:`,
    dialog_community_heading: "Community",
    list_and: "en",
    dialog_more_info: "Meer info",
    dialog_menu_marketplace: "Marketplace",
    dialog_menu_visit: "Bezoeken",
    dialog_menu_repository: "Repository",
    dialog_menu_about: "Over",
    dialog_menu_automations_count: (n) => `Automatiseringen (${n})`,
    dialog_menu_scripts_count: (n) => `Scripts (${n})`,
    dialog_menu_blueprints: "Blueprints",
    dialog_menu_issue_tracker: "Issues",
    dialog_menu_issue_tracker_count: (n) => `Issues (${n})`,
    paused_banner: "Update Manager staat gepauzeerd. Niets hieronder wordt automatisch geüpdatet, aangekondigd of verborgen.",
    notifications_section_title: "Meldingen",
    notifications_section_desc: "Kies wat er in de zijbalk en op je telefoon verschijnt.",
    notifications_configure_button: "Instellen",
    notifications_blueprint_title_migrating: "Je gebruikt nog de oude blueprint voor pushmeldingen",
    notifications_blueprint_intro_migrating: (count) =>
      count === 1
        ? "Je hebt 1 automatisering die hem gebruikt. Ondersteuning hiervoor stopt rond februari 2027. Stel hieronder Telefoon in, en verwijder daarna de automatisering, zodat je niet tijdelijk alles dubbel krijgt."
        : `Je hebt ${count} automatiseringen die hem gebruiken. Ondersteuning hiervoor stopt rond februari 2027. Stel hieronder Telefoon in, en verwijder daarna de automatisering, zodat je niet tijdelijk alles dubbel krijgt.`,
    notifications_blueprint_edit_link: "Automatisering bewerken",
    notifications_channel_sidebar: "Zijbalk",
    notifications_channel_phone: "Telefoon",
    notifications_targets_title: "Telefoon",
    notifications_targets_hint: "Wie wil je laten weten als een Telefoon-schakelaar hieronder aan staat?",
    notifications_categories_label: "Meld me wanneer",
    notifications_category_scheduled: "Auto-installatie gepland",
    notifications_category_scheduled_desc: "Een update telt af naar een automatische installatie.",
    notifications_category_manual: "Handmatige installatie nodig",
    notifications_category_manual_desc: "Een update is klaar, maar installeert zichzelf niet.",
    notifications_category_installed: "Geïnstalleerd",
    notifications_category_installed_desc: "Een update is klaar met installeren.",
    notifications_category_failed: "Mislukt",
    notifications_category_failed_desc: "Een installatiepoging is mislukt.",
    notifications_category_stuck: "Vastgelopen",
    notifications_category_stuck_desc: "Een installatie is gestart maar maakt geen voortgang meer.",
    community_section_title: "Help anderen",
    community_section_desc:
      "Word onderdeel van de community: koppel je GitHub-account om te stemmen of een update probleemloos of problematisch bleek.",
    community_section_desc_linked: "Bedankt dat je deel uitmaakt van de community. Stem zo nu en dan of een update probleemloos of problematisch bleek.",
    community_link: "GitHub-account koppelen",
    community_unlink: "Ontkoppelen",
    community_linked_as: (username) => `Gekoppeld als @${username}`,
    voter_stats_summary: (count) => (count === 1 ? "1 stem uitgebracht tot nu toe" : `${count} stemmen uitgebracht tot nu toe`),
    community_relink: "Opnieuw koppelen",
    community_link_expired_as: (username) =>
      `Je GitHub-koppeling (@${username}) is niet meer geldig. Koppel je account opnieuw om te kunnen blijven stemmen.`,
    community_link_instructions: "Ga naar onderstaande pagina en voer deze code in:",
    community_link_waiting: "Wachten tot je akkoord geeft op GitHub...",
    community_link_timed_out: "De koppelcode is verlopen voordat 'm werd goedgekeurd, probeer het opnieuw.",
    community_link_failed: "Koppelen is mislukt of geweigerd, probeer het opnieuw.",
    enabled_section_title: "Algemeen",
    field_enabled: "Update Manager",
    field_enabled_helper_on: "Uitzetten pauzeert elke automatische actie. Niets van wat je hebt ingesteld gaat verloren, het wordt alleen niet toegepast totdat je dit weer aanzet.",
    field_enabled_helper_off: "Elke automatische actie staat nu gepauzeerd. Niets van wat je hebt ingesteld is verloren gegaan, zet dit weer aan om te hervatten.",
    sizes_intro_lead:
      "Bij Uitstel en Auto-update stel je per grootte je eigen regels in. Elke update valt in een van deze drie groottes, op basis van hoe groot de versiesprong is:",
    settings_header: "Uitstel",
    settings_hint:
      "Uitstellen loont: het geeft een release met een fout de tijd om opgemerkt en gerepareerd te " +
      "worden voordat jij 'm installeert.",
    postponement_sizes_label: "Hoelang wil je uitstellen?",
    save: "Opslaan",
    settings_saved_toast: "Instellingen opgeslagen",
    cancel_auto_install: "Annuleren",
    retry_ai_check: "Opnieuw proberen",
    dialog_force_ready: "Nu klaar",
    dialog_open_update: "Update openen",
    dialog_skip: "Overslaan",
    dialog_unskip: "Overslaan ongedaan maken",
    group_ready: "Klaar om te updaten",
    group_waiting: "Uitgesteld",
    update_all: "Alles updaten",
    mark_all_ready: "Alles klaar",
    mark_all_ready_started_toast: (count) =>
      count === 1 ? "1 update wordt klaar gemarkeerd…" : `${count} updates worden klaar gemarkeerd…`,
    installing_section_title: "Bezig met installeren",
    tier_waiting_text: "Wacht tot andere updates eerst klaar zijn",
    waiting_for_backup_text: "Wacht tot back-up klaar is",
    waiting_for_entity_backup_text: (name) => `Wacht tot ${name} klaar is met back-uppen`,
    stuck_waiting_text: (duration) => `Installeert al ${duration}, langer dan gebruikelijk`,
    duration_hours_minutes: (hours, minutes) => `${hours}u ${minutes}m`,
    duration_minutes: (minutes) => `${minutes}m`,
    dialog_stuck_title: (duration) => `Duurt langer dan gebruikelijk (${duration})`,
    dialog_stuck_body_zigbee:
      "Is dit een batterij-gevoed apparaat? Dan moet het misschien eerst wakker gemaakt worden (bijvoorbeeld door op een knopje op het apparaat te drukken) voordat de update daadwerkelijk kan starten.",
    dialog_stuck_body_neutral: "Dit kan nog gewoon goedkomen. Wil je niet langer wachten, dan gaat de rest van de wachtrij verder.",
    dialog_stop_waiting: "Stop met wachten",
    waiting_for_entity: (name) => `Wacht tot ${name} klaar is`,
    community_verdict_healthy: (count) =>
      `${count} ${count === 1 ? "persoon meldt" : "mensen melden"} deze sprong als probleemloos.`,
    community_verdict_problematic: (count) =>
      `${count} ${count === 1 ? "persoon meldt" : "mensen melden"} deze sprong als problematisch.`,
    community_verdict_mixed: (healthyCount, problematicCount) =>
      `${healthyCount} ${healthyCount === 1 ? "persoon meldt" : "mensen melden"} deze sprong als probleemloos, ${problematicCount} als problematisch.`,
    community_you_label: "Jij",
    community_n_others: (count) => (count === 1 ? "1 ander" : `${count} anderen`),
    // count (the total for this direction, named plus the rest) decides the
    // verb form in Dutch: "meldde" for exactly 1 (only "Jij"), "meldden" for
    // more (English doesn't change "reported", see that block).
    community_verdict_named_healthy: (names, count) => `${names} ${count === 1 ? "meldde" : "meldden"} deze sprong als probleemloos.`,
    community_verdict_named_problematic: (names, count) => `${names} ${count === 1 ? "meldde" : "meldden"} deze sprong als problematisch.`,
    group_skipped: (count) => `${count} ${count === 1 ? "overgeslagen update" : "overgeslagen updates"}`,
    group_not_installable: (count) =>
      `${count} ${count === 1 ? "niet installeerbare update" : "niet installeerbare updates"}`,
    updates_empty_title: "Helemaal bij!",
    updates_empty: "Je bent helemaal bij, niets heeft nu je aandacht nodig.",
    updates_hidden_by_filter: "Alle updates zijn nu verborgen. Open het ⋮-menu om overgeslagen of niet-installeerbare updates te tonen.",
    vote_nudge_heading: "Hoe is deze update bevallen?",
    vote_nudge_skip: "Overslaan",
    history_empty: "Nog geen updates gelogd.",
    history_section_today: "Vandaag",
    history_section_yesterday: "Gisteren",
    history_section_this_week: "Deze week",
    history_section_this_month: "Deze maand",
    history_section_earlier: "Eerder",
    history_load_older: "Toon oudere geschiedenis",
    loading: "Laden…",
    load_error_title: "Kon Update Manager niet laden",
    load_error_connection_lost: "Verbinding met Home Assistant is verbroken. Herlaad de pagina zodra die terug is.",
    units: [
      ["jaar", "jaar"],
      ["maand", "maanden"],
      ["week", "weken"],
      ["dag", "dagen"],
      ["uur", "uur"],
      ["minuut", "minuten"],
    ],
    relative_ago: (n, unit) => `${n} ${unit} geleden`,
    relative_future: (n, unit) => `over ${n} ${unit}`,
    relative_just_now: "zojuist",
    relative_soon: "zo dadelijk",
    when_today: (time) => (time ? `vandaag ${time}` : "vandaag"),
    when_tomorrow: (time) => (time ? `morgen ${time}` : "morgen"),
    when_yesterday: (time) => (time ? `gisteren ${time}` : "gisteren"),
    when_weekday: (weekday, time) => (time ? `${weekday} ${time}` : weekday),
    when_date: (date, time) => (time ? `${date}, ${time}` : date),
  },
};
