"""Tests for the pure, HA-independent Phone push-notification logic."""
from __future__ import annotations

import importlib.util
from pathlib import Path

_MODULE_PATH = (
    Path(__file__).resolve().parent.parent
    / "custom_components" / "update_manager" / "notify_phone.py"
)
_spec = importlib.util.spec_from_file_location("update_manager_notify_phone", _MODULE_PATH)
notify_phone = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(notify_phone)


class TestIsNotifyEntity:
    def test_notify_domain_entity_id(self):
        assert notify_phone.is_notify_entity("notify.mobile_app_iphone") is True

    def test_legacy_service_name_has_no_dot(self):
        assert notify_phone.is_notify_entity("family_notifications") is False

    def test_a_dotted_id_from_another_domain_is_not_a_notify_entity(self):
        assert notify_phone.is_notify_entity("light.kitchen") is False


class TestNotifyTargetsFromOptions:
    def test_missing_key_defaults_to_empty(self):
        assert notify_phone.notify_targets_from_options({}) == []

    def test_reads_the_configured_list(self):
        options = {"notify_targets": ["notify.mobile_app_iphone", "family_notifications"]}
        assert notify_phone.notify_targets_from_options(options) == [
            "notify.mobile_app_iphone",
            "family_notifications",
        ]


class TestPhoneTitle:
    def test_english_default(self):
        assert notify_phone.phone_title("stuck", "en") == "Update stuck"

    def test_dutch(self):
        assert notify_phone.phone_title("stuck", "nl") == "Update vastgelopen"

    def test_unknown_language_falls_back_to_english(self):
        assert notify_phone.phone_title("installed", "fr") == "Update installed"


class TestPhoneMessage:
    def test_scheduled(self):
        message = notify_phone.phone_message(
            "scheduled", "en", name="Music Assistant", to_version="2.9.13", when="28-12-2026 10:00"
        )
        assert message == "Music Assistant to version 2.9.13 on 28-12-2026 10:00."

    def test_installed(self):
        message = notify_phone.phone_message(
            "installed", "en", name="Music Assistant", from_version="2.9.12", to_version="2.9.13"
        )
        assert message == "Music Assistant updated from 2.9.12 to 2.9.13."

    def test_failed_warning_not_accepted(self):
        message = notify_phone.phone_message(
            "failed", "en", name="Zigbee bulb", to_version="1.2.0", reason="warning_not_accepted"
        )
        assert "open Marketplace" in message

    def test_failed_generic_reason(self):
        message = notify_phone.phone_message("failed", "en", name="Zigbee bulb", to_version="1.2.0", reason="other")
        assert message == "Zigbee bulb couldn't be updated to version 1.2.0. Check the Home Assistant logs, or install it manually."

    def test_manual(self):
        message = notify_phone.phone_message(
            "manual", "en", name="Router", from_version="1.0", to_version="1.1"
        )
        assert message == "Router: 1.0 \u2192 1.1"

    def test_stuck(self):
        message = notify_phone.phone_message("stuck", "en", name="Router", to_version="1.1")
        assert message == "Router got stuck installing version 1.1. This won't cancel the install itself, which may still finish on its own."

    def test_dutch_manual(self):
        message = notify_phone.phone_message(
            "manual", "nl", name="Router", from_version="1.0", to_version="1.1"
        )
        assert message == "Router: 1.0 \u2192 1.1"

    def test_unknown_category_raises(self):
        try:
            notify_phone.phone_message("bogus", "en", name="x")
        except ValueError:
            pass
        else:
            raise AssertionError("expected ValueError for an unknown category")


class TestPhoneTagGroupColor:
    def test_tag_is_per_entity_for_most_categories(self):
        assert notify_phone.phone_tag("update.router") == "update_manager_update.router"
        for category in ("scheduled", "manual", "failed", "stuck"):
            assert notify_phone.phone_tag("update.router", category) == "update_manager_update.router"

    def test_installed_tag_survives_the_category_clear(self):
        # The install drops the entity from scheduled or manual, which
        # clears the per-entity tag; the installed push must not share it.
        assert notify_phone.phone_tag("update.router", "installed") != notify_phone.phone_tag("update.router")

    def test_failed_warning_message(self):
        message = notify_phone.phone_message("failed", "en", name="Router", to_version="2.0", reason="warning_not_accepted")
        assert "Marketplace" in message

    def test_group_matches_blueprint(self):
        assert notify_phone.phone_group("scheduled") == "update_manager_scheduled"

    def test_color_matches_blueprint(self):
        assert notify_phone.phone_color("failed") == "#b30532"
