"""HTTP views. They validate input, call the services and shape the response; no business logic here."""

from __future__ import annotations

import logging
import time
from dataclasses import asdict

from django.conf import settings
from rest_framework.request import Request
from rest_framework.response import Response
from rest_framework.views import APIView

from planner.api.presenters import present_plan
from planner.api.serializers import GeocodeQuerySerializer, PlanRequestSerializer, PointQuerySerializer
from planner.services.checkpoints import NO_BREAKS
from planner.services.geo import Point
from planner.services.geocoding import search_places
from planner.services.hos import HOURS_OF_SERVICE
from planner.services.planner import TripRequest, plan_trip
from planner.services.timezones import timezone_at

logger = logging.getLogger(__name__)


class HealthView(APIView):
    """Liveness probe only. The app also calls it on load to wake a cold serverless function."""

    def get(self, request: Request) -> Response:
        return Response({"status": "ok", "version": settings.APP_VERSION})


class GeocodeView(APIView):
    """`GET /api/geocode?q=...` → up to 6 US places for the origin/destination fields."""

    def get(self, request: Request) -> Response:
        serializer = GeocodeQuerySerializer(data=request.query_params)
        serializer.is_valid(raise_exception=True)
        places = search_places(serializer.validated_data["q"])
        # `timezone` only when known, so clients can tell "unknown" from a value.
        results = [{k: v for k, v in asdict(p).items() if v is not None} for p in places]
        return Response({"results": results})


class TimezoneView(APIView):
    """`GET /api/timezone?lat=..&lon=..` → the IANA zone there, to show trip times in local time."""

    def get(self, request: Request) -> Response:
        serializer = PointQuerySerializer(data=request.query_params)
        serializer.is_valid(raise_exception=True)
        return Response(
            {"timezone": timezone_at(serializer.validated_data["lat"], serializer.validated_data["lon"])}
        )


class PlanView(APIView):
    """`POST /api/plan` → 3 routes with checkpoints, risk, recommendation and the 0–48 h heatmap."""

    def post(self, request: Request) -> Response:
        started = time.perf_counter()
        serializer = PlanRequestSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data
        trip = TripRequest(
            origin=Point(lat=data["origin"]["lat"], lon=data["origin"]["lon"]),
            destination=Point(lat=data["destination"]["lat"], lon=data["destination"]["lon"]),
            departure=data["departure_time"],
            load_lb=data["load_weight_lb"],
            spacing_mi=data["checkpoint_spacing_mi"],
            break_rule=HOURS_OF_SERVICE if data["rest_breaks"] else NO_BREAKS,
        )
        plan = plan_trip(trip)
        t_present = time.perf_counter()
        body = present_plan(plan)
        body["timezone"] = data["timezone"]
        body["rest_breaks"] = data["rest_breaks"]
        present_ms = (time.perf_counter() - t_present) * 1000
        t = plan.timing
        logger.info(
            "plan routes=%d routing=%.0fms weather=%.0fms compute=%.0fms present=%.0fms weather_points=%d",
            len(plan.routes),
            t.routing_ms,
            t.weather_ms,
            t.compute_ms,
            present_ms,
            plan.weather_stats.points,
        )
        response = Response(body)
        total_ms = (time.perf_counter() - started) * 1000
        # Visible in the browser's dev tools (Network → Timing).
        response["Server-Timing"] = (
            f"routing;dur={t.routing_ms:.0f}, weather;dur={t.weather_ms:.0f}, "
            f"compute;dur={t.compute_ms + present_ms:.0f}, total;dur={total_ms:.0f}"
        )
        return response
