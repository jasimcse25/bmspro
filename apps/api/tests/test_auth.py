"""Auth flow tests: register / login / refresh / logout / me / switch."""
from tests.conftest import auth_headers, register


def test_register_creates_user_and_owner_org(client):
    data = register(client, "alice@example.com", org_name="Alice Org")
    assert data["access_token"] and data["refresh_token"]
    assert data["token_type"] == "bearer"
    assert data["expires_in"] == 15 * 60
    assert data["user"]["email"] == "alice@example.com"
    assert data["user"]["status"] == "active"
    assert "hashed_password" not in data["user"]
    assert len(data["organisations"]) == 1
    assert data["active_organisation_id"] == data["organisations"][0]["id"]
    # The creator is owner of the new org.
    r = client.get(
        f"/api/v1/organisations/{data['organisations'][0]['id']}/memberships",
        headers=auth_headers(data["access_token"]),
    )
    assert r.status_code == 200
    assert r.json()["items"][0]["role"] == "owner"


def test_register_duplicate_email_is_409(client):
    register(client, "dup@example.com")
    r = client.post("/api/v1/auth/register", json={
        "email": "dup@example.com", "full_name": "Again", "password": "Password123!",
    })
    assert r.status_code == 409


def test_register_short_password_is_400(client):
    r = client.post("/api/v1/auth/register", json={
        "email": "short@example.com", "full_name": "Short", "password": "tiny",
    })
    assert r.status_code == 400


def test_login_wrong_password_and_unknown_email_are_identical_401(client):
    register(client, "bob@example.com")
    bad_pass = client.post("/api/v1/auth/login", json={"email": "bob@example.com", "password": "WrongPassword1"})
    unknown = client.post("/api/v1/auth/login", json={"email": "nobody@example.com", "password": "WrongPassword1"})
    assert bad_pass.status_code == 401 and unknown.status_code == 401
    assert bad_pass.json() == unknown.json(), "login errors must not leak which part failed"


def test_login_success_and_me(client):
    data = register(client, "carol@example.com", org_name="Carol Org")
    r = client.post("/api/v1/auth/login", json={"email": "carol@example.com", "password": "Password123!"})
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["user"]["email"] == "carol@example.com"
    assert body["organisations"][0]["name"] == "Carol Org"
    me = client.get("/api/v1/auth/me", headers=auth_headers(body["access_token"]))
    assert me.status_code == 200
    assert me.json()["user"]["email"] == "carol@example.com"
    assert me.json()["memberships"][0]["role"] == "owner"


def test_refresh_rotates_and_old_token_is_rejected(client):
    data = register(client, "dave@example.com")
    r = client.post("/api/v1/auth/refresh", json={"refresh_token": data["refresh_token"]})
    assert r.status_code == 200, r.text
    new_refresh = r.json()["refresh_token"]
    assert new_refresh != data["refresh_token"]
    # Old refresh token is single-use: replay is 401.
    again = client.post("/api/v1/auth/refresh", json={"refresh_token": data["refresh_token"]})
    assert again.status_code == 401
    # New token works.
    assert client.post("/api/v1/auth/refresh", json={"refresh_token": new_refresh}).status_code == 200


def test_refresh_with_bad_token_is_401(client):
    assert client.post("/api/v1/auth/refresh", json={"refresh_token": "a" * 64}).status_code == 401


def test_logout_revokes_refresh_token(client):
    data = register(client, "erin@example.com")
    r = client.post("/api/v1/auth/logout", json={"refresh_token": data["refresh_token"]},
                    headers=auth_headers(data["access_token"]))
    assert r.status_code == 200, r.text
    assert client.post("/api/v1/auth/refresh", json={"refresh_token": data["refresh_token"]}).status_code == 401


def test_me_without_token_is_401(client):
    assert client.get("/api/v1/auth/me").status_code == 401
    assert client.get("/api/v1/auth/me", headers={"Authorization": "Bearer garbage"}).status_code == 401


def test_switch_organisation(client, user_a, user_b):
    # user_a is only in Org A; switching to Org B is 403.
    r = client.post("/api/v1/auth/switch-organisation",
                    json={"organisation_id": user_b["organisations"][0]["id"]},
                    headers=auth_headers(user_a["access_token"]))
    assert r.status_code == 403
    # Switching to own org works and returns a token scoped to it.
    r = client.post("/api/v1/auth/switch-organisation",
                    json={"organisation_id": user_a["organisations"][0]["id"]},
                    headers=auth_headers(user_a["access_token"]))
    assert r.status_code == 200
    assert r.json()["active_organisation_id"] == user_a["organisations"][0]["id"]


def test_error_envelope_shape(client):
    r = client.get("/api/v1/auth/me")
    assert r.status_code == 401
    assert set(r.json()) == {"error"}
    assert r.json()["error"]["code"] == "unauthenticated"


def test_validation_error_is_400_envelope(client):
    r = client.post("/api/v1/auth/register", json={"email": "not-an-email", "full_name": "X", "password": "Password123!"})
    assert r.status_code == 400
    assert r.json()["error"]["code"] == "validation_error"
