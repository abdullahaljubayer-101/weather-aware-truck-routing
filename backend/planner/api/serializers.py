"""Request validation. Serializers only check and clean input; they hold no business logic."""

from __future__ import annotations

from rest_framework import serializers


class GeocodeQuerySerializer(serializers.Serializer[dict[str, str]]):
    q = serializers.CharField(min_length=3, max_length=120, trim_whitespace=True)
