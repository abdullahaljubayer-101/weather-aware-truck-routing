"""Hourly forecasts from Open-Meteo, batched, cached and converted to the brief's units.

* Many points go in one request (comma-separated coordinates), 100 points per request,
  a few requests in parallel.
* Points are snapped to a 0.02° grid (~2 km, finer than the US forecast models) so nearby
  points share one forecast; each grid point's hours are cached by UTC day for 30 minutes.
* Open-Meteo is asked for its native units (km/h, mm, cm) and we convert here with tested
  functions: km/h → mph, mm → in, cm → in.
* Which hour applies (DECISIONS.md 4.3): wind is an instant value, so the nearest hour;
  rain, showers and snowfall are "sum of the preceding hour", so for a time inside
  [H, H+1) we use the value stamped H+1.
"""

from __future__ import annotations

from collections.abc import Iterable, Sequence
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from typing import Any

from django.conf import settings
from django.core.cache import cache

from planner.services.errors import UpstreamError
from planner.services.http import build_client, request_json

PROVIDER = "The weather service (Open-Meteo)"
HOURLY_VARIABLES = ("wind_speed_10m", "wind_gusts_10m", "rain", "showers", "snowfall")
GRID_DEG = 0.02
BATCH_SIZE = 100
MAX_PARALLEL_REQUESTS = 4
CACHE_TTL_SECONDS = 30 * 60
FORECAST_HORIZON_DAYS = 15  # Open-Meteo accepts end_hour up to today + 15 days (16 forecast days)

KMH_PER_MPH = 1.609344
MM_PER_INCH = 25.4
CM_PER_INCH = 2.54

GridKey = tuple[float, float]  # (lat, lon) snapped to the grid
# One forecast hour as Open-Meteo sends it: wind km/h, gust km/h, rain mm, showers mm, snowfall cm.
RawHour = tuple[float | None, float | None, float | None, float | None, float | None]


def kmh_to_mph(value: float) -> float:
    return value / KMH_PER_MPH


def mm_to_in(value: float) -> float:
    return value / MM_PER_INCH


def cm_to_in(value: float) -> float:
    return value / CM_PER_INCH


@dataclass(frozen=True, slots=True)
class Conditions:
    """Weather the truck meets at one place and time, in the brief's units."""

    wind_mph: float  # sustained 10 m wind (the risk table's "Wind", DECISIONS.md 2.7)
    gust_mph: float | None  # shown to the driver only
    rain_in_hr: float  # liquid rain + showers (DECISIONS.md 2.8)
    snow_in_hr: float  # snowfall depth (DECISIONS.md 2.9)


def snap(lat: float, lon: float) -> GridKey:
    return (round(round(lat / GRID_DEG) * GRID_DEG, 4), round(round(lon / GRID_DEG) * GRID_DEG, 4))


def floor_hour(t: datetime) -> datetime:
    return t.astimezone(UTC).replace(minute=0, second=0, microsecond=0)


def wind_hour(t: datetime) -> datetime:
    """Nearest whole hour (half past rounds up)."""
    base = floor_hour(t)
    return base + timedelta(hours=1) if t.astimezone(UTC) - base >= timedelta(minutes=30) else base


def precipitation_hour(t: datetime) -> datetime:
    """The stamp of the hourly sum that covers `t` (the end of the hour `t` falls in)."""
    return floor_hour(t) + timedelta(hours=1)


class WeatherGrid:
    """Hourly forecasts for a set of grid points, with lookups by place and time."""

    def __init__(self, hours: dict[GridKey, dict[datetime, RawHour]]) -> None:
        self._hours = hours

    def _raw(self, lat: float, lon: float, hour: datetime) -> RawHour | None:
        return self._hours.get(snap(lat, lon), {}).get(hour)

    def conditions(self, lat: float, lon: float, at: datetime) -> Conditions | None:
        """Conditions at a place and time, or None when the forecast is missing (→ Unknown risk)."""
        wind_row = self._raw(lat, lon, wind_hour(at))
        precip_row = self._raw(lat, lon, precipitation_hour(at))
        if wind_row is None or precip_row is None:
            return None
        wind, gust = wind_row[0], wind_row[1]
        rain, showers, snow = precip_row[2], precip_row[3], precip_row[4]
        if wind is None or rain is None or snow is None:
            return None
        return Conditions(
            wind_mph=kmh_to_mph(wind),
            gust_mph=kmh_to_mph(gust) if gust is not None else None,
            rain_in_hr=mm_to_in(rain + (showers or 0.0)),
            snow_in_hr=cm_to_in(snow),
        )


# --------------------------------------------------------------------------- fetching


def _cache_key(key: GridKey, day: date) -> str:
    return f"wx:{key[0]:.2f},{key[1]:.2f}:{day.isoformat()}"


def _days(start: datetime, end: datetime) -> list[date]:
    first, last = start.astimezone(UTC).date(), end.astimezone(UTC).date()
    return [first + timedelta(days=i) for i in range((last - first).days + 1)]


def parse_open_meteo(payload: Any, keys: Sequence[GridKey]) -> dict[GridKey, dict[datetime, RawHour]]:
    """Map an Open-Meteo answer (a dict for one point, a list for several) back to our grid keys."""
    items = payload if isinstance(payload, list) else [payload]
    if len(items) != len(keys):
        raise UpstreamError(f"{PROVIDER} returned {len(items)} locations for {len(keys)} requested.")
    out: dict[GridKey, dict[datetime, RawHour]] = {}
    try:
        for key, item in zip(keys, items, strict=True):
            hourly = item["hourly"]
            series = [hourly[name] for name in HOURLY_VARIABLES]
            rows: dict[datetime, RawHour] = {}
            for i, stamp in enumerate(hourly["time"]):
                hour = datetime.fromisoformat(stamp).replace(tzinfo=UTC)
                rows[hour] = (series[0][i], series[1][i], series[2][i], series[3][i], series[4][i])
            out[key] = rows
    except (KeyError, TypeError, ValueError, IndexError) as exc:
        raise UpstreamError(f"{PROVIDER} sent an unexpected answer.") from exc
    return out


def _fetch_batch(
    keys: Sequence[GridKey], start_hour: datetime, end_hour: datetime
) -> dict[GridKey, dict[datetime, RawHour]]:
    params = {
        "latitude": ",".join(f"{k[0]:.2f}" for k in keys),
        "longitude": ",".join(f"{k[1]:.2f}" for k in keys),
        "hourly": ",".join(HOURLY_VARIABLES),
        "timezone": "GMT",
        "start_hour": start_hour.strftime("%Y-%m-%dT%H:%M"),
        "end_hour": end_hour.strftime("%Y-%m-%dT%H:%M"),
    }
    with build_client() as client:
        status, payload = request_json(
            client,
            "GET",
            f"{settings.OPEN_METEO_URL}/v1/forecast",
            provider=PROVIDER,
            accept_statuses=(200, 400),
            params=params,
        )
    if status != 200:
        reason = payload.get("reason") if isinstance(payload, dict) else None
        raise UpstreamError(f"{PROVIDER} rejected the request: {reason or 'unknown reason'}")
    return parse_open_meteo(payload, keys)


def horizon_end(now: datetime) -> datetime:
    """The last hour Open-Meteo will serve (23:00 UTC, 15 days from today)."""
    last_day = now.astimezone(UTC).date() + timedelta(days=FORECAST_HORIZON_DAYS)
    return datetime(last_day.year, last_day.month, last_day.day, 23, tzinfo=UTC)


@dataclass(frozen=True, slots=True)
class FetchStats:
    points: int  # distinct grid points needed
    from_cache: int  # grid points fully served from cache
    requests: int  # HTTP requests sent to Open-Meteo


def fetch_weather(
    points: Iterable[tuple[float, float]],
    start: datetime,
    end: datetime,
    *,
    now: datetime | None = None,
) -> tuple[WeatherGrid, FetchStats]:
    """Hourly forecasts covering [start, end] (plus one hour for precipitation) at every point."""
    keys = sorted({snap(lat, lon) for lat, lon in points})
    if not keys:
        return WeatherGrid({}), FetchStats(0, 0, 0)
    horizon = horizon_end(now or datetime.now(UTC))
    last_needed = min(precipitation_hour(end), horizon)
    days = _days(start, last_needed) if last_needed >= floor_hour(start) else []

    hours: dict[GridKey, dict[datetime, RawHour]] = {k: {} for k in keys}
    wanted = {_cache_key(k, d): (k, d) for k in keys for d in days}
    found: dict[str, dict[datetime, RawHour]] = cache.get_many(list(wanted))
    for cache_key, rows in found.items():
        hours[wanted[cache_key][0]].update(rows)
    missing = sorted({wanted[ck][0] for ck in wanted if ck not in found})

    requests = 0
    if missing and days:
        window_start = datetime(days[0].year, days[0].month, days[0].day, tzinfo=UTC)
        # Whole UTC days (each day is cached as one block), never past the forecast horizon.
        window_end = min(datetime(days[-1].year, days[-1].month, days[-1].day, 23, tzinfo=UTC), horizon)
        batches = [missing[i : i + BATCH_SIZE] for i in range(0, len(missing), BATCH_SIZE)]
        requests = len(batches)
        with ThreadPoolExecutor(max_workers=MAX_PARALLEL_REQUESTS) as pool:
            results = list(pool.map(lambda b: _fetch_batch(b, window_start, window_end), batches))
        to_cache: dict[str, dict[datetime, RawHour]] = {}
        for result in results:
            for key, rows in result.items():
                hours[key].update(rows)
                for d in days:
                    day_rows = {h: r for h, r in rows.items() if h.date() == d}
                    to_cache[_cache_key(key, d)] = day_rows
        cache.set_many(to_cache, CACHE_TTL_SECONDS)

    stats = FetchStats(points=len(keys), from_cache=len(keys) - len(missing), requests=requests)
    return WeatherGrid(hours), stats


def hours_between(start: datetime, count: int) -> list[datetime]:
    """`count` whole UTC hours starting at the hour `start` falls in."""
    first = floor_hour(start)
    return [first + timedelta(hours=i) for i in range(count)]
