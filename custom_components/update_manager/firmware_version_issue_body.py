"""Builds the body of a firmware-version issue, kept free of HA so it can be
unit tested.

Field labels must match community-votes' firmware-version.yml template for
every field process-firmware-version.yml reads (Manufacturer, Model, Raw OTA
version, Real firmware version). "Model name" and "Reported by Update
Manager version" are only there for human readers; matching always keys on
Model."""
from __future__ import annotations

from .vote_issue_body import _field


def build_issue_body(
    manufacturer: str,
    model: str,
    raw_version: int,
    real_version: str,
    integration_version: str,
    model_name: str | None = None,
) -> str:
    return "\n".join(
        [
            _field("Manufacturer", manufacturer),
            _field("Model", model),
            _field("Model name", model_name),
            _field("Raw OTA version", str(raw_version)),
            _field("Real firmware version", real_version),
            _field("Reported by Update Manager version", integration_version),
        ]
    )
