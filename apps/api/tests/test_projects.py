"""Project + IO-point CRUD and tenant isolation (T-01–T-10 core)."""
from tests.conftest import auth_headers, register


def _project(client, token, name="Tower A BMS", org_id=None):
    h = auth_headers(token, org_id)
    r = client.post("/api/v1/projects", json={"name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()


def test_projects_crud_and_tenant_isolation(client, user_a, user_b):
    tok_a, tok_b = user_a["access_token"], user_b["access_token"]
    org_a, org_b = user_a["organisations"][0], user_b["organisations"][0]

    project = _project(client, tok_a, org_id=org_a["id"])
    assert project["organisation_id"] == org_a["id"]

    # T-01: org B lists only its own (empty) projects.
    assert client.get("/api/v1/projects", headers=auth_headers(tok_b)).json()["items"] == []
    # T-02/T-03: org B direct GET/PATCH/DELETE on org A's project -> 404.
    assert client.get(f"/api/v1/projects/{project['id']}", headers=auth_headers(tok_b)).status_code == 404
    assert client.patch(f"/api/v1/projects/{project['id']}", json={"name": "Hijacked"},
                        headers=auth_headers(tok_b)).status_code == 404
    assert client.delete(f"/api/v1/projects/{project['id']}", headers=auth_headers(tok_b)).status_code == 404

    # Org A can read/update it.
    assert client.get(f"/api/v1/projects/{project['id']}", headers=auth_headers(tok_a)).status_code == 200
    r = client.patch(f"/api/v1/projects/{project['id']}", json={"status": "on_hold"}, headers=auth_headers(tok_a))
    assert r.json()["status"] == "on_hold"

    # IO points: create under the project, tenant-isolated too.
    r = client.post(f"/api/v1/projects/{project['id']}/io-points",
                    json={"name": "AHU-1 Temp", "tag": "SAT-01", "point_type": "AI", "engineering_unit": "°C"},
                    headers=auth_headers(tok_a))
    assert r.status_code == 201, r.text
    point = r.json()
    assert point["tag"] == "SAT-01"
    # Duplicate tag in the same project is 409.
    assert client.post(f"/api/v1/projects/{project['id']}/io-points",
                       json={"name": "Dup", "tag": "SAT-01", "point_type": "AI"},
                       headers=auth_headers(tok_a)).status_code == 409
    assert client.get(f"/api/v1/io-points/{point['id']}", headers=auth_headers(tok_b)).status_code == 404
    assert client.get("/api/v1/io-points", headers=auth_headers(tok_b)).json()["items"] == []
    assert client.get(f"/api/v1/projects/{project['id']}/io-points", headers=auth_headers(tok_a)).json()["total_items"] == 1

    # T-04: org B cannot create an IO point under org A's project.
    assert client.post(f"/api/v1/projects/{project['id']}/io-points",
                       json={"name": "Sneaky", "point_type": "AI"}, headers=auth_headers(tok_b)).status_code == 404

    # Soft-delete: point then project disappear from lists but the project
    # id still 404s for everyone.
    assert client.delete(f"/api/v1/io-points/{point['id']}", headers=auth_headers(tok_a)).status_code == 204
    assert client.get(f"/api/v1/projects/{project['id']}/io-points", headers=auth_headers(tok_a)).json()["items"] == []
    assert client.delete(f"/api/v1/projects/{project['id']}", headers=auth_headers(tok_a)).status_code == 204
    assert client.get(f"/api/v1/projects/{project['id']}", headers=auth_headers(tok_a)).status_code == 404


def test_unauthenticated_is_401_not_400(client, user_a):
    # T-06: every tenant endpoint denies unauthenticated requests.
    assert client.get("/api/v1/projects").status_code == 401
    assert client.get("/api/v1/organisations").status_code == 401
    assert client.post("/api/v1/projects", json={"name": "X"}).status_code == 401
    # The interim header alone is NOT authentication any more.
    org_id = user_a["organisations"][0]["id"]
    assert client.get("/api/v1/projects", headers={"X-Organisation-Id": org_id}).status_code == 401


def test_header_org_selection_must_be_a_membership(client, user_a, user_b):
    # Authenticated user A selecting org B via header -> 403 (T-07).
    org_b_id = user_b["organisations"][0]["id"]
    r = client.get("/api/v1/projects", headers=auth_headers(user_a["access_token"], org_b_id))
    assert r.status_code == 403
    # Selecting own org via header works.
    r = client.get("/api/v1/projects", headers=auth_headers(user_a["access_token"], user_a["organisations"][0]["id"]))
    assert r.status_code == 200


def test_search_is_tenant_scoped(client, user_a, user_b):
    # T-15: search in org A never returns org B records.
    _project(client, user_a["access_token"], name="Secret Tower")
    _project(client, user_b["access_token"], name="Secret Tower")
    mine = client.get("/api/v1/projects?search=Secret", headers=auth_headers(user_a["access_token"])).json()["items"]
    assert len(mine) == 1 and mine[0]["organisation_id"] == user_a["organisations"][0]["id"]


def test_viewer_cannot_write_and_engineer_cannot_delete(client, user_a):
    org_id = user_a["organisations"][0]["id"]
    register(client, "v@example.com")
    register(client, "e@example.com")
    # Invite both into org A.
    for email, role in (("v@example.com", "viewer"), ("e@example.com", "engineer")):
        r = client.post(f"/api/v1/organisations/{org_id}/memberships", json={"email": email, "role": role},
                        headers=auth_headers(user_a["access_token"]))
        assert r.status_code == 201, r.text
    v_tok = client.post("/api/v1/auth/login", json={"email": "v@example.com", "password": "Password123!"}).json()["access_token"]
    e_tok = client.post("/api/v1/auth/login", json={"email": "e@example.com", "password": "Password123!"}).json()["access_token"]
    # T-08: viewer write -> 403.
    assert client.post("/api/v1/projects", json={"name": "Nope"}, headers=auth_headers(v_tok)).status_code == 403
    # T-09: engineer can create but cannot delete a project.
    proj = _project(client, e_tok, name="Eng Project")
    assert client.delete(f"/api/v1/projects/{proj['id']}", headers=auth_headers(e_tok)).status_code == 403
    assert client.get(f"/api/v1/projects/{proj['id']}", headers=auth_headers(e_tok)).status_code == 200
    # Viewer can read.
    assert client.get(f"/api/v1/projects/{proj['id']}", headers=auth_headers(v_tok)).status_code == 200


def test_same_user_different_roles_per_org(client, user_a, user_b):
    # T-10: user_b is owner in org B; invite them to org A as viewer.
    org_a_id = user_a["organisations"][0]["id"]
    r = client.post(f"/api/v1/organisations/{org_a_id}/memberships",
                    json={"email": "owner-b@example.com", "role": "viewer"},
                    headers=auth_headers(user_a["access_token"]))
    assert r.status_code == 201, r.text
    tok_b = user_b["access_token"]
    # As viewer in A: cannot create a project in A...
    assert client.post("/api/v1/projects", json={"name": "X"}, headers=auth_headers(tok_b, org_a_id)).status_code == 403
    # ...but as owner in B: can.
    assert client.post("/api/v1/projects", json={"name": "Y"}, headers=auth_headers(tok_b)).status_code == 201
