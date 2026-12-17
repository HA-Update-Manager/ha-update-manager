"""Tests for the pure, HA-independent half of addon_upstream_repos.py --
addon_upstream_repo itself is hass-dependent (device registry), same as
vendor_fallback_urls.py elsewhere in this project, and not unit-tested here;
only verified live.
"""
from __future__ import annotations

import importlib.util
from pathlib import Path

_MODULE_PATH = (
    Path(__file__).resolve().parent.parent
    / "custom_components" / "update_manager" / "addon_upstream_repos.py"
)
_spec = importlib.util.spec_from_file_location("update_manager_addon_upstream_repos", _MODULE_PATH)
addon_upstream_repos = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(addon_upstream_repos)


class TestRepoForFullSlug:
    def test_strips_custom_repository_hash_prefix(self):
        assert addon_upstream_repos._repo_for_full_slug("09e60fb6_scrypted") == ("koush", "scrypted")

    def test_strips_core_repository_prefix_for_unknown_addon(self):
        assert addon_upstream_repos._repo_for_full_slug("core_mosquitto") is None

    def test_addon_slug_with_its_own_underscores_still_resolves(self):
        assert addon_upstream_repos._repo_for_full_slug("core_google_drive_backup") is None

    def test_bare_slug_without_any_prefix_still_matches(self):
        assert addon_upstream_repos._repo_for_full_slug("scrypted") == ("koush", "scrypted")

    def test_strips_custom_repository_hash_prefix_for_go2rtc(self):
        assert addon_upstream_repos._repo_for_full_slug("a0d7b954_go2rtc") == ("AlexxIT", "go2rtc")

    def test_none_slug_returns_none(self):
        assert addon_upstream_repos._repo_for_full_slug(None) is None

    def test_empty_slug_returns_none(self):
        assert addon_upstream_repos._repo_for_full_slug("") is None


class TestNormalizeAddonVersion:
    def test_strips_docker_variant_suffix(self):
        assert addon_upstream_repos.normalize_addon_version("v0.147.0-noble-full") == "v0.147.0"

    def test_strips_any_hyphenated_suffix_generically(self):
        assert addon_upstream_repos.normalize_addon_version("1.2.3-bookworm-slim") == "1.2.3"

    def test_plain_version_without_hyphen_unchanged(self):
        assert addon_upstream_repos.normalize_addon_version("v1.2.3") == "v1.2.3"

    def test_none_stays_none(self):
        assert addon_upstream_repos.normalize_addon_version(None) is None

    def test_empty_string_unchanged(self):
        assert addon_upstream_repos.normalize_addon_version("") == ""
