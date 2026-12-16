"""Weather checkpoints along a route, each with the truck's estimated arrival time (ETA).

Checkpoints sit at mile 0, every `spacing_mi` miles, and at the destination. Each mile of road
belongs to its nearest checkpoint (DECISIONS.md 3.3), so a checkpoint covers from halfway back
to the previous one to halfway on to the next; the covered miles add up to the route length.

ETAs come from the route's drive-time profile (driving seconds at each geometry vertex).
A `BreakRule` turns driving time into elapsed time and lists the stops it adds. `NO_BREAKS`
is continuous driving; `hos.HOURS_OF_SERVICE` adds federal rest stops (DECISIONS.md 3.5).
"""

from __future__ import annotations

from bisect import bisect_right
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Protocol

from planner.services.geo import interpolate_along
from planner.services.hos import Stop, StopKind
from planner.services.routing import RouteOption

ALLOWED_SPACINGS_MI = (10, 25, 50)
# If the last regular checkpoint falls this close to the destination, the destination replaces it.
MERGE_WITH_DESTINATION_MI = 1.0


class BreakRule(Protocol):
    """Maps driving seconds since departure to elapsed seconds, and lists the stops on the way."""

    def elapsed_seconds(self, drive_seconds: float) -> float: ...

    def stops(self, total_drive_s: float) -> list[Stop]: ...


class NoBreaks:
    """Continuous driving: elapsed time equals driving time."""

    def elapsed_seconds(self, drive_seconds: float) -> float:
        return drive_seconds

    def stops(self, total_drive_s: float) -> list[Stop]:
        return []


NO_BREAKS = NoBreaks()


@dataclass(frozen=True, slots=True)
class Checkpoint:
    index: int
    mile: float  # distance from the origin along the route
    lat: float
    lon: float
    eta: datetime  # UTC
    covers_from_mi: float
    covers_to_mi: float

    @property
    def covered_mi(self) -> float:
        return self.covers_to_mi - self.covers_from_mi


@dataclass(frozen=True, slots=True)
class PlacedStop:
    """A rest stop on a route: where the truck parks and when."""

    kind: StopKind
    mile: float
    lat: float
    lon: float
    start: datetime  # UTC
    end: datetime  # UTC

    @property
    def duration_s(self) -> float:
        return (self.end - self.start).total_seconds()


def checkpoint_miles(total_mi: float, spacing_mi: float) -> list[float]:
    """0, spacing, 2·spacing, ... and the destination (merged if the last one is within 1 mile)."""
    if spacing_mi <= 0:
        raise ValueError("spacing must be positive")
    if total_mi <= 0:
        return [0.0]
    miles = [0.0]
    k = 1
    while k * spacing_mi < total_mi:
        miles.append(k * spacing_mi)
        k += 1
    if len(miles) > 1 and total_mi - miles[-1] < MERGE_WITH_DESTINATION_MI:
        miles[-1] = total_mi
    else:
        miles.append(total_mi)
    return miles


def drive_seconds_at(cum_mi: Sequence[float], cum_s: Sequence[float], mile: float) -> float:
    """Driving seconds from the origin to `mile`, linear between profile vertices."""
    if mile <= cum_mi[0]:
        return cum_s[0]
    if mile >= cum_mi[-1]:
        return cum_s[-1]
    i = bisect_right(cum_mi, mile) - 1
    span = cum_mi[i + 1] - cum_mi[i]
    t = 0.0 if span == 0 else (mile - cum_mi[i]) / span
    return cum_s[i] + (cum_s[i + 1] - cum_s[i]) * t


def mile_at_drive_seconds(cum_mi: Sequence[float], cum_s: Sequence[float], seconds: float) -> float:
    """Inverse of `drive_seconds_at`: how far the truck has driven after `seconds` of driving."""
    if seconds <= cum_s[0]:
        return cum_mi[0]
    if seconds >= cum_s[-1]:
        return cum_mi[-1]
    i = bisect_right(cum_s, seconds) - 1
    span = cum_s[i + 1] - cum_s[i]
    t = 0.0 if span == 0 else (seconds - cum_s[i]) / span
    return cum_mi[i] + (cum_mi[i + 1] - cum_mi[i]) * t


def place_stops(
    route: RouteOption, departure: datetime, break_rule: BreakRule = NO_BREAKS
) -> list[PlacedStop]:
    """Where and when the truck stops on `route` under `break_rule`."""
    out: list[PlacedStop] = []
    for stop in break_rule.stops(route.duration_s):
        mile = mile_at_drive_seconds(route.cum_mi, route.cum_s, stop.drive_s)
        lon, lat = interpolate_along(route.coordinates, route.cum_mi, mile)
        # The truck arrives at the stop after this stop's own driving time and every earlier stop.
        start = departure + timedelta(seconds=break_rule.elapsed_seconds(stop.drive_s))
        out.append(
            PlacedStop(
                kind=stop.kind,
                mile=mile,
                lat=lat,
                lon=lon,
                start=start,
                end=start + timedelta(seconds=stop.duration_s),
            )
        )
    return out


def build_checkpoints(
    route: RouteOption,
    spacing_mi: float,
    departure: datetime,
    break_rule: BreakRule = NO_BREAKS,
) -> list[Checkpoint]:
    """Checkpoints along `route` for a truck leaving at `departure` (timezone-aware)."""
    if departure.tzinfo is None:
        raise ValueError("departure must be timezone-aware")
    miles = checkpoint_miles(route.distance_mi, spacing_mi)
    out: list[Checkpoint] = []
    for i, mile in enumerate(miles):
        lon, lat = interpolate_along(route.coordinates, route.cum_mi, mile)
        drive_s = drive_seconds_at(route.cum_mi, route.cum_s, mile)
        elapsed = break_rule.elapsed_seconds(drive_s)
        covers_from = 0.0 if i == 0 else (miles[i - 1] + mile) / 2
        covers_to = route.distance_mi if i == len(miles) - 1 else (mile + miles[i + 1]) / 2
        out.append(
            Checkpoint(
                index=i,
                mile=mile,
                lat=lat,
                lon=lon,
                eta=departure + timedelta(seconds=elapsed),
                covers_from_mi=covers_from,
                covers_to_mi=covers_to,
            )
        )
    return out
