"""Fix flow for rollout_manager.py's "install_stuck" and
"install_stuck_zigbee" issues. Its only action is to stop the queue waiting
on the entity; the install itself is left alone and may still finish."""
from __future__ import annotations

from typing import Any

from homeassistant.components.repairs import ConfirmRepairFlow, RepairsFlow
from homeassistant.core import HomeAssistant

from .rollout_manager import STUCK_ISSUE_ID_PREFIX
from .runtime_data import get_data


class _StopWaitingRepairFlow(ConfirmRepairFlow):
    def __init__(self, hass: HomeAssistant, entity_id: str) -> None:
        super().__init__()
        self._hass = hass
        self._entity_id = entity_id

    async def async_step_confirm(self, user_input: dict[str, Any] | None = None) -> Any:
        if user_input is not None:
            data = get_data(self._hass)
            if data is not None:
                await data.rollout_manager.async_stop_waiting_for(self._entity_id)
        return await super().async_step_confirm(user_input)


async def async_create_fix_flow(
    hass: HomeAssistant, issue_id: str, data: dict[str, Any] | None
) -> RepairsFlow:
    """entity_id comes from the issue's stored data, or else from issue_id
    itself (f"install_stuck_{entity_id}")."""
    entity_id = (data or {}).get("entity_id") or issue_id.removeprefix(STUCK_ISSUE_ID_PREFIX)
    return _StopWaitingRepairFlow(hass, entity_id)
