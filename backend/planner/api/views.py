"""HTTP views. They validate input, call the services and shape the response; no business logic here."""

from __future__ import annotations

from django.conf import settings
from rest_framework.request import Request
from rest_framework.response import Response
from rest_framework.views import APIView


class HealthView(APIView):
    """Liveness probe for the host and for warming the service before a demo."""

    def get(self, request: Request) -> Response:
        return Response({"status": "ok", "version": settings.APP_VERSION})
