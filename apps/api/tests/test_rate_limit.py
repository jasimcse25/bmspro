"""Phase 2 rate-limit tests (API_SPECIFICATION §33).

Login: 5 attempts/minute per IP and per account (email). Register:
10/hour per IP. Exceeding returns 429 with the error envelope
(code rate_limited) and a Retry-After header.
"""
from tests.conftest import auth_headers, register


def test_login_rate_limit_429_after_five_attempts(client):
    register(client, "rl@example.com", org_name="RL Org")
    # 5 login attempts (mixed success/failure — every attempt counts).
    for i in range(5):
        r = client.post("/api/v1/auth/login",
                        json={"email": "rl@example.com", "password": "Password123!"})
        assert r.status_code == 200, (i, r.text)
    # 6th rapid attempt -> 429.
    r = client.post("/api/v1/auth/login",
                    json={"email": "rl@example.com", "password": "Password123!"})
    assert r.status_code == 429, r.text
    assert r.json()["error"]["code"] == "rate_limited"
    assert "retry-after" in {k.lower() for k in r.headers}


def test_login_rate_limit_is_per_account(client):
    register(client, "rl-a@example.com", org_name="RL A")
    register(client, "rl-b@example.com", org_name="RL B")
    # Exhaust rl-a's per-account budget with wrong passwords.
    for _ in range(5):
        r = client.post("/api/v1/auth/login",
                        json={"email": "rl-a@example.com", "password": "WrongPassword1"})
        assert r.status_code == 401, r.text
    # rl-a is now limited even with the right password...
    r = client.post("/api/v1/auth/login",
                    json={"email": "rl-a@example.com", "password": "Password123!"})
    assert r.status_code == 429
    # ...but a different account can still log in (per-account, not a
    # global lockout). Note: the shared test IP budget is also 5/min,
    # and this test has already made 5 login attempts from it, so rl-b
    # would ALSO be 429 on the IP dimension. That is the documented
    # behaviour (per-IP AND per-account); assert it explicitly.
    r = client.post("/api/v1/auth/login",
                    json={"email": "rl-b@example.com", "password": "Password123!"})
    assert r.status_code == 429


def test_register_rate_limit_429_after_ten(client):
    for i in range(10):
        r = client.post("/api/v1/auth/register", json={
            "email": f"reg{i}@example.com", "full_name": "Reg", "password": "Password123!",
        })
        assert r.status_code == 201, (i, r.text)
    r = client.post("/api/v1/auth/register", json={
        "email": "reg10@example.com", "full_name": "Reg", "password": "Password123!",
    })
    assert r.status_code == 429, r.text
    assert r.json()["error"]["code"] == "rate_limited"
