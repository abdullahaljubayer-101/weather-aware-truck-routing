import httpx
import pytest
import respx
from django.test import Client

from planner.services.errors import UpstreamError
from planner.services.timezones import is_valid_zone, timezone_at

OPEN_METEO = "https://api.open-meteo.com/v1/forecast"


@respx.mock
def test_timezone_comes_from_open_meteo_and_is_cached() -> None:
    route = respx.get(OPEN_METEO).mock(
        return_value=httpx.Response(200, json={"timezone": "America/Denver", "utc_offset_seconds": -25200})
    )
    assert timezone_at(31.7619, -106.4870) == "America/Denver"  # El Paso: Texas, but Mountain time
    assert timezone_at(31.7621, -106.4890) == "America/Denver"  # same ~1 km cell: cached
    assert route.call_count == 1
    assert route.calls[0].request.url.params["timezone"] == "auto"


@respx.mock
def test_a_bad_answer_is_an_upstream_error() -> None:
    respx.get(OPEN_METEO).mock(return_value=httpx.Response(200, json={"timezone": "Mars/Olympus"}))
    with pytest.raises(UpstreamError):
        timezone_at(40.0, -100.0)


@pytest.mark.parametrize(
    ("name", "ok"),
    [
        ("America/Chicago", True),
        ("America/Kentucky/Louisville", True),
        ("UTC", True),
        ("CST", False),
        ("", False),
        ("Nope/Zone", False),
    ],
)
def test_zone_names_are_checked(name: str, ok: bool) -> None:
    assert is_valid_zone(name) is ok


@respx.mock
def test_timezone_endpoint(client: Client) -> None:
    respx.get(OPEN_METEO).mock(return_value=httpx.Response(200, json={"timezone": "America/Phoenix"}))
    response = client.get("/api/timezone", {"lat": "33.4484", "lon": "-112.074"})
    assert response.status_code == 200
    assert response.json() == {"timezone": "America/Phoenix"}


def test_timezone_endpoint_validates_the_point(client: Client) -> None:
    response = client.get("/api/timezone", {"lat": "5.6", "lon": "-0.19"})  # Accra: outside the US box
    assert response.status_code == 400
    assert set(response.json()["error"]["fields"]) == {"lat", "lon"}
