"""The trip planner: routes → checkpoints → weather → risk → recommendation, plus the heatmap.

One function, `plan_trip`, runs the whole pipeline and times each stage. It is the only
service the HTTP view calls.
"""

from __future__ import annotations

import time
from dataclasses import dataclass
from datetime import datetime

from planner.services.checkpoints import (
    NO_BREAKS,
    BreakRule,
    Checkpoint,
    PlacedStop,
    build_checkpoints,
    place_stops,
)
from planner.services.geo import Point
from planner.services.heatmap import corridor_grid
from planner.services.recommender import Candidate, Recommendation, RiskSummary, recommend, summarize
from planner.services.risk import Assessment, assess
from planner.services.routing import RouteOption, plan_routes
from planner.services.weather import Conditions, FetchStats, fetch_weather, floor_hour, hours_between

HEATMAP_HOURS = 49  # slider positions 0…48 h after departure


@dataclass(frozen=True, slots=True)
class TripRequest:
    origin: Point
    destination: Point
    departure: datetime  # timezone-aware
    load_lb: float
    spacing_mi: int
    break_rule: BreakRule = NO_BREAKS


@dataclass(frozen=True, slots=True)
class CheckpointResult:
    checkpoint: Checkpoint
    conditions: Conditions | None
    assessment: Assessment


@dataclass(frozen=True, slots=True)
class RouteResult:
    route: RouteOption
    arrival: datetime
    checkpoints: list[CheckpointResult]
    stops: list[PlacedStop]  # rest stops under the trip's break rule (none for continuous driving)
    summary: RiskSummary
    rank: int

    @property
    def travel_s(self) -> float:
        """Departure to arrival: driving plus stops."""
        return (self.arrival - self.checkpoints[0].checkpoint.eta).total_seconds()


@dataclass(frozen=True, slots=True)
class Heatmap:
    start: datetime
    hours: int
    spacing_mi: float
    cell_deg: tuple[float, float]  # (lon, lat) size of one grid cell
    points: list[tuple[float, float]]  # (lon, lat)
    levels: list[list[int | None]]  # levels[point][hour]; None = no forecast


@dataclass(slots=True)
class Timing:
    routing_ms: float = 0.0
    weather_ms: float = 0.0
    compute_ms: float = 0.0
    total_ms: float = 0.0


@dataclass(frozen=True, slots=True)
class TripPlan:
    request: TripRequest
    routes: list[RouteResult]
    recommendation: Recommendation
    heatmap: Heatmap
    warnings: list[str]
    timing: Timing
    weather_stats: FetchStats


def _ms(start: float) -> float:
    return (time.perf_counter() - start) * 1000


def plan_trip(req: TripRequest, *, now: datetime | None = None) -> TripPlan:
    timing = Timing()
    t_total = time.perf_counter()

    t = time.perf_counter()
    routing = plan_routes(req.origin, req.destination)
    timing.routing_ms = _ms(t)

    t = time.perf_counter()
    checkpoints = {
        r.id: build_checkpoints(r, req.spacing_mi, req.departure, req.break_rule) for r in routing.routes
    }
    grid = corridor_grid([r.coordinates for r in routing.routes])
    heat_hours = hours_between(req.departure, HEATMAP_HOURS)
    last_eta = max(cp.eta for cps in checkpoints.values() for cp in cps)
    compute_ms = _ms(t)

    # One weather fetch for checkpoints and heatmap together (shared grid cells, shared batches).
    t = time.perf_counter()
    points = [(cp.lat, cp.lon) for cps in checkpoints.values() for cp in cps]
    points += [(lat, lon) for lon, lat in grid.points]
    weather, stats = fetch_weather(points, floor_hour(req.departure), max(last_eta, heat_hours[-1]), now=now)
    timing.weather_ms = _ms(t)

    t = time.perf_counter()
    candidates: list[Candidate] = []
    per_route: dict[str, list[CheckpointResult]] = {}
    for route in routing.routes:
        results = []
        for cp in checkpoints[route.id]:
            conditions = weather.conditions(cp.lat, cp.lon, cp.eta)
            results.append(CheckpointResult(cp, conditions, assess(conditions, req.load_lb)))
        per_route[route.id] = results
        summary = summarize([(r.checkpoint.covered_mi, r.assessment.level) for r in results])
        # Time tie-break uses door-to-door time, so rest stops count (equal to drive time without them).
        travel_s = (results[-1].checkpoint.eta - req.departure).total_seconds()
        candidates.append(Candidate(route.id, route.label, summary, travel_s))
    recommendation = recommend(candidates)
    rank = {route_id: i + 1 for i, route_id in enumerate(recommendation.ranking)}

    routes = [
        RouteResult(
            route=route,
            arrival=per_route[route.id][-1].checkpoint.eta,
            checkpoints=per_route[route.id],
            stops=place_stops(route, req.departure, req.break_rule),
            summary=cand.summary,
            rank=rank[route.id],
        )
        for route, cand in zip(routing.routes, candidates, strict=True)
    ]

    levels: list[list[int | None]] = []
    for lon, lat in grid.points:
        row: list[int | None] = []
        for hour in heat_hours:
            level = assess(weather.conditions(lat, lon, hour), req.load_lb).level
            row.append(None if level is None else int(level))
        levels.append(row)
    heatmap = Heatmap(
        start=heat_hours[0],
        hours=HEATMAP_HOURS,
        spacing_mi=grid.spacing_mi,
        cell_deg=grid.cell_deg,
        points=grid.points,
        levels=levels,
    )

    warnings = list(routing.warnings)
    if all(r.route.distance_mi < req.spacing_mi for r in routes):
        warnings.append(
            f"This trip is shorter than the {req.spacing_mi}-mile check spacing, so the weather is "
            "checked at the start and at the destination only."
        )
    for r in routes:
        if r.summary.unknown_mi > 0:
            warnings.append(
                f"No forecast for {r.summary.unknown_mi:.0f} mi of {r.route.label}; "
                "those miles are shown as Unknown and left out of the average risk."
            )
    if any(level is None for row in levels for level in row):
        warnings.append("Part of the heatmap has no forecast for some hours (beyond the forecast range).")
    timing.compute_ms = compute_ms + _ms(t)
    timing.total_ms = _ms(t_total)

    return TripPlan(
        request=req,
        routes=routes,
        recommendation=recommendation,
        heatmap=heatmap,
        warnings=warnings,
        timing=timing,
        weather_stats=stats,
    )
