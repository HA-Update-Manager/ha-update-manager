"""Pure check for "this update is installed but not running yet".

HACS raises a restart_required_<repository id>_<ref> repair issue after
installing an integration update that only takes effect after a restart.
"""
from __future__ import annotations

from collections.abc import Iterable
from typing import Any


def has_restart_issue(issues: Iterable[Any], domain: str, repository_id: str) -> bool:
    """Only active issues count: a non-persistent issue survives a restart
    in the registry as an inactive entry."""
    prefix = f"restart_required_{repository_id}_"
    return any(
        issue.active and issue.domain == domain and issue.issue_id.startswith(prefix)
        for issue in issues
    )
