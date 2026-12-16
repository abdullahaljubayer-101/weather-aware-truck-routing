import json
import time
from typing import Any

import httpx
import pytest
import respx

from planner.services import routing
from planner.services.errors import NoRouteFound, UpstreamError
from planner.services.geo import Point, cumulative_miles
from planner.services.http import HostThrottle
from planner.services.routing import (
    build_time_profile,
    parse_osrm_response,
    parse_valhalla_response,
    plan_routes,
    spread_maneuver_times,
)
from planner.tests.helpers import line, load_fixture, osrm_route, valhalla_response, valhalla_trip

VALHALLA_URL = "https://valhalla1.openstreetmap.de/route"
OSRM_PATTERN = r"https://router\.project-osrm\.org/route/v1/driving/.*"

DALLAS = Point(lat=32.7767, lon=-96.7970)
FORT_WORTH = Point(lat=32.7555, lon=-97.3308)
A, B = DALLAS.as_lonlat(), FORT_WORTH.as_lonlat()

# Three clearly different paths between Dallas and Fort Worth (straight, bowed north, bowed south).
STRAIGHT = line(A, B, n=40)
NORTH = line(A, B, n=40, bulge=0.15)
SOUTH = line(A, B, n=40, bulge=-0.15)


def _profile_is_consistent(route: routing.RouteOption) -> None:
    assert len(route.cum_mi) == len(route.coordinates) == len(route.cum_s)
    assert route.cum_mi[0] == 0
    assert route.cum_s[0] == 0
    assert route.cum_mi[-1] == pytest.approx(route.distance_mi)
    assert route.cum_s[-1] == pytest.approx(route.duration_s)
    assert all(b >= a for a, b in zip(route.cum_mi, route.cum_mi[1:], strict=False))
    assert all(b >= a for a, b in zip(route.cum_s, route.cum_s[1:], strict=False))


# --------------------------------------------------------------------------- time profiles


def test_build_time_profile_scales_to_provider_totals() -> None:
    coords = [(0.0, 0.0), (0.0, 1.0), (0.0, 2.0)]
    cum_mi, cum_s = build_time_profile(coords, [100.0, 300.0], distance_mi=150.0, duration_s=800.0)
    assert cum_mi == pytest.approx([0.0, 75.0, 150.0])
    assert cum_s == pytest.approx([0.0, 200.0, 800.0])


def test_build_time_profile_without_timings_spreads_by_distance() -> None:
    coords = [(0.0, 0.0), (0.0, 1.0), (0.0, 3.0)]
    _, cum_s = build_time_profile(coords, [0.0, 0.0], distance_mi=3.0, duration_s=900.0)
    assert cum_s == pytest.approx([0.0, 300.0, 900.0])


def test_build_time_profile_needs_one_duration_per_segment() -> None:
    with pytest.raises(ValueError, match="one duration per segment"):
        build_time_profile([(0.0, 0.0), (0.0, 1.0)], [], 1.0, 1.0)


def test_spread_maneuver_times_splits_by_segment_length() -> None:
    # Segment 0 is twice as long as segment 1; one maneuver of 90 s covers both.
    coords = [(0.0, 0.0), (0.0, 2.0), (0.0, 3.0), (0.0, 4.0)]
    maneuvers = [
        {"time": 90, "begin_shape_index": 0, "end_shape_index": 2},
        {"time": 40, "begin_shape_index": 2, "end_shape_index": 3},
        {"time": 0, "begin_shape_index": 3, "end_shape_index": 3},
    ]
    assert spread_maneuver_times(coords, maneuvers) == pytest.approx([60.0, 30.0, 40.0])


# --------------------------------------------------------------------------- parsing real answers


def test_parse_recorded_valhalla_answer() -> None:
    routes = parse_valhalla_response(200, load_fixture("valhalla_dallas_fortworth.json"))
    assert len(routes) == 3
    assert [round(r.distance_mi, 2) for r in routes] == [32.06, 36.67, 36.66]
    for route in routes:
        _profile_is_consistent(route)
        assert route.provider == "valhalla"
        assert route.road_names  # main roads come from maneuver street names
    # Haversine length of the decoded shape agrees with Valhalla's own length (within 1 %).
    assert cumulative_miles(routes[0].coordinates)[-1] == pytest.approx(routes[0].distance_mi, rel=0.01)


def test_parse_recorded_osrm_answer() -> None:
    routes = parse_osrm_response(load_fixture("osrm_dallas_fortworth.json"))
    assert len(routes) >= 1
    for route in routes:
        _profile_is_consistent(route)
        assert route.provider == "osrm"


@pytest.mark.parametrize("code", [170, 171, 442, 443])
def test_valhalla_no_route_codes(code: int) -> None:
    with pytest.raises(NoRouteFound):
        parse_valhalla_response(400, {"error_code": code, "error": "x"})


def test_valhalla_distance_limit_is_its_own_error() -> None:
    with pytest.raises(routing._DistanceLimit):
        parse_valhalla_response(400, {"error_code": 154, "error": "Path distance exceeds the max"})


def test_valhalla_other_errors_are_upstream_errors() -> None:
    with pytest.raises(UpstreamError):
        parse_valhalla_response(400, {"error_code": 100, "error": "Failed to parse json request"})
    with pytest.raises(UpstreamError):
        parse_valhalla_response(200, {"unexpected": True})


def test_osrm_no_route() -> None:
    with pytest.raises(NoRouteFound):
        parse_osrm_response({"code": "NoRoute", "message": "Impossible route between points"})


# --------------------------------------------------------------------------- orchestration


@respx.mock
def test_three_distinct_valhalla_routes_need_no_extra_calls() -> None:
    call = respx.post(VALHALLA_URL).mock(
        return_value=httpx.Response(
            200,
            json=valhalla_response(
                valhalla_trip(NORTH, 2400, "TX 183"),
                valhalla_trip(STRAIGHT, 2000, "I 30"),
                valhalla_trip(SOUTH, 2300, "I 20"),
            ),
        )
    )
    result = plan_routes(DALLAS, FORT_WORTH)

    assert call.call_count == 1
    body = json.loads(call.calls[0].request.content)
    assert body["costing"] == "truck"
    assert body["alternates"] == 2
    assert body["units"] == "miles"
    assert result.warnings == []
    assert [r.id for r in result.routes] == ["r1", "r2", "r3"]
    assert [r.label for r in result.routes] == ["Route A", "Route B", "Route C"]
    assert [r.duration_s for r in result.routes] == [2000, 2300, 2400]  # A is the fastest
    assert [r.via for r in result.routes] == ["I 30", "I 20", "TX 183"]
    assert not any(r.generated for r in result.routes)


@respx.mock
def test_missing_routes_are_filled_with_marked_via_variants() -> None:
    def respond(request: httpx.Request) -> httpx.Response:
        body: dict[str, Any] = json.loads(request.content)
        if len(body["locations"]) == 2:
            return httpx.Response(200, json=valhalla_response(valhalla_trip(STRAIGHT, 2000)))
        assert body["locations"][1]["type"] == "through"
        assert "alternates" not in body
        via_lat = body["locations"][1]["lat"]
        path = NORTH if via_lat > STRAIGHT[20][1] else SOUTH
        return httpx.Response(200, json=valhalla_response(valhalla_trip(path, 2300)))

    call = respx.post(VALHALLA_URL).mock(side_effect=respond)
    result = plan_routes(DALLAS, FORT_WORTH)

    assert call.call_count == 3  # main request + 2 variants
    assert len(result.routes) == 3
    assert sum(r.generated for r in result.routes) == 2
    assert any("2 more were generated" in w for w in result.warnings)


@respx.mock
def test_duplicate_routes_are_dropped() -> None:
    nearly_same = [(lon, lat + 0.0005) for lon, lat in STRAIGHT]  # ~55 m away: same road
    respx.post(VALHALLA_URL).mock(
        side_effect=lambda request: httpx.Response(
            200,
            json=valhalla_response(valhalla_trip(STRAIGHT, 2000), valhalla_trip(nearly_same, 2010))
            if len(json.loads(request.content)["locations"]) == 2
            # Every variant comes back on the same road too.
            else valhalla_response(valhalla_trip(nearly_same, 2050)),
        )
    )
    result = plan_routes(DALLAS, FORT_WORTH)
    assert len(result.routes) == 1
    assert any("Only one sensible route was found" in w for w in result.warnings)


@respx.mock
def test_variants_much_slower_than_the_fastest_are_rejected() -> None:
    respx.post(VALHALLA_URL).mock(
        side_effect=lambda request: httpx.Response(
            200,
            json=valhalla_response(valhalla_trip(STRAIGHT, 2000), valhalla_trip(NORTH, 2200))
            if len(json.loads(request.content)["locations"]) == 2
            else valhalla_response(valhalla_trip(SOUTH, 2000 * 1.7)),
        )
    )
    result = plan_routes(DALLAS, FORT_WORTH)
    assert len(result.routes) == 2
    assert not any(r.generated for r in result.routes)


@respx.mock
def test_valhalla_outage_falls_back_to_osrm_with_a_warning() -> None:
    respx.post(VALHALLA_URL).mock(return_value=httpx.Response(503))
    osrm = respx.get(url__regex=OSRM_PATTERN).mock(
        return_value=httpx.Response(
            200,
            json={"code": "Ok", "routes": [osrm_route(STRAIGHT, 1900), osrm_route(NORTH, 2100)]},
        )
    )
    # The third route comes from an OSRM via variant.
    osrm.side_effect = [
        httpx.Response(
            200,
            json={"code": "Ok", "routes": [osrm_route(STRAIGHT, 1900), osrm_route(NORTH, 2100)]},
        ),
        httpx.Response(200, json={"code": "Ok", "routes": [osrm_route(SOUTH, 2200)]}),
    ]
    result = plan_routes(DALLAS, FORT_WORTH)
    assert len(result.routes) == 3
    assert {r.provider for r in result.routes} == {"osrm"}
    assert any("truck router is unavailable" in w for w in result.warnings)
    first_params = osrm.calls[0].request.url.params
    assert first_params["alternatives"] == "2"
    assert first_params["annotations"] == "duration"
    assert first_params["geometries"] == "polyline6"
    assert first_params["steps"] == "false"


@respx.mock
def test_valhalla_distance_limit_falls_back_to_osrm() -> None:
    respx.post(VALHALLA_URL).mock(return_value=httpx.Response(400, json={"error_code": 154}))
    respx.get(url__regex=OSRM_PATTERN).mock(
        return_value=httpx.Response(
            200,
            json={
                "code": "Ok",
                "routes": [osrm_route(STRAIGHT, 1900), osrm_route(NORTH, 2100), osrm_route(SOUTH, 2200)],
            },
        )
    )
    result = plan_routes(DALLAS, FORT_WORTH)
    assert len(result.routes) == 3
    assert any("930 miles" in w for w in result.warnings)


@respx.mock
def test_no_route_is_reported_not_hidden() -> None:
    respx.post(VALHALLA_URL).mock(return_value=httpx.Response(400, json={"error_code": 442}))
    with pytest.raises(NoRouteFound):
        plan_routes(DALLAS, FORT_WORTH)


def test_same_place_is_rejected_without_calling_providers() -> None:
    with respx.mock(assert_all_called=False) as mock:
        call = mock.post(VALHALLA_URL)
        with pytest.raises(NoRouteFound, match="same place"):
            plan_routes(DALLAS, Point(lat=DALLAS.lat + 0.001, lon=DALLAS.lon))
    assert call.call_count == 0


@respx.mock
def test_route_results_are_cached() -> None:
    call = respx.post(VALHALLA_URL).mock(
        return_value=httpx.Response(
            200,
            json=valhalla_response(
                valhalla_trip(STRAIGHT, 2000), valhalla_trip(NORTH, 2200), valhalla_trip(SOUTH, 2300)
            ),
        )
    )
    first = plan_routes(DALLAS, FORT_WORTH)
    second = plan_routes(DALLAS, FORT_WORTH)
    assert call.call_count == 1
    assert [r.duration_s for r in first.routes] == [r.duration_s for r in second.routes]


@respx.mock
def test_requests_identify_the_app() -> None:
    call = respx.post(VALHALLA_URL).mock(
        return_value=httpx.Response(
            200,
            json=valhalla_response(
                valhalla_trip(STRAIGHT, 2000), valhalla_trip(NORTH, 2200), valhalla_trip(SOUTH, 2300)
            ),
        )
    )
    plan_routes(DALLAS, FORT_WORTH)
    assert call.calls[0].request.headers["User-Agent"].startswith("weather-aware-truck-routing/")


def test_host_throttle_spaces_requests() -> None:
    throttle = HostThrottle(0.05)
    start = time.monotonic()
    for _ in range(3):
        throttle.wait()
    assert time.monotonic() - start >= 0.1  # 3 calls → at least 2 gaps


@respx.mock
def test_variants_with_an_out_and_back_spur_are_rejected() -> None:
    from planner.tests.helpers import line as make_line

    mid = STRAIGHT[20]
    spur_out = make_line(mid, (mid[0], mid[1] + 0.1), n=40)
    spur_back = [(x + 0.0005, y) for x, y in reversed(spur_out)]
    spur_route = STRAIGHT[:21] + spur_out[1:] + spur_back[1:] + STRAIGHT[21:]

    respx.post(VALHALLA_URL).mock(
        side_effect=lambda request: httpx.Response(
            200,
            json=valhalla_response(valhalla_trip(STRAIGHT, 2000), valhalla_trip(NORTH, 2200))
            if len(json.loads(request.content)["locations"]) == 2
            else valhalla_response(valhalla_trip(spur_route, 2300)),
        )
    )
    result = plan_routes(DALLAS, FORT_WORTH)
    assert len(result.routes) == 2
    assert not any(r.generated for r in result.routes)


def _two_routes_then(variant: Any) -> Any:
    def respond(request: httpx.Request) -> httpx.Response:
        if len(json.loads(request.content)["locations"]) == 2:
            return httpx.Response(
                200, json=valhalla_response(valhalla_trip(STRAIGHT, 2000), valhalla_trip(NORTH, 2200))
            )
        return variant(request)  # type: ignore[no-any-return]

    return respond


@respx.mock
def test_a_slow_router_stops_the_variant_search_and_says_why() -> None:
    def too_slow(request: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout("slow", request=request)

    route = respx.post(VALHALLA_URL).mock(side_effect=_two_routes_then(too_slow))
    result = plan_routes(DALLAS, FORT_WORTH)
    assert len(result.routes) == 2
    assert route.call_count == 2  # first variant timed out; no more were tried
    assert any("slow right now" in w for w in result.warnings)
    # A short answer from a slow moment is not cached: the next request tries again.
    plan_routes(DALLAS, FORT_WORTH)
    assert route.call_count == 4


@respx.mock
def test_variants_respect_the_routing_budget(monkeypatch: pytest.MonkeyPatch) -> None:
    timeouts: list[float] = []

    def record(request: httpx.Request) -> httpx.Response:
        timeouts.append(request.extensions["timeout"]["read"])
        return httpx.Response(400, json={"error_code": 442})  # via point off the road network

    clock = iter([100.0, 110.0, 120.0, 123.0, 130.0])
    monkeypatch.setattr(routing, "_clock", lambda: next(clock))
    respx.post(VALHALLA_URL).mock(side_effect=_two_routes_then(record))
    result = plan_routes(DALLAS, FORT_WORTH)
    # Started at 100 s; variants at 110 s and 120 s get the 15 s and 5 s left; at 123 s only 2 s remain.
    assert timeouts == [pytest.approx(15.0), pytest.approx(5.0)]
    assert len(result.routes) == 2
    assert any("slow right now" in w for w in result.warnings)


@respx.mock
def test_first_request_and_fallback_have_short_timeouts() -> None:
    seen: list[float] = []

    def valhalla_timeout(request: httpx.Request) -> httpx.Response:
        seen.append(request.extensions["timeout"]["read"])
        raise httpx.ReadTimeout("slow", request=request)

    def osrm(request: httpx.Request) -> httpx.Response:
        seen.append(request.extensions["timeout"]["read"])
        return httpx.Response(200, json={"code": "Ok", "routes": [osrm_route(STRAIGHT, 2000)]})

    respx.post(VALHALLA_URL).mock(side_effect=valhalla_timeout)
    respx.get(url__regex=OSRM_PATTERN).mock(side_effect=osrm)
    result = plan_routes(DALLAS, FORT_WORTH)
    assert seen[:2] == [routing.PRIMARY_TIMEOUT_SECONDS, routing.FALLBACK_TIMEOUT_SECONDS]
    assert result.routes[0].provider == "osrm"
