"""Guards for the Vercel deployment: dependency lists in step, hosts accepted, function settings."""

import importlib
import json
import tomllib
from pathlib import Path

import pytest
from django.conf import settings

BACKEND = Path(__file__).resolve().parents[2]
ROOT = BACKEND.parent


def _requirements() -> list[str]:
    lines = (BACKEND / "requirements.txt").read_text().splitlines()
    return sorted(line.strip() for line in lines if line.strip() and not line.startswith("#"))


def test_pyproject_dependencies_match_requirements() -> None:
    project = tomllib.loads((BACKEND / "pyproject.toml").read_text())["project"]
    assert sorted(project["dependencies"]) == _requirements()


def test_vercel_config_runs_django_in_fra1_with_60s_and_routes_api() -> None:
    config = json.loads((ROOT / "vercel.json").read_text())
    assert config["regions"] == ["fra1"]
    api = config["services"]["api"]
    assert api["root"] == "backend/"
    assert api["entrypoint"] == "config.wsgi:application"
    assert api["functions"]["**/*.py"]["maxDuration"] == 60
    assert config["rewrites"][0] == {"source": "/api/(.*)", "destination": {"service": "api"}}
    assert config["rewrites"][-1]["destination"] == {"service": "web"}
    # Vite's hashed build files never change under the same name: let browsers keep them.
    assets = next(h for h in config["headers"] if h["source"] == "/assets/(.*)")
    assert assets["headers"] == [{"key": "Cache-Control", "value": "public, max-age=31536000, immutable"}]


def test_vercel_hostnames_are_allowed(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("VERCEL", "1")
    monkeypatch.setenv("VERCEL_URL", "wx-abc123.vercel.app")
    monkeypatch.setenv("VERCEL_PROJECT_PRODUCTION_URL", "wx.vercel.app")
    monkeypatch.delenv("VERCEL_BRANCH_URL", raising=False)
    monkeypatch.setenv("DJANGO_DEBUG", "true")
    from config import settings as module

    try:
        reloaded = importlib.reload(module)
        assert {"wx-abc123.vercel.app", "wx.vercel.app"} <= set(reloaded.ALLOWED_HOSTS)
    finally:
        monkeypatch.undo()
        importlib.reload(module)
    assert "wx.vercel.app" not in settings.ALLOWED_HOSTS
