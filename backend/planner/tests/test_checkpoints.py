import itertools
from datetime import UTC, datetime, timedelta

import pytest

from planner.services.checkpoints import (
    build_checkpoints,
    checkpoint_miles,
    drive_seconds_at,
)
from planner.services.geo import haversine_mi
from planner.services.routing import RouteOption, build_time_profile, parse_valhalla_response
from planner.tests.helpers import load_fixture

DEPARTURE = datetime(2026, 12, 16, 14, 0, tzinfo=UTC)


def straight_route(
    distance_mi: float, duration_s: float, segment_seconds: list[float] | None = None
) -> RouteOption:
    """A north-bound route along longitude -90 with `len(segment_seconds)` equal segments."""
    n = len(segment_seconds) if segment_seconds else 10
    deg = distance_mi / 69.09
    coords = [(-90.0, 40.0 + deg * i / n) for i in range(n + 1)]
    cum_mi, cum_s = build_time_profile(
        coords, segment_seconds or [duration_s / n] * n, distance_mi, duration_s
    )
    return RouteOption(
        provider="valhalla",
        generated=False,
        coordinates=coords,
        cum_mi=cum_mi,
        cum_s=cum_s,
        distance_mi=distance_mi,
        duration_s=duration_s,
    )


# --------------------------------------------------------------------------- where checkpoints go


@pytest.mark.parametrize(
    ("total", "spacing", "expected"),
    [
        (100, 25, [0, 25, 50, 75, 100]),  # exact multiple: destination is the last spacing mark
        (110, 25, [0, 25, 50, 75, 100, 110]),
        (100.5, 25, [0, 25, 50, 75, 100.5]),  # last mark within 1 mi of the end: merged
        (101.0, 25, [0, 25, 50, 75, 100, 101.0]),  # exactly 1 mi away: kept
        (30, 50, [0, 30]),  # shorter than one spacing: origin + destination
        (0.4, 10, [0, 0.4]),
        (250, 10, [float(m) for m in range(0, 251, 10)]),
        (0, 10, [0]),
    ],
)
def test_checkpoint_miles(total: float, spacing: float, expected: list[float]) -> None:
    assert checkpoint_miles(total, spacing) == pytest.approx(expected)


def test_checkpoint_miles_rejects_bad_spacing() -> None:
    with pytest.raises(ValueError, match="positive"):
        checkpoint_miles(100, 0)


@pytest.mark.parametrize("spacing", [10, 25, 50])
def test_checkpoints_are_spaced_along_the_road(spacing: int) -> None:
    route = straight_route(237.0, 4 * 3600)
    cps = build_checkpoints(route, spacing, DEPARTURE)
    assert cps[0].mile == 0
    assert cps[-1].mile == pytest.approx(237.0)
    for a, b in itertools.pairwise(cps[:-1]):
        assert b.mile - a.mile == pytest.approx(spacing)
        # Positions really are `spacing` miles apart on the ground (straight north-bound line).
        assert haversine_mi((a.lon, a.lat), (b.lon, b.lat)) == pytest.approx(spacing, rel=0.01)
    assert [c.index for c in cps] == list(range(len(cps)))


def test_first_and_last_checkpoints_are_the_trip_ends() -> None:
    route = straight_route(100.0, 7200)
    cps = build_checkpoints(route, 25, DEPARTURE)
    assert (cps[0].lon, cps[0].lat) == pytest.approx(route.coordinates[0])
    assert (cps[-1].lon, cps[-1].lat) == pytest.approx(route.coordinates[-1])


# --------------------------------------------------------------------------- miles per checkpoint


@pytest.mark.parametrize(
    ("total", "spacing"), [(100.0, 25), (110.0, 25), (237.0, 10), (30.0, 50), (100.5, 25)]
)
def test_coverage_tiles_the_route_exactly(total: float, spacing: int) -> None:
    cps = build_checkpoints(straight_route(total, 3600), spacing, DEPARTURE)
    assert cps[0].covers_from_mi == 0
    assert cps[-1].covers_to_mi == pytest.approx(total)
    for a, b in itertools.pairwise(cps):
        assert a.covers_to_mi == pytest.approx(b.covers_from_mi)  # no gaps, no overlaps
    assert sum(c.covered_mi for c in cps) == pytest.approx(total)


def test_each_mile_belongs_to_its_nearest_checkpoint() -> None:
    cps = build_checkpoints(straight_route(110.0, 3600), 25, DEPARTURE)
    # miles 0, 25, 50, 75, 100, 110
    assert [(c.covers_from_mi, c.covers_to_mi) for c in cps] == [
        (0, 12.5),
        (12.5, 37.5),
        (37.5, 62.5),
        (62.5, 87.5),
        (87.5, 105),
        (105, 110),
    ]


# --------------------------------------------------------------------------- ETAs


def test_eta_follows_the_drive_time_profile_not_a_constant_speed() -> None:
    # 100 miles in 4 segments: the first half is slow city driving (2 h), the second half fast (1 h).
    route = straight_route(100.0, 3 * 3600, segment_seconds=[3600, 3600, 1800, 1800])
    cps = build_checkpoints(route, 25, DEPARTURE)
    hours = [(c.eta - DEPARTURE).total_seconds() / 3600 for c in cps]
    assert hours == pytest.approx([0, 1, 2, 2.5, 3])


def test_eta_starts_at_departure_and_ends_at_arrival() -> None:
    route = straight_route(237.0, 4 * 3600 + 123)
    cps = build_checkpoints(route, 50, DEPARTURE)
    assert cps[0].eta == DEPARTURE
    assert cps[-1].eta == DEPARTURE + timedelta(seconds=4 * 3600 + 123)
    assert all(b.eta >= a.eta for a, b in itertools.pairwise(cps))


def test_eta_keeps_the_departure_offset_and_instant() -> None:
    from zoneinfo import ZoneInfo

    local = datetime(2026, 12, 16, 8, 0, tzinfo=ZoneInfo("America/Chicago"))  # 14:00 UTC
    cps = build_checkpoints(straight_route(100.0, 3600), 50, local)
    assert cps[0].eta == DEPARTURE


def test_naive_departure_is_rejected() -> None:
    with pytest.raises(ValueError, match="timezone-aware"):
        build_checkpoints(straight_route(100.0, 3600), 25, datetime(2026, 12, 16, 14, 0))


def test_drive_seconds_at_interpolates_and_clamps() -> None:
    cum_mi, cum_s = [0.0, 10.0, 30.0], [0.0, 600.0, 1200.0]
    assert drive_seconds_at(cum_mi, cum_s, 5) == pytest.approx(300)
    assert drive_seconds_at(cum_mi, cum_s, 20) == pytest.approx(900)
    assert drive_seconds_at(cum_mi, cum_s, -1) == 0
    assert drive_seconds_at(cum_mi, cum_s, 99) == 1200


def test_a_break_rule_plugs_in_without_changing_the_checkpoint_code() -> None:
    class HalfHourBreakAfter105Minutes:
        """Stand-in for a future hours-of-service rule."""

        def elapsed_seconds(self, drive_seconds: float) -> float:
            return drive_seconds + (1800 if drive_seconds > 105 * 60 else 0)

    route = straight_route(150.0, 3 * 3600)  # constant 50 mph
    cps = build_checkpoints(route, 25, DEPARTURE, break_rule=HalfHourBreakAfter105Minutes())
    hours = [(c.eta - DEPARTURE).total_seconds() / 3600 for c in cps]
    assert hours == pytest.approx([0, 0.5, 1, 1.5, 2.5, 3, 3.5])


def test_checkpoints_on_a_recorded_valhalla_route() -> None:
    route = parse_valhalla_response(200, load_fixture("valhalla_dallas_fortworth.json"))[0]
    cps = build_checkpoints(route, 10, DEPARTURE)
    assert [round(c.mile, 2) for c in cps] == [0, 10, 20, 30, 32.06]
    assert cps[-1].eta == DEPARTURE + timedelta(seconds=route.duration_s)
    # Every checkpoint lies on the road geometry (within 10 m of the polyline's vertices or segments).
    for c in cps:
        nearest = min(haversine_mi((c.lon, c.lat), v) for v in route.coordinates)
        assert nearest < 0.5
