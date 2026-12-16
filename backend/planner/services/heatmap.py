"""Points for the weather heatmap along the trip corridor (DECISIONS.md 7.2).

A square lattice covers the routes' bounding box; we keep the lattice points within
`radius_mi` of any route. The spacing grows until at most `max_points` remain, so a
long trip gets a coarser grid and the weather request stays small.
"""

from __future__ import annotations

import math
from collections.abc import Sequence
from dataclasses import dataclass

from planner.services.geo import LonLat, cumulative_miles, densify, haversine_mi

CORRIDOR_RADIUS_MI = 18.6  # 30 km either side of each route
MAX_POINTS = 300
MIN_SPACING_MI = 5.0
MI_PER_DEG_LAT = 69.09


@dataclass(frozen=True, slots=True)
class CorridorGrid:
    points: list[LonLat]
    spacing_mi: float
    cell_deg: tuple[float, float] = (0.0, 0.0)  # (lon, lat) size of one lattice cell, for drawing squares


class _NearIndex:
    """Route samples bucketed by cell so 'within R miles of a route?' is a local check."""

    def __init__(self, samples: Sequence[LonLat], radius_mi: float) -> None:
        self.radius_mi = radius_mi
        self.cell_deg = radius_mi / MI_PER_DEG_LAT
        self._cells: dict[tuple[int, int], list[LonLat]] = {}
        for s in samples:
            self._cells.setdefault(self._key(s), []).append(s)

    def _key(self, c: LonLat) -> tuple[int, int]:
        return (math.floor(c[0] / self.cell_deg), math.floor(c[1] / self.cell_deg))

    def near(self, c: LonLat) -> bool:
        # Longitude degrees are shorter than latitude degrees, so look one extra cell east/west
        # far from the equator (cos(lat) < 0.5 above 60°).
        kx, ky = self._key(c)
        reach_x = 1 if abs(c[1]) < 60 else 2
        for dx in range(-reach_x, reach_x + 1):
            for dy in (-1, 0, 1):
                for s in self._cells.get((kx + dx, ky + dy), ()):
                    if haversine_mi(c, s) <= self.radius_mi:
                        return True
        return False


def _cell_deg(bbox: tuple[float, float, float, float], spacing_mi: float) -> tuple[float, float]:
    mid_lat = (bbox[1] + bbox[3]) / 2
    dlat = spacing_mi / MI_PER_DEG_LAT
    dlon = spacing_mi / (MI_PER_DEG_LAT * max(0.2, math.cos(math.radians(mid_lat))))
    return dlon, dlat


def _lattice(bbox: tuple[float, float, float, float], spacing_mi: float) -> list[LonLat]:
    min_lon, min_lat, max_lon, max_lat = bbox
    dlon, dlat = _cell_deg(bbox, spacing_mi)
    rows = int((max_lat - min_lat) / dlat) + 1
    cols = int((max_lon - min_lon) / dlon) + 1
    return [(min_lon + c * dlon, min_lat + r * dlat) for r in range(rows + 1) for c in range(cols + 1)]


def corridor_grid(
    routes: Sequence[Sequence[LonLat]],
    radius_mi: float = CORRIDOR_RADIUS_MI,
    max_points: int = MAX_POINTS,
) -> CorridorGrid:
    """Lattice points within `radius_mi` of any route, at most `max_points` of them."""
    all_coords = [c for r in routes for c in r]
    if not all_coords:
        return CorridorGrid(points=[], spacing_mi=0.0)
    pad_lat = radius_mi / MI_PER_DEG_LAT
    mid_lat = sum(c[1] for c in all_coords) / len(all_coords)
    pad_lon = radius_mi / (MI_PER_DEG_LAT * max(0.2, math.cos(math.radians(mid_lat))))
    bbox = (
        min(c[0] for c in all_coords) - pad_lon,
        min(c[1] for c in all_coords) - pad_lat,
        max(c[0] for c in all_coords) + pad_lon,
        max(c[1] for c in all_coords) + pad_lat,
    )
    total_mi = sum(cumulative_miles(r)[-1] for r in routes if r)
    # First guess: corridor area / max_points, then grow until the count fits.
    spacing = max(MIN_SPACING_MI, math.sqrt(max(total_mi, 1.0) * 2 * radius_mi / max_points))
    samples = [s for r in routes for s in densify(r, radius_mi / 4)]
    index = _NearIndex(samples, radius_mi)
    while True:
        points = [p for p in _lattice(bbox, spacing) if index.near(p)]
        if len(points) <= max_points:
            return CorridorGrid(points=points, spacing_mi=spacing, cell_deg=_cell_deg(bbox, spacing))
        spacing *= 1.1
