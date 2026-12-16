from datetime import UTC, datetime, timedelta
from typing import Any

import httpx
import pytest
import respx

from planner.services.errors import UpstreamError, UpstreamUnavailable
from planner.services.weather import (
    HOURLY_VARIABLES,
    WeatherGrid,
    cm_to_in,
    fetch_weather,
    horizon_end,
    hours_between,
    kmh_to_mph,
    mm_to_in,
    parse_open_meteo,
    precipitation_hour,
    snap,
    wind_hour,
)

OPEN_METEO = "https://api.open-meteo.com/v1/forecast"
NOW = datetime(2026, 12, 16, 9, 0, tzinfo=UTC)
T0 = datetime(2026, 12, 16, 15, 0, tzinfo=UTC)


def om_point(start: datetime, hours: int, **series: list[float | None]) -> dict[str, Any]:
    """One Open-Meteo location; each variable defaults to its hour index (so values are traceable)."""
    times = [(start + timedelta(hours=i)).strftime("%Y-%m-%dT%H:%M") for i in range(hours)]
    hourly: dict[str, Any] = {"time": times}
    for name in HOURLY_VARIABLES:
        hourly[name] = series.get(name, [float(i) for i in range(hours)])
    return {"latitude": 0, "longitude": 0, "hourly": hourly}


def om_response(request: httpx.Request) -> httpx.Response:
    """Echo as many locations as requested, covering the requested window."""
    params = request.url.params
    n = len(params["latitude"].split(","))
    start = datetime.fromisoformat(params["start_hour"]).replace(tzinfo=UTC)
    end = datetime.fromisoformat(params["end_hour"]).replace(tzinfo=UTC)
    hours = int((end - start).total_seconds() // 3600) + 1
    body = [om_point(start, hours) for _ in range(n)]
    return httpx.Response(200, json=body if n > 1 else body[0])


# --------------------------------------------------------------------------- units


def test_unit_conversions() -> None:
    assert kmh_to_mph(1.609344) == pytest.approx(1.0)
    assert kmh_to_mph(88.5) == pytest.approx(54.99, abs=0.01)  # a value near the 55 mph line
    assert mm_to_in(25.4) == pytest.approx(1.0)
    assert mm_to_in(2.54) == pytest.approx(0.10)
    assert cm_to_in(2.54) == pytest.approx(1.0)
    assert cm_to_in(0.28) == pytest.approx(0.11, abs=0.001)  # matches Open-Meteo's own inch output


def test_conditions_are_converted_and_rain_includes_showers() -> None:
    hour = datetime(2026, 12, 16, 15, tzinfo=UTC)
    key = snap(41.88, -87.63)
    grid = WeatherGrid(
        {
            key: {
                hour: (40.0, 60.0, 0.0, 0.0, 0.0),
                hour + timedelta(hours=1): (99.0, 99.0, 3.0, 2.08, 1.27),
            }
        }
    )
    c = grid.conditions(41.88, -87.63, hour + timedelta(minutes=10))
    assert c is not None
    assert c.wind_mph == pytest.approx(40.0 / 1.609344)  # wind: nearest hour (15:00)
    assert c.gust_mph == pytest.approx(60.0 / 1.609344)
    assert c.rain_in_hr == pytest.approx((3.0 + 2.08) / 25.4)  # rain: the 15→16 h sum, stamped 16:00
    assert c.snow_in_hr == pytest.approx(0.5)


# --------------------------------------------------------------------------- which hour


@pytest.mark.parametrize(
    ("minute", "wind", "precip"),
    [(0, 15, 16), (10, 15, 16), (29, 15, 16), (30, 16, 16), (59, 16, 16)],
)
def test_hour_selection(minute: int, wind: int, precip: int) -> None:
    t = datetime(2026, 12, 16, 15, minute, tzinfo=UTC)
    assert wind_hour(t).hour == wind
    assert precipitation_hour(t).hour == precip


def test_hour_selection_converts_other_time_zones_to_utc() -> None:
    from zoneinfo import ZoneInfo

    t = datetime(2026, 12, 16, 9, 40, tzinfo=ZoneInfo("America/Chicago"))  # 15:40 UTC
    assert wind_hour(t) == datetime(2026, 12, 16, 16, tzinfo=UTC)
    assert precipitation_hour(t) == datetime(2026, 12, 16, 16, tzinfo=UTC)


def test_missing_values_mean_unknown_not_zero() -> None:
    key = snap(40.0, -90.0)
    hour = T0
    grid = WeatherGrid(
        {key: {hour: (None, None, 0.0, 0.0, 0.0), hour + timedelta(hours=1): (10.0, 20.0, 0.0, 0.0, 0.0)}}
    )
    assert grid.conditions(40.0, -90.0, hour) is None  # wind missing
    grid2 = WeatherGrid(
        {key: {hour: (10.0, None, 0.0, 0.0, 0.0), hour + timedelta(hours=1): (10.0, None, None, 0.0, 0.0)}}
    )
    assert grid2.conditions(40.0, -90.0, hour) is None  # rain missing
    assert grid.conditions(40.0, -90.0, hour + timedelta(hours=5)) is None  # hour not fetched
    assert grid.conditions(10.0, 10.0, hour) is None  # place not fetched


def test_missing_gust_or_showers_do_not_make_it_unknown() -> None:
    key = snap(40.0, -90.0)
    grid = WeatherGrid(
        {key: {T0: (10.0, None, 0.0, None, 0.0), T0 + timedelta(hours=1): (10.0, None, 1.0, None, 0.0)}}
    )
    c = grid.conditions(40.0, -90.0, T0)
    assert c is not None
    assert c.gust_mph is None
    assert c.rain_in_hr == pytest.approx(1.0 / 25.4)


def test_snap_groups_nearby_points() -> None:
    assert snap(41.881, -87.611) == (41.88, -87.62)
    assert snap(41.885, -87.625) == (41.88, -87.62)
    assert snap(41.891, -87.611) == (41.9, -87.62)  # past the cell edge: next cell


# --------------------------------------------------------------------------- parsing


def test_parse_single_and_multiple_locations() -> None:
    one = parse_open_meteo(om_point(T0, 3), [(40.0, -90.0)])
    assert list(one[(40.0, -90.0)]) == [T0, T0 + timedelta(hours=1), T0 + timedelta(hours=2)]
    many = parse_open_meteo([om_point(T0, 2), om_point(T0, 2)], [(40.0, -90.0), (41.0, -90.0)])
    assert set(many) == {(40.0, -90.0), (41.0, -90.0)}


def test_parse_rejects_mismatched_or_broken_answers() -> None:
    with pytest.raises(UpstreamError, match="returned 1 locations for 2"):
        parse_open_meteo(om_point(T0, 2), [(40.0, -90.0), (41.0, -90.0)])
    with pytest.raises(UpstreamError):
        parse_open_meteo({"hourly": {"time": ["x"]}}, [(40.0, -90.0)])


# --------------------------------------------------------------------------- fetching


@respx.mock
def test_fetch_batches_points_and_asks_for_native_units() -> None:
    call = respx.get(OPEN_METEO).mock(side_effect=om_response)
    points = [(30.0 + i * 0.1, -100.0) for i in range(250)]
    grid, stats = fetch_weather(points, T0, T0 + timedelta(hours=5), now=NOW)

    assert call.call_count == 3  # 100 + 100 + 50
    assert stats.points == 250
    assert stats.requests == 3
    assert stats.from_cache == 0
    params = call.calls[0].request.url.params
    assert params["hourly"] == "wind_speed_10m,wind_gusts_10m,rain,showers,snowfall"
    assert params["timezone"] == "GMT"
    assert "wind_speed_unit" not in params  # native km/h, converted by us
    assert "precipitation_unit" not in params
    assert params["start_hour"] == "2026-12-16T00:00"  # whole UTC days, so they can be cached
    assert params["end_hour"] == "2026-12-16T23:00"
    assert grid.conditions(30.0, -100.0, T0) is not None


@respx.mock
def test_points_on_the_same_grid_cell_are_fetched_once() -> None:
    call = respx.get(OPEN_METEO).mock(side_effect=om_response)
    _, stats = fetch_weather([(41.881, -87.611), (41.885, -87.625), (41.875, -87.615)], T0, T0, now=NOW)
    assert stats.points == 1
    assert len(call.calls[0].request.url.params["latitude"].split(",")) == 1


@respx.mock
def test_second_fetch_is_served_from_cache() -> None:
    call = respx.get(OPEN_METEO).mock(side_effect=om_response)
    points = [(40.0, -90.0), (41.0, -90.0)]
    fetch_weather(points, T0, T0 + timedelta(hours=30), now=NOW)
    grid, stats = fetch_weather(points, T0 + timedelta(hours=2), T0 + timedelta(hours=20), now=NOW)
    assert call.call_count == 1
    assert stats.from_cache == 2
    assert stats.requests == 0
    assert grid.conditions(41.0, -90.0, T0 + timedelta(hours=20)) is not None


@respx.mock
def test_only_missing_points_are_fetched() -> None:
    call = respx.get(OPEN_METEO).mock(side_effect=om_response)
    fetch_weather([(40.0, -90.0)], T0, T0, now=NOW)
    _, stats = fetch_weather([(40.0, -90.0), (45.0, -95.0)], T0, T0, now=NOW)
    assert call.call_count == 2
    assert call.calls[1].request.url.params["latitude"] == "45.00"
    assert stats.from_cache == 1


@respx.mock
def test_window_spanning_midnight_covers_both_days() -> None:
    call = respx.get(OPEN_METEO).mock(side_effect=om_response)
    end = datetime(2026, 12, 17, 2, 10, tzinfo=UTC)
    grid, _ = fetch_weather([(40.0, -90.0)], T0, end, now=NOW)
    params = call.calls[0].request.url.params
    assert params["end_hour"] == "2026-12-17T23:00"
    assert grid.conditions(40.0, -90.0, end) is not None


@respx.mock
def test_hours_past_the_forecast_horizon_are_not_requested_and_read_as_unknown() -> None:
    call = respx.get(OPEN_METEO).mock(side_effect=om_response)
    start = datetime(2026, 12, 31, 20, tzinfo=UTC)
    end = datetime(2027, 1, 1, 6, tzinfo=UTC)
    grid, _ = fetch_weather([(40.0, -90.0)], start, end, now=NOW)
    assert call.calls[0].request.url.params["end_hour"] == "2026-12-31T23:00"
    assert grid.conditions(40.0, -90.0, start) is not None
    assert grid.conditions(40.0, -90.0, end) is None


def test_horizon_end_is_fifteen_days_out() -> None:
    assert horizon_end(NOW) == datetime(2026, 12, 31, 23, tzinfo=UTC)


@respx.mock
def test_provider_rejection_carries_its_reason() -> None:
    respx.get(OPEN_METEO).mock(
        return_value=httpx.Response(400, json={"error": True, "reason": "bad end_hour"})
    )
    with pytest.raises(UpstreamError, match="bad end_hour"):
        fetch_weather([(40.0, -90.0)], T0, T0, now=NOW)


@respx.mock
def test_rate_limit_is_reported_as_unavailable() -> None:
    respx.get(OPEN_METEO).mock(return_value=httpx.Response(429, json={"error": True}))
    with pytest.raises(UpstreamUnavailable):
        fetch_weather([(40.0, -90.0)], T0, T0, now=NOW)


def test_no_points_no_requests() -> None:
    _, stats = fetch_weather([], T0, T0, now=NOW)
    assert stats.requests == 0


def test_hours_between() -> None:
    hours = hours_between(datetime(2026, 12, 16, 15, 40, tzinfo=UTC), 49)
    assert hours[0] == T0
    assert hours[-1] == T0 + timedelta(hours=48)
    assert len(hours) == 49
