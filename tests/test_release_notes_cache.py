"""Tests for the pure, HA-independent release-notes cache."""
from __future__ import annotations

import importlib.util
import sys
import types
from pathlib import Path

# release_notes_cache.py does `from .install_log_retention import DEFAULT_POLICY`
# (both pure, HA-independent modules, see each one's own docstring), so this
# needs the same minimal parent package registered in sys.modules as
# test_github_release_notes.py's own workaround, for that relative import to
# resolve.
_PKG_DIR = Path(__file__).resolve().parent.parent / "custom_components" / "update_manager"
_PKG_NAME = "update_manager_test_pkg_release_notes_cache"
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


release_notes_cache = _load("release_notes_cache")

ReleaseNotesCache = release_notes_cache.ReleaseNotesCache
HISTORY_FLOOR = release_notes_cache.HISTORY_FLOOR


def _result(from_version="1.0.0", to_version="2.0.0", owner=None, repo=None, notes="notes"):
    return {"from_version": from_version, "to_version": to_version, "owner": owner, "repo": repo, "notes": notes}


class TestPending:
    def test_get_pending_misses_when_empty(self):
        cache = ReleaseNotesCache()
        assert cache.get_pending("update.foo", "1.0.0", "2.0.0") is None

    def test_set_then_get_pending_hits_on_exact_match(self):
        cache = ReleaseNotesCache()
        result = _result()
        cache.set_pending("update.foo", result)
        assert cache.get_pending("update.foo", "1.0.0", "2.0.0") == result

    def test_get_pending_misses_on_a_different_to_version(self):
        """A newer version becoming available while the old one was still
        pending makes the old entry stale, not a fallback match."""
        cache = ReleaseNotesCache()
        cache.set_pending("update.foo", _result(to_version="2.0.0"))
        assert cache.get_pending("update.foo", "1.0.0", "3.0.0") is None

    def test_get_pending_misses_on_a_different_from_version(self):
        cache = ReleaseNotesCache()
        cache.set_pending("update.foo", _result(from_version="1.0.0"))
        assert cache.get_pending("update.foo", "1.5.0", "2.0.0") is None

    def test_pop_pending_removes_and_returns_on_match(self):
        cache = ReleaseNotesCache()
        result = _result()
        cache.set_pending("update.foo", result)
        assert cache.pop_pending("update.foo", "1.0.0", "2.0.0") == result
        assert cache.get_pending("update.foo", "1.0.0", "2.0.0") is None

    def test_pop_pending_still_evicts_on_a_version_mismatch(self):
        """Doubles as this entity's own eviction regardless of whether the
        match succeeds -- it just stopped being pending either way."""
        cache = ReleaseNotesCache()
        cache.set_pending("update.foo", _result(to_version="2.0.0"))
        assert cache.pop_pending("update.foo", "1.0.0", "9.9.9") is None
        assert "update.foo" not in cache.pending_entity_ids()

    def test_pop_pending_on_an_unknown_entity_is_a_harmless_none(self):
        cache = ReleaseNotesCache()
        assert cache.pop_pending("update.unknown", "1.0.0", "2.0.0") is None

    def test_evict_pending_removes_regardless_of_version(self):
        cache = ReleaseNotesCache()
        cache.set_pending("update.foo", _result())
        cache.evict_pending("update.foo")
        assert "update.foo" not in cache.pending_entity_ids()

    def test_fetching_guard_round_trip(self):
        cache = ReleaseNotesCache()
        assert cache.is_fetching("update.foo") is False
        cache.mark_fetching("update.foo")
        assert cache.is_fetching("update.foo") is True
        cache.clear_fetching("update.foo")
        assert cache.is_fetching("update.foo") is False


class TestHistoryFloor:
    def test_get_from_history_misses_when_empty(self):
        cache = ReleaseNotesCache()
        assert cache.get_from_history("update.foo", "1.0.0", "2.0.0") is None

    def test_add_then_get_from_history_hits_on_exact_match(self):
        cache = ReleaseNotesCache()
        result = _result(owner="acme", repo="widget")
        cache.add_to_history("update.foo", result)
        assert cache.get_from_history("update.foo", "1.0.0", "2.0.0") == result

    def test_history_floor_keeps_only_the_most_recent_entries(self):
        """Older entries beyond HISTORY_FLOOR fall off, oldest first --
        install_log_retention.py's own per_entity_floor concept, just in
        memory instead of on disk."""
        cache = ReleaseNotesCache()
        for i in range(HISTORY_FLOOR + 2):
            cache.add_to_history("update.foo", _result(from_version=f"{i}.0.0", to_version=f"{i + 1}.0.0"))
        # The very first one added is long gone.
        assert cache.get_from_history("update.foo", "0.0.0", "1.0.0") is None
        # The most recent HISTORY_FLOOR entries are still there.
        assert cache.get_from_history("update.foo", f"{HISTORY_FLOOR + 1}.0.0", f"{HISTORY_FLOOR + 2}.0.0") is not None
        assert cache.get_from_history("update.foo", f"{HISTORY_FLOOR}.0.0", f"{HISTORY_FLOOR + 1}.0.0") is not None

    def test_history_is_independent_per_entity(self):
        cache = ReleaseNotesCache()
        cache.add_to_history("update.foo", _result())
        assert cache.get_from_history("update.bar", "1.0.0", "2.0.0") is None
