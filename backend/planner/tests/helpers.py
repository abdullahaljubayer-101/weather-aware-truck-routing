"""Builders for provider payloads used by the tests."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from planner.services.geo import LonLat, cumulative_miles

FIXTURES = Path(__file__).parent / "fixtures"


def load_fixture(name: str) -> Any:
    return json.loads((FIXTURES / name).read_text())


def encode_polyline(coords: list[LonLat], precision: int = 6) -> str:
    """Inverse of geo.decode_polyline (test-only)."""
    factor = 10**precision
    out: list[str] = []
    prev_lat = prev_lon = 0
    for lon, lat in coords:
        ilat, ilon = round(lat * factor), round(lon * factor)
        for delta in (ilat - prev_lat, ilon - prev_lon):
            value = ~(delta << 1) if delta < 0 else delta << 1
            while value >= 0x20:
                out.append(chr((0x20 | (value & 0x1F)) + 63))
                value >>= 5
            out.append(chr(value + 63))
        prev_lat, prev_lon = ilat, ilon
    return "".join(out)


def line(start: LonLat, end: LonLat, n: int = 20, bulge: float = 0.0) -> list[LonLat]:
    """`n + 1` points from start to end, bowed sideways (in degrees of latitude) by `bulge` at the middle."""
    pts: list[LonLat] = []
    for i in range(n + 1):
        t = i / n
        lon = start[0] + (end[0] - start[0]) * t
        lat = start[1] + (end[1] - start[1]) * t + bulge * 4 * t * (1 - t)
        pts.append((round(lon, 6), round(lat, 6)))
    return pts


def valhalla_trip(coords: list[LonLat], seconds: float, road: str = "I 30") -> dict[str, Any]:
    """A one-leg Valhalla trip with one driving maneuver and the arrival maneuver."""
    miles = cumulative_miles(coords)[-1]
    last = len(coords) - 1
    return {
        "summary": {"length": round(miles, 3), "time": seconds},
        "legs": [
            {
                "shape": encode_polyline(coords),
                "maneuvers": [
                    {
                        "time": seconds,
                        "length": miles,
                        "begin_shape_index": 0,
                        "end_shape_index": last,
                        "street_names": [road],
                    },
                    {"time": 0, "length": 0, "begin_shape_index": last, "end_shape_index": last},
                ],
            }
        ],
    }


def valhalla_response(*trips: dict[str, Any]) -> dict[str, Any]:
    return {"trip": trips[0], "alternates": [{"trip": t} for t in trips[1:]]}


def osrm_route(coords: list[LonLat], seconds: float) -> dict[str, Any]:
    miles = cumulative_miles(coords)[-1]
    n = len(coords) - 1
    return {
        "distance": miles * 1609.344,
        "duration": seconds,
        "geometry": encode_polyline(coords),
        "legs": [{"annotation": {"duration": [seconds / n] * n}}],
    }
