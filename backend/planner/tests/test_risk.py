"""Every edge of the brief's risk table and load rules (DECISIONS.md 2.1–2.6)."""

import pytest

from planner.services.risk import (
    UNKNOWN,
    RiskLevel,
    assess,
    classify_rain,
    classify_snow,
    classify_wind,
    load_rule_level,
)
from planner.services.weather import Conditions

L, M, H, S, N = RiskLevel.LOW, RiskLevel.MODERATE, RiskLevel.HIGH, RiskLevel.SEVERE, RiskLevel.NO_TRAVEL


def calm(**overrides: float) -> Conditions:
    values = {"wind_mph": 0.0, "gust_mph": 0.0, "rain_in_hr": 0.0, "snow_in_hr": 0.0} | overrides
    return Conditions(**values)


@pytest.mark.parametrize(
    ("mph", "level"),
    [
        (0, L), (24.99, L),
        (25, M), (34, M), (34.99, M),  # "25–34" covers 34.x too
        (35, H), (44, H), (44.99, H),
        (45, S), (54, S), (54.99, S),
        (55, N), (80, N),
    ],
)  # fmt: skip
def test_wind_edges(mph: float, level: RiskLevel) -> None:
    assert classify_wind(mph) == level


@pytest.mark.parametrize(
    ("inches", "level"),
    [
        (0, L), (0.0999, L),
        (0.10, M), (0.2499, M),
        (0.25, H), (0.4999, H),  # shared edge 0.25 → the higher class
        (0.50, S), (0.99, S), (1.00, S),  # "> 1.00" is No Travel, so exactly 1.00 stays Severe
        (1.0001, N), (2.0, N),
    ],
)  # fmt: skip
def test_rain_edges(inches: float, level: RiskLevel) -> None:
    assert classify_rain(inches) == level


@pytest.mark.parametrize(
    ("inches", "level"),
    [
        (0, L), (0.499, L),
        (0.5, M), (0.999, M),
        (1.0, H), (1.999, H),
        (2.0, S), (2.999, S), (3.0, S),  # "> 3.0" is No Travel, so exactly 3.0 stays Severe
        (3.0001, N), (5.0, N),
    ],
)  # fmt: skip
def test_snow_edges(inches: float, level: RiskLevel) -> None:
    assert classify_snow(inches) == level


@pytest.mark.parametrize(
    ("mph", "load", "level"),
    [
        # ≥ 55 mph → No Travel for any load
        (55, 0, N), (55, 80_000, N), (70, 1, N),
        # 45–54 mph + > 30,000 lb → No Travel
        (45, 30_001, N), (54.99, 30_001, N), (50, 45_000, N),
        (45, 30_000, None), (54.99, 30_000, None),  # exactly 30,000 lb is not "> 30,000"
        (44.99, 30_001, None),  # below the band; 35–44 rule needs > 40,000
        # 35–44 mph + > 40,000 lb → Severe
        (35, 40_001, S), (44.99, 40_001, S), (40, 79_000, S),
        (35, 40_000, None), (44.99, 40_000, None),  # exactly 40,000 lb
        (34.99, 79_000, None),  # below the band
        (0, 100_000, None),
    ],
)  # fmt: skip
def test_load_rules(mph: float, load: float, level: RiskLevel | None) -> None:
    assert load_rule_level(mph, load) == level


# --------------------------------------------------------------------------- combined


def test_calm_weather_is_low_with_no_causes() -> None:
    a = assess(calm(), 80_000)
    assert a.level == L
    assert a.causes == ()


def test_overall_level_is_the_worst_factor() -> None:
    a = assess(calm(wind_mph=30, rain_in_hr=0.3, snow_in_hr=0.6), 10_000)
    assert (a.wind, a.rain, a.snow) == (M, H, M)
    assert a.level == H
    assert a.causes == ("rain",)


def test_ties_list_every_factor_at_the_top_level() -> None:
    a = assess(calm(wind_mph=46, snow_in_hr=2.5), 10_000)
    assert a.level == S
    assert a.causes == ("wind", "snow")


@pytest.mark.parametrize(
    ("mph", "load", "level", "causes"),
    [
        (40, 40_001, S, ("load",)),  # High wind becomes Severe for a heavy load
        (40, 40_000, H, ("wind",)),
        (50, 30_001, N, ("load",)),  # Severe wind becomes No Travel for a load over 30,000 lb
        (50, 30_000, S, ("wind",)),
        (56, 0, N, ("wind",)),  # already No Travel from the table: the load is not the cause
        (56, 80_000, N, ("wind",)),
    ],
)
def test_load_rules_raise_the_level(
    mph: float, load: float, level: RiskLevel, causes: tuple[str, ...]
) -> None:
    a = assess(calm(wind_mph=mph), load)
    assert a.level == level
    assert a.causes == causes


def test_load_rule_never_lowers_the_level() -> None:
    # Snow is No Travel; a 35–44 mph wind with a heavy load "only" means Severe.
    a = assess(calm(wind_mph=40, snow_in_hr=4.0), 45_000)
    assert a.load_rule == S
    assert a.level == N
    assert a.causes == ("snow",)


def test_heavy_load_and_severe_rain_both_count() -> None:
    a = assess(calm(wind_mph=40, rain_in_hr=0.6), 45_000)
    assert a.level == S
    assert a.causes == ("rain",)  # weather alone was already Severe


def test_missing_forecast_is_unknown() -> None:
    assert assess(None, 10_000) == UNKNOWN
    assert UNKNOWN.level is None


def test_levels_are_ordered_and_numbered() -> None:
    assert [int(x) for x in RiskLevel] == [0, 1, 2, 3, 4]
    assert [x.key for x in RiskLevel] == ["low", "moderate", "high", "severe", "no_travel"]
