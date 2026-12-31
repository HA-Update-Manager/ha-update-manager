"""Rollout pacing for devices sharing the same pending update, such as
Zigbee bulbs of one model: which device should install next, given when the
previous one started.

Kept free of homeassistant imports so it can be unit tested."""
from __future__ import annotations

from datetime import datetime, timedelta
from typing import NamedTuple


class RolloutEntry(NamedTuple):
    device_id: str
    # None = not yet installed. Set once this device's install has been
    # started/completed, so it counts towards pacing the next one.
    installed_at: datetime | None


class RolloutQueue(NamedTuple):
    entries: tuple[RolloutEntry, ...]
    # Minimum time between one device's install start and the next. The first
    # device is never delayed.
    wait_between: timedelta


def build_queue(device_ids: list[str], wait_between: timedelta) -> RolloutQueue:
    return RolloutQueue(
        entries=tuple(RolloutEntry(device_id, None) for device_id in device_ids),
        wait_between=wait_between,
    )


def next_ready_device(queue: RolloutQueue, now: datetime) -> str | None:
    """The next device_id that should install now, or None if either
    nothing is left to do, or the pacing interval since the last install
    hasn't elapsed yet."""
    pending = [entry for entry in queue.entries if entry.installed_at is None]
    if not pending:
        return None

    installed_times = [entry.installed_at for entry in queue.entries if entry.installed_at is not None]
    if installed_times:
        last_installed = max(installed_times)
        if now - last_installed < queue.wait_between:
            return None

    # FIFO: whichever pending device was queued first (tuple/list order),
    # not necessarily related to installed_at values.
    return pending[0].device_id


def mark_installed(queue: RolloutQueue, device_id: str, when: datetime) -> RolloutQueue:
    """Returns a new queue with `device_id` marked installed at `when`.
    Raises ValueError if device_id isn't a pending entry in this queue --
    callers are expected to only mark devices next_ready_device actually
    returned, not to call this speculatively."""
    updated: list[RolloutEntry] = []
    found = False
    for entry in queue.entries:
        if entry.device_id == device_id and entry.installed_at is None:
            updated.append(RolloutEntry(entry.device_id, when))
            found = True
        else:
            updated.append(entry)
    if not found:
        raise ValueError(f"{device_id!r} is not a pending entry in this queue")
    return RolloutQueue(entries=tuple(updated), wait_between=queue.wait_between)


def is_complete(queue: RolloutQueue) -> bool:
    return all(entry.installed_at is not None for entry in queue.entries)
