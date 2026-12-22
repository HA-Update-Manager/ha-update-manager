"""Tests for entity_rename.py's relabel_key, plus a source-level regression
guard for issue #28's fix (2026-12-20): async_rename_entity on each of the
5 managers still defining one, and __init__.py's own _apply_entity_rename,
must stay synchronous -- no `async def`, and not scheduled via
hass.async_create_task -- or the exact rename-vs-reactive-recompute race
issue #28 closed reopens silently. staging_skip.py no longer defines
async_rename_entity at all (2026-12-22): its storage moved to unique_id
keys, which a rename never changes, so there's nothing left there for this
guard to check.

homeassistant itself isn't importable in this dev environment (same
limitation test_install_log_retention.py's own module-loading trick works
around for pure logic, but every one of these managers imports real
homeassistant.* modules at the top of its own file, so even that trick
can't load them here), so the regression guard below parses the real
source with ast instead of importing and calling the real classes.
"""
from __future__ import annotations

import ast
import importlib.util
from pathlib import Path

_PKG_DIR = Path(__file__).resolve().parent.parent / "custom_components" / "update_manager"

_spec = importlib.util.spec_from_file_location("update_manager_entity_rename", _PKG_DIR / "entity_rename.py")
entity_rename = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(entity_rename)

_MANAGER_FILES = [
    "coordinator.py",
    "install_manager.py",
    "rollout_manager.py",
    "community_verdict.py",
    "install_log.py",
]


def _find_function(tree: ast.Module, name: str) -> ast.AST | None:
    for node in ast.walk(tree):
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)) and node.name == name:
            return node
    return None


class TestRelabelKey:
    def test_moves_value_to_new_key(self):
        mapping = {"update.old": "skipped_version"}
        result = entity_rename.relabel_key(mapping, "update.old", "update.new")
        assert result == "skipped_version"
        assert mapping == {"update.new": "skipped_version"}

    def test_returns_none_and_does_nothing_if_old_key_missing(self):
        mapping = {"update.other": "value"}
        result = entity_rename.relabel_key(mapping, "update.old", "update.new")
        assert result is None
        assert mapping == {"update.other": "value"}

    def test_overwrites_an_existing_new_key(self):
        mapping = {"update.old": "fresh", "update.new": "stale"}
        result = entity_rename.relabel_key(mapping, "update.old", "update.new")
        assert result == "fresh"
        assert mapping == {"update.new": "fresh"}


class TestAsyncRenameEntityStaysSynchronous:
    def test_each_managers_async_rename_entity_is_a_plain_def(self):
        for filename in _MANAGER_FILES:
            tree = ast.parse((_PKG_DIR / filename).read_text())
            node = _find_function(tree, "async_rename_entity")
            assert node is not None, f"{filename} no longer defines async_rename_entity"
            assert isinstance(node, ast.FunctionDef), (
                f"{filename}'s async_rename_entity is `async def` again -- this reopens "
                "issue #28's rename race, see staging_skip.py's own async_rename_entity docstring"
            )


class TestStagingSkipHasNoRenameMethod:
    def test_staging_skip_does_not_redefine_async_rename_entity(self):
        """Guards the other direction of the 2026-12-22 migration above --
        if async_rename_entity ever reappears here, something is keying
        one of this module's own structures by entity_id again, the exact
        bug the unique_id migration fixed."""
        tree = ast.parse((_PKG_DIR / "staging_skip.py").read_text())
        assert _find_function(tree, "async_rename_entity") is None, (
            "staging_skip.py defines async_rename_entity again -- if a new structure needs "
            "entity_id-keyed storage, this test (and its own docstring above) needs revisiting"
        )


class TestApplyEntityRenameStaysSynchronous:
    def test_apply_entity_rename_is_a_plain_def(self):
        tree = ast.parse((_PKG_DIR / "__init__.py").read_text())
        node = _find_function(tree, "_apply_entity_rename")
        assert node is not None, "__init__.py no longer defines _apply_entity_rename"
        assert isinstance(node, ast.FunctionDef), (
            "_apply_entity_rename is `async def` again -- this reopens issue #28's rename race"
        )

    def test_apply_entity_rename_is_called_directly_not_scheduled(self):
        source = (_PKG_DIR / "__init__.py").read_text()
        assert "_apply_entity_rename(old_entity_id, new_entity_id)" in source
        assert "async_create_task(_apply_entity_rename(" not in source, (
            "_apply_entity_rename is scheduled via hass.async_create_task again -- this reopens "
            "issue #28's rename race, the whole point of making it synchronous was calling it "
            "directly from the registry-updated callback with nothing deferred in between"
        )
