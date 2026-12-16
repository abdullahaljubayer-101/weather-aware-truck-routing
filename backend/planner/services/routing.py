"""Three truck route options between two points.

Primary provider: Valhalla (FOSSGIS public server, `truck` costing, 2 alternates).
Fallback: the OSRM demo server (car profile) when Valhalla is down or refuses the trip.
If a provider gives fewer than 3 distinct routes we add "generated variants" that pass
through a point beside the straight line (see DECISIONS.md 5.3).

Every route carries a drive-time profile: for each geometry vertex, the miles and the
driving seconds from the origin. Checkpoint ETAs are read from that profile.
"""

from __future__ import annotations

import hashlib
import logging
import math
import time
from collections import defaultdict
from collections.abc import Sequence
from dataclasses import dataclass, field, replace
from typing import Any

from django.conf import settings
from django.core.cache import cache

from planner.services.errors import NoRouteFound, ServiceError, UpstreamError, UpstreamTimeout
from planner.services.geo import (
    METERS_PER_MILE,
    LonLat,
    Point,
    cumulative_miles,
    decode_polyline,
    haversine_mi,
    offset_point,
    overlap_ratio,
    revisited_miles,
)
from planner.services.http import HostThrottle, build_client, request_json

logger = logging.getLogger(__name__)

TARGET_ROUTES = 3
TRUCK_TOP_SPEED_KPH = 105  # ≈ 65 mph, a typical US truck governor setting (DECISIONS.md 3.6)
DUPLICATE_OVERLAP = 0.8  # a route sharing ≥ 80 % of its length with a kept one is a duplicate
MAX_VARIANT_DURATION_RATIO = 1.6  # drop generated variants more than 60 % slower than the fastest route
# Drop generated variants that drive in to the via point and straight back out (an out-and-back spur).
# With a 1 mi gap, a spur of length L shows about L - 0.5 revisited miles, so 0.2 rejects any spur
# longer than ~0.7 mi while ignoring interchange loops.
MAX_VARIANT_REVISITED_MI = 0.2
# Sideways offsets for via points, as a share of the straight-line trip length (left, right, wider).
VARIANT_OFFSETS = (0.15, -0.15, 0.25, -0.25)
# Generated variants may only use this much time from the start of routing (and each request only
# what is left), so a slow provider cannot push a plan past the host's 60 s function limit.
ROUTING_BUDGET_SECONDS = 25.0
# First request and the OSRM fallback: worst case 15 + 12 s routing, plus weather (20 s), stays under 60 s.
PRIMARY_TIMEOUT_SECONDS = 15.0
FALLBACK_TIMEOUT_SECONDS = 12.0
MIN_VARIANT_TIMEOUT_SECONDS = 3.0


def _clock() -> float:
    """Seconds on a monotonic clock (a function of its own so tests can drive it)."""
    return time.monotonic()


MAX_VARIANT_OFFSET_MI = 150.0
CACHE_TTL_SECONDS = 6 * 60 * 60  # roads do not change within a day; weather has its own 30 min cache

VALHALLA = "The truck routing service (Valhalla)"
OSRM = "The backup routing service (OSRM)"
SAME_PLACE_MI = 0.5  # start and destination closer than this are the same place
NO_ROAD = (
    "No road connects these two places. They may be separated by water (an island or overseas), "
    "or a point may be far from any road. Try a town on the same landmass."
)
VALHALLA_NO_ROUTE_CODES = {170, 171, 442, 443}  # unreachable / no road near the point / no path
VALHALLA_DISTANCE_LIMIT_CODE = 154

# Both public servers allow at most one request per second.
_valhalla_throttle = HostThrottle(1.05)
_osrm_throttle = HostThrottle(1.05)


@dataclass(frozen=True, slots=True)
class RouteOption:
    """One drivable route with its geometry and drive-time profile."""

    provider: str  # "valhalla" or "osrm"
    generated: bool  # True for a via-point variant we created
    coordinates: list[LonLat]
    cum_mi: list[float]  # miles from origin at each vertex, scaled to `distance_mi`
    cum_s: list[float]  # driving seconds from origin at each vertex, scaled to `duration_s`
    distance_mi: float
    duration_s: float
    road_names: dict[str, float] = field(default_factory=dict)  # road name -> miles driven on it
    has_ferry: bool = False  # Valhalla reports this; OSRM is asked for no step details, so False there
    id: str = ""
    label: str = ""
    via: str | None = None


@dataclass(frozen=True, slots=True)
class RoutingResult:
    routes: list[RouteOption]
    warnings: list[str]


class _DistanceLimit(ServiceError):
    """Valhalla's public server refuses trips over 1,500 km (straight line)."""

    code = "distance_limit"


# --------------------------------------------------------------------------- profiles


def build_time_profile(
    coords: Sequence[LonLat], segment_seconds: Sequence[float], distance_mi: float, duration_s: float
) -> tuple[list[float], list[float]]:
    """Cumulative miles and seconds per vertex, scaled so the ends match the provider's totals.

    `segment_seconds[i]` is the time to drive from vertex i to vertex i+1.
    """
    if len(segment_seconds) != len(coords) - 1:
        raise ValueError("need one duration per segment")
    raw_mi = cumulative_miles(coords)
    mi_scale = distance_mi / raw_mi[-1] if raw_mi[-1] > 0 else 0.0
    cum_mi = [m * mi_scale for m in raw_mi]
    cum_s = [0.0]
    for seconds in segment_seconds:
        cum_s.append(cum_s[-1] + max(0.0, seconds))
    s_scale = duration_s / cum_s[-1] if cum_s[-1] > 0 else 0.0
    if cum_s[-1] == 0:  # no timing at all: spread the trip time by distance
        cum_s = [duration_s * (m / cum_mi[-1]) if cum_mi[-1] else 0.0 for m in cum_mi]
    else:
        cum_s = [s * s_scale for s in cum_s]
    return cum_mi, cum_s


def spread_maneuver_times(coords: Sequence[LonLat], maneuvers: Sequence[dict[str, Any]]) -> list[float]:
    """Per-segment seconds from Valhalla maneuvers.

    Each maneuver covers shape indices [begin, end] and has a total `time`; we split that time
    over its segments in proportion to their length.
    """
    seconds = [0.0] * (len(coords) - 1)
    for m in maneuvers:
        begin, end = int(m["begin_shape_index"]), int(m["end_shape_index"])
        total = float(m.get("time", 0.0))
        if end <= begin or total <= 0:
            continue
        lengths = [haversine_mi(coords[i], coords[i + 1]) for i in range(begin, end)]
        span = sum(lengths)
        for offset, length in enumerate(lengths):
            share = length / span if span > 0 else 1 / len(lengths)
            seconds[begin + offset] += total * share
    return seconds


# --------------------------------------------------------------------------- Valhalla


def _valhalla_location(p: Point, kind: str = "break") -> dict[str, Any]:
    return {"lat": p.lat, "lon": p.lon, "type": kind}


def parse_valhalla_trip(trip: dict[str, Any]) -> RouteOption:
    coords: list[LonLat] = []
    segment_seconds: list[float] = []
    names: dict[str, float] = defaultdict(float)
    for leg in trip["legs"]:
        leg_coords = decode_polyline(leg["shape"], precision=6)
        maneuvers = leg.get("maneuvers", [])
        leg_seconds = spread_maneuver_times(leg_coords, maneuvers)
        for m in maneuvers:
            street_names = m.get("street_names") or []
            if street_names:
                names[str(street_names[0])] += float(m.get("length", 0.0))
        if coords and leg_coords and coords[-1] == leg_coords[0]:
            leg_coords = leg_coords[1:]
        elif coords and leg_coords:  # legs not joined at the same vertex: connect them with 0 s
            leg_seconds = [0.0, *leg_seconds]
        coords.extend(leg_coords)
        segment_seconds.extend(leg_seconds)
    if len(coords) < 2:
        raise UpstreamError(f"{VALHALLA} returned an empty route.")
    summary = trip["summary"]
    distance_mi = float(summary["length"])  # we request units=miles
    duration_s = float(summary["time"])
    cum_mi, cum_s = build_time_profile(coords, segment_seconds, distance_mi, duration_s)
    return RouteOption(
        provider="valhalla",
        generated=False,
        coordinates=coords,
        cum_mi=cum_mi,
        cum_s=cum_s,
        distance_mi=distance_mi,
        duration_s=duration_s,
        road_names=dict(names),
        has_ferry=bool(summary.get("has_ferry", False)),
    )


def parse_valhalla_response(status: int, payload: Any) -> list[RouteOption]:
    if status != 200:
        code = payload.get("error_code") if isinstance(payload, dict) else None
        if code in VALHALLA_NO_ROUTE_CODES:
            raise NoRouteFound(NO_ROAD)
        if code == VALHALLA_DISTANCE_LIMIT_CODE:
            raise _DistanceLimit("Trip too long for the Valhalla public server.")
        raise UpstreamError(f"{VALHALLA} rejected the request (code {code}).")
    try:
        trips = [payload["trip"]] + [alt["trip"] for alt in payload.get("alternates", [])]
        return [parse_valhalla_trip(t) for t in trips]
    except (KeyError, TypeError, ValueError) as exc:
        raise UpstreamError(f"{VALHALLA} sent an unexpected answer.") from exc


def fetch_valhalla(
    points: Sequence[Point], alternates: int, timeout: float | None = None
) -> list[RouteOption]:
    locations = [_valhalla_location(points[0])]
    locations += [_valhalla_location(p, "through") for p in points[1:-1]]
    locations.append(_valhalla_location(points[-1]))
    body: dict[str, Any] = {
        "locations": locations,
        "costing": "truck",
        "costing_options": {"truck": {"top_speed": TRUCK_TOP_SPEED_KPH}},
        "units": "miles",
        "directions_type": "maneuvers",
    }
    if alternates and len(points) == 2:  # Valhalla only supports alternates on 2-point routes
        body["alternates"] = alternates
    with build_client(timeout) as client:
        status, payload = request_json(
            client,
            "POST",
            f"{settings.VALHALLA_URL}/route",
            provider=VALHALLA,
            throttle=_valhalla_throttle,
            accept_statuses=(200, 400),
            json=body,
        )
    return parse_valhalla_response(status, payload)


# --------------------------------------------------------------------------- OSRM


def parse_osrm_route(route: dict[str, Any]) -> RouteOption:
    # We skip turn-by-turn steps to keep the answer small (3.8 MB → 0.3 MB coast to coast),
    # so OSRM routes carry no road names.
    coords = decode_polyline(route["geometry"], precision=6)
    segment_seconds: list[float] = []
    for leg in route["legs"]:
        segment_seconds.extend(float(s) for s in leg["annotation"]["duration"])
    if len(segment_seconds) != len(coords) - 1:  # unexpected shape: fall back to spreading by distance
        segment_seconds = [0.0] * (len(coords) - 1)
    distance_mi = float(route["distance"]) / METERS_PER_MILE
    duration_s = float(route["duration"])
    cum_mi, cum_s = build_time_profile(coords, segment_seconds, distance_mi, duration_s)
    return RouteOption(
        provider="osrm",
        generated=False,
        coordinates=coords,
        cum_mi=cum_mi,
        cum_s=cum_s,
        distance_mi=distance_mi,
        duration_s=duration_s,
    )


def parse_osrm_response(payload: Any) -> list[RouteOption]:
    if not isinstance(payload, dict):
        raise UpstreamError(f"{OSRM} sent an unexpected answer.")
    code = payload.get("code")
    if code in {"NoRoute", "NoSegment"}:
        raise NoRouteFound(NO_ROAD)
    if code != "Ok":
        raise UpstreamError(f"{OSRM} rejected the request ({code}).")
    try:
        return [parse_osrm_route(r) for r in payload["routes"]]
    except (KeyError, TypeError, ValueError) as exc:
        raise UpstreamError(f"{OSRM} sent an unexpected answer.") from exc


def fetch_osrm(points: Sequence[Point], alternates: int, timeout: float | None = None) -> list[RouteOption]:
    coords = ";".join(f"{p.lon:.6f},{p.lat:.6f}" for p in points)
    params = {
        "alternatives": str(alternates) if alternates and len(points) == 2 else "false",
        "overview": "full",
        "geometries": "polyline6",
        "steps": "false",
        "annotations": "duration",
    }
    with build_client(timeout) as client:
        _, payload = request_json(
            client,
            "GET",
            f"{settings.OSRM_URL}/route/v1/driving/{coords}",
            provider=OSRM,
            throttle=_osrm_throttle,
            accept_statuses=(200, 400),
            params=params,
        )
    return parse_osrm_response(payload)


# --------------------------------------------------------------------------- orchestration


def is_duplicate(candidate: RouteOption, kept: Sequence[RouteOption]) -> bool:
    return any(overlap_ratio(candidate.coordinates, k.coordinates) >= DUPLICATE_OVERLAP for k in kept)


def _add_distinct(kept: list[RouteOption], candidates: Sequence[RouteOption]) -> None:
    for c in candidates:
        if len(kept) >= TARGET_ROUTES:
            return
        if not is_duplicate(c, kept):
            kept.append(c)


def variant_via_points(origin: Point, destination: Point) -> list[Point]:
    """Candidate via points beside the midpoint of the straight line, nearest first."""
    straight_mi = haversine_mi(origin.as_lonlat(), destination.as_lonlat())
    points = []
    for share in VARIANT_OFFSETS:
        sideways = math.copysign(min(abs(share) * straight_mi, MAX_VARIANT_OFFSET_MI), share)
        lon, lat = offset_point(origin.as_lonlat(), destination.as_lonlat(), 0.5, sideways)
        points.append(Point(lat=lat, lon=lon))
    return points


def _main_road(route: RouteOption, taken: set[str]) -> str | None:
    for name, _miles in sorted(route.road_names.items(), key=lambda kv: -kv[1]):
        if name not in taken:
            return name
    return None


def finalize(routes: Sequence[RouteOption]) -> list[RouteOption]:
    """Order by drive time (Route A is the fastest) and give each route an id, label and main road."""
    ordered = sorted(routes, key=lambda r: (r.duration_s, r.distance_mi))
    taken: set[str] = set()
    out = []
    for i, route in enumerate(ordered):
        via = _main_road(route, taken)
        if via:
            taken.add(via)
        out.append(replace(route, id=f"r{i + 1}", label=f"Route {chr(ord('A') + i)}", via=via))
    return out


def plan_routes(origin: Point, destination: Point) -> RoutingResult:
    """Up to three distinct routes, with honest warnings when we had to fall back or generate."""
    if haversine_mi(origin.as_lonlat(), destination.as_lonlat()) < SAME_PLACE_MI:
        raise NoRouteFound("The start and the destination are the same place (under half a mile apart).")

    key = (
        "routes:"
        + hashlib.sha256(
            f"{origin.lat:.5f},{origin.lon:.5f}|{destination.lat:.5f},{destination.lon:.5f}".encode()
        ).hexdigest()
    )
    cached: RoutingResult | None = cache.get(key)
    if cached is not None:
        return cached

    warnings: list[str] = []
    started = _clock()
    fetch = fetch_valhalla
    try:
        primary = fetch_valhalla(
            [origin, destination], alternates=TARGET_ROUTES - 1, timeout=PRIMARY_TIMEOUT_SECONDS
        )
    except NoRouteFound:
        raise
    except ServiceError as exc:
        if isinstance(exc, _DistanceLimit):
            warnings.append(
                "This trip is longer than the truck router's limit (about 930 miles in a straight "
                "line), so routes come from OSRM's car profile and drive times may be optimistic."
            )
        else:
            logger.warning("Valhalla failed (%s); falling back to OSRM", exc.message)
            warnings.append(
                "The truck router is unavailable, so routes come from OSRM's car profile "
                "and drive times may be optimistic."
            )
        fetch = fetch_osrm
        try:
            primary = fetch_osrm(
                [origin, destination], alternates=TARGET_ROUTES - 1, timeout=FALLBACK_TIMEOUT_SECONDS
            )
        except NoRouteFound:
            raise
        except ServiceError as backup_exc:
            if isinstance(exc, _DistanceLimit):
                raise
            # Keep the error class (timeout / unavailable) so the client knows a retry may help.
            raise type(backup_exc)(
                "Neither routing service is answering right now (the truck router and its OSRM "
                "backup). Please try again in a minute."
            ) from backup_exc

    kept: list[RouteOption] = []
    out_of_time = False
    _add_distinct(kept, primary)
    provider_count = len(kept)

    if len(kept) < TARGET_ROUTES:
        fastest = min(r.duration_s for r in kept)
        for via in variant_via_points(origin, destination):
            if len(kept) >= TARGET_ROUTES:
                break
            remaining = ROUTING_BUDGET_SECONDS - (_clock() - started)
            if remaining < MIN_VARIANT_TIMEOUT_SECONDS:
                out_of_time = True
                break
            try:
                variants = fetch([origin, via, destination], alternates=0, timeout=remaining)
            except NoRouteFound:
                continue  # via point in the sea or off the road network
            except UpstreamTimeout:
                out_of_time = True
                break
            except ServiceError as exc:
                logger.warning("Variant request failed: %s", exc.message)
                break
            usable = [
                replace(v, generated=True)
                for v in variants
                if v.duration_s <= fastest * MAX_VARIANT_DURATION_RATIO
                and revisited_miles(v.coordinates) <= MAX_VARIANT_REVISITED_MI
            ]
            _add_distinct(kept, usable)

        generated = len(kept) - provider_count
        if generated:
            warnings.append(
                f"The router returned {provider_count} distinct route(s); {generated} more "
                f"{'was' if generated == 1 else 'were'} generated through a nearby via point."
            )
        if len(kept) < TARGET_ROUTES and out_of_time:
            warnings.append(
                f"The routing service is slow right now, so only {len(kept)} route(s) are shown. "
                "Try again in a minute for more options."
            )
        elif len(kept) == 1:
            warnings.append(
                "Only one sensible route was found: every other option was much slower, doubled back "
                "on itself or matched this route."
            )
        elif len(kept) < TARGET_ROUTES:
            warnings.append(
                f"Only {len(kept)} distinct routes exist that are not much slower than the fastest one "
                "and do not double back on themselves."
            )

    routes = finalize(kept)
    for r in routes:
        if r.has_ferry:
            warnings.append(
                f"{r.label} includes a ferry crossing. Its time is the router's estimate and does not "
                "include sailing schedules or waiting at the terminal."
            )
    result = RoutingResult(routes=routes, warnings=warnings)
    if not (len(kept) < TARGET_ROUTES and out_of_time):  # a short answer from a slow moment is not cached
        cache.set(key, result, CACHE_TTL_SECONDS)
    return result
