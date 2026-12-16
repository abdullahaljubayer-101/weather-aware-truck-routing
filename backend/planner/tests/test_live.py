"""Smoke tests against the real providers. Skipped by default; run with `pytest -m live -s`."""

import time

import pytest

from planner.services.geo import Point, revisited_miles
from planner.services.geocoding import search_places
from planner.services.routing import plan_routes

pytestmark = pytest.mark.live

TRIPS = {
    "Chicago -> Minneapolis": (Point(41.8781, -87.6298), Point(44.9778, -93.2650)),
    "New York -> Boston": (Point(40.7128, -74.0060), Point(42.3601, -71.0589)),
    "Dallas -> Denver": (Point(32.7767, -96.7970), Point(39.7392, -104.9903)),
    "Los Angeles -> New York": (Point(34.0522, -118.2437), Point(40.7128, -74.0060)),
}


@pytest.mark.parametrize("name", list(TRIPS))
def test_live_routes(name: str) -> None:
    origin, destination = TRIPS[name]
    start = time.perf_counter()
    result = plan_routes(origin, destination)
    elapsed = time.perf_counter() - start
    print(f"\n{name}: {elapsed:.2f}s")
    for r in result.routes:
        print(
            f"  {r.id} {r.label} {r.provider}{' (generated)' if r.generated else ''} via {r.via}: "
            f"{r.distance_mi:.1f} mi, {r.duration_s / 3600:.2f} h, {len(r.coordinates)} points"
        )
    for w in result.warnings:
        print(f"  warning: {w}")
    assert 1 <= len(result.routes) <= 3
    assert result.routes == sorted(result.routes, key=lambda r: r.duration_s)
    for r in result.routes:
        assert r.cum_s[-1] == pytest.approx(r.duration_s)
        spur = revisited_miles(r.coordinates)
        print(f"  {r.id} revisited miles (spur check): {spur:.2f}")
        if r.generated:
            assert spur <= 0.2
    if len(result.routes) < 3:
        assert result.warnings


def test_live_geocode() -> None:
    start = time.perf_counter()
    places = search_places("350 5th Ave New York")
    print(f"\ngeocode {time.perf_counter() - start:.2f}s: {places[:2]}")
    assert places
    assert abs(places[0].lat - 40.7484) < 0.01
