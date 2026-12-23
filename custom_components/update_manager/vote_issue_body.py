"""Pure, HA-independent construction of a vote issue's body text, split out
from community_vote.py specifically so this stays unit-testable without a
live hass, same reasoning as semver.py/staging.py/hacs_identity.py being
their own dependency-free modules. Worth its own tests: this exact string
format is easy to get subtly wrong (a label typo, a wrong field order) and
hard to catch by reading alone, this session already found two real,
shipped format mismatches on the reading side (release_url's shape, a
missing v-prefix normalization) that a test would have caught immediately.

Field labels must match community-votes' own `.github/ISSUE_TEMPLATE/vote.yml`
exactly for every field that Action's own process-vote.yml actually reads
back out by name (Category, Component, Owner/repo, Manufacturer, Model, App
slug, From/To version, Verdict, Reason category, Notes, Issue or changelog
link): that script parses the rendered "### Label" shape a real Issue Form
submission produces, not a custom API of its own. "Release" is the one
exception, added 2026-08-01 with no vote.yml counterpart at all -- see
build_issue_body's own comment for why that's safe. Order itself doesn't
matter to parsing (process-vote.yml builds a label -> value dict, not a
positional read), only human readability of the rendered issue.
"""
from __future__ import annotations

import re
from typing import Literal

from .hacs_identity import ResolvedIdentity

Verdict = Literal["healthy", "problematic"]

# Matches an ATX heading's own leading '#'s (1-6, followed by whitespace or
# end of line) anywhere a line starts with one -- see
# _escape_markdown_headings's own docstring for why this needs neutralizing
# in free-text voter input before it goes into an issue body.
_HEADING_LINE_START_RE = re.compile(r"^(#{1,6})(?=\s|$)", re.MULTILINE)


def _escape_markdown_headings(value: str) -> str:
    """Neutralizes any line that would itself read as a markdown ATX
    heading, by escaping its own leading '#'s -- found by review,
    2026-12-22: free-text voter input (notes/link) used to be
    interpolated into this issue's body completely unescaped, and
    community-votes' own process-vote.yml parses the rendered body by
    scanning for "### Label" lines with no fixed schema at all (this
    module's own docstring), rather than reading a structured format --
    the exact same header-injection class this module already closed for
    reason_category (REASON_CATEGORIES' own comment), just never applied
    to notes/link. A line inside a voter's own Notes field reading
    "### Verdict\\n\\nhealthy" would forge a field that script reads back
    as if it were the real one. A backslash before a line's own leading
    '#'s stops a markdown renderer from treating it as a heading at all
    (GitHub shows the text exactly as typed, backslash itself hidden),
    and, the actual point here, means the raw line no longer starts with
    a literal '#' either, so it can't match that scanner's own line-start
    pattern anymore."""
    return _HEADING_LINE_START_RE.sub(lambda m: "\\" + m.group(1), value)

# The real Issue Form's own reason_category dropdown options (verified
# against community-votes' vote.yml, see this module's own docstring),
# minus its "(not applicable, verdict is healthy)" option (never a real
# user choice, always the fixed value build_issue_body substitutes below
# for a healthy vote). websocket_api.py's own `update_manager/vote` command
# validates against this same set server-side (found by review: it used to
# accept any string, which then got written verbatim into a public GitHub
# issue's body as a "### Reason category" field, letting a crafted value
# forge/inject later fields).
REASON_CATEGORIES = (
    "broken functionality",
    "requires a newer HA version",
    "is a dev/pre-release build",
    "breaking change",
    "other",
)


def _field(label: str, value: str | None) -> str:
    return f"### {label}\n\n{value if value else '_No response_'}\n"


def build_issue_body(
    identity: ResolvedIdentity,
    verdict: Verdict,
    reason_category: str | None,
    notes: str | None,
    link: str | None,
) -> str:
    # One field per category (component / owner_repo / device_manufacturer+
    # device_model / app_slug) filled in, the rest "_No response_", same as
    # a real Issue Form submission where the other categories' fields were
    # simply never shown/touched. Manufacturer and model are two separate
    # fields here, matching community-votes' own vote.yml -- found live,
    # 2026-12-20: that repo used to have one combined "Manufacturer/model"
    # field, split on "/" on arrival and rejected unless exactly 2 parts
    # came out, which silently rejected every vote for a device whose own
    # model name contains a slash (several real Philips Hue bulbs do, e.g.
    # "Hue white and color ambiance E26/E27/E14"). Sending the two
    # separately here means there's nothing left to split on that side at
    # all, for any model name.
    #
    # "Release" (added 2026-08-01) is the one field here with no counterpart
    # in community-votes' own vote.yml, safe to add anyway -- verified
    # directly against that repo's own process-vote.yml: parseFields()
    # captures every "### Label" block it finds into a plain object with no
    # fixed schema, and the rest of the script only ever reads specific
    # known keys (Category, Owner/repo, etc.) back out of it, so an unknown
    # extra key just sits there unread, never rejected or misparsed.
    # Deliberately not folded into "Owner/repo" itself, though: that field's
    # own value *is* structurally used (that Action's marketplace branch
    # does `ownerRepo.split("/")` and rejects the whole vote unless that's
    # exactly 2 parts, its blueprint branch the same but requiring 3+),
    # same for "To version" (used verbatim to build the per-version storage
    # path/issue title). A markdown link or an appended URL in either
    # would break real, load-bearing parsing, not just sit there unused
    # like this new field does.
    #
    # "Owner/repo" itself is shared between the marketplace and blueprint
    # categories (identity.owner_repo / identity.blueprint_identity are
    # mutually exclusive, see ResolvedIdentity's own docstring), a plain
    # "owner/repo" for marketplace, "owner/repo/path/to/file.yaml" for
    # blueprint. Same field, same split("/")-based parsing on the
    # community-votes side either way, just a different minimum part count.
    return "\n".join(
        [
            _field("Category", identity.category),
            _field("Component", identity.component),
            _field("Owner/repo", identity.owner_repo or identity.blueprint_identity),
            _field("Manufacturer", identity.device_manufacturer),
            _field("Model", identity.device_model),
            _field("App slug", identity.app_slug),
            _field("From version", identity.from_version),
            _field("To version", identity.to_version),
            _field("Release", identity.release_url),
            _field("Verdict", verdict),
            _field(
                "Reason category",
                reason_category if verdict == "problematic" else "(not applicable, verdict is healthy)",
            ),
            _field("Notes", _escape_markdown_headings(notes) if notes else notes),
            _field("Issue or changelog link", _escape_markdown_headings(link) if link else link),
        ]
    )
