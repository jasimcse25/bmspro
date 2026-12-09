"""Phase 2 entity CRUD + RBAC + tenant isolation (T-01–T-10 extended to
buildings, systems, equipment, controllers) + dashboard summary."""
from tests.conftest import auth_headers, make_chain, make_project, register


def test_entity_crud_chain(client, user_a):
    tok = user_a["access_token"]
    project = make_project(client, tok)
    pid = project["id"]
    chain = make_chain(client, tok, pid)
    building, system = chain["building"], chain["system"]
    equipment, controller = chain["equipment"], chain["controller"]

    assert building["project_id"] == pid and building["floors"] == 12
    assert system["building_id"] == building["id"]
    assert equipment["system_id"] == system["id"]
    assert controller["system_id"] == system["id"]

    # Lists are envelope-shaped and scoped to the project.
    for coll in ("buildings", "systems", "equipment", "controllers"):
        r = client.get(f"/api/v1/projects/{pid}/{coll}", headers=auth_headers(tok))
        assert r.status_code == 200, r.text
        body = r.json()
        assert body["total_items"] == 1 and len(body["items"]) == 1
        assert body["page"] == 1 and body["total_pages"] == 1

    # Update + soft-delete round trip for a building.
    r = client.patch(f"/api/v1/buildings/{building['id']}", json={"floors": 14}, headers=auth_headers(tok))
    assert r.status_code == 200 and r.json()["floors"] == 14
    assert client.delete(f"/api/v1/buildings/{building['id']}", headers=auth_headers(tok)).status_code == 204
    assert client.get(f"/api/v1/buildings/{building['id']}", headers=auth_headers(tok)).status_code == 404
    assert client.get(f"/api/v1/projects/{pid}/buildings", headers=auth_headers(tok)).json()["total_items"] == 0


def test_entity_parent_validation(client, user_a):
    tok = user_a["access_token"]
    project = make_project(client, tok)
    pid = project["id"]
    h = auth_headers(tok)
    # System under a building from another project -> 404.
    other = make_project(client, tok, name="Other Project", code="OTHER")
    other_building = client.post(f"/api/v1/projects/{other['id']}/buildings",
                                 json={"name": "Elsewhere"}, headers=h).json()
    r = client.post(f"/api/v1/projects/{pid}/systems",
                    json={"name": "Bad", "system_type": "hvac", "building_id": other_building["id"]}, headers=h)
    assert r.status_code == 404
    # Equipment requires a system in the same project.
    r = client.post(f"/api/v1/projects/{pid}/equipment",
                    json={"name": "No System", "equipment_type": "ahu", "system_id": "00000000-0000-0000-0000-000000000000"},
                    headers=h)
    assert r.status_code == 404
    r = client.post(f"/api/v1/projects/{pid}/equipment",
                    json={"name": "No System", "equipment_type": "ahu"}, headers=h)
    assert r.status_code == 400  # system_id is required
    # Controller requires a building or a system.
    r = client.post(f"/api/v1/projects/{pid}/controllers",
                    json={"name": "Orphan", "controller_type": "ddc"}, headers=h)
    assert r.status_code == 400
    # Controller under a system from another project -> 404.
    chain = make_chain(client, tok, other["id"])
    r = client.post(f"/api/v1/projects/{pid}/controllers",
                    json={"name": "Cross", "controller_type": "ddc", "system_id": chain["system"]["id"]}, headers=h)
    assert r.status_code == 404


def test_entity_cross_org_isolation(client, user_a, user_b):
    tok_a, tok_b = user_a["access_token"], user_b["access_token"]
    project = make_project(client, tok_a)
    chain = make_chain(client, tok_a, project["id"])
    h_b = auth_headers(tok_b)
    # T-01: org B lists nothing under org A's project (project itself 404s).
    assert client.get(f"/api/v1/projects/{project['id']}/buildings", headers=h_b).status_code == 404
    # T-02/T-03: direct GET/PATCH/DELETE on org A's entities -> 404.
    for kind, item in (("buildings", chain["building"]), ("systems", chain["system"]),
                       ("equipment", chain["equipment"]), ("controllers", chain["controller"])):
        assert client.get(f"/api/v1/{kind}/{item['id']}", headers=h_b).status_code == 404
        assert client.patch(f"/api/v1/{kind}/{item['id']}", json={"name": "Hijacked"}, headers=h_b).status_code == 404
        assert client.delete(f"/api/v1/{kind}/{item['id']}", headers=h_b).status_code == 404
    # T-04: org B cannot create a child under org A's project.
    assert client.post(f"/api/v1/projects/{project['id']}/buildings",
                       json={"name": "Sneaky"}, headers=h_b).status_code == 404
    # T-06: unauthenticated -> 401 on the new endpoints.
    assert client.get(f"/api/v1/buildings/{chain['building']['id']}").status_code == 401
    assert client.get("/api/v1/dashboard/summary").status_code == 401
    # Entities are unchanged after the cross-org attempts.
    assert client.get(f"/api/v1/buildings/{chain['building']['id']}",
                      headers=auth_headers(tok_a)).status_code == 200


def test_entity_rbac_viewer_and_engineer(client, user_a):
    org_id = user_a["organisations"][0]["id"]
    register(client, "v2@example.com")
    register(client, "e2@example.com")
    for email, role in (("v2@example.com", "viewer"), ("e2@example.com", "engineer")):
        r = client.post(f"/api/v1/organisations/{org_id}/memberships", json={"email": email, "role": role},
                        headers=auth_headers(user_a["access_token"]))
        assert r.status_code == 201, r.text
    v_tok = client.post("/api/v1/auth/login", json={"email": "v2@example.com", "password": "Password123!"}).json()["access_token"]
    e_tok = client.post("/api/v1/auth/login", json={"email": "e2@example.com", "password": "Password123!"}).json()["access_token"]
    project = make_project(client, e_tok)
    # T-08: viewer cannot create; T-09: engineer can create but not delete.
    assert client.post(f"/api/v1/projects/{project['id']}/buildings", json={"name": "Nope"},
                       headers=auth_headers(v_tok)).status_code == 403
    r = client.post(f"/api/v1/projects/{project['id']}/buildings", json={"name": "Eng Building"},
                    headers=auth_headers(e_tok))
    assert r.status_code == 201, r.text
    assert client.delete(f"/api/v1/buildings/{r.json()['id']}", headers=auth_headers(e_tok)).status_code == 403
    assert client.get(f"/api/v1/buildings/{r.json()['id']}", headers=auth_headers(v_tok)).status_code == 200


def test_dashboard_summary_counts_and_activity(client, user_a, user_b):
    tok = user_a["access_token"]
    project = make_project(client, tok)
    chain = make_chain(client, tok, project["id"])
    client.post(f"/api/v1/projects/{project['id']}/io-points",
                json={"name": "Temp", "tag": "T-01", "point_type": "AI"}, headers=auth_headers(tok))
    r = client.get("/api/v1/dashboard/summary", headers=auth_headers(tok))
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["projects_count"] == 1
    assert body["buildings_count"] == 1
    assert body["systems_count"] == 1
    assert body["equipment_count"] == 1
    assert body["controllers_count"] == 1
    assert body["io_points_count"] == 1
    assert body["documents_count"] == 0
    assert isinstance(body["recent_activity"], list) and len(body["recent_activity"]) >= 1
    assert len(body["recent_activity"]) <= 10
    first = body["recent_activity"][0]
    assert {"action", "resource_type", "resource_id", "created_at"} <= set(first)
    # Dashboard is scoped: org B sees only its own activity — its own
    # organisation-creation audit, never org A's records.
    r = client.get("/api/v1/dashboard/summary", headers=auth_headers(user_b["access_token"]))
    assert r.status_code == 200, r.text
    assert r.json()["projects_count"] == 0
    assert r.json()["buildings_count"] == 0
    activity_b = r.json()["recent_activity"]
    assert len(activity_b) == 1
    assert activity_b[0]["action"] == "create" and activity_b[0]["resource_type"] == "organisation"
