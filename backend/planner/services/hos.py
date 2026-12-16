"""US federal hours-of-service (HOS) rest stops for a single property-carrying driver.

The rules used (FMCSA, 49 CFR 395.3), as the owner asked:
- a 30-minute break once the driver has driven 8 hours since the last break or rest;
- at most 11 hours of driving per shift, then 10 hours off duty before driving again.

So every shift is: drive 8 h, break 30 min, drive 3 h, rest 10 h. The driver is assumed to start
fresh (rested, full 11 hours available) and to spend no on-duty time other than driving, so the
14-hour on-duty window (11 h + 30 min here) and the weekly 60/70-hour limits never bind on the
trips this app plans (DECISIONS.md 3.5).

A stop happens only if more driving follows it: a trip that needs exactly 8 hours of driving
has no break, and the truck is never sent to rest at the destination.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Literal

HOUR = 3600.0
DRIVE_BEFORE_BREAK_S = 8 * HOUR
BREAK_S = 0.5 * HOUR
SHIFT_DRIVE_S = 11 * HOUR
REST_S = 10 * HOUR

StopKind = Literal["break", "rest"]


@dataclass(frozen=True, slots=True)
class Stop:
    kind: StopKind
    drive_s: float  # driving seconds since departure when the stop starts
    duration_s: float


def _stop_times() -> list[tuple[float, StopKind, float]]:
    """One shift's stops as (driving seconds into the shift, kind, duration)."""
    return [(DRIVE_BEFORE_BREAK_S, "break", BREAK_S), (SHIFT_DRIVE_S, "rest", REST_S)]


def stops_for(total_drive_s: float) -> list[Stop]:
    """Every stop a driver must take on a trip of `total_drive_s` seconds of driving."""
    out: list[Stop] = []
    shift = 0
    while shift * SHIFT_DRIVE_S < total_drive_s:
        for offset, kind, duration in _stop_times():
            at = shift * SHIFT_DRIVE_S + offset
            if at < total_drive_s:
                out.append(Stop(kind=kind, drive_s=at, duration_s=duration))
        shift += 1
    return out


class HoursOfService:
    """`BreakRule` that adds HOS stops: elapsed time = driving time + every stop taken before it."""

    def elapsed_seconds(self, drive_seconds: float) -> float:
        return drive_seconds + sum(s.duration_s for s in stops_for(drive_seconds))

    def stops(self, total_drive_s: float) -> list[Stop]:
        return stops_for(total_drive_s)


HOURS_OF_SERVICE = HoursOfService()
