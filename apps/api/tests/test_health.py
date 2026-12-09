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


def test_auth_is_real_not_501(client):
    # Phase 1: auth endpoints are implemented; a bad login is 401, not 501.
    r = client.post("/api/v1/auth/login", json={"email": "nobody@example.com", "password": "Password123!"})
    assert r.status_code == 401
    assert r.json()["error"]["code"] == "unauthenticated"
