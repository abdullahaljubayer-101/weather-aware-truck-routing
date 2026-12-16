from collections.abc import Iterator

import pytest
from django.core.cache import cache

from planner.services import routing


@pytest.fixture(autouse=True)
def _clean_cache() -> Iterator[None]:
    cache.clear()
    yield
    cache.clear()


@pytest.fixture(autouse=True)
def _no_throttle(request: pytest.FixtureRequest, monkeypatch: pytest.MonkeyPatch) -> None:
    """Provider throttles keep 1 s between calls; mocked tests skip the wait, live tests keep it."""
    if request.node.get_closest_marker("live"):
        return
    monkeypatch.setattr(routing._valhalla_throttle, "min_interval", 0.0)
    monkeypatch.setattr(routing._osrm_throttle, "min_interval", 0.0)
