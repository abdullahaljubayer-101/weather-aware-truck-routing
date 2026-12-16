from django.test import Client, override_settings


@override_settings(CONTACT_EMAIL="ops@example.com")
def test_health_returns_ok_version_and_contact(client: Client) -> None:
    response = client.get("/api/health")
    assert response.status_code == 200
    assert response.json() == {"status": "ok", "version": "0.1.0", "contact_email": "ops@example.com"}


@override_settings(CONTACT_EMAIL="")
def test_health_without_contact(client: Client) -> None:
    assert client.get("/api/health").json()["contact_email"] is None


def test_wrong_method_uses_the_error_shape(client: Client) -> None:
    response = client.post("/api/health", data={}, content_type="application/json")
    assert response.status_code == 405
    body = response.json()
    assert body["error"]["code"] == "method_not_allowed"
    assert "POST" in body["error"]["message"]


def test_cors_allows_the_dev_frontend(client: Client) -> None:
    response = client.get("/api/health", HTTP_ORIGIN="http://localhost:5173")
    assert response.headers["Access-Control-Allow-Origin"] == "http://localhost:5173"


def test_cors_rejects_unknown_origins(client: Client) -> None:
    response = client.get("/api/health", HTTP_ORIGIN="https://evil.example")
    assert "Access-Control-Allow-Origin" not in response.headers
