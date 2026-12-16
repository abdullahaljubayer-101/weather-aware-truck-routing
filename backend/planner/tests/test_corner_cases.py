"""Corner cases: bad input, places with no road, odd routes and providers that fail or throttle.

Each test checks both the behaviour and the message a dispatcher would read.
"""

from typing import Any

import httpx
import pytest
import respx
from django.test import Client

from planner.services.errors import NoRouteFound, UpstreamTimeout, UpstreamUnavailable
from planner.services.geo import Point
from planner.services.geocoding import search_places
from planner.services.routing import NO_ROAD, plan_routes
from planner.tests.helpers import osrm_route, valhalla_response, valhalla_trip
from planner.tests.test_plan import (
    OPEN_METEO,
    VALHALLA_URL,
    body,
    mock_providers,
    post,
)
from planner.tests.test_routing import NORTH, OSRM_PATTERN, SOUTH, STRAIGHT

D, FW = Point(lat=32.7767, lon=-96.7970), Point(lat=32.7555, lon=-97.3308)


def field_errors(response: Any) -> dict[str, list[str]]:
    assert response.status_code == 400, response.content
    fields: dict[str, list[str]] = response.json()["error"]["fields"]
    return fields


# --------------------------------------------------------------------------- input


def test_same_start_and_end_is_a_destination_field_error(client: Client) -> None:
    near = {"label": "Dallas again", "lat": 32.7777, "lon": -96.7970}  # ~0.07 mi from Dallas
    errors = field_errors(post(client, body(destination=near)))
    assert errors["destination"] == ["Choose a destination different from the starting place."]


@pytest.mark.parametrize("load", [0, 120_000, 0.5, 45_000])
@respx.mock
def test_load_weights_at_and_inside_the_limits_are_accepted(client: Client, load: float) -> None:
    mock_providers()
    assert post(client, body(load_weight_lb=load)).status_code == 200


@pytest.mark.parametrize(
    ("load", "message"),
    [
        (-1, "Use 0 to 120,000 lb."),
        (120_001, "Use 0 to 120,000 lb."),
        ("45000", "Use a number of pounds, e.g. 45000."),  # a string, not a number
        (True, "Use a number of pounds, e.g. 45000."),  # would otherwise count as 1 lb
        ("heavy", "Use a number of pounds, e.g. 45000."),
        (None, "This field may not be null."),
    ],
)
def test_bad_load_weights_say_what_to_enter(client: Client, load: Any, message: str) -> None:
    assert field_errors(post(client, body(load_weight_lb=load)))["load_weight_lb"] == [message]


def test_not_a_number_is_refused_before_validation(client: Client) -> None:
    raw = '{"load_weight_lb": NaN}'
    response = client.post("/api/plan", data=raw, content_type="application/json")
    assert response.status_code == 400
    assert response.json()["error"]["code"] == "parse_error"


@pytest.mark.parametrize("spacing", [30, "25", 0])
def test_spacing_must_be_one_of_the_three_choices(client: Client, spacing: Any) -> None:
    assert field_errors(post(client, body(checkpoint_spacing_mi=spacing)))["checkpoint_spacing_mi"] == [
        "Use 10, 25 or 50 miles."
    ]


def test_places_outside_the_us_are_refused_with_a_reason(client: Client) -> None:
    london = {"label": "London", "lat": 51.5074, "lon": -0.1278}
    errors = field_errors(post(client, body(origin=london)))
    assert errors["origin.non_field_errors"] == ["Only places in the United States are supported."]


# --------------------------------------------------------------------------- places with no road


@pytest.mark.parametrize("code", [170, 171, 442, 443])
@respx.mock
def test_no_road_explains_water_and_islands(code: int) -> None:
    respx.post(VALHALLA_URL).mock(return_value=httpx.Response(400, json={"error_code": code}))
    with pytest.raises(NoRouteFound) as info:
        plan_routes(D, FW)
    assert info.value.message == NO_ROAD
    assert "island" in NO_ROAD
    assert "water" in NO_ROAD


@respx.mock
def test_no_road_on_the_backup_router_gives_the_same_message() -> None:
    # Too long for Valhalla (e.g. Hawaii to the mainland), and OSRM finds no road either.
    respx.post(VALHALLA_URL).mock(return_value=httpx.Response(400, json={"error_code": 154}))
    respx.get(url__regex=OSRM_PATTERN).mock(return_value=httpx.Response(400, json={"code": "NoRoute"}))
    with pytest.raises(NoRouteFound) as info:
        plan_routes(D, FW)
    assert info.value.message == NO_ROAD


@respx.mock
def test_no_road_reaches_the_user_as_a_422_without_retry(client: Client) -> None:
    respx.post(VALHALLA_URL).mock(return_value=httpx.Response(400, json={"error_code": 442}))
    response = post(client, body())
    assert response.status_code == 422
    assert response.json()["error"] == {"code": "no_route", "message": NO_ROAD, "fields": {}}


# --------------------------------------------------------------------------- odd routes


@respx.mock
def test_a_ferry_crossing_is_flagged() -> None:
    ferry = valhalla_trip(STRAIGHT, 2000)
    ferry["summary"]["has_ferry"] = True
    respx.post(VALHALLA_URL).mock(
        return_value=httpx.Response(
            200, json=valhalla_response(ferry, valhalla_trip(NORTH, 2300), valhalla_trip(SOUTH, 2400))
        )
    )
    result = plan_routes(D, FW)
    ferried = [r for r in result.routes if r.has_ferry]
    assert len(ferried) == 1
    assert any(w.startswith(f"{ferried[0].label} includes a ferry crossing") for w in result.warnings)


@respx.mock
def test_identical_routes_collapse_to_one_and_say_so() -> None:
    same = valhalla_trip(STRAIGHT, 2000)
    respx.post(VALHALLA_URL).mock(return_value=httpx.Response(200, json=valhalla_response(same, same, same)))
    result = plan_routes(D, FW)
    assert len(result.routes) == 1
    assert any("Only one sensible route was found" in w for w in result.warnings)


@respx.mock
def test_a_single_route_plan_still_recommends_and_explains(client: Client) -> None:
    same = valhalla_trip(STRAIGHT, 2000)
    respx.post(VALHALLA_URL).mock(return_value=httpx.Response(200, json=valhalla_response(same, same)))
    respx.get(OPEN_METEO).mock(side_effect=_calm_weather)
    data = post(client, body()).json()
    assert len(data["routes"]) == 1
    assert data["recommendation"]["route_id"] == data["routes"][0]["id"]
    assert data["recommendation"]["reason"] == "This is the only route found."


@respx.mock
def test_a_trip_shorter_than_the_spacing_is_checked_at_both_ends(client: Client) -> None:
    mock_providers()
    data = post(client, body(checkpoint_spacing_mi=50)).json()  # Dallas → Fort Worth is ~31 mi
    for route in data["routes"]:
        assert [c["mile"] for c in route["checkpoints"]] == pytest.approx([0, route["distance_mi"]], abs=0.1)
    assert any("shorter than the 50-mile check spacing" in w for w in data["warnings"])


# --------------------------------------------------------------------------- providers failing


@respx.mock
def test_both_routers_down_is_one_clear_retryable_message() -> None:
    respx.post(VALHALLA_URL).mock(return_value=httpx.Response(503))
    respx.get(url__regex=OSRM_PATTERN).mock(return_value=httpx.Response(502))
    with pytest.raises(UpstreamUnavailable, match="Neither routing service is answering right now"):
        plan_routes(D, FW)


@respx.mock
def test_both_routers_timing_out_stays_a_timeout() -> None:
    respx.post(VALHALLA_URL).mock(side_effect=httpx.ReadTimeout("slow"))
    respx.get(url__regex=OSRM_PATTERN).mock(side_effect=httpx.ReadTimeout("slow"))
    with pytest.raises(UpstreamTimeout, match="Neither routing service"):
        plan_routes(D, FW)


@respx.mock
def test_router_rate_limit_falls_back_to_osrm() -> None:
    respx.post(VALHALLA_URL).mock(return_value=httpx.Response(429))
    respx.get(url__regex=OSRM_PATTERN).mock(
        return_value=httpx.Response(
            200,
            json={
                "code": "Ok",
                "routes": [osrm_route(STRAIGHT, 1900), osrm_route(NORTH, 2100), osrm_route(SOUTH, 2200)],
            },
        )
    )
    assert {r.provider for r in plan_routes(D, FW).routes} == {"osrm"}


@pytest.mark.parametrize(
    ("status", "words"),
    [(429, "too many requests right now (rate limit)"), (503, "down or overloaded right now (HTTP 503)")],
)
@respx.mock
def test_weather_service_failures_name_the_service(client: Client, status: int, words: str) -> None:
    mock_providers()
    respx.get(OPEN_METEO).mock(return_value=httpx.Response(status))
    response = post(client, body())
    assert response.status_code == 503
    error = response.json()["error"]
    assert error["code"] == "upstream_unavailable"
    assert error["message"].startswith("The weather service (Open-Meteo) is")
    assert words in error["message"]


@respx.mock
def test_weather_timeout_is_a_504_with_plain_words(client: Client) -> None:
    mock_providers()
    respx.get(OPEN_METEO).mock(side_effect=httpx.ReadTimeout("slow"))
    response = post(client, body())
    assert response.status_code == 504
    assert response.json()["error"]["message"].startswith("The weather service (Open-Meteo) did not answer")


@respx.mock
def test_place_search_rate_limited_with_its_backup_down_says_so() -> None:
    respx.get(url__regex=r"https://photon\.komoot\.io/api.*").mock(return_value=httpx.Response(429))
    respx.get(url__regex=r"https://geocoding-api\.open-meteo\.com/.*").mock(return_value=httpx.Response(503))
    with pytest.raises(UpstreamUnavailable, match=r"^Neither place search is answering right now"):
        search_places("Denverr")


@respx.mock
def test_place_search_with_no_match_is_an_empty_list(client: Client) -> None:
    respx.get(url__regex=r"https://photon\.komoot\.io/api.*").mock(
        return_value=httpx.Response(200, json={"type": "FeatureCollection", "features": []})
    )
    response = client.get("/api/geocode", {"q": "xqzvwpl"})
    assert response.status_code == 200
    assert response.json() == {"results": []}


def _calm_weather(request: httpx.Request) -> httpx.Response:
    from planner.tests.test_plan import weather

    respond: Any = weather(lambda lat: 10.0)
    result: httpx.Response = respond(request)
    return result
