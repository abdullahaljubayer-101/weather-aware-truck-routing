import itertools

import pytest

from planner.services.geo import haversine_mi, simplify
from planner.services.heatmap import corridor_grid
from planner.tests.helpers import line

ROUTE = line((-96.80, 32.78), (-104.99, 39.74), n=400)  # roughly Dallas → Denver


def test_corridor_points_stay_near_the_route_and_respect_the_cap() -> None:
    grid = corridor_grid([ROUTE], radius_mi=18.6, max_points=300)
    assert 50 <= len(grid.points) <= 300
    for p in grid.points:
        assert min(haversine_mi(p, v) for v in ROUTE) <= 18.6 + 0.5


def test_corridor_covers_the_whole_route() -> None:
    grid = corridor_grid([ROUTE], radius_mi=18.6, max_points=300)
    for v in ROUTE[::20]:
        assert min(haversine_mi(v, p) for p in grid.points) <= grid.spacing_mi


def test_longer_trips_get_a_coarser_grid_not_more_points() -> None:
    short = corridor_grid([line((-96.8, 32.78), (-97.33, 32.76), n=50)])
    long = corridor_grid([line((-118.24, 34.05), (-74.0, 40.71), n=2000)])
    assert len(long.points) <= 300
    assert long.spacing_mi > short.spacing_mi


def test_overlapping_routes_share_grid_points() -> None:
    one = corridor_grid([ROUTE])
    twice = corridor_grid([ROUTE, ROUTE])
    assert len(twice.points) <= len(one.points) * 1.1


def test_empty_input() -> None:
    assert corridor_grid([]).points == []


def test_simplify_keeps_ends_and_shape() -> None:
    wiggly = [(x / 100, 0.00001 * (x % 2)) for x in range(101)] + [(1.0, 0.5)]
    out = simplify(wiggly, 0.0002)
    assert out[0] == wiggly[0]
    assert out[-1] == wiggly[-1]
    assert (1.0, 0.0) in out  # the corner is kept
    assert len(out) <= 4


def test_simplify_short_lines_unchanged() -> None:
    assert simplify([(0.0, 0.0), (1.0, 1.0)], 0.1) == [(0.0, 0.0), (1.0, 1.0)]


def _point_segment_deg(p: tuple[float, float], a: tuple[float, float], b: tuple[float, float]) -> float:
    (px, py), (ax, ay), (bx, by) = p, a, b
    dx, dy = bx - ax, by - ay
    length_sq = dx * dx + dy * dy
    t = 0.0 if length_sq == 0 else max(0.0, min(1.0, ((px - ax) * dx + (py - ay) * dy) / length_sq))
    return float(((px - ax - t * dx) ** 2 + (py - ay - t * dy) ** 2) ** 0.5)


@pytest.mark.parametrize("tolerance", [0.0001, 0.0002, 0.001])
def test_simplify_never_moves_the_line_more_than_the_tolerance(tolerance: float) -> None:
    curve = line((-97.0, 32.0), (-96.0, 33.0), n=300, bulge=0.2)
    out = simplify(curve, tolerance)
    assert len(out) < len(curve)
    for v in curve:
        nearest = min(_point_segment_deg(v, a, b) for a, b in itertools.pairwise(out))
        assert nearest <= tolerance + 1e-12


def test_cell_size_matches_the_lattice_spacing() -> None:
    grid = corridor_grid([ROUTE])
    dlon, dlat = grid.cell_deg
    assert dlat == pytest.approx(grid.spacing_mi / 69.09)
    assert dlon > dlat  # longitude degrees are shorter at 33-40° N
    lats = sorted({round(p[1], 6) for p in grid.points})
    for a, b in itertools.pairwise(lats):
        assert b - a == pytest.approx(dlat, abs=1e-5)
