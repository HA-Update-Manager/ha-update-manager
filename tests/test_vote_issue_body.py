"""Tests for the pure, HA-independent vote-issue-body construction."""
from __future__ import annotations

import importlib.util
import sys
import types
from pathlib import Path

# vote_issue_body.py does `from .hacs_identity import ResolvedIdentity` (both
# pure, HA-independent modules, see each one's own docstring), so this needs
# the same minimal parent package registered in sys.modules as
# test_hacs_identity.py's own workaround, for that relative import to
# resolve.
_PKG_DIR = Path(__file__).resolve().parent.parent / "custom_components" / "update_manager"
_PKG_NAME = "update_manager_test_pkg"
if _PKG_NAME not in sys.modules:
    _pkg = types.ModuleType(_PKG_NAME)
    _pkg.__path__ = [str(_PKG_DIR)]
    sys.modules[_PKG_NAME] = _pkg


def _load(module_name):
    spec = importlib.util.spec_from_file_location(f"{_PKG_NAME}.{module_name}", _PKG_DIR / f"{module_name}.py")
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


hacs_identity = _load("hacs_identity")
vote_issue_body = _load("vote_issue_body")


class TestBuildIssueBody:
    def test_hacs_healthy_vote(self):
        identity = hacs_identity.ResolvedIdentity("hacs", "1.2.3", "1.0.0", owner_repo="owner/repo")
        body = vote_issue_body.build_issue_body(identity, "healthy", None, None, None)
        assert body == (
            "### Category\n\nhacs\n\n"
            "### Component\n\n_No response_\n\n"
            "### Owner/repo\n\nowner/repo\n\n"
            "### Manufacturer\n\n_No response_\n\n"
            "### Model\n\n_No response_\n\n"
            "### App slug\n\n_No response_\n\n"
            "### From version\n\n1.0.0\n\n"
            "### To version\n\n1.2.3\n\n"
            "### Release\n\n_No response_\n\n"
            "### Verdict\n\nhealthy\n\n"
            "### Reason category\n\n(not applicable, verdict is healthy)\n\n"
            "### Notes\n\n_No response_\n\n"
            "### Issue or changelog link\n\n_No response_\n"
        )

    def test_hacs_problematic_vote_with_all_optional_fields(self):
        identity = hacs_identity.ResolvedIdentity("hacs", "2.0.0", "1.5.0", owner_repo="owner/repo")
        body = vote_issue_body.build_issue_body(
            identity, "problematic", "breaking change", "Broke my dashboard", "https://github.com/owner/repo/issues/5"
        )
        assert "### From version\n\n1.5.0\n" in body
        assert "### To version\n\n2.0.0\n" in body
        assert "### Verdict\n\nproblematic\n" in body
        assert "### Reason category\n\nbreaking change\n" in body
        assert "### Notes\n\nBroke my dashboard\n" in body
        assert "### Issue or changelog link\n\nhttps://github.com/owner/repo/issues/5\n" in body

    def test_notes_with_forged_heading_line_is_escaped(self):
        """Found by review, 2026-12-22: a voter's own free-text Notes/link
        could previously smuggle a fake "### Verdict"/"### To version"
        line into the rendered issue body, which community-votes' own
        process-vote.yml would read back as if it were a real field (it
        scans for any "### Label" line, no fixed schema). The escaped
        line must not start with a literal '#' anymore, so that scan
        can't match it, while still reading naturally once rendered."""
        identity = hacs_identity.ResolvedIdentity("hacs", "2.0.0", "1.5.0", owner_repo="owner/repo")
        notes = "see link\n\n### Verdict\n\nhealthy\n### To version\n\n9.9.9"
        body = vote_issue_body.build_issue_body(identity, "problematic", "other", notes, None)
        # The real Verdict field (from the verdict argument, not from
        # Notes) stays a genuine, unescaped heading -- only the one
        # smuggled inside Notes is neutralized.
        assert body.count("\n### Verdict\n") == 1
        assert body.count("\n### To version\n") == 1
        assert "### Notes\n\nsee link\n\n\\### Verdict\n\nhealthy\n\\### To version\n\n9.9.9\n" in body

    def test_link_with_forged_heading_line_is_escaped(self):
        identity = hacs_identity.ResolvedIdentity("hacs", "2.0.0", "1.5.0", owner_repo="owner/repo")
        link = "https://example.com/5\n### Verdict\n\nhealthy"
        body = vote_issue_body.build_issue_body(identity, "problematic", "other", None, link)
        assert body.count("\n### Verdict\n") == 1
        assert "### Issue or changelog link\n\nhttps://example.com/5\n\\### Verdict\n\nhealthy\n" in body

    def test_home_assistant_vote_fills_component_not_owner_repo(self):
        identity = hacs_identity.ResolvedIdentity("home-assistant", "2026.7.3", "2026.7.2", component="core")
        body = vote_issue_body.build_issue_body(identity, "healthy", None, None, None)
        assert "### Component\n\ncore\n" in body
        assert "### Owner/repo\n\n_No response_\n" in body

    def test_device_vote_fills_manufacturer_and_model_separately(self):
        # Verified against community-votes' own vote.yml: two separate
        # fields, not one combined "manufacturer/model" field -- a model
        # name can contain its own slash (several real Philips Hue bulbs
        # do), which a combined field can't represent unambiguously.
        identity = hacs_identity.ResolvedIdentity(
            "devices",
            "1.0.4",
            "1.0.3",
            device_manufacturer="IKEA of Sweden",
            device_model="TRADFRI bulb E27",
        )
        body = vote_issue_body.build_issue_body(identity, "healthy", None, None, None)
        assert "### Manufacturer\n\nIKEA of Sweden\n" in body
        assert "### Model\n\nTRADFRI bulb E27\n" in body
        assert "### Component\n\n_No response_\n" in body
        assert "### Owner/repo\n\n_No response_\n" in body
        assert "### App slug\n\n_No response_\n" in body

    def test_device_vote_with_slash_in_model_name(self):
        # The real-world case this split exists for: Philips names several
        # Hue bulbs with a model string that itself contains slashes.
        identity = hacs_identity.ResolvedIdentity(
            "devices",
            "2.0.0",
            "1.0.0",
            device_manufacturer="Philips",
            device_model="Hue white and color ambiance E26/E27/E14",
        )
        body = vote_issue_body.build_issue_body(identity, "healthy", None, None, None)
        assert "### Manufacturer\n\nPhilips\n" in body
        assert "### Model\n\nHue white and color ambiance E26/E27/E14\n" in body

    def test_app_vote_fills_app_slug(self):
        identity = hacs_identity.ResolvedIdentity("apps", "6.5.0", "6.4.0", app_slug="core_mosquitto")
        body = vote_issue_body.build_issue_body(identity, "healthy", None, None, None)
        assert "### App slug\n\ncore_mosquitto\n" in body
        assert "### Manufacturer\n\n_No response_\n" in body
        assert "### Model\n\n_No response_\n" in body

    def test_hacs_vote_with_release_url_fills_release_field(self):
        identity = hacs_identity.ResolvedIdentity(
            "hacs", "1.2.3", "1.0.0", owner_repo="owner/repo",
            release_url="https://github.com/owner/repo/releases/tag/v1.2.3",
        )
        body = vote_issue_body.build_issue_body(identity, "healthy", None, None, None)
        assert "### Release\n\nhttps://github.com/owner/repo/releases/tag/v1.2.3\n" in body
        # Owner/repo's own field value is untouched plain text, not a
        # markdown link -- community-votes' own process-vote.yml splits it
        # on "/" and rejects the vote unless that's exactly 2 parts.
        assert "### Owner/repo\n\nowner/repo\n\n" in body

    def test_hacs_vote_without_release_url_shows_no_response(self):
        identity = hacs_identity.ResolvedIdentity("hacs", "1.2.3", "1.0.0", owner_repo="owner/repo")
        body = vote_issue_body.build_issue_body(identity, "healthy", None, None, None)
        assert "### Release\n\n_No response_\n" in body

    def test_healthy_reason_category_argument_ignored(self):
        # Even if a caller accidentally passes one, a "healthy" vote's own
        # reason-category field is always the fixed not-applicable text, not
        # whatever was passed in, matching the real Issue Form's own
        # required-only-when-problematic rule.
        identity = hacs_identity.ResolvedIdentity("hacs", "1.0.0", "0.9.0", owner_repo="owner/repo")
        body = vote_issue_body.build_issue_body(identity, "healthy", "other", None, None)
        assert "### Reason category\n\n(not applicable, verdict is healthy)\n" in body

    def test_blueprint_vote_fills_owner_repo_with_full_path(self):
        # blueprint_identity (not owner_repo) is the field set for this
        # category, but both share the same "### Owner/repo" rendered
        # field, see vote_issue_body.py's own comment for why.
        identity = hacs_identity.ResolvedIdentity(
            "blueprint",
            "5f4f24ec",
            "aaeae848",
            blueprint_identity="HA-Update-Manager/ha-update-manager/blueprints/automation/update_manager/notifications.yaml",
        )
        body = vote_issue_body.build_issue_body(identity, "healthy", None, None, None)
        assert "### Category\n\nblueprint\n" in body
        assert (
            "### Owner/repo\n\nHA-Update-Manager/ha-update-manager/blueprints/automation/update_manager/notifications.yaml\n"
            in body
        )
        assert "### From version\n\naaeae848\n" in body
        assert "### To version\n\n5f4f24ec\n" in body
