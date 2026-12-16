"""One JSON error shape for every failure: {"error": {"code", "message", "fields"}}."""

from __future__ import annotations

import logging
from typing import Any

from rest_framework import exceptions, status
from rest_framework.response import Response
from rest_framework.views import exception_handler as drf_exception_handler

from planner.services.errors import (
    NoRouteFound,
    ServiceError,
    UpstreamError,
    UpstreamTimeout,
    UpstreamUnavailable,
)

logger = logging.getLogger(__name__)


def _flatten_fields(detail: Any) -> dict[str, list[str]]:
    if not isinstance(detail, dict):
        return {}
    fields: dict[str, list[str]] = {}
    for key, value in detail.items():
        if isinstance(value, dict):
            for sub_key, sub_value in _flatten_fields(value).items():
                fields[f"{key}.{sub_key}"] = sub_value
        elif isinstance(value, list):
            fields[str(key)] = [str(item) for item in value]
        else:
            fields[str(key)] = [str(value)]
    return fields


SERVICE_STATUS: dict[type[ServiceError], int] = {
    NoRouteFound: status.HTTP_422_UNPROCESSABLE_ENTITY,
    UpstreamError: status.HTTP_502_BAD_GATEWAY,
    UpstreamUnavailable: status.HTTP_503_SERVICE_UNAVAILABLE,
    UpstreamTimeout: status.HTTP_504_GATEWAY_TIMEOUT,
}


def _service_error_response(exc: ServiceError) -> Response:
    http_status = next(
        (code for cls, code in SERVICE_STATUS.items() if isinstance(exc, cls)),
        status.HTTP_502_BAD_GATEWAY,
    )
    if http_status >= 500:
        logger.warning("Provider problem: %s", exc.message)
    return Response({"error": {"code": exc.code, "message": exc.message, "fields": {}}}, status=http_status)


def exception_handler(exc: Exception, context: dict[str, Any]) -> Response | None:
    if isinstance(exc, ServiceError):
        return _service_error_response(exc)
    response = drf_exception_handler(exc, context)
    if response is None:
        logger.exception("Unhandled error", exc_info=exc)
        return Response(
            {
                "error": {
                    "code": "internal_error",
                    "message": "Something went wrong on our side.",
                    "fields": {},
                }
            },
            status=status.HTTP_500_INTERNAL_SERVER_ERROR,
        )

    if isinstance(exc, exceptions.ValidationError):
        body = {
            "error": {
                "code": "validation_error",
                "message": "Some fields are invalid.",
                "fields": _flatten_fields(exc.detail),
            }
        }
    else:
        code = exc.get_codes() if isinstance(exc, exceptions.APIException) else "error"
        body = {
            "error": {
                "code": code if isinstance(code, str) else "error",
                "message": str(getattr(exc, "detail", "")),
                "fields": {},
            }
        }
    response.data = body
    return response
