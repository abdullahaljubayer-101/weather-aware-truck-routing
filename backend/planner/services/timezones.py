"""IANA time zone of a place, so the app can show trip times in the origin's local time.

Open-Meteo (already our weather provider) reports the zone of any point when asked with
`timezone=auto`. It handles the awkward US cases (Arizona without DST, El Paso on Mountain
time, Indiana and Kentucky splits). Zones do not move, so answers are cached for 30 days
per ~1 km cell.
"""

from __future__ import annotations

from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from django.conf import settings
from django.core.cache import cache

from planner.services.errors import UpstreamError
from planner.services.http import build_client, request_json

PROVIDER = "The time zone lookup (Open-Meteo)"
CACHE_TTL_SECONDS = 30 * 24 * 60 * 60


def is_valid_zone(name: str) -> bool:
    if not name or ("/" not in name and name != "UTC"):
        return False
    try:
        ZoneInfo(name)
    except (ZoneInfoNotFoundError, ValueError):
        return False
    return True


def timezone_at(lat: float, lon: float) -> str:
    """IANA zone name at a point, e.g. "America/Chicago"."""
    key = f"tz:{lat:.2f},{lon:.2f}"
    cached: str | None = cache.get(key)
    if cached is not None:
        return cached
    with build_client(timeout=8) as client:
        _, payload = request_json(
            client,
            "GET",
            f"{settings.OPEN_METEO_URL}/v1/forecast",
            provider=PROVIDER,
            params={
                "latitude": f"{lat:.4f}",
                "longitude": f"{lon:.4f}",
                "timezone": "auto",
                "forecast_days": 1,
            },
        )
    name = payload.get("timezone") if isinstance(payload, dict) else None
    if not isinstance(name, str) or not is_valid_zone(name):
        raise UpstreamError(f"{PROVIDER} did not return a valid time zone.")
    cache.set(key, name, CACHE_TTL_SECONDS)
    return name
