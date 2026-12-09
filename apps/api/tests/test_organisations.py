"""Organisation + membership tests (API_SPECIFICATION §§7–8)."""
from tests.conftest import auth_headers, register


def _invite(client, token, org_id, email, role="engineer"):
    return client.post(f"/api/v1/organisations/{org_id}/memberships",
                       json={"email": email, "role": role}, headers=auth_headers(token))


def test_create_org_makes_caller_owner_and_lists_only_own_orgs(client, user_a, user_b):
    r = client.get("/api/v1/organisations", headers=auth_headers(user_a["access_token"]))
    assert r.status_code == 200
    names = [o["name"] for o in r.json()["items"]]
    assert names == ["Acme BMS"]  # Org B is not listed to user A

    r = client.post("/api/v1/organisations", json={"name": "Second Org"},
                    headers=auth_headers(user_a["access_token"]))
    assert r.status_code == 201, r.text
    r = client.get("/api/v1/organisations", headers=auth_headers(user_a["access_token"]))
    assert sorted(o["name"] for o in r.json()["items"]) == ["Acme BMS", "Second Org"]


def test_get_org_requires_membership(client, user_a, user_b):
    assert client.get(f"/api/v1/organisations/{user_b['organisations'][0]['id']}",
                      headers=auth_headers(user_a["access_token"])).status_code == 404


def test_update_org_requires_owner_or_admin(client, user_a):
    org_id = user_a["organisations"][0]["id"]
    r = client.patch(f"/api/v1/organisations/{org_id}", json={"name": "Acme Renamed"},
                     headers=auth_headers(user_a["access_token"]))
    assert r.status_code == 200 and r.json()["name"] == "Acme Renamed"


def test_invite_existing_user_creates_membership_and_invitation_record(client, user_a):
    other = register(client, "eng@example.com")
    org_id = user_a["organisations"][0]["id"]
    r = _invite(client, user_a["access_token"], org_id, "eng@example.com", "engineer")
    assert r.status_code == 201, r.text
    assert r.json()["role"] == "engineer"
    assert r.json()["user"]["email"] == "eng@example.com"
    # Invitation is recorded; no email is sent in Phase 1.
    inv = client.get(f"/api/v1/organisations/{org_id}/invitations", headers=auth_headers(user_a["access_token"]))
    assert inv.status_code == 200
    assert inv.json()["items"][0]["email"] == "eng@example.com"
    assert inv.json()["items"][0]["email_sent"] is False
    # The invited engineer can now see the org.
    me = client.get("/api/v1/auth/me", headers=auth_headers(other["access_token"]))
    assert [o["name"] for o in me.json()["organisations"]] == ["Acme BMS"]


def test_invite_unknown_email_creates_invited_user(client, user_a):
    org_id = user_a["organisations"][0]["id"]
    r = _invite(client, user_a["access_token"], org_id, "newperson@example.com", "viewer")
    assert r.status_code == 201, r.text
    # They register with the invited email and are activated + accepted.
    data = register(client, "newperson@example.com", org_name=None)
    assert data["user"]["status"] == "active"
    me = client.get("/api/v1/auth/me", headers=auth_headers(data["access_token"]))
    assert me.json()["memberships"][0]["role"] == "viewer"
    inv = client.get(f"/api/v1/organisations/{org_id}/invitations", headers=auth_headers(user_a["access_token"]))
    assert inv.json()["items"][0]["status"] == "accepted"


def test_invite_duplicate_is_409(client, user_a):
    org_id = user_a["organisations"][0]["id"]
    assert _invite(client, user_a["access_token"], org_id, "dup2@example.com").status_code == 201
    assert _invite(client, user_a["access_token"], org_id, "dup2@example.com").status_code == 409


def test_invite_requires_owner_or_admin(client, user_a):
    org_id = user_a["organisations"][0]["id"]
    _invite(client, user_a["access_token"], org_id, "viewer1@example.com", "viewer")
    viewer = register(client, "viewer1@example.com")
    # viewer1 registered after invite -> membership accepted; viewer cannot invite.
    r = _invite(client, viewer["access_token"], org_id, "someone@example.com")
    assert r.status_code == 403


def test_role_change_and_last_owner_protection(client, user_a):
    org_id = user_a["organisations"][0]["id"]
    r = _invite(client, user_a["access_token"], org_id, "eng2@example.com", "engineer")
    mid = r.json()["id"]
    r = client.patch(f"/api/v1/organisations/{org_id}/memberships/{mid}", json={"role": "admin"},
                     headers=auth_headers(user_a["access_token"]))
    assert r.status_code == 200 and r.json()["role"] == "admin"
    # Demoting the only owner is 409.
    owner_mid = client.get(f"/api/v1/organisations/{org_id}/memberships",
                           headers=auth_headers(user_a["access_token"])).json()["items"][0]["id"]
    r = client.patch(f"/api/v1/organisations/{org_id}/memberships/{owner_mid}", json={"role": "viewer"},
                     headers=auth_headers(user_a["access_token"]))
    assert r.status_code == 409
    # Removing the last owner is 409 too.
    r = client.delete(f"/api/v1/organisations/{org_id}/memberships/{owner_mid}",
                      headers=auth_headers(user_a["access_token"]))
    assert r.status_code == 409


def test_remove_member(client, user_a):
    org_id = user_a["organisations"][0]["id"]
    r = _invite(client, user_a["access_token"], org_id, "gone@example.com", "viewer")
    mid = r.json()["id"]
    assert client.delete(f"/api/v1/organisations/{org_id}/memberships/{mid}",
                         headers=auth_headers(user_a["access_token"])).status_code == 204
    members = client.get(f"/api/v1/organisations/{org_id}/memberships",
                         headers=auth_headers(user_a["access_token"])).json()["items"]
    assert all(m["id"] != mid for m in members)
