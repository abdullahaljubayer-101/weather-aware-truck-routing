"""End-to-end tests of POST /api/plan with both providers mocked."""

import re
from datetime import UTC, datetime, timedelta
from typing import Any

import httpx
import pytest
import respx
from django.test import Client

from planner.api.presenters import iso
from planner.tests.helpers import line, valhalla_response, valhalla_trip

VALHALLA_URL = "https://valhalla1.openstreetmap.de/route"
OPEN_METEO = "https://api.open-meteo.com/v1/forecast"

DALLAS = {"label": "Dallas, Texas", "lat": 32.7767, "lon": -96.7970}
FORT_WORTH = {"label": "Fort Worth, Texas", "lat": 32.7555, "lon": -97.3308}
A, B = (-96.7970, 32.7767), (-97.3308, 32.7555)
STRAIGHT = line(A, B, n=40)
NORTH = line(A, B, n=40, bulge=0.15)
SOUTH = line(A, B, n=40, bulge=-0.15)


def departure() -> datetime:
    return (datetime.now(UTC) + timedelta(hours=2)).replace(minute=0, second=0, microsecond=0)


def body(**overrides: Any) -> dict[str, Any]:
    return {
        "origin": DALLAS,
        "destination": FORT_WORTH,
        "departure_time": departure().isoformat().replace("+00:00", "Z"),
        "load_weight_lb": 45_000,
        "checkpoint_spacing_mi": 10,
    } | overrides


def weather(wind_kmh_by_lat: Any) -> Any:
    """Open-Meteo stand-in: wind depends on latitude (north of 32.85° is stormy), no rain/snow."""

    def respond(request: httpx.Request) -> httpx.Response:
        p = request.url.params
        lats = [float(x) for x in p["latitude"].split(",")]
        start = datetime.fromisoformat(p["start_hour"]).replace(tzinfo=UTC)
        end = datetime.fromisoformat(p["end_hour"]).replace(tzinfo=UTC)
        n = int((end - start).total_seconds() // 3600) + 1
        times = [(start + timedelta(hours=i)).strftime("%Y-%m-%dT%H:%M") for i in range(n)]
        items = []
        for lat in lats:
            wind = wind_kmh_by_lat(lat)
            items.append(
                {
                    "hourly": {
                        "time": times,
                        "wind_speed_10m": [wind] * n,
                        "wind_gusts_10m": [None if wind is None else wind * 1.5] * n,
                        "rain": [0.0] * n,
                        "showers": [0.0] * n,
                        "snowfall": [0.0] * n,
                    }
                }
            )
        return httpx.Response(200, json=items if len(items) > 1 else items[0])

    return respond


def mock_providers(wind: Any = lambda lat: 10.0) -> None:
    respx.post(VALHALLA_URL).mock(
        return_value=httpx.Response(
            200,
            json=valhalla_response(
                valhalla_trip(STRAIGHT, 2000, "I 30"),
                valhalla_trip(NORTH, 2300, "TX 183"),
                valhalla_trip(SOUTH, 2400, "I 20"),
            ),
        )
    )
    respx.get(OPEN_METEO).mock(side_effect=weather(wind))


def post(client: Client, payload: dict[str, Any]) -> Any:
    return client.post("/api/plan", data=payload, content_type="application/json")


# --------------------------------------------------------------------------- happy path


@respx.mock
def test_plan_returns_routes_checkpoints_recommendation_and_heatmap(client: Client) -> None:
    mock_providers()
    response = post(client, body())
    assert response.status_code == 200, response.content
    data = response.json()

    assert [r["id"] for r in data["routes"]] == ["r1", "r2", "r3"]
    first = data["routes"][0]
    assert first["label"] == "Route A"
    assert first["via"] == "I 30"
    assert first["geometry"]["type"] == "LineString"
    assert first["checkpoints"][0]["mile"] == 0
    cp = first["checkpoints"][1]
    assert set(cp) == {
        "index",
        "mile",
        "covers_mi",
        "lat",
        "lon",
        "eta",
        "conditions",
        "factor_levels",
        "level",
        "causes",
    }
    assert cp["eta"].endswith("Z")
    assert cp["conditions"]["wind_mph"] == pytest.approx(10 / 1.609344, abs=0.05)
    assert cp["level"] == "low"
    summary = first["summary"]
    assert sum(summary["miles_by_level"].values()) == pytest.approx(first["distance_mi"], abs=0.2)

    rec = data["recommendation"]
    assert rec["route_id"] == "r1"  # all Low: the fastest wins
    assert rec["safe_route_exists"] is True
    assert "shortest travel time" in rec["reason"]

    hm = data["heatmap"]
    assert hm["hours"] == 49
    assert len(hm["points"]) == len(hm["levels"]) > 0
    assert all(len(row) == 49 for row in hm["levels"])
    assert hm["start_time"] == data["departure_time"]

    assert set(data["timing_ms"]) == {"routing", "weather", "compute", "total"}
    assert "Server-Timing" in response.headers
    assert data["warnings"] == []
    assert data["weather_stats"]["requests"] >= 1


@respx.mock
def test_storm_on_the_northern_route_moves_the_recommendation(client: Client) -> None:
    # 40 mph (64.4 km/h) north of 32.85°: High wind, Severe with a 45,000 lb load. Only Route B goes there.
    mock_providers(wind=lambda lat: 64.4 if lat > 32.85 else 10.0)
    data = post(client, body()).json()
    by_id = {r["id"]: r for r in data["routes"]}
    north = next(r for r in data["routes"] if r["via"] == "TX 183")
    assert north["summary"]["miles_by_level"]["severe"] > 0
    assert any(c["causes"] == ["load"] for c in north["checkpoints"])
    assert data["recommendation"]["route_id"] != north["id"]
    assert by_id[data["recommendation"]["route_id"]]["summary"]["miles_by_level"]["severe"] == 0
    assert data["recommendation"]["ranking"][-1] == north["id"]  # the stormy route ranks last
    assert north["rank"] == 3
    # The heatmap shows Severe (3) somewhere north and Low (0) somewhere south.
    flat = [lvl for row in data["heatmap"]["levels"] for lvl in row]
    assert 3 in flat
    assert 0 in flat


@respx.mock
def test_light_load_keeps_the_same_storm_at_high(client: Client) -> None:
    mock_providers(wind=lambda lat: 64.4 if lat > 32.85 else 10.0)
    data = post(client, body(load_weight_lb=20_000)).json()
    north = next(r for r in data["routes"] if r["via"] == "TX 183")
    assert north["summary"]["miles_by_level"]["severe"] == 0
    assert north["summary"]["miles_by_level"]["high"] > 0


@respx.mock
def test_spacing_changes_the_number_of_checkpoints(client: Client) -> None:
    mock_providers()
    counts = {}
    for spacing in (10, 25, 50):
        data = post(client, body(checkpoint_spacing_mi=spacing)).json()
        counts[spacing] = len(data["routes"][0]["checkpoints"])
    assert counts[10] > counts[25] >= counts[50] >= 2


# --------------------------------------------------------------------------- validation


@pytest.mark.parametrize(
    ("overrides", "field"),
    [
        ({"checkpoint_spacing_mi": 20}, "checkpoint_spacing_mi"),
        ({"checkpoint_spacing_mi": "25"}, "checkpoint_spacing_mi"),
        ({"load_weight_lb": -1}, "load_weight_lb"),
        ({"load_weight_lb": 120_001}, "load_weight_lb"),
        ({"departure_time": "2026-12-16T14:00:00"}, "departure_time"),  # no time zone
        ({"departure_time": "tomorrow"}, "departure_time"),
        ({"origin": {"lat": 51.5, "lon": -0.12}}, "origin.non_field_errors"),  # London
        ({"destination": {"lat": 95, "lon": 0}}, "destination.lat"),
    ],
)
def test_invalid_requests_name_the_field(client: Client, overrides: dict[str, Any], field: str) -> None:
    response = post(client, body(**overrides))
    assert response.status_code == 400
    error = response.json()["error"]
    assert error["code"] == "validation_error"
    assert field in error["fields"], error["fields"]


def test_missing_fields(client: Client) -> None:
    response = post(client, {})
    fields = response.json()["error"]["fields"]
    assert set(fields) == {
        "origin",
        "destination",
        "departure_time",
        "load_weight_lb",
        "checkpoint_spacing_mi",
    }


@pytest.mark.parametrize(
    ("delta", "ok"),
    [
        (timedelta(minutes=-50), True),
        (timedelta(hours=-2), False),
        (timedelta(days=6, hours=23), True),
        (timedelta(days=7, hours=1), False),
    ],
)
def test_departure_window(client: Client, delta: timedelta, ok: bool) -> None:
    when = (datetime.now(UTC) + delta).isoformat()
    with respx.mock:
        mock_providers()
        response = post(client, body(departure_time=when))
    assert (response.status_code == 200) is ok, response.content


def test_departure_with_offset_is_converted_to_utc(client: Client) -> None:
    local = (datetime.now(UTC) + timedelta(hours=3)).astimezone(datetime.now(UTC).astimezone().tzinfo)
    with respx.mock:
        mock_providers()
        data = post(client, body(departure_time=local.isoformat())).json()
    assert data["departure_time"].endswith("Z")


def test_non_json_body_is_rejected(client: Client) -> None:
    response = client.post("/api/plan", data="hello", content_type="text/plain")
    assert response.status_code == 415
    assert response.json()["error"]["code"] == "unsupported_media_type"


# --------------------------------------------------------------------------- provider failures


@respx.mock
def test_no_route_is_a_422(client: Client) -> None:
    respx.post(VALHALLA_URL).mock(return_value=httpx.Response(400, json={"error_code": 442}))
    response = post(client, body())
    assert response.status_code == 422
    assert response.json()["error"]["code"] == "no_route"


@respx.mock
def test_weather_outage_is_a_503(client: Client) -> None:
    mock_providers()
    respx.get(OPEN_METEO).mock(return_value=httpx.Response(502))
    response = post(client, body())
    assert response.status_code == 503
    assert response.json()["error"]["code"] == "upstream_unavailable"


@respx.mock
def test_missing_forecast_is_reported_as_unknown_miles(client: Client) -> None:
    mock_providers(wind=lambda lat: None)
    data = post(client, body()).json()
    route = data["routes"][0]
    assert route["summary"]["miles_by_level"]["unknown"] == pytest.approx(route["distance_mi"], abs=0.2)
    assert route["checkpoints"][0]["level"] == "unknown"
    assert route["checkpoints"][0]["conditions"] is None
    assert any("No forecast" in w for w in data["warnings"])


@respx.mock
def test_plan_responses_are_gzipped(client: Client) -> None:
    mock_providers()
    response = client.post(
        "/api/plan", data=body(), content_type="application/json", HTTP_ACCEPT_ENCODING="gzip"
    )
    assert response.status_code == 200
    assert response.headers["Content-Encoding"] == "gzip"


@respx.mock
def test_plan_echoes_the_display_time_zone(client: Client) -> None:
    mock_providers()
    assert post(client, body(timezone="America/Chicago")).json()["timezone"] == "America/Chicago"
    assert post(client, body()).json()["timezone"] == "UTC"


def test_plan_rejects_an_unknown_time_zone(client: Client) -> None:
    response = post(client, body(timezone="Central"))
    assert response.status_code == 400
    assert "timezone" in response.json()["error"]["fields"]


@pytest.mark.parametrize(
    ("moment", "expected"),
    [
        (datetime(2026, 12, 17, 7, 15, 59, 523000, tzinfo=UTC), "2026-12-17T07:16:00Z"),
        (datetime(2026, 12, 17, 7, 15, 59, 499999, tzinfo=UTC), "2026-12-17T07:15:59Z"),
        (datetime(2026, 12, 17, 7, 15, tzinfo=UTC), "2026-12-17T07:15:00Z"),
    ],
)
def test_times_are_rounded_to_whole_seconds(moment: datetime, expected: str) -> None:
    assert iso(moment) == expected


@respx.mock
def test_no_time_in_a_plan_has_fractions_of_a_second(client: Client) -> None:
    mock_providers()
    data = post(client, body()).json()
    times = [data["departure_time"], data["heatmap"]["start_time"]]
    for route in data["routes"]:
        times += [route["arrival_time"], *(cp["eta"] for cp in route["checkpoints"])]
    assert all(re.fullmatch(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ", t) for t in times), times
