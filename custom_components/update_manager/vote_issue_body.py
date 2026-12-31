"""Builds a vote issue's body, kept free of HA so the exact format can be
unit tested.

Field labels must match community-votes' vote.yml template for every field
process-vote.yml reads by name, because that script parses "### Label"
blocks. "Release" has no template field and is only there for readers. Field
order doesn't matter to the parser."""
from __future__ import annotations

import re
from typing import Literal

from .hacs_identity import ResolvedIdentity

Verdict = Literal["healthy", "problematic"]

# An ATX heading's leading '#'s (1 to 6, then whitespace or end of line).
_HEADING_LINE_START_RE = re.compile(r"^(#{1,6})(?=\s|$)", re.MULTILINE)


def _escape_markdown_headings(value: str) -> str:
    """Escapes the leading '#'s of any line in voter text that would read as
    a heading. process-vote.yml scans the body for "### Label" lines, so a
    note containing "### Verdict" could otherwise forge a field. The
    backslash is hidden when GitHub renders it."""
    return _HEADING_LINE_START_RE.sub(lambda m: "\\" + m.group(1), value)

# The template's reason_category options, without its "not applicable" choice,
# which build_issue_body fills in for a healthy vote. The vote handler
# validates against this set, so no crafted value can inject fields.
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
    # One identity field per category is filled in and the rest get "_No
    # response_", like a real form submission. Manufacturer and model are
    # separate fields, because model names can contain "/" (such as "Hue white
    # and color ambiance E26/E27/E14").
    #
    # "Release" has no counterpart in vote.yml; process-vote.yml ignores
    # unknown fields. It isn't folded into "Owner/repo" or "To version" because
    # those values are split and used as paths.
    #
    # "Owner/repo" serves both marketplace ("owner/repo") and blueprint
    # ("owner/repo/path/to/file.yaml") votes.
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
