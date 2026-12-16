import itertools
import math

import pytest

from planner.services.geo import (
    cumulative_miles,
    decode_polyline,
    densify,
    haversine_mi,
    interpolate_along,
    offset_point,
    overlap_ratio,
)
from planner.tests.helpers import encode_polyline, line


def test_haversine_one_degree_of_latitude_is_about_69_miles() -> None:
    assert haversine_mi((0.0, 0.0), (0.0, 1.0)) == pytest.approx(69.09, abs=0.01)


def test_haversine_new_york_to_los_angeles() -> None:
    # Published great-circle distance: about 2,445 miles.
    assert haversine_mi((-74.0060, 40.7128), (-118.2437, 34.0522)) == pytest.approx(2445, rel=0.002)


def test_decode_polyline_matches_the_reference_example() -> None:
    # Example from Google's encoded polyline documentation (precision 5).
    coords = decode_polyline("_p~iF~ps|U_ulLnnqC_mqNvxq`@", precision=5)
    assert coords == [
        pytest.approx((-120.2, 38.5)),
        pytest.approx((-120.95, 40.7)),
        pytest.approx((-126.453, 43.252)),
    ]


def test_decode_polyline_round_trips_precision_6() -> None:
    coords = [(-96.797, 32.7767), (-96.9, 32.8), (-97.3308, 32.7555)]
    assert decode_polyline(encode_polyline(coords)) == [pytest.approx(c) for c in coords]


def test_decode_polyline_rejects_truncated_input() -> None:
    with pytest.raises(ValueError, match="truncated"):
        decode_polyline("_p~iF~ps|U_")


def test_cumulative_miles_starts_at_zero_and_grows() -> None:
    coords = line((0.0, 0.0), (0.0, 1.0), n=10)
    cum = cumulative_miles(coords)
    assert cum[0] == 0
    assert all(b >= a for a, b in itertools.pairwise(cum))
    assert cum[-1] == pytest.approx(69.09, abs=0.01)


def test_interpolate_along_finds_the_midpoint_and_clamps() -> None:
    coords = [(0.0, 0.0), (0.0, 1.0)]
    cum = cumulative_miles(coords)
    assert interpolate_along(coords, cum, cum[-1] / 2) == pytest.approx((0.0, 0.5))
    assert interpolate_along(coords, cum, -5) == (0.0, 0.0)
    assert interpolate_along(coords, cum, 1e9) == (0.0, 1.0)


def test_offset_point_left_of_a_northbound_line_is_west() -> None:
    lon, lat = offset_point((-90.0, 40.0), (-90.0, 41.0), 0.5, 10.0)
    assert lat == pytest.approx(40.5)
    assert lon < -90.0
    assert haversine_mi((-90.0, 40.5), (lon, lat)) == pytest.approx(10.0, rel=0.01)
    lon_right, _ = offset_point((-90.0, 40.0), (-90.0, 41.0), 0.5, -10.0)
    assert lon_right > -90.0


def test_densify_spacing() -> None:
    pts = densify([(0.0, 0.0), (0.0, 1.0)], step_mi=10)
    assert len(pts) == math.ceil(69.09 / 10) + 1


def test_overlap_ratio_identical_disjoint_and_partial() -> None:
    a = line((-97.0, 32.0), (-96.0, 32.0), n=50)
    assert overlap_ratio(a, a) == pytest.approx(1.0)
    far = line((-97.0, 32.2), (-96.0, 32.2), n=50)  # ~14 miles north
    assert overlap_ratio(a, far) == 0.0
    half = line((-97.0, 32.0), (-96.5, 32.0), n=25)
    assert overlap_ratio(a, half) == pytest.approx(0.5, abs=0.03)


def test_a_normal_route_has_no_revisited_miles() -> None:
    from planner.services.geo import revisited_miles

    assert revisited_miles(line((-97.0, 32.0), (-96.0, 33.0), n=200, bulge=0.1)) == 0.0


def test_an_out_and_back_spur_is_measured() -> None:
    from planner.services.geo import revisited_miles

    main = line((-97.0, 32.0), (-96.5, 32.0), n=100)  # ~29 mi east
    spur_out = line((-96.5, 32.0), (-96.5, 32.1), n=40)  # ~6.9 mi north ...
    spur_back = [(x + 0.0005, y) for x, y in reversed(spur_out)]  # ... and back on the other carriageway
    rest = line((-96.5, 32.0), (-96.0, 32.0), n=100)
    route = main + spur_out[1:] + spur_back[1:] + rest[1:]
    # The way back runs next to the way out except for the last ~0.5 mi before the turn (the 1 mi gap).
    assert 6.0 <= revisited_miles(route) <= 7.0


def test_a_small_loop_like_an_interchange_is_not_a_spur() -> None:
    import math

    from planner.services.geo import revisited_miles

    loop = [
        (-96.5 + 0.002 * math.cos(t / 20 * 2 * math.pi), 32.0 + 0.002 * math.sin(t / 20 * 2 * math.pi))
        for t in range(21)
    ]
    route = line((-97.0, 32.0), (-96.498, 32.0), n=100) + loop + line((-96.498, 32.0), (-96.0, 32.0), n=100)
    assert revisited_miles(route) == 0.0
