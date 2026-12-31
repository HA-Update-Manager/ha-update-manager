from __future__ import annotations

from typing import Any

from homeassistant import config_entries

from .const import DOMAIN


# Real, correct HA Core API (ConfigFlow's own metaclass genuinely accepts
# domain=), only flagged because homeassistant itself can't be installed
# locally (see quality_scale.yaml's own test-coverage/
# config-flow-test-coverage comments for the same environment limitation),
# so --ignore-missing-imports resolves ConfigFlow to Any and mypy falls
# back to checking the call against bare object instead.
class UpdateManagerConfigFlow(config_entries.ConfigFlow, domain=DOMAIN):  # type: ignore[call-arg]
    VERSION = 1

    async def async_step_user(self, user_input: dict[str, Any] | None = None) -> config_entries.FlowResult:
        # Single instance: this integration is a system-wide, local rule
        # engine, not something you'd ever want more than one of.
        if self._async_current_entries():
            return self.async_abort(reason="single_instance_allowed")

        if user_input is not None:
            return self.async_create_entry(title="Update Manager", data={})

        return self.async_show_form(step_id="user")

    # No options flow: settings live on the panel's Settings tab and are saved
    # through update_manager/save_settings into the same config entry options.
