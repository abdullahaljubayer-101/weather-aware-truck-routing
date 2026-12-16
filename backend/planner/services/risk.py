"""The brief's risk table and load rules.

Edges (DECISIONS.md 2.1–2.5): every class includes its lower bound and excludes its upper bound,
so a value on a shared edge goes to the more dangerous class (35 mph is High, 0.25 in/hr is High).
Where the table writes a strict `>` for No Travel (rain > 1.00, snow > 3.0) the exact edge stays
Severe. Load rules use a strict `>` on weight and can only raise a level.

| Condition | Low      | Moderate  | High      | Severe    | No Travel |
|-----------|----------|-----------|-----------|-----------|-----------|
| Wind mph  | < 25     | 25–34     | 35–44     | 45–54     | ≥ 55      |
| Rain in/h | < 0.10   | 0.10–0.25 | 0.25–0.50 | 0.50–1.00 | > 1.00    |
| Snow in/h | < 0.5    | 0.5–1.0   | 1.0–2.0   | 2.0–3.0   | > 3.0     |

Load rules: ≥ 55 mph → No Travel for any load; 45–54 mph and > 30,000 lb → No Travel;
35–44 mph and > 40,000 lb → Severe.
"""

from __future__ import annotations

from dataclasses import dataclass
from enum import IntEnum

from planner.services.weather import Conditions


class RiskLevel(IntEnum):
    """Ordered risk classes; the integer value is the scale used for "average risk"."""

    LOW = 0
    MODERATE = 1
    HIGH = 2
    SEVERE = 3
    NO_TRAVEL = 4

    @property
    def key(self) -> str:
        return self.name.lower()


def classify_wind(mph: float) -> RiskLevel:
    if mph < 25:
        return RiskLevel.LOW
    if mph < 35:
        return RiskLevel.MODERATE
    if mph < 45:
        return RiskLevel.HIGH
    if mph < 55:
        return RiskLevel.SEVERE
    return RiskLevel.NO_TRAVEL


def classify_rain(in_per_hr: float) -> RiskLevel:
    if in_per_hr < 0.10:
        return RiskLevel.LOW
    if in_per_hr < 0.25:
        return RiskLevel.MODERATE
    if in_per_hr < 0.50:
        return RiskLevel.HIGH
    if in_per_hr <= 1.00:
        return RiskLevel.SEVERE
    return RiskLevel.NO_TRAVEL


def classify_snow(in_per_hr: float) -> RiskLevel:
    if in_per_hr < 0.5:
        return RiskLevel.LOW
    if in_per_hr < 1.0:
        return RiskLevel.MODERATE
    if in_per_hr < 2.0:
        return RiskLevel.HIGH
    if in_per_hr <= 3.0:
        return RiskLevel.SEVERE
    return RiskLevel.NO_TRAVEL


def load_rule_level(wind_mph: float, load_lb: float) -> RiskLevel | None:
    """The level a load rule forces, or None when no load rule applies."""
    if wind_mph >= 55:
        return RiskLevel.NO_TRAVEL
    if wind_mph >= 45 and load_lb > 30_000:
        return RiskLevel.NO_TRAVEL
    if wind_mph >= 35 and load_lb > 40_000:
        return RiskLevel.SEVERE
    return None


@dataclass(frozen=True, slots=True)
class Assessment:
    """Risk at one checkpoint. `level` is None when the forecast is missing (Unknown)."""

    level: RiskLevel | None
    wind: RiskLevel | None = None
    rain: RiskLevel | None = None
    snow: RiskLevel | None = None
    load_rule: RiskLevel | None = None
    causes: tuple[str, ...] = ()  # which factors set the level: "wind", "rain", "snow", "load"


UNKNOWN = Assessment(level=None)


def assess(conditions: Conditions | None, load_lb: float) -> Assessment:
    """Worst of wind, rain, snow and the load rules (DECISIONS.md 2.6)."""
    if conditions is None:
        return UNKNOWN
    wind = classify_wind(conditions.wind_mph)
    rain = classify_rain(conditions.rain_in_hr)
    snow = classify_snow(conditions.snow_in_hr)
    load = load_rule_level(conditions.wind_mph, load_lb)
    weather_level = max(wind, rain, snow)
    level = max(weather_level, load) if load is not None else weather_level

    causes: list[str] = []
    if level > RiskLevel.LOW:
        causes = [name for name, lvl in (("wind", wind), ("rain", rain), ("snow", snow)) if lvl == level]
        # Credit the load only when it raised the level above what the weather alone gives.
        if load is not None and load == level and weather_level < level:
            causes.append("load")
    return Assessment(level=level, wind=wind, rain=rain, snow=snow, load_rule=load, causes=tuple(causes))
