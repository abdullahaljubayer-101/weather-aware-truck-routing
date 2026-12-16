"""HTTP views. They validate input, call the services and shape the response; no business logic here."""

from __future__ import annotations

from dataclasses import asdict

from django.conf import settings
from rest_framework.request import Request
from rest_framework.response import Response
from rest_framework.views import APIView

from planner.api.serializers import GeocodeQuerySerializer
from planner.services.geocoding import search_places


class HealthView(APIView):
    """Liveness probe for the host and for warming the service before a demo."""

    def get(self, request: Request) -> Response:
        return Response({"status": "ok", "version": settings.APP_VERSION})


class GeocodeView(APIView):
    """`GET /api/geocode?q=...` → up to 6 US places for the origin/destination fields."""

    def get(self, request: Request) -> Response:
        serializer = GeocodeQuerySerializer(data=request.query_params)
        serializer.is_valid(raise_exception=True)
        places = search_places(serializer.validated_data["q"])
        return Response({"results": [asdict(p) for p in places]})
