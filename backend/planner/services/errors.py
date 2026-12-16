"""Errors the services raise on purpose. The API layer maps them to HTTP status codes."""

from __future__ import annotations


class ServiceError(Exception):
    """Base class. `message` is safe to show to the user."""

    code = "service_error"

    def __init__(self, message: str) -> None:
        super().__init__(message)
        self.message = message


class NoRouteFound(ServiceError):
    """The routing provider could not connect the two points by road."""

    code = "no_route"


class UpstreamError(ServiceError):
    """A provider answered, but with something we cannot use."""

    code = "upstream_error"


class UpstreamUnavailable(ServiceError):
    """A provider could not be reached or is overloaded."""

    code = "upstream_unavailable"


class UpstreamTimeout(ServiceError):
    """A provider took longer than our timeout."""

    code = "upstream_timeout"
