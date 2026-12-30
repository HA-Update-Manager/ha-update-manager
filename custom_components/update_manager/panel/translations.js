/**
 * Update Manager panel: all user-facing copy (English + Dutch), kept in its
 * own file so it's easy to find and edit without wading through the rest of
 * the panel's rendering logic -- direct user feedback, 2026-08-07: "Ik wil
 * alle copy, bij alle projecten, centraal kunnen beheren per taal."
 *
 * Loaded via a dynamic import from update-manager-panel.js's own module
 * scope (see that file's own comment right above where it does so), not a
 * plain static `import`: a static import would fetch this file as its own,
 * independently-cached resource, with none of panel.py's own
 * `_panel_js_cache_key` cache-busting -- exactly the "edited but the
 * browser keeps serving the old one" class of bug that mechanism already
 * exists to prevent for the main panel file itself. The dynamic import
 * instead reuses that exact same `?v=` query string (via import.meta.url),
 * so editing this file busts the browser's cache exactly like editing the
 * main file already does.
 */

// The real current year/month, not a hardcoded example that would
// otherwise silently go stale (e.g. "2026.7" still shown as the calendar-
// versioning example long after that month has passed). Used by
// TRANSLATIONS' own size_small_desc/size_medium_desc below, direct user
// feedback. month is already 1-indexed (getMonth() + 1). Also includes the
// following month/year (found by review, 2026-07-22: this exact rollover
// arithmetic was independently duplicated in both the en and nl
// size_medium_desc entries), so both locales can just consume the values
// instead of each re-deriving them.
function currentCalendarVersion() {
  const now = new Date();
  const year = now.getFullYear();
  const month = now.getMonth() + 1;
  const nextMonth = month === 12 ? 1 : month + 1;
  const nextYear = month === 12 ? year + 1 : year;
  return { year, month, nextYear, nextMonth };
}

// hass.language-driven, same convention this project family's other files
// use (see cover-media-card.js's TRANSLATIONS/_tr) -- flat keys, English as
// the base/fallback language. Found live: a user with hass.language "en"
// still saw an all-Dutch panel, since nothing here ever looked at
// hass.language at all before this.
export const TRANSLATIONS = {
  en: {
    // Explicit BCP-47 locale for absoluteWhen's own toLocaleDateString/
    // toLocaleTimeString calls -- found live: passing `undefined` there
    // uses the browser's own OS-level locale instead, which isn't
    // necessarily the same as hass.language (a user can easily have
    // these two disagree), producing a mixed-language result (e.g. an
    // English "today" from our own tr object right next to a Dutch
    // weekday name from the browser's locale).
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
    // "Update all" button's own click confirmation (see _updateAllInGroup)
    // -- fired immediately, before the actual dispatch/reload work, direct
    // user feedback: clicking it didn't show anything happening right away.
    update_all_started_toast: (count) => (count === 1 ? "Installing 1 update…" : `Installing ${count} updates…`),
    // Updates tab's own overflow (⋮) menu, next to the refresh button --
    // same interaction/component as Home Assistant's own native
    // /config/system/updates page (ha-config-section-updates.ts), deliberately
    // following its pattern. menu_show_skipped_updates matches HA's own real
    // string verbatim (confirmed against home-assistant/frontend's own
    // src/translations/en.json, ui.panel.config.updates.show_skipped: "Show
    // skipped updates") -- menu_show_not_installable_updates has no HA
    // equivalent to match (HA's own page shares one toggle for both groups,
    // ours are independent), written to match that same string's own
    // "Show ... updates" shape and HA's own title_not_installable
    // vocabulary ("not installable").
    menu_show_skipped_updates: "Show skipped updates",
    menu_show_not_installable_updates: "Show not installable updates",
    dash: "–",
    // Deliberately generic, not semver's own vocabulary (renamed
    // 2026-07-16): "Small/Medium/Large" is a scale any version
    // scheme maps onto -- semver, calendar versioning, and git commit
    // hashes each have their own notion of "small" (see semver.py). The
    // _lead/_examples text is the General card's own explanation for each
    // size (_buildGeneralCard) -- the detail dialog's "Jump" fact row
    // shows the _short word only, no room/need for the explanation there.
    size_small_short: "Small",
    // Functions, not plain strings, for the two with a calendar-version
    // example (currentCalendarVersion): always today's real year/month,
    // never a hardcoded date that quietly goes stale. size_large_examples
    // stays a function too, purely so every size_*_examples can be called
    // the same
    // way (see computeHelper below) rather than branching per size.
    // Split from one run-on sentence into a short lead clause plus its own
    // examples array (2026-08-12, direct user feedback): one bullet per
    // example reads faster than the same facts packed into one sentence's
    // worth of parentheticals. The real, live-computed examples
    // (currentCalendarVersion) carry over unchanged, just no longer
    // prefixed with "e.g." now that each is its own line.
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
    // Used in the detail dialog's status alert (see statusText/
    // _openDetailDialog) -- no emoji prefix here, the alert's own color and
    // icon (a real ha-alert, success/info/warning) already carry that, an
    // emoji on top would be redundant. Green means the wait is over,
    // nothing is literally "done" yet on its own -- it may already be
    // auto-installing (status_pending_install below covers that case
    // specifically, with a matching download icon instead of the alert's
    // default one, see timerBadge). Orange is still waiting it out.
    status_ready: "Ready to update",
    status_waiting_manual: (when) => `Ready to update ${when}`,
    status_waiting_soon: "Postponed (almost ready)",
    // Short, unparameterized form -- for the dialog header's brief .state
    // value (matching state-card-update.ts's own short state text, not a
    // full sentence -- the countdown itself already lives in the alert
    // body below via statusText).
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
    // Lowercase, distinct from the Title Case group heading above -- matches
    // ha-config-updates.ts's own row template, confirmed against its real
    // source: `${title} ${latest_version} (${localize("ui.panel.config.updates.skipped")})`.
    status_skipped_suffix: "skipped",
    // Overrides every other status while attributes.in_progress is true
    // (see statusText/timerBadge's own installing check) -- HA's own
    // ui.panel.config.updates.update_in_progress is only ever used as an
    // accessibility label (a spinner's aria-label/ha-progress-ring's own
    // label, confirmed against ha-config-updates.ts's real source), never
    // shown as visible text anywhere in HA itself -- this is our own
    // dialog's status-alert text specifically, which (unlike HA's) has no
    // other way to say what's happening right now.
    status_installing: "Installing…",
    status_pending_install: (when) => `Will update automatically ${when}`,
    // Same "Postponed" group as status_waiting_soon/status_pending_install
    // above, just a different, known reason (see install_manager.py's own
    // self._postponed): a first install attempt already found out this
    // needs a newer HA Core than what's running, no further install
    // attempt happens until that changes.
    status_postponed: (version) => `Postponed until Home Assistant ${version} or newer`,
    timer_postponed: (version) => `HA ${version}+`,
    // Plain " ⋅ " separator, not a parenthetical -- same separator already
    // used elsewhere in this file (e.g. the history entry's
    // "from → to ⋅ when" line) to combine two independent facts.
    always_manual_suffix: " ⋅ Always manual",
    field_excluded_entities: "Never auto-update",
    // "your other auto-update settings", not "what's configured above" --
    // this same string doubles as both the Settings-page row's own
    // description AND the modal's (_openEntityListModal), which has
    // nothing "above" it at all. Direct user feedback, 2026-10-10.
    field_excluded_entities_helper:
      "Still shown normally in Updates and History. Update Manager just never auto-installs these, regardless of your other auto-update settings.",
    // Answers issue #10's own "instant-install allow list" request, direct
    // user feedback, 2026-10-10.
    field_whitelisted_entities: "Always auto-update",
    field_whitelisted_entities_helper:
      "Installs the instant a new version is available, skipping the wait and the community vote check entirely, regardless of your other auto-update settings.",
    entity_list_configured_count: (count) => (count === 1 ? "1 entity" : `${count} entities`),
    save: "Save",
    close: "Close",
    field_wait_days_unit: "days",
    field_auto_install: "Update automatically",
    auto_install_section_title: "Auto-update",
    // Same reasoning as postponement_sizes_label -- a heading over its own
    // group of size rows, not left to the card header alone.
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
    // "That window" (direct user feedback, 2026-11-26): echoes
    // announcement_section_intro's own wording on purpose, the two rows
    // below it build on the concept it introduces rather than each
    // re-explaining the whole idea from scratch.
    announce_hours_helper: "How long that window lasts.",
    // New "Announcement" subsection label (2026-11-26), grouping
    // announce_hours with the new AI entity-picker below it.
    announcement_section_label: "Announcement",
    // Direct user feedback, 2026-11-26: "ready" on its own reads as "the
    // update already happened", not "eligible, about to auto-install".
    // "Ready to install automatically" (echoing this project's own real
    // status_ready/group_ready label, "Ready to update") plus "still waits
    // before it actually does" rules that misreading out. Deliberately
    // doesn't also spell out "by hand or with the AI check below" here
    // (dropped after a second round of this same feedback): the two rows
    // right underneath already say that themselves, repeating it here was
    // redundant.
    announcement_section_intro:
      "An update that's ready to install automatically still waits before it actually does. This is your window to step in.",
    // Shortened (direct user feedback, 2026-11-26): the original, longer
    // helper text overlapped the entity selector on a narrow/phone screen,
    // a real ha-settings-row layout issue this row was the first to
    // trigger (every other row through _buildSettingsRow so far has
    // either a short helper or a narrow control, never both this wide a
    // control with this much text at once).
    ai_safety_check_entity_label: "AI safety check (optional)",
    ai_safety_check_entity_helper: "Reviews the release notes during that window and cancels the install if it finds a concrete reason to.",
    ai_safety_check_entity_disabled_reason: "Needs an announcement notice above 0 hours to have time to run.",
    // The "why" info button next to a "Passed" timeline detail, and its
    // modal (direct user feedback, 2026-11-26).
    ai_safety_check_reason_button_label: "AI safety check details",
    ai_safety_check_reason_title: "AI safety check",
    // Timeline steps (_buildTimeline) -- Ready to update/Installing reuse
    // group_ready/installing_section_title below verbatim (must match the
    // Updates tab's own card names exactly), these two are the only step
    // labels with no existing equivalent elsewhere.
    dialog_timeline_update_available: "Update available",
    dialog_timeline_auto_install: "Auto-install",
    // set_custom_message's own free-text slot (services.py), shown as its
    // own, line-less block below the real timeline steps -- not a step
    // itself (_buildTimeline's own custom_message block, after .last is
    // already assigned), so no "Step N" framing.
    dialog_custom_message_heading: "Custom message",
    // Pointer to the Community section further down this same dialog, not
    // a restatement of it -- shown on the Auto-install step whenever
    // heldBackByCommunity is true.
    dialog_timeline_held_back_pointer: "Held back by the community verdict.",
    // AI safety check outcomes on the Auto-install step (2026-11-26).
    // Passed/failed stay short and neutral on purpose, shown right next to
    // a countdown that's still proceeding either way; cancelled is its own
    // step further down (see u.auto_install_cancelled), reason-less for a
    // plain manual cancel.
    // "found no breaking changes", not the vaguer "Passed the AI safety
    // check" this used to say: direct user feedback, 2026-11-27, a
    // standard/known case can just say what happened directly. The AI's
    // own actual stated reason (which can differ from this default, e.g.
    // "no breaking changes, but note the deprecation warning") is still
    // one tap away via the info button when it exists, unchanged.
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
    // Also the "nothing at all" row of the Community section's own fact
    // stack (see _buildCommunitySection) -- same wording either way, direct
    // user feedback, 2026-07-27: replaces the old question+"not yet rated"
    // pairing, which read as a non-answer with no clear next step.
    community_not_yet_rated: "No one's reported on this jump yet.",
    community_vote_link_prompt: "Link your GitHub account in Settings to vote.",
    // Marks a reason in the reported-reasons list as coming from a
    // configured trusted voter (see buildReasonItem) -- direct user
    // feedback, 2026-07-27: "dat zie ik niet terug", after a trusted
    // voter's own vote didn't show up anywhere even though it's exactly
    // what changes auto-install behavior for this jump (see announcer.py's
    // own effective_auto_install_state). The trusted voter is also named
    // directly in the merged verdict sentence itself now (see
    // community_verdict_named_healthy/problematic), not a separate line.
    community_trusted_voter_label: "Trusted voter",
    community_other_jumps_heading: "Other jumps to this version",
    community_other_jump_line: (fromVersion, badgeTitle) => `From ${fromVersion}: ${badgeTitle}`,
    // Shown right after the (server-side-capped) reasons list whenever
    // more exist than were sent -- see _buildCommunitySection's own
    // hiddenReasonsCount.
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
    community_vote_restart_first: "Restart Home Assistant to rate this update.",
    community_vote_restart_open_repairs: "Repairs",
    community_vote_problematic: "Report as problematic",
    // Shown instead of community_vote_problematic once you've already voted
    // problematic on this jump (GitHub issue #7: the button stays visible on
    // purpose, so a problematic vote's reason/notes/link stay editable, but
    // showing the exact same label/appearance as before voting gave no sign
    // the vote had registered, reading as if it had silently failed).
    community_vote_problematic_update: "Update your report",
    community_vote_submit: "Submit",
    // Collapses the form back to the toggle button, same as never opening
    // it -- found by /code-review, 2026-12-02: the toggle hides itself once
    // the form opens, and nothing used to show it again, leaving no way
    // back short of closing and reopening the whole dialog.
    community_vote_cancel: "Cancel",
    // `updated` (see websocket_api.py's own is_vote_update): a repeat vote
    // on the same version now replaces your earlier one instead of being
    // rejected, 2026-07-23, direct user feedback asking whether a vote
    // could be changed -- said plainly here instead of leaving the previous
    // vote's confirmation text up as if this were the first time.
    // ownRepoHealthyVote (see websocket_api.py's own is_own_repo_healthy_vote):
    // mirrors community-votes' own "asymmetric weight for the repo owner"
    // rule -- a maintainer's own healthy vote on their own release is
    // recorded but never counts toward the tally, so said here instead of
    // showing a generic confirmation the standing then silently contradicts.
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
    // Used to match real HA's own more-info-update.ts wording exactly
    // ("Read release announcement", confirmed live 2026-07-27). Changed to
    // "Open", 2026-08-01, direct user feedback: unlike HA's own dialog,
    // this link can now sit right below release notes we've *already*
    // shown (see appendReleaseNotesSection) -- "Read" implies you haven't
    // seen it yet, which reads oddly right under content you're looking
    // at; "Open" is just about visiting the source, correct either way,
    // whether the notes above are shown or this link is the section's only
    // content.
    dialog_release_announcement: "Open release announcement",
    dialog_history_heading: "History",
    // Shortened to the same "Auto-update (...)" shape as the other three
    // below, direct user feedback, 2026-11-27. "Install method" already
    // says this is about installation, repeating "Automatic"/"Automatically"
    // in every value was no longer pulling its weight.
    // No reason recorded at all: an entry logged before this field existed
    // (2026-07-23), the generic fallback, not "unknown".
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
    // Renamed from "Update Manager" (2026-07-21, direct user feedback): now
    // that this card also covers hide_postponed (merged in from its own
    // former "Visibility in Home Assistant" card), "the settings page's
    // own name repeated as a card title on the settings page" read as odd,
    // and "General" is what this actually is: the settings that aren't
    // specific to any one size, as opposed to "Update rules" (per size)
    // and "Auto-update" (the auto-install mechanism's own details) below
    // it.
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
    // Shown instead of community_section_desc once already linked (direct
    // user feedback, 2026-11-27): the original kept saying "link your
    // GitHub account" even after already doing exactly that.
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
    // Shortened 2026-08-12, direct user feedback: the full itemized list
    // (announcements/installs/hiding) lived in this same one-line helper
    // slot as the settings-row's own control -- the master switch just
    // needs "everything pauses, nothing is lost", not the full inventory
    // of what "everything" means. Split into an on/off pair the same day,
    // further direct user feedback: one static sentence describing what
    // the switch *does* read oddly while it was already off, since
    // nothing about it reflected the actual current state.
    field_enabled_helper_on: "Turning this off pauses every automatic action. Nothing you've configured is lost, it just won't apply until you turn it back on.",
    field_enabled_helper_off: "Every automatic action is currently paused. Nothing you've configured was lost, turn this back on to resume.",
    // Lead-in only -- the per-size explanations themselves (what Small/
    // Medium/Large actually mean) are composed in JS from
    // size_*_short/size_*_lead/size_*_examples directly, not duplicated
    // here as static text: those already carry live calendar-version
    // examples (currentCalendarVersion). Shown in the General card
    // (_buildGeneralCard), no longer a card of its own.
    sizes_intro_lead:
      "Postponement and Auto-update let you set separate rules per size. Every update is grouped into one of these three sizes, based on how big the version jump is:",
    settings_header: "Postponement",
    settings_hint:
      "Postponing is worth it: it gives a release with a bug time to be noticed and fixed before you commit to it.",
    // A real heading over the size rows, not just the intro paragraph above
    // them -- direct user feedback, 2026-08-11 ("de hierarchie is iets wat
    // op de pagina goed is maar in de secties/cards zelf nog niet"): a group
    // of related rows needs its own label to read as one group, the same
    // way excludedLabel/trustedLabel already head their own groups below in
    // Auto-update.
    postponement_sizes_label: "How long do you want to postpone?",
    save: "Save",
    settings_saved_toast: "Settings saved",
    cancel_auto_install: "Cancel",
    // The pending-update dialog's own button, next to Cancel, only while a
    // failed AI safety check hasn't blocked or executed yet -- see
    // install_manager.py's own async_retry_ai_check docstring.
    retry_ai_check: "Try again",
    // The pending-update dialog's own button, next to Cancel -- forces
    // this one jump to evaluate as ready immediately, skipping the rest of
    // its postponement period. Not bare "Ready" (reads as a status, not an
    // action) and not "Ready to install" either (collides with the
    // timeline's own "Ready to update" step, group_ready below). "Ready
    // now" shares its "Ready ___" core word with mark_all_ready's own
    // "Ready all" (the same action applied in bulk) without that
    // collision.
    dialog_force_ready: "Ready now",
    dialog_open_update: "Open update",
    dialog_skip: "Skip",
    dialog_unskip: "Clear skipped",
    group_ready: "Ready to update",
    group_waiting: "Postponed",
    update_all: "Update all",
    // Postponed group's own header button (see _markAllReadyInGroup) --
    // same effect as the per-entity dialog_force_ready button above, just
    // applied to every postponed update at once. "Ready all", matching
    // update_all's own "<verb> all" shape, not "Mark all ready" -- shorter,
    // and shares its own core word with dialog_force_ready, so it reads as
    // the same action applied in bulk.
    mark_all_ready: "Ready all",
    mark_all_ready_started_toast: (count) => (count === 1 ? "Marking 1 update ready…" : `Marking ${count} updates ready…`),
    // The "Installing" section's own title (see _buildInstallingCard) --
    // everything currently installing or held back (the tier gate or the
    // Zigbee model gate, both server-side in rollout_manager.py), pulled
    // out of "Ready to update" entirely rather than reordered there.
    // Generalizes what used to be a per-Zigbee-group-only card.
    installing_section_title: "Installing",
    // Shown instead of the normal timer badge for an entity held back by
    // install_tiers.py's own tier gate -- deliberately generic, not naming
    // which specific update it's waiting for, unlike the Zigbee rollout
    // queue's own single-file "waiting for X" below (always exactly one
    // thing directly in front): the tier ahead here can be several
    // entities at once (every "safe" update in the same batch), so
    // there's no one name to point at.
    tier_waiting_text: "Waiting for other updates to finish first",
    // Shown instead of waiting_for_entity below specifically when
    // rollout_manager.py's own tier-blocking entity is Home Assistant's
    // own Backup Manager sensor (see that module's own
    // _backup_in_progress_entity) -- naming it via waiting_for_entity's
    // own generic phrasing would read as "Waiting for Backup Manager
    // state to finish", technical and unclear about what's actually
    // happening; this says the real, plain fact instead.
    waiting_for_backup_text: "Waiting for backup to finish",
    // Shown instead of the plain waiting_for_backup_text above once
    // rollout_manager.py's own _entity_likely_causing_backup can confidently
    // name whose backup it is -- deliberately not waiting_for_entity below
    // (its own "Waiting for X to finish" phrasing, direct user feedback,
    // 2026-11-24: that reads as waiting for X's whole *install*, when only
    // X's own backup step is actually what's being waited on; X itself may
    // keep installing well after its own backup finishes).
    waiting_for_entity_backup_text: (name) => `Waiting for ${name} to finish backing up`,
    // Shown once an entity crosses rollout_manager.py's own
    // _STUCK_THRESHOLD (a Repair issue is raised at the same time, see
    // that module's own _async_maybe_raise_stuck_issue) -- deliberately
    // different text than tier_waiting_text above: this entity isn't
    // waiting on anything, it IS the obstacle everything else is waiting
    // behind.
    stuck_waiting_text: (duration) => `Installing for ${duration}, longer than usual`,
    duration_hours_minutes: (hours, minutes) => `${hours}h ${minutes}m`,
    duration_minutes: (minutes) => `${minutes}m`,
    // The detail dialog's own stuck alert (see the pending-update dialog's
    // own stuckInfo block) -- states the plain fact, never a guessed
    // cause; dialog_stuck_body_zigbee/_neutral below is where the real,
    // per-entity explanation (or the honest absence of one) lives.
    dialog_stuck_title: (duration) => `Taking longer than usual (${duration})`,
    dialog_stuck_body_zigbee:
      "Is this a battery-powered device? It may need to be woken up first (for example by pressing a button on the device) before the update can actually start.",
    dialog_stuck_body_neutral: "This can still finish on its own. If you'd rather not wait, the rest of the queue can continue.",
    // Deliberately not called "Skip" -- that already exists and means
    // something else (stop suggesting this version). Doesn't cancel the
    // install, which may still finish on its own, it only stops this
    // entity from holding anything else back.
    dialog_stop_waiting: "Stop waiting",
    // Rollout-pacing (see rollout_manager.py): one Zigbee firmware install
    // at a time per network, not several at once (real radio traffic that
    // can destabilize the mesh). Only ever relevant once a second device
    // on the same Zigbee network is asked to install while one is already
    // in flight -- see _buildInstallingCard's own rolloutStatus handling.
    // Reused verbatim for the dialog's own Install button while an entity
    // is queued (not yet its turn): no override, direct user feedback,
    // the queue must stay authoritative, not something a hurried click can
    // jump. "...to finish" (not just the bare name) -- direct user
    // feedback, 2026-08-09: read ambiguously on its own. Shared by the
    // disruption-order tier gate's own "waiting" badge too, 2026-11-13
    // (install_tiers.py, a separate gate from the Zigbee rollout queue
    // this was originally written for) -- same "name the one thing you're
    // actually waiting on" phrasing fits either gate equally well, no
    // gate-specific wording to duplicate for the second one.
    waiting_for_entity: (name) => `Waiting for ${name} to finish`,
    // Community-verdict fact rows (see communityVerdictLines for how these
    // get picked), read-only slice added 2026-07-22:
    // https://github.com/HA-Update-Manager/community-votes. Redesigned
    // 2026-07-27, direct user feedback: rather than one sentence that
    // silently drops whichever count loses (problematic used to always win,
    // even when e.g. 2 people said healthy and only 1 said problematic), a
    // "_mixed" variant shows both numbers whenever both exist. Used
    // whenever nobody named (you, a trusted voter) is in this direction --
    // see community_verdict_named_healthy/problematic below for the
    // attributed version.
    community_verdict_healthy: (count) =>
      `${count} ${count === 1 ? "person" : "people"} reported this jump as healthy.`,
    community_verdict_problematic: (count) =>
      `${count} ${count === 1 ? "person" : "people"} reported this jump as problematic.`,
    community_verdict_mixed: (healthyCount, problematicCount) =>
      `${healthyCount} reported this jump as healthy, ${problematicCount} as problematic.`,
    // The bare word used as the first item in communityDirectionSentence's
    // own name list ("You, @colfin and 2 others reported...") -- always
    // capitalized, it's always the first named item when present.
    community_you_label: "You",
    // The trailing "N others" item in that same name list, once at least
    // one named actor (you or a trusted voter) is already in it -- direct
    // user feedback, 2026-08-19: "others" must never appear on its own,
    // only ever after someone's actually been named.
    community_n_others: (count) => (count === 1 ? "1 other" : `${count} others`),
    // Redesigned 2026-08-19, direct user feedback: one merged sentence per
    // direction, named actors first (you, then trusted voters by @name),
    // then a trailing "and N others" -- replaces the old separate "you
    // row"/"trusted-vote row"/"others" split, and no longer silently omits
    // a direction just because a trusted voter picked the other one.
    // `names` arrives already Oxford-joined (oxfordJoin/communityDirectionSentence).
    // `count` (the direction's total, named + remaining) is unused here --
    // "reported" doesn't conjugate by number in English -- but is passed
    // through for languages that do (see the Dutch block below).
    community_verdict_named_healthy: (names) => `${names} reported this jump as healthy.`,
    community_verdict_named_problematic: (names) => `${names} reported this jump as problematic.`,
    // Count+pluralized, matching ha-config-section-updates.ts's own real
    // title_skipped/title_not_installable convention (confirmed against its
    // source: both are passed {count} and pluralize the same way
    // ui.card.updates.count_updates does) -- direct user feedback: "HA doet
    // '3 skipped updates' en '1 not installable update'. Waarom heb je deze
    // logica niet overgenomen?".
    group_skipped: (count) => `${count} ${count === 1 ? "skipped update" : "skipped updates"}`,
    group_not_installable: (count) => `${count} ${count === 1 ? "not installable update" : "not installable updates"}`,
    // Shared by both empty states below (genuinely nothing left, or
    // everything hidden by choice) -- direct user feedback: hiding
    // skipped/not-installable updates is itself a deliberate choice, so
    // "done" is still the honest headline experience either way; the body
    // text right under it is what actually carries the distinction (and,
    // for the filtered case, that those updates still genuinely exist).
    updates_empty_title: "All caught up!",
    updates_empty: "You're all caught up, nothing needs your attention right now.",
    // Shown instead of updates_empty whenever there genuinely are updates
    // but every one of them is currently hidden by the overflow (⋮) menu's
    // own Show skipped/Show not installable toggles -- direct user
    // feedback: with both switched off, the tab used to render nothing at
    // all, no message, indistinguishable from an actual empty state.
    updates_hidden_by_filter: "Every update is currently hidden. Open the ⋮ menu to show skipped or not installable updates.",
    // The vote-nudge section underneath either empty state above (see
    // _buildUpdatesEmptyState/_renderVoteNudgeCandidate) -- a direct
    // question about the user's own experience with the update, not a
    // flat instruction, matching the row+buttons right under it.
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
    // The History tab's own click-to-load button, shown until the older
    // history has been fetched once (see _loadOlderHistory) -- keeps the
    // default page small so a single websocket response never risks HA's
    // ~4MB message ceiling as the log grows.
    history_load_older: "Show older history",
    loading: "Loading…",
    load_error_title: "Couldn't load Update Manager",
    // home-assistant-js-websocket's own ERR_CONNECTION_LOST case (see
    // WS_ERR_CONNECTION_LOST's own comment) -- a dropped connection, not a
    // genuine backend error, so this says so plainly and suggests the
    // actual fix instead of showing the raw, meaningless numeric code.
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
    // `time` is null whenever the target is exactly midnight (see
    // absoluteWhen's own comment) -- dropped instead of shown as "00:00",
    // which read as genuinely ambiguous (start or end of that day?).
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
    community_vote_restart_first: "Herstart Home Assistant om deze update te beoordelen.",
    community_vote_restart_open_repairs: "Reparaties",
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
    // count (het totaal voor deze richting, genoemd + rest) bepaalt hier wel
    // de vervoeging -- "meldde" bij precies 1 (alleen "Jij", niemand anders),
    // "meldden" zodra er meer dan 1 is (Engels vervoegt "reported" niet mee,
    // zie dat blok voor waarom count daar ongebruikt is).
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
