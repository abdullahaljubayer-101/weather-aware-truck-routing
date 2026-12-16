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
from planner.api.serializers import GeocodeQuerySerializer, PlanRequestSerializer
from planner.services.geo import Point
from planner.services.geocoding import search_places
from planner.services.planner import TripRequest, plan_trip

logger = logging.getLogger(__name__)


class HealthView(APIView):
    """Liveness probe; the app also calls it on load to wake the server and get the footer contact."""

    def get(self, request: Request) -> Response:
        return Response(
            {"status": "ok", "version": settings.APP_VERSION, "contact_email": settings.CONTACT_EMAIL or None}
        )


class GeocodeView(APIView):
    """`GET /api/geocode?q=...` → up to 6 US places for the origin/destination fields."""

    def get(self, request: Request) -> Response:
        serializer = GeocodeQuerySerializer(data=request.query_params)
        serializer.is_valid(raise_exception=True)
        places = search_places(serializer.validated_data["q"])
        return Response({"results": [asdict(p) for p in places]})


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
        )
        plan = plan_trip(trip)
        t_present = time.perf_counter()
        body = present_plan(plan)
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
