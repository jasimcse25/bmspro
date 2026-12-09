from tests.conftest import headers


def test_organisations_crud(client):
    r = client.get("/api/v1/organisations")
    assert r.status_code == 200
    assert isinstance(r.json(), list)


def test_missing_org_header_is_400(client):
    assert client.get("/api/v1/projects").status_code == 400


def test_invalid_org_header_is_400(client):
    assert client.get("/api/v1/projects", headers={"X-Organisation-Id": "not-a-uuid"}).status_code == 400


def test_projects_crud_and_tenant_isolation(client, org, org_b):
    # create in org A
    r = client.post("/api/v1/projects", json={"name": "Tower A BMS"}, headers=headers(org["id"]))
    assert r.status_code == 201, r.text
    project = r.json()
    assert project["organisation_id"] == org["id"]

    # org B cannot see it (list empty, direct GET 404)
    assert client.get("/api/v1/projects", headers=headers(org_b["id"])).json() == []
    assert client.get(f"/api/v1/projects/{project['id']}", headers=headers(org_b["id"])).status_code == 404
    assert client.patch(f"/api/v1/projects/{project['id']}", json={"name": "Hijacked"},
                        headers=headers(org_b["id"])).status_code == 404
    assert client.delete(f"/api/v1/projects/{project['id']}", headers=headers(org_b["id"])).status_code == 404

    # org A can read/update it
    assert client.get(f"/api/v1/projects/{project['id']}", headers=headers(org["id"])).status_code == 200
    r = client.patch(f"/api/v1/projects/{project['id']}", json={"status": "paused"}, headers=headers(org["id"]))
    assert r.json()["status"] == "paused"

    # IO points: create under the project, tenant-isolated too
    r = client.post(f"/api/v1/projects/{project['id']}/io-points",
                    json={"name": "AHU-1 Temp", "point_type": "analog_input", "unit": "°C"},
                    headers=headers(org["id"]))
    assert r.status_code == 201, r.text
    point = r.json()
    assert client.get(f"/api/v1/io-points/{point['id']}", headers=headers(org_b["id"])).status_code == 404
    assert client.get("/api/v1/io-points", headers=headers(org_b["id"])).json() == []
    assert len(client.get(f"/api/v1/projects/{project['id']}/io-points", headers=headers(org["id"])).json()) == 1

    # org A deletes point + project
    assert client.delete(f"/api/v1/io-points/{point['id']}", headers=headers(org["id"])).status_code == 204
    assert client.delete(f"/api/v1/projects/{project['id']}", headers=headers(org["id"])).status_code == 204
    assert client.get(f"/api/v1/projects/{project['id']}", headers=headers(org["id"])).status_code == 404
