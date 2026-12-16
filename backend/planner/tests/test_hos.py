"""Hours-of-service rest stops: the rule itself, where stops land, and how they move ETAs and weather."""

from datetime import UTC, datetime, timedelta
from typing import Any

import httpx
import pytest
import respx
from django.test import Client

from planner.services.checkpoints import NO_BREAKS, build_checkpoints, mile_at_drive_seconds, place_stops
from planner.services.hos import HOURS_OF_SERVICE, stops_for
from planner.tests.helpers import valhalla_response, valhalla_trip
from planner.tests.test_checkpoints import straight_route
from planner.tests.test_plan import NORTH, OPEN_METEO, SOUTH, STRAIGHT, VALHALLA_URL, body, departure, post

H = 3600.0
DEPARTURE = datetime(2026, 12, 16, 14, 0, tzinfo=UTC)


# --------------------------------------------------------------------------- the rule


@pytest.mark.parametrize(
    ("drive_h", "expected"),
    [
        (0, []),
        (7.9, []),
        (8, []),  # exactly 8 h of driving: the trip ends before a break is due
        (8.01, [("break", 8)]),
        (11, [("break", 8)]),  # exactly 11 h: no rest at the destination
        (11.01, [("break", 8), ("rest", 11)]),
        (22, [("break", 8), ("rest", 11), ("break", 19)]),
        (30, [("break", 8), ("rest", 11), ("break", 19), ("rest", 22)]),  # 2nd shift ends at 30 h
        (33.5, [("break", 8), ("rest", 11), ("break", 19), ("rest", 22), ("break", 30), ("rest", 33)]),
    ],
)
def test_stops_follow_the_8_hour_break_and_11_hour_shift_rules(
    drive_h: float, expected: list[tuple[str, float]]
) -> None:
    stops = stops_for(drive_h * H)
    assert [(s.kind, s.drive_s / H) for s in stops] == expected
    assert all(s.duration_s == (0.5 * H if s.kind == "break" else 10 * H) for s in stops)


@pytest.mark.parametrize(
    ("drive_h", "elapsed_h"),
    [
        (0, 0),
        (8, 8),  # arriving at the 8-hour mark: the break comes after
        (9, 9.5),
        (11, 11.5),
        (12, 22.5),  # 30 min break + 10 h rest
        (20, 31),  # second shift's break too
    ],
)
def test_elapsed_time_adds_every_stop_taken_before_that_point(drive_h: float, elapsed_h: float) -> None:
    assert HOURS_OF_SERVICE.elapsed_seconds(drive_h * H) / H == pytest.approx(elapsed_h)


def test_continuous_driving_has_no_stops() -> None:
    assert NO_BREAKS.stops(40 * H) == []
    assert NO_BREAKS.elapsed_seconds(40 * H) == 40 * H


# --------------------------------------------------------------------------- stops on a route


def test_stops_land_where_the_truck_has_driven_8_and_11_hours() -> None:
    route = straight_route(900.0, 15 * H)  # 60 mph
    stops = place_stops(route, DEPARTURE, HOURS_OF_SERVICE)
    assert [(s.kind, round(s.mile)) for s in stops] == [("break", 480), ("rest", 660)]
    brk, rest = stops
    assert brk.start == DEPARTURE + timedelta(hours=8)
    assert brk.end == DEPARTURE + timedelta(hours=8.5)
    assert rest.start == DEPARTURE + timedelta(hours=11.5)  # 11 h driving + the 30 min break
    assert rest.end == DEPARTURE + timedelta(hours=21.5)
    assert place_stops(route, DEPARTURE, NO_BREAKS) == []


def test_breaks_push_back_every_later_checkpoint_eta() -> None:
    route = straight_route(900.0, 15 * H)
    plain = build_checkpoints(route, 50, DEPARTURE)
    hos = build_checkpoints(route, 50, DEPARTURE, HOURS_OF_SERVICE)
    delay = {round(a.mile): (b.eta - a.eta).total_seconds() / H for a, b in zip(plain, hos, strict=True)}
    assert delay[450] == 0  # 7.5 h of driving: before the break
    assert delay[500] == 0.5  # after the break
    assert delay[650] == 0.5
    assert delay[700] == 10.5  # after the break and the rest
    assert hos[-1].eta == DEPARTURE + timedelta(hours=15 + 10.5)


def test_mile_at_drive_seconds_inverts_the_drive_time_profile() -> None:
    cum_mi, cum_s = [0.0, 10.0, 30.0], [0.0, 600.0, 1200.0]
    assert mile_at_drive_seconds(cum_mi, cum_s, 300) == pytest.approx(5)
    assert mile_at_drive_seconds(cum_mi, cum_s, 900) == pytest.approx(20)
    assert mile_at_drive_seconds(cum_mi, cum_s, -5) == 0
    assert mile_at_drive_seconds(cum_mi, cum_s, 5000) == 30


# --------------------------------------------------------------------------- through the API

SLOW_S = 40_000  # 11.1 h of driving: one 30 min break and one 10 h rest


def stormy_after(storm_from: datetime) -> Any:
    """Open-Meteo stand-in: calm everywhere until `storm_from`, then 90 km/h (56 mph, No Travel) wind."""

    def respond(request: httpx.Request) -> httpx.Response:
        p = request.url.params
        n_points = len(p["latitude"].split(","))
        start = datetime.fromisoformat(p["start_hour"]).replace(tzinfo=UTC)
        end = datetime.fromisoformat(p["end_hour"]).replace(tzinfo=UTC)
        hours = [start + timedelta(hours=i) for i in range(int((end - start).total_seconds() // 3600) + 1)]
        hourly = {
            "time": [t.strftime("%Y-%m-%dT%H:%M") for t in hours],
            "wind_speed_10m": [90.0 if t >= storm_from else 10.0 for t in hours],
            "wind_gusts_10m": [None] * len(hours),
            "rain": [0.0] * len(hours),
            "showers": [0.0] * len(hours),
            "snowfall": [0.0] * len(hours),
        }
        items = [{"hourly": hourly} for _ in range(n_points)]
        return httpx.Response(200, json=items if n_points > 1 else items[0])

    return respond


def mock_slow_trip(storm_from: datetime) -> None:
    respx.post(VALHALLA_URL).mock(
        return_value=httpx.Response(
            200,
            json=valhalla_response(
                valhalla_trip(STRAIGHT, SLOW_S, "I 30"),
                valhalla_trip(NORTH, SLOW_S + 600, "TX 183"),
                valhalla_trip(SOUTH, SLOW_S + 1200, "I 20"),
            ),
        )
    )
    respx.get(OPEN_METEO).mock(side_effect=stormy_after(storm_from))


@respx.mock
def test_rest_breaks_are_on_by_default_and_move_the_arrival(client: Client) -> None:
    dep = departure()
    mock_slow_trip(storm_from=dep + timedelta(days=30))  # no storm
    data = post(client, body()).json()
    assert data["rest_breaks"] is True
    route = next(r for r in data["routes"] if r["id"] == "r1")
    assert [s["kind"] for s in route["stops"]] == ["break", "rest"]
    assert route["duration_s"] == SLOW_S
    assert route["travel_time_s"] == SLOW_S + 1800 + 36_000
    assert route["arrival_time"] == route["checkpoints"][-1]["eta"]
    brk = route["stops"][0]
    assert brk["start"] == (dep + timedelta(hours=8)).isoformat().replace("+00:00", "Z")
    assert brk["duration_s"] == 1800
    assert 0 < brk["mile"] < route["distance_mi"]


@respx.mock
def test_rest_breaks_can_be_switched_off(client: Client) -> None:
    dep = departure()
    mock_slow_trip(storm_from=dep + timedelta(days=30))
    data = post(client, body(rest_breaks=False)).json()
    assert data["rest_breaks"] is False
    for route in data["routes"]:
        assert route["stops"] == []
        assert route["travel_time_s"] == route["duration_s"]


@respx.mock
def test_weather_is_read_for_the_hour_the_truck_really_arrives(client: Client) -> None:
    # The storm arrives 15 h after departure. Driving non-stop, the truck is in by 11.1 h (calm);
    # with the federal rest it gets there at 21.6 h, inside the storm.
    dep = departure()
    mock_slow_trip(storm_from=dep + timedelta(hours=15))
    with_rest = post(client, body()).json()["routes"][0]["checkpoints"][-1]
    assert with_rest["level"] == "no_travel"
    respx.reset()
    mock_slow_trip(storm_from=dep + timedelta(hours=15))
    non_stop = post(client, body(rest_breaks=False)).json()["routes"][0]["checkpoints"][-1]
    assert non_stop["level"] == "low"


@respx.mock
def test_rest_breaks_must_be_a_boolean(client: Client) -> None:
    response = post(client, body(rest_breaks="sometimes"))
    assert response.status_code == 400
    assert "rest_breaks" in response.json()["error"]["fields"]
