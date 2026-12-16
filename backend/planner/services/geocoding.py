"""Place search for the origin/destination fields (Photon, OpenStreetMap data, US only)."""

from __future__ import annotations

import hashlib
from dataclasses import asdict, dataclass
from typing import Any

from django.conf import settings
from django.core.cache import cache

from planner.services.errors import UpstreamError
from planner.services.http import build_client, request_json

PROVIDER = "The place search (Photon)"
CACHE_TTL_SECONDS = 24 * 60 * 60
MAX_RESULTS = 6
# Continental US + Alaska + Hawaii, as minLon,minLat,maxLon,maxLat. Results are also filtered by country.
US_BBOX = "-179.9,18.5,-66.5,71.5"


@dataclass(frozen=True, slots=True)
class Place:
    label: str
    lat: float
    lon: float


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


def search_places(query: str) -> list[Place]:
    """Search US places matching `query` (cached for a day)."""
    normalized = " ".join(query.lower().split())
    key = "geocode:" + hashlib.sha256(normalized.encode()).hexdigest()
    cached: list[dict[str, Any]] | None = cache.get(key)
    if cached is not None:
        return [Place(**p) for p in cached]

    with build_client(timeout=8) as client:
        _, payload = request_json(
            client,
            "GET",
            f"{settings.PHOTON_URL}/api/",
            provider=PROVIDER,
            params={"q": normalized, "limit": 12, "lang": "en", "bbox": US_BBOX},
        )
    places = parse_photon(payload)
    cache.set(key, [asdict(p) for p in places], CACHE_TTL_SECONDS)
    return places
