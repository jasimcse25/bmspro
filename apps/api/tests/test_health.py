def test_root_health(client):
    assert client.get("/health").json() == {"status": "ok", "service": "bmspro-api"}


def test_api_v1_health(client):
    r = client.get("/api/v1/health")
    assert r.status_code == 200
    assert r.json()["status"] == "ok"


def test_ai_health_no_providers(client):
    r = client.get("/api/v1/ai/health")
    assert r.status_code == 200
    body = r.json()
    assert body["status"] == "no_providers_configured"
    assert all(v["status"] == "not_configured" for v in body["providers"].values())


def test_auth_placeholder_is_501(client):
    r = client.post("/api/v1/auth/login", json={})
    assert r.status_code == 501
    assert "not implemented" in r.json()["detail"].lower()
