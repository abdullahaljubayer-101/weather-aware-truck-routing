import httpx
import pytest
import respx
from django.test import Client

from planner.services.errors import UpstreamError
from planner.services.geocoding import parse_photon, search_places
from planner.tests.helpers import load_fixture

PHOTON = "https://photon.komoot.io/api/"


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
def test_geocode_endpoint_reports_provider_outage(client: Client) -> None:
    respx.get(PHOTON).mock(return_value=httpx.Response(503))
    response = client.get("/api/geocode", {"q": "springfield"})
    assert response.status_code == 503
    assert response.json()["error"]["code"] == "upstream_unavailable"


@respx.mock
def test_geocode_endpoint_reports_timeouts(client: Client) -> None:
    respx.get(PHOTON).mock(side_effect=httpx.ReadTimeout("slow"))
    response = client.get("/api/geocode", {"q": "springfield"})
    assert response.status_code == 504
    assert response.json()["error"]["code"] == "upstream_timeout"
