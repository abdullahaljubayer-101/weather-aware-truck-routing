"""Small, dependency-free geometry helpers (WGS84 lon/lat, great-circle distances in miles)."""

from __future__ import annotations

import itertools
import math
from bisect import bisect_right
from collections.abc import Sequence
from dataclasses import dataclass

EARTH_RADIUS_MI = 3958.7613
METERS_PER_MILE = 1609.344

# A route geometry vertex: (longitude, latitude), the GeoJSON order.
LonLat = tuple[float, float]


@dataclass(frozen=True, slots=True)
class Point:
    """A geographic point. `lat`/`lon` in decimal degrees."""

    lat: float
    lon: float

    def as_lonlat(self) -> LonLat:
        return (self.lon, self.lat)


def haversine_mi(a: LonLat, b: LonLat) -> float:
    """Great-circle distance in miles between two (lon, lat) points."""
    lon1, lat1 = map(math.radians, a)
    lon2, lat2 = map(math.radians, b)
    dlat = lat2 - lat1
    dlon = lon2 - lon1
    h = math.sin(dlat / 2) ** 2 + math.cos(lat1) * math.cos(lat2) * math.sin(dlon / 2) ** 2
    return 2 * EARTH_RADIUS_MI * math.asin(min(1.0, math.sqrt(h)))


def cumulative_miles(coords: Sequence[LonLat]) -> list[float]:
    """Distance from the first vertex to every vertex, in miles (first value is 0)."""
    out = [0.0]
    for prev, cur in itertools.pairwise(coords):
        out.append(out[-1] + haversine_mi(prev, cur))
    return out


def interpolate_along(coords: Sequence[LonLat], cum_mi: Sequence[float], mile: float) -> LonLat:
    """The point `mile` miles along the line (clamped to its ends), linear between vertices."""
    if not coords:
        raise ValueError("empty line")
    if mile <= 0:
        return coords[0]
    if mile >= cum_mi[-1]:
        return coords[-1]
    i = bisect_right(cum_mi, mile) - 1
    seg = cum_mi[i + 1] - cum_mi[i]
    t = 0.0 if seg == 0 else (mile - cum_mi[i]) / seg
    (x0, y0), (x1, y1) = coords[i], coords[i + 1]
    return (x0 + (x1 - x0) * t, y0 + (y1 - y0) * t)


def decode_polyline(encoded: str, precision: int = 6) -> list[LonLat]:
    """Decode a Google-style encoded polyline (Valhalla uses precision 6) into (lon, lat) pairs."""
    coords: list[LonLat] = []
    index = lat = lon = 0
    factor = 10.0**precision
    length = len(encoded)
    while index < length:
        deltas: list[int] = []
        for _ in range(2):
            shift = result = 0
            while True:
                if index >= length:
                    raise ValueError("truncated polyline")
                byte = ord(encoded[index]) - 63
                index += 1
                result |= (byte & 0x1F) << shift
                shift += 5
                if byte < 0x20:
                    break
            deltas.append(~(result >> 1) if result & 1 else result >> 1)
        lat += deltas[0]
        lon += deltas[1]
        coords.append((lon / factor, lat / factor))
    return coords


def offset_point(origin: LonLat, destination: LonLat, fraction_along: float, sideways_mi: float) -> LonLat:
    """A point `fraction_along` the straight line origin→destination, moved `sideways_mi` to its left
    (negative = right). Uses a local flat-earth approximation, fine for via-point placement."""
    (x0, y0), (x1, y1) = origin, destination
    mid_lat = y0 + (y1 - y0) * fraction_along
    mid_lon = x0 + (x1 - x0) * fraction_along
    mi_per_deg_lat = math.pi * EARTH_RADIUS_MI / 180
    mi_per_deg_lon = mi_per_deg_lat * math.cos(math.radians(mid_lat))
    dx = (x1 - x0) * mi_per_deg_lon
    dy = (y1 - y0) * mi_per_deg_lat
    norm = math.hypot(dx, dy)
    if norm == 0:
        return (mid_lon, mid_lat)
    # Left-hand normal of the direction vector.
    nx, ny = -dy / norm, dx / norm
    return (mid_lon + nx * sideways_mi / mi_per_deg_lon, mid_lat + ny * sideways_mi / mi_per_deg_lat)


class _VertexGrid:
    """Buckets line vertices into ~1 km cells so "is this point near the line?" is fast."""

    CELL_DEG = 0.01

    def __init__(self, coords: Sequence[LonLat]) -> None:
        self._cells: dict[tuple[int, int], list[LonLat]] = {}
        for c in coords:
            self._cells.setdefault(self._key(c), []).append(c)

    def _key(self, c: LonLat) -> tuple[int, int]:
        return (math.floor(c[0] / self.CELL_DEG), math.floor(c[1] / self.CELL_DEG))

    def near(self, c: LonLat, radius_mi: float) -> bool:
        kx, ky = self._key(c)
        for dx in (-1, 0, 1):
            for dy in (-1, 0, 1):
                for v in self._cells.get((kx + dx, ky + dy), ()):
                    if haversine_mi(c, v) <= radius_mi:
                        return True
        return False


def densify(coords: Sequence[LonLat], step_mi: float) -> list[LonLat]:
    """Points every `step_mi` along the line (plus both ends)."""
    if len(coords) < 2:
        return list(coords)
    cum = cumulative_miles(coords)
    total = cum[-1]
    n = max(1, math.ceil(total / step_mi))
    return [interpolate_along(coords, cum, total * i / n) for i in range(n + 1)]


def overlap_ratio(line: Sequence[LonLat], other: Sequence[LonLat], tolerance_mi: float = 0.15) -> float:
    """Share (0..1) of `line`'s length that runs within `tolerance_mi` of `other`.

    Measured on points every 0.25 mi of `line`, checked against `other`'s densified vertices.
    """
    samples = densify(line, 0.25)
    if not samples:
        return 0.0
    grid = _VertexGrid(densify(other, 0.1))
    hits = sum(1 for s in samples if grid.near(s, tolerance_mi))
    return hits / len(samples)


def simplify(coords: Sequence[LonLat], tolerance_deg: float) -> list[LonLat]:
    """Ramer-Douglas-Peucker line simplification (iterative), tolerance in degrees.

    Used only to shrink geometry sent to the browser; all maths runs on the full line.
    """
    n = len(coords)
    if n <= 2:
        return list(coords)
    keep = [False] * n
    keep[0] = keep[-1] = True
    stack = [(0, n - 1)]
    while stack:
        first, last = stack.pop()
        (x1, y1), (x2, y2) = coords[first], coords[last]
        dx, dy = x2 - x1, y2 - y1
        seg_len_sq = dx * dx + dy * dy
        max_dist_sq, index = 0.0, -1
        for i in range(first + 1, last):
            px, py = coords[i]
            if seg_len_sq == 0:
                dist_sq = (px - x1) ** 2 + (py - y1) ** 2
            else:
                t = max(0.0, min(1.0, ((px - x1) * dx + (py - y1) * dy) / seg_len_sq))
                dist_sq = (px - x1 - t * dx) ** 2 + (py - y1 - t * dy) ** 2
            if dist_sq > max_dist_sq:
                max_dist_sq, index = dist_sq, i
        if index != -1 and max_dist_sq > tolerance_deg * tolerance_deg:
            keep[index] = True
            stack.append((first, index))
            stack.append((index, last))
    return [c for c, k in zip(coords, keep, strict=True) if k]


def revisited_miles(
    coords: Sequence[LonLat],
    step_mi: float = 0.1,
    tolerance_mi: float = 0.1,
    min_gap_mi: float = 1.0,
) -> float:
    """Miles of the line that come back within `tolerance_mi` of a point passed at least
    `min_gap_mi` earlier along the line.

    An out-and-back spur (drive in to a via point, turn round, drive back on the same road)
    shows up as revisited miles; ordinary routes, interchanges and loops of a few hundred yards
    do not, thanks to the gap. The tolerance also catches the opposite carriageway of a
    divided highway.
    """
    samples = densify(coords, step_mi)
    if len(samples) < 2:
        return 0.0
    spacing = cumulative_miles(coords)[-1] / (len(samples) - 1)
    cell_deg = tolerance_mi / 60  # cells a bit smaller than the tolerance in latitude degrees
    cells: dict[tuple[int, int], list[int]] = {}

    def key(c: LonLat) -> tuple[int, int]:
        return (math.floor(c[0] / cell_deg), math.floor(c[1] / cell_deg))

    revisited = 0
    gap = max(1, math.ceil(min_gap_mi / spacing))
    lon_reach = 2 + int(1 / max(0.2, math.cos(math.radians(samples[0][1]))))
    for i, s in enumerate(samples):
        kx, ky = key(s)
        hit = False
        for dx in range(-lon_reach, lon_reach + 1):
            for dy in (-2, -1, 0, 1, 2):
                for j in cells.get((kx + dx, ky + dy), ()):
                    if i - j >= gap and haversine_mi(s, samples[j]) <= tolerance_mi:
                        hit = True
                        break
                if hit:
                    break
            if hit:
                break
        if hit:
            revisited += 1
        cells.setdefault(key(s), []).append(i)
    return revisited * spacing
