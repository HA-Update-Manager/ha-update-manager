"""Tests for the pure, HA-independent restart-pending check."""
from __future__ import annotations

import importlib.util
import sys
from pathlib import Path
from types import SimpleNamespace

_PKG_DIR = Path(__file__).resolve().parent.parent / "custom_components" / "update_manager"

_spec = importlib.util.spec_from_file_location("restart_pending", _PKG_DIR / "restart_pending.py")
restart_pending = importlib.util.module_from_spec(_spec)
sys.modules[_spec.name] = restart_pending
_spec.loader.exec_module(restart_pending)


def _issue(issue_id="restart_required_123_v1.2.0", domain="hacs", active=True):
    return SimpleNamespace(issue_id=issue_id, domain=domain, active=active)


class TestHasRestartIssue:
    def test_active_issue_matches(self):
        assert restart_pending.has_restart_issue([_issue()], "hacs", "123") is True

    def test_inactive_issue_after_restart_is_ignored(self):
        assert restart_pending.has_restart_issue([_issue(active=False)], "hacs", "123") is False

    def test_other_repository_with_shared_prefix_is_ignored(self):
        assert restart_pending.has_restart_issue([_issue()], "hacs", "12") is False

    def test_other_domain_is_ignored(self):
        assert restart_pending.has_restart_issue([_issue(domain="other")], "hacs", "123") is False
