"""Place search for the origin/destination fields, US only.

Photon (OpenStreetMap data) is tried first: it handles typos, streets and small towns. The
public Photon server is sometimes slow or down, so after a short wait the search falls back to
Open-Meteo's geocoder, which only knows named places (cities, towns, parks) but answers quickly
and gives each place's time zone (DECISIONS.md 17.13).
"""

from __future__ import annotations

import hashlib
from dataclasses import asdict, dataclass
from typing import Any

from django.conf import settings
from django.core.cache import cache

from planner.services.errors import ServiceError, UpstreamError
from planner.services.http import build_client, request_json

PROVIDER = "The place search (Photon)"
FALLBACK_PROVIDER = "The backup place search (Open-Meteo)"
BOTH_DOWN = (
    "Neither place search is answering right now (Photon and its Open-Meteo backup). "
    "Please try again in a minute."
)
PHOTON_TIMEOUT_S = 5
FALLBACK_TIMEOUT_S = 6
CACHE_TTL_SECONDS = 24 * 60 * 60
# Backup answers are kept only briefly, so the fuller Photon answers return once it recovers.
FALLBACK_CACHE_TTL_SECONDS = 60 * 60
MAX_RESULTS = 6
# Continental US + Alaska + Hawaii, as minLon,minLat,maxLon,maxLat. Results are also filtered by country.
US_BBOX = "-179.9,18.5,-66.5,71.5"


@dataclass(frozen=True, slots=True)
class Place:
    label: str
    lat: float
    lon: float
    timezone: str | None = None  # known from the backup search; otherwise looked up later


def _label(props: dict[str, Any]) -> str:
    street = " ".join(p for p in (props.get("housenumber"), props.get("street")) if p)
    name = props.get("name")
    first = name or street
    parts: list[str] = []
    if first:
        parts.append(str(first))
    if name and street and street != name:
        parts.append(street)
    for key in ("city", "state"):
        value = props.get(key)
        if value and value not in parts:
            parts.append(str(value))
    return ", ".join(parts)


def parse_photon(payload: Any) -> list[Place]:
    """Turn a Photon GeoJSON answer into unique US places."""
    if not isinstance(payload, dict) or not isinstance(payload.get("features"), list):
        raise UpstreamError(f"{PROVIDER} sent an unexpected answer.")
    places: list[Place] = []
    seen: set[str] = set()
    for feature in payload["features"]:
        try:
            props = feature["properties"]
            lon, lat = feature["geometry"]["coordinates"][:2]
        except (KeyError, TypeError, ValueError):
            continue
        if props.get("countrycode") != "US":
            continue
        label = _label(props)
        if not label or label in seen:
            continue
        seen.add(label)
        places.append(Place(label=label, lat=round(float(lat), 6), lon=round(float(lon), 6)))
        if len(places) >= MAX_RESULTS:
            break
    return places


def parse_open_meteo(payload: Any) -> list[Place]:
    """Turn an Open-Meteo geocoding answer into unique US places ("Denver, Colorado")."""
    if not isinstance(payload, dict):
        raise UpstreamError(f"{FALLBACK_PROVIDER} sent an unexpected answer.")
    results = payload.get("results") or []  # the key is missing when nothing matches
    places: list[Place] = []
    seen: set[str] = set()
    for item in results if isinstance(results, list) else []:
        try:
            if item.get("country_code") != "US":
                continue
            parts = [str(item["name"])] + ([str(item["admin1"])] if item.get("admin1") else [])
            label = ", ".join(dict.fromkeys(parts))
            lat, lon = float(item["latitude"]), float(item["longitude"])
        except (AttributeError, KeyError, TypeError, ValueError):
            continue
        if label in seen:
            continue
        seen.add(label)
        tz = item.get("timezone")
        places.append(
            Place(
                label=label,
                lat=round(lat, 6),
                lon=round(lon, 6),
                timezone=tz if isinstance(tz, str) else None,
            )
        )
        if len(places) >= MAX_RESULTS:
            break
    return places


def _photon(query: str) -> list[Place]:
    with build_client(timeout=PHOTON_TIMEOUT_S) as client:
        _, payload = request_json(
            client,
            "GET",
            f"{settings.PHOTON_URL}/api/",
            provider=PROVIDER,
            params={"q": query, "limit": 12, "lang": "en", "bbox": US_BBOX},
        )
    return parse_photon(payload)


def _open_meteo(query: str) -> list[Place]:
    with build_client(timeout=FALLBACK_TIMEOUT_S) as client:
        _, payload = request_json(
            client,
            "GET",
            f"{settings.OPEN_METEO_GEOCODING_URL}/v1/search",
            provider=FALLBACK_PROVIDER,
            params={"name": query, "count": 12, "language": "en", "format": "json", "countryCode": "US"},
        )
    return parse_open_meteo(payload)


def search_places(query: str) -> list[Place]:
    """Search US places matching `query` (cached for a day; backup answers for an hour)."""
    normalized = " ".join(query.lower().split())
    key = "geocode:" + hashlib.sha256(normalized.encode()).hexdigest()
    cached: list[dict[str, Any]] | None = cache.get(key)
    if cached is not None:
        return [Place(**p) for p in cached]

    try:
        places, ttl = _photon(normalized), CACHE_TTL_SECONDS
    except ServiceError as photon_error:
        try:
            places, ttl = _open_meteo(normalized), FALLBACK_CACHE_TTL_SECONDS
        except ServiceError:
            raise type(photon_error)(BOTH_DOWN) from photon_error
    cache.set(key, [asdict(p) for p in places], ttl)
    return places
