"""Shared HTTP plumbing for provider clients: one User-Agent, timeouts, polite per-host throttling."""

from __future__ import annotations

import threading
import time
from typing import Any

import httpx
from django.conf import settings

from planner.services.errors import UpstreamError, UpstreamTimeout, UpstreamUnavailable


class HostThrottle:
    """Keeps at least `min_interval` seconds between request starts to one host, across threads.

    FOSSGIS (Valhalla) and the OSRM demo allow at most one request per second. This only works
    inside one process, so production runs a single worker process (with threads).
    """

    def __init__(self, min_interval: float) -> None:
        self.min_interval = min_interval
        self._lock = threading.Lock()
        self._next_allowed = 0.0

    def wait(self) -> None:
        with self._lock:
            now = time.monotonic()
            delay = self._next_allowed - now
            self._next_allowed = max(now, self._next_allowed) + self.min_interval
        if delay > 0:
            time.sleep(delay)


def build_client(timeout: float | None = None) -> httpx.Client:
    return httpx.Client(
        timeout=timeout if timeout is not None else settings.HTTP_TIMEOUT_SECONDS,
        headers={"User-Agent": settings.OUTBOUND_USER_AGENT, "Accept": "application/json"},
        follow_redirects=False,
    )


def request_json(
    client: httpx.Client,
    method: str,
    url: str,
    *,
    provider: str,
    throttle: HostThrottle | None = None,
    accept_statuses: tuple[int, ...] = (200,),
    **kwargs: Any,
) -> tuple[int, Any]:
    """Send a request and return (status, parsed JSON). Network problems become service errors.

    Statuses in `accept_statuses` are returned to the caller (some providers put useful error
    details in a 400 body); 429 and 5xx become `UpstreamUnavailable`.
    """
    if throttle is not None:
        throttle.wait()
    try:
        response = client.request(method, url, **kwargs)
    except httpx.TimeoutException as exc:
        raise UpstreamTimeout(f"{provider} did not answer in time. Please try again in a minute.") from exc
    except httpx.HTTPError as exc:
        raise UpstreamUnavailable(f"{provider} could not be reached. Please try again in a minute.") from exc

    if response.status_code == 429:
        raise UpstreamUnavailable(
            f"{provider} is getting too many requests right now (rate limit). "
            "Please wait a minute and try again."
        )
    if response.status_code >= 500:
        raise UpstreamUnavailable(
            f"{provider} is down or overloaded right now (HTTP {response.status_code}). "
            "Please try again in a minute."
        )
    if response.status_code not in accept_statuses:
        raise UpstreamError(f"{provider} answered with HTTP {response.status_code}.")
    try:
        return response.status_code, response.json()
    except ValueError as exc:
        raise UpstreamError(f"{provider} sent a response that is not JSON.") from exc
