"""Request validation. Serializers only check and clean input; they hold no business logic."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import TYPE_CHECKING, Any, ClassVar

from rest_framework import serializers

from planner.services.checkpoints import ALLOWED_SPACINGS_MI
from planner.services.geo import haversine_mi
from planner.services.routing import SAME_PLACE_MI
from planner.services.timezones import is_valid_zone

if TYPE_CHECKING:  # dev-only stubs package; annotations are not evaluated at runtime
    from django_stubs_ext import StrOrPromise

# Same box the geocoder searches: continental US, Alaska and Hawaii (DECISIONS.md 5.7).
US_LAT = (18.5, 71.5)
US_LON = (-179.9, -66.5)
MAX_LOAD_LB = 120_000
DEPARTURE_PAST_LIMIT = timedelta(hours=1)
DEPARTURE_FUTURE_LIMIT = timedelta(days=7)


class GeocodeQuerySerializer(serializers.Serializer[dict[str, str]]):
    q = serializers.CharField(min_length=3, max_length=120, trim_whitespace=True)


class PlaceSerializer(serializers.Serializer[dict[str, Any]]):
    # DRF removes declared fields from the class, so this does not clash with Field.label at runtime.
    label = serializers.CharField(max_length=200, required=False, allow_blank=True, default="")  # type: ignore[assignment]
    lat = serializers.FloatField(min_value=-90, max_value=90)
    lon = serializers.FloatField(min_value=-180, max_value=180)

    def validate(self, attrs: dict[str, Any]) -> dict[str, Any]:
        if not (US_LAT[0] <= attrs["lat"] <= US_LAT[1] and US_LON[0] <= attrs["lon"] <= US_LON[1]):
            raise serializers.ValidationError("Only places in the United States are supported.")
        return attrs


class AwareDateTimeField(serializers.Field[datetime, str, str, Any]):
    """ISO 8601 date-time that must carry a time zone (e.g. `Z` or `-06:00`)."""

    default_error_messages: ClassVar[dict[str, StrOrPromise]] = {
        "invalid": "Use an ISO 8601 date-time, e.g. 2026-12-16T14:00:00Z.",
        "naive": "Include a time zone, e.g. 2026-12-16T14:00:00Z or 2026-12-16T08:00:00-06:00.",
    }

    def to_internal_value(self, data: Any) -> datetime:
        if not isinstance(data, str):
            self.fail("invalid")
        try:
            value = datetime.fromisoformat(data)
        except ValueError:
            self.fail("invalid")
        if value.tzinfo is None:
            self.fail("naive")
        return value

    def to_representation(self, value: datetime) -> str:
        return value.isoformat()


class PointQuerySerializer(serializers.Serializer[dict[str, Any]]):
    lat = serializers.FloatField(min_value=US_LAT[0], max_value=US_LAT[1])
    lon = serializers.FloatField(min_value=US_LON[0], max_value=US_LON[1])


class PlanRequestSerializer(serializers.Serializer[dict[str, Any]]):
    origin = PlaceSerializer()
    destination = PlaceSerializer()
    departure_time = AwareDateTimeField()
    load_weight_lb = serializers.FloatField(
        min_value=0,
        max_value=MAX_LOAD_LB,
        error_messages={
            "invalid": "Use a number of pounds, e.g. 45000.",
            "min_value": f"Use 0 to {MAX_LOAD_LB:,} lb.",
            "max_value": f"Use 0 to {MAX_LOAD_LB:,} lb.",
            "max_string_length": "Use a number of pounds, e.g. 45000.",
        },
    )
    checkpoint_spacing_mi = serializers.ChoiceField(
        choices=list(ALLOWED_SPACINGS_MI), error_messages={"invalid_choice": "Use 10, 25 or 50 miles."}
    )
    # US federal hours of service: 30 min break after 8 h driving, 10 h off after 11 h (DECISIONS.md 3.5).
    rest_breaks = serializers.BooleanField(required=False, default=True)
    # Display only: the zone the app shows trip times in (the origin's, from /api/timezone).
    timezone = serializers.CharField(max_length=64, required=False, default="UTC")

    def __init__(self, *args: Any, now: datetime | None = None, **kwargs: Any) -> None:
        super().__init__(*args, **kwargs)
        self._now = now

    def validate_departure_time(self, value: datetime) -> datetime:
        now = self._now or datetime.now(UTC)
        if value < now - DEPARTURE_PAST_LIMIT:
            raise serializers.ValidationError("Departure can be at most 1 hour in the past.")
        if value > now + DEPARTURE_FUTURE_LIMIT:
            raise serializers.ValidationError("Departure must be within the next 7 days (forecast range).")
        return value.astimezone(UTC)

    def validate_timezone(self, value: str) -> str:
        if not is_valid_zone(value):
            raise serializers.ValidationError("Unknown time zone. Use an IANA name such as America/Chicago.")
        return value

    def validate_load_weight_lb(self, value: float) -> float:
        # FloatField also takes "45000" and true (= 1.0); the API contract is a JSON number.
        raw = self.initial_data.get("load_weight_lb")
        if isinstance(raw, bool) or not isinstance(raw, int | float):
            raise serializers.ValidationError("Use a number of pounds, e.g. 45000.")
        return value

    def validate(self, attrs: dict[str, Any]) -> dict[str, Any]:
        o, d = attrs["origin"], attrs["destination"]
        if haversine_mi((o["lon"], o["lat"]), (d["lon"], d["lat"])) < SAME_PLACE_MI:
            raise serializers.ValidationError(
                {"destination": "Choose a destination different from the starting place."}
            )
        return attrs

    def validate_checkpoint_spacing_mi(self, value: Any) -> int:
        # ChoiceField accepts "25" as well as 25; the API contract is a number.
        if isinstance(value, bool) or not isinstance(self.initial_data.get("checkpoint_spacing_mi"), int):
            raise serializers.ValidationError("Use 10, 25 or 50 miles.")
        return int(value)
