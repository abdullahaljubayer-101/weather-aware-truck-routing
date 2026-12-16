"""Route summaries and the recommendation.

Ranking (DECISIONS.md 6.1), lower is better at each step:
    1. No Travel miles   (never hidden: worse than Severe)
    2. Severe miles
    3. High miles
    4. Average risk      (distance-weighted 0–4 scale over miles with a known forecast)
    5. Travel time
Values are rounded before comparing (0.1 mi, 0.01 risk, 1 minute) so float noise cannot
decide the winner (DECISIONS.md 6.3).
"""

from __future__ import annotations

import math
from collections.abc import Sequence
from dataclasses import dataclass

from planner.services.risk import RiskLevel

UNKNOWN_KEY = "unknown"
LEVEL_KEYS = [lvl.key for lvl in RiskLevel] + [UNKNOWN_KEY]


@dataclass(frozen=True, slots=True)
class RiskSummary:
    miles_by_level: dict[str, float]  # low … no_travel, unknown
    avg_risk: float | None  # None when no mile has a known forecast
    worst_level: RiskLevel | None

    @property
    def no_travel_mi(self) -> float:
        return self.miles_by_level[RiskLevel.NO_TRAVEL.key]

    @property
    def severe_mi(self) -> float:
        return self.miles_by_level[RiskLevel.SEVERE.key]

    @property
    def high_mi(self) -> float:
        return self.miles_by_level[RiskLevel.HIGH.key]

    @property
    def unknown_mi(self) -> float:
        return self.miles_by_level[UNKNOWN_KEY]


def summarize(segments: Sequence[tuple[float, RiskLevel | None]]) -> RiskSummary:
    """Summarize (covered miles, level) pairs; level None = Unknown forecast."""
    miles = dict.fromkeys(LEVEL_KEYS, 0.0)
    weighted = known = 0.0
    worst: RiskLevel | None = None
    for covered, level in segments:
        if level is None:
            miles[UNKNOWN_KEY] += covered
            continue
        miles[level.key] += covered
        weighted += covered * int(level)
        known += covered
        worst = level if worst is None else max(worst, level)
    avg = weighted / known if known > 0 else None
    return RiskSummary(miles_by_level=miles, avg_risk=avg, worst_level=worst)


@dataclass(frozen=True, slots=True)
class Candidate:
    route_id: str
    label: str
    summary: RiskSummary
    travel_s: float  # departure to arrival, rest stops included


def rank_key(c: Candidate) -> tuple[float, float, float, float, int]:
    avg = math.inf if c.summary.avg_risk is None else round(c.summary.avg_risk, 2)
    return (
        round(c.summary.no_travel_mi, 1),
        round(c.summary.severe_mi, 1),
        round(c.summary.high_mi, 1),
        avg,
        round(c.travel_s / 60),
    )


# The ranking steps in order, as named in the API (`decided_by`).
CRITERIA = ("no_travel", "severe", "high", "avg_risk", "time")


@dataclass(frozen=True, slots=True)
class Recommendation:
    route_id: str
    ranking: list[str]  # route ids, best first
    reason: str
    safe_route_exists: bool  # False when every route has No Travel miles
    # Which ranking step separated the winner from the runner-up: one of CRITERIA,
    # "tie" (equal on every step) or "only_route".
    decided_by: str = "only_route"


def deciding_step(best: Candidate, runner_up: Candidate) -> str:
    for name, b, r in zip(CRITERIA, rank_key(best), rank_key(runner_up), strict=True):
        if b != r:
            return name
    return "tie"


def _mi(value: float) -> str:
    return f"{value:.0f} mi" if value >= 10 or value == 0 else f"{value:.1f} mi"


def format_duration(seconds: float) -> str:
    minutes = round(seconds / 60)
    hours, mins = divmod(minutes, 60)
    if not hours:
        return f"{mins} min"
    return f"{hours} h" if mins == 0 else f"{hours} h {mins:02d} min"


def _reason(best: Candidate, runner_up: Candidate) -> str:
    b, r = rank_key(best), rank_key(runner_up)
    other = runner_up.label
    if b[0] != r[0]:
        return (
            f"Fewest No Travel miles: {_mi(best.summary.no_travel_mi)} vs "
            f"{_mi(runner_up.summary.no_travel_mi)} on {other}."
        )
    if b[1] != r[1]:
        return (
            f"Fewest Severe miles: {_mi(best.summary.severe_mi)} vs "
            f"{_mi(runner_up.summary.severe_mi)} on {other}."
        )
    if b[2] != r[2]:
        return (
            f"Same Severe miles, fewest High miles: {_mi(best.summary.high_mi)} vs "
            f"{_mi(runner_up.summary.high_mi)} on {other}."
        )
    if b[3] != r[3]:
        return (
            f"Same Severe and High miles, lowest average risk: {b[3]:.2f} vs {r[3]:.2f} on {other} "
            "(scale 0 = Low to 4 = No Travel)."
        )
    if b[4] != r[4]:
        return (
            f"Weather risk is equal, so the shortest travel time wins: {format_duration(best.travel_s)} "
            f"vs {format_duration(runner_up.travel_s)} on {other}."
        )
    return f"Ties with {other} on every criterion; listed first."


def recommend(candidates: Sequence[Candidate]) -> Recommendation:
    if not candidates:
        raise ValueError("no routes to rank")
    ordered = sorted(candidates, key=rank_key)  # stable: equal keys keep the input order
    best = ordered[0]
    safe = best.summary.no_travel_mi == 0
    if len(ordered) == 1:
        reason = (
            "This is the only route found."
            if safe
            else "No route is safe at this departure time: the only route found crosses No Travel "
            "conditions. Consider leaving at another time."
        )
    else:
        reason = _reason(best, ordered[1])
        if not safe:
            reason = (
                "No route is safe at this departure time: every route crosses No Travel conditions. "
                f"Least risky option: {reason}"
            )
    return Recommendation(
        route_id=best.route_id,
        ranking=[c.route_id for c in ordered],
        reason=reason,
        safe_route_exists=safe,
        decided_by="only_route" if len(ordered) == 1 else deciding_step(best, ordered[1]),
    )
