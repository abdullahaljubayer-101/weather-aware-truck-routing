"""Turn a TripPlan into the JSON contract (DECISIONS.md section 9). Shape only, no logic."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import Any

from planner.services.checkpoints import PlacedStop
from planner.services.geo import simplify
from planner.services.planner import CheckpointResult, RouteResult, TripPlan
from planner.services.risk import RiskLevel

GEOMETRY_TOLERANCE_DEG = 0.0002  # ~20 m: invisible on the map, ~85 % fewer points
ATTRIBUTION = [
    "Map data © OpenStreetMap contributors (ODbL)",
    "Routing: Valhalla on FOSSGIS servers; fallback OSRM demo server",
    "Weather: Open-Meteo.com (CC BY 4.0)",
    "Place search: Photon by Komoot",
]


def iso(t: datetime) -> str:
    """UTC time to the nearest whole second, e.g. "2026-12-17T07:16:00Z" (ETAs are estimates)."""
    rounded = (t + timedelta(microseconds=500_000)).replace(microsecond=0)
    return rounded.astimezone(UTC).isoformat().replace("+00:00", "Z")


def _level(level: RiskLevel | None) -> str:
    return "unknown" if level is None else level.key


def _opt(level: RiskLevel | None) -> str | None:
    return None if level is None else level.key


def _r(value: float | None, digits: int) -> float | None:
    return None if value is None else round(value, digits)


def present_checkpoint(c: CheckpointResult) -> dict[str, Any]:
    cp, a, w = c.checkpoint, c.assessment, c.conditions
    return {
        "index": cp.index,
        "mile": round(cp.mile, 2),
        "covers_mi": [round(cp.covers_from_mi, 2), round(cp.covers_to_mi, 2)],
        "lat": round(cp.lat, 5),
        "lon": round(cp.lon, 5),
        "eta": iso(cp.eta),
        "conditions": None
        if w is None
        else {
            "wind_mph": round(w.wind_mph, 1),
            "gust_mph": _r(w.gust_mph, 1),
            "rain_in_hr": round(w.rain_in_hr, 3),
            "snow_in_hr": round(w.snow_in_hr, 3),
        },
        "factor_levels": {
            "wind": _opt(a.wind),
            "rain": _opt(a.rain),
            "snow": _opt(a.snow),
            "load_rule": _opt(a.load_rule),
        },
        "level": _level(a.level),
        "causes": list(a.causes),
    }


def present_stop(s: PlacedStop) -> dict[str, Any]:
    return {
        "kind": s.kind,
        "mile": round(s.mile, 2),
        "lat": round(s.lat, 5),
        "lon": round(s.lon, 5),
        "start": iso(s.start),
        "end": iso(s.end),
        "duration_s": round(s.duration_s),
    }


def present_route(r: RouteResult) -> dict[str, Any]:
    route, s = r.route, r.summary
    coords = simplify(route.coordinates, GEOMETRY_TOLERANCE_DEG)
    return {
        "id": route.id,
        "label": route.label,
        "via": route.via,
        "provider": route.provider,
        "generated": route.generated,
        "distance_mi": round(route.distance_mi, 1),
        "duration_s": round(route.duration_s),
        "travel_time_s": round(r.travel_s),
        "arrival_time": iso(r.arrival),
        "rank": r.rank,
        "geometry": {"type": "LineString", "coordinates": [[round(x, 5), round(y, 5)] for x, y in coords]},
        "summary": {
            "miles_by_level": {k: round(v, 1) for k, v in s.miles_by_level.items()},
            "avg_risk": _r(s.avg_risk, 2),
            "worst_level": _level(s.worst_level),
        },
        "checkpoints": [present_checkpoint(c) for c in r.checkpoints],
        "stops": [present_stop(s) for s in r.stops],
    }


def present_plan(plan: TripPlan) -> dict[str, Any]:
    req, rec, hm, t, ws = plan.request, plan.recommendation, plan.heatmap, plan.timing, plan.weather_stats
    return {
        "departure_time": iso(req.departure),
        "load_weight_lb": req.load_lb,
        "checkpoint_spacing_mi": req.spacing_mi,
        "recommendation": {
            "route_id": rec.route_id,
            "ranking": rec.ranking,
            "reason": rec.reason,
            "safe_route_exists": rec.safe_route_exists,
            "decided_by": rec.decided_by,
        },
        "routes": [present_route(r) for r in plan.routes],
        "heatmap": {
            "start_time": iso(hm.start),
            "hours": hm.hours,
            "spacing_mi": round(hm.spacing_mi, 1),
            "cell_deg": [round(hm.cell_deg[0], 6), round(hm.cell_deg[1], 6)],
            "points": [[round(lon, 4), round(lat, 4)] for lon, lat in hm.points],
            "levels": hm.levels,
        },
        "warnings": plan.warnings,
        "timing_ms": {
            "routing": round(t.routing_ms),
            "weather": round(t.weather_ms),
            "compute": round(t.compute_ms),
            "total": round(t.total_ms),
        },
        "weather_stats": {"points": ws.points, "from_cache": ws.from_cache, "requests": ws.requests},
        "attribution": ATTRIBUTION,
    }
