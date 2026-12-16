"""One JSON error shape for every failure: {"error": {"code", "message", "fields"}}."""

from __future__ import annotations

import logging
from typing import Any

from rest_framework import exceptions, status
from rest_framework.response import Response
from rest_framework.views import exception_handler as drf_exception_handler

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


def exception_handler(exc: Exception, context: dict[str, Any]) -> Response | None:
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
