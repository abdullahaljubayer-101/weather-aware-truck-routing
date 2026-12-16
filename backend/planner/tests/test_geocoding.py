import httpx
import pytest
import respx
from django.core.cache import cache
from django.test import Client

from planner.services.errors import UpstreamError
from planner.services.geocoding import (
    BOTH_DOWN,
    FALLBACK_CACHE_TTL_SECONDS,
    Place,
    parse_open_meteo,
    parse_photon,
    search_places,
)
from planner.tests.helpers import load_fixture

PHOTON = "https://photon.komoot.io/api/"
BACKUP = "https://geocoding-api.open-meteo.com/v1/search"
DENVER = {
    "results": [
        {
            "name": "Denver",
            "admin1": "Colorado",
            "country_code": "US",
            "latitude": 39.73915,
            "longitude": -104.9847,
            "timezone": "America/Denver",
        },
        {
            "name": "Denver",
            "admin1": "Pennsylvania",
            "country_code": "US",
            "latitude": 40.233,
            "longitude": -76.137,
            "timezone": "America/New_York",
        },
        {"name": "Denver", "admin1": "Colorado", "country_code": "US", "latitude": 39.7, "longitude": -105.0},
        {"name": "Denver City", "country_code": "CA", "latitude": 50.0, "longitude": -100.0},
        {"name": "Broken"},
    ]
}


def test_parse_recorded_photon_answer_keeps_unique_us_places() -> None:
    places = parse_photon(load_fixture("photon_springfield.json"))
    assert 1 <= len(places) <= 6
    assert places[0].label == "Springfield, Massachusetts"
    assert len({p.label for p in places}) == len(places)


def test_parse_photon_skips_other_countries_and_builds_street_labels() -> None:
    payload = {
        "features": [
            {
                "properties": {"countrycode": "CA", "name": "Toronto"},
                "geometry": {"coordinates": [-79.4, 43.7]},
            },
            {
                "properties": {
                    "countrycode": "US",
                    "housenumber": "350",
                    "street": "5th Avenue",
                    "city": "New York",
                    "state": "New York",
                },
                "geometry": {"coordinates": [-73.9856589, 40.7484421]},
            },
            {"properties": {"countrycode": "US"}, "geometry": {"coordinates": [0, 0]}},  # no name: skipped
            {"broken": True},
        ]
    }
    places = parse_photon(payload)
    assert [(p.label, p.lat, p.lon) for p in places] == [("350 5th Avenue, New York", 40.748442, -73.985659)]


def test_parse_photon_rejects_garbage() -> None:
    with pytest.raises(UpstreamError):
        parse_photon({"nope": 1})


@respx.mock
def test_search_places_sends_a_normalized_us_query_and_caches() -> None:
    call = respx.get(PHOTON).mock(
        return_value=httpx.Response(200, json=load_fixture("photon_springfield.json"))
    )
    first = search_places("  SpringField ")
    second = search_places("springfield")
    assert call.call_count == 1
    params = call.calls[0].request.url.params
    assert params["q"] == "springfield"
    assert "bbox" in params
    assert first == second


@respx.mock
def test_geocode_endpoint(client: Client) -> None:
    respx.get(PHOTON).mock(return_value=httpx.Response(200, json=load_fixture("photon_springfield.json")))
    response = client.get("/api/geocode", {"q": "springfield"})
    assert response.status_code == 200
    first = response.json()["results"][0]
    assert set(first) == {"label", "lat", "lon"}


def test_geocode_endpoint_validates_the_query(client: Client) -> None:
    response = client.get("/api/geocode", {"q": "ab"})
    assert response.status_code == 400
    body = response.json()["error"]
    assert body["code"] == "validation_error"
    assert "q" in body["fields"]


@respx.mock
def test_geocode_endpoint_reports_an_outage_of_both_searches(client: Client) -> None:
    respx.get(PHOTON).mock(return_value=httpx.Response(503))
    respx.get(BACKUP).mock(return_value=httpx.Response(502))
    response = client.get("/api/geocode", {"q": "springfield"})
    assert response.status_code == 503
    assert response.json()["error"] == {
        "code": "upstream_unavailable",
        "message": BOTH_DOWN,
        "fields": {},
    }


@respx.mock
def test_geocode_endpoint_reports_timeouts(client: Client) -> None:
    respx.get(PHOTON).mock(side_effect=httpx.ReadTimeout("slow"))
    respx.get(BACKUP).mock(side_effect=httpx.ReadTimeout("slow"))
    response = client.get("/api/geocode", {"q": "springfield"})
    assert response.status_code == 504
    assert response.json()["error"]["code"] == "upstream_timeout"


def test_parse_open_meteo_keeps_unique_us_places_with_their_zones() -> None:
    assert parse_open_meteo(DENVER) == [
        Place("Denver, Colorado", 39.73915, -104.9847, "America/Denver"),
        Place("Denver, Pennsylvania", 40.233, -76.137, "America/New_York"),
    ]
    assert parse_open_meteo({"generationtime_ms": 0.5}) == []  # no "results" key: nothing matched
    with pytest.raises(UpstreamError):
        parse_open_meteo(["not", "an", "object"])


@pytest.mark.parametrize(
    "photon_failure",
    [httpx.Response(503), httpx.Response(429), httpx.ReadTimeout("slow"), httpx.ConnectError("refused")],
)
@respx.mock
def test_a_slow_or_down_photon_falls_back_to_open_meteo(
    client: Client, photon_failure: httpx.Response | Exception
) -> None:
    if isinstance(photon_failure, httpx.Response):
        respx.get(PHOTON).mock(return_value=photon_failure)
    else:
        respx.get(PHOTON).mock(side_effect=photon_failure)
    backup = respx.get(BACKUP).mock(return_value=httpx.Response(200, json=DENVER))
    response = client.get("/api/geocode", {"q": "Denver"})
    assert response.status_code == 200
    assert response.json()["results"][0] == {
        "label": "Denver, Colorado",
        "lat": 39.73915,
        "lon": -104.9847,
        "timezone": "America/Denver",
    }
    assert backup.calls.last.request.url.params["countryCode"] == "US"
    assert backup.calls.last.request.url.params["name"] == "denver"


@respx.mock
def test_photon_answers_carry_no_timezone_key(client: Client) -> None:
    respx.get(PHOTON).mock(return_value=httpx.Response(200, json=load_fixture("photon_springfield.json")))
    results = client.get("/api/geocode", {"q": "springfield"}).json()["results"]
    assert results
    assert all("timezone" not in r for r in results)


@respx.mock
def test_backup_answers_are_cached_for_an_hour_only(monkeypatch: pytest.MonkeyPatch) -> None:
    respx.get(PHOTON).mock(return_value=httpx.Response(503))
    respx.get(BACKUP).mock(return_value=httpx.Response(200, json=DENVER))
    ttls: list[int] = []
    monkeypatch.setattr(cache, "set", lambda key, value, ttl: ttls.append(ttl))
    search_places("Denver")
    assert ttls == [FALLBACK_CACHE_TTL_SECONDS]
