"""Phase 4 HVAC tests (API_SPECIFICATION §20).

Covers: profile CRUD, template list, template apply (creates the full
starter set in one transaction, template-derived labels, SDS draft),
apply rollback on a tag clash, and T-14 isolation.
"""
from tests.conftest import auth_headers, make_chain, make_project


def _create_profile(client, tok, project_id, **overrides):
    body = {"name": "AHU-01 supply setpoint", "profile_type": "setpoint",
            "settings": {"supply_air_temperature_c": 22.0}}
    body.update(overrides)
    r = client.post(f"/api/v1/projects/{project_id}/hvac-profiles",
                    json=body, headers=auth_headers(tok))
    assert r.status_code == 201, r.text
    return r.json()


def test_hvac_profile_crud(client, user_a):
    tok = user_a["access_token"]
    project = make_project(client, tok)
    chain = make_chain(client, tok, project["id"])
    profile = _create_profile(client, tok, project["id"],
                              system_id=chain["system"]["id"],
                              equipment_id=chain["equipment"]["id"])
    assert profile["profile_type"] == "setpoint"
    assert profile["settings"]["supply_air_temperature_c"] == 22.0
    # Invalid profile_type → 400; unknown system → 404.
    r = client.post(f"/api/v1/projects/{project['id']}/hvac-profiles",
                    json={"name": "x", "profile_type": "curve", "settings": {}},
                    headers=auth_headers(tok))
    assert r.status_code == 400
    r = client.post(f"/api/v1/projects/{project['id']}/hvac-profiles",
                    json={"name": "x", "profile_type": "setpoint", "settings": {},
                          "system_id": "00000000-0000-0000-0000-000000000000"},
                    headers=auth_headers(tok))
    assert r.status_code == 404
    # Filters + PATCH + soft-delete.
    listing = client.get(
        f"/api/v1/projects/{project['id']}/hvac-profiles?profile_type=setpoint",
        headers=auth_headers(tok)).json()
    assert listing["total_items"] == 1
    r = client.patch(f"/api/v1/hvac-profiles/{profile['id']}",
                     json={"settings": {"supply_air_temperature_c": 21.5}},
                     headers=auth_headers(tok))
    assert r.status_code == 200
    assert r.json()["settings"]["supply_air_temperature_c"] == 21.5
    r = client.delete(f"/api/v1/hvac-profiles/{profile['id']}", headers=auth_headers(tok))
    assert r.status_code == 204
    assert client.get(f"/api/v1/hvac-profiles/{profile['id']}",
                      headers=auth_headers(tok)).status_code == 404


def test_hvac_templates_list(client, user_a):
    tok = user_a["access_token"]
    project = make_project(client, tok)
    r = client.get(f"/api/v1/projects/{project['id']}/hvac-templates",
                   headers=auth_headers(tok))
    assert r.status_code == 200, r.text
    templates = {t["key"]: t for t in r.json()}
    assert {"ahu", "fcu", "vav", "chiller_plant", "pump_set"} <= set(templates)
    ahu = templates["ahu"]
    assert ahu["system_type"] == "hvac"
    assert ahu["equipment"] and ahu["io_points"] and ahu["sequence_outline"]
    assert any(p["point_type"] == "AI" for p in ahu["io_points"])


def test_hvac_template_apply_ahu_creates_starter_set(client, user_a):
    tok = user_a["access_token"]
    project = make_project(client, tok)
    r = client.post(f"/api/v1/projects/{project['id']}/hvac-templates/ahu/apply",
                    json={}, headers=auth_headers(tok))
    assert r.status_code == 201, r.text
    result = r.json()
    assert result["system_id"]
    assert len(result["equipment_ids"]) == 2
    assert len(result["io_point_ids"]) == 9
    assert len(result["profile_ids"]) == 3
    assert result["control_sequence_id"]
    # System is template-derived.
    system = client.get(f"/api/v1/systems/{result['system_id']}",
                        headers=auth_headers(tok)).json()
    assert system["name"] == "Air Handling Unit (AHU) System"
    assert system["metadata"]["template_key"] == "ahu"
    # Equipment is template-derived, tags use the default prefix.
    equipment = client.get(
        f"/api/v1/projects/{project['id']}/equipment?system_id={result['system_id']}",
        headers=auth_headers(tok)).json()
    tags = sorted(e["tag"] for e in equipment["items"])
    assert tags == ["AHU-01", "AHU-01-SF"]
    assert all(e["metadata"]["template_key"] == "ahu" for e in equipment["items"])
    # IO points carry the template tags and link to the system/equipment.
    points = client.get(
        f"/api/v1/projects/{project['id']}/io-points?search=AHU-01",
        headers=auth_headers(tok)).json()
    assert points["total_items"] == 9
    assert all(p["system_id"] == result["system_id"] for p in points["items"])
    assert all(p["metadata"]["template_key"] == "ahu" for p in points["items"])
    # Profiles link to the system.
    profiles = client.get(
        f"/api/v1/projects/{project['id']}/hvac-profiles?system_id={result['system_id']}",
        headers=auth_headers(tok)).json()
    assert profiles["total_items"] == 3
    assert {p["profile_type"] for p in profiles["items"]} == {
        "setpoint", "schedule", "operating_mode"}
    # The control sequence is an SDS DRAFT, template-derived.
    seq = client.get(f"/api/v1/control-sequences/{result['control_sequence_id']}",
                     headers=auth_headers(tok)).json()
    assert seq["sequence_type"] == "sds" and seq["status"] == "draft"
    assert seq["version"] == 1
    assert "HVAC template 'ahu'" in seq["content"]
    assert "supply air temperature setpoint" in seq["content"].lower()


def test_hvac_template_apply_with_prefix_and_rollback(client, user_a):
    tok = user_a["access_token"]
    project = make_project(client, tok)
    # Custom prefix + system name.
    r = client.post(f"/api/v1/projects/{project['id']}/hvac-templates/fcu/apply",
                    json={"name_prefix": "FCU-101", "system_name": "Level 3 FCUs"},
                    headers=auth_headers(tok))
    assert r.status_code == 201, r.text
    assert len(r.json()["io_point_ids"]) == 6
    points = client.get(
        f"/api/v1/projects/{project['id']}/io-points?search=FCU-101",
        headers=auth_headers(tok)).json()
    assert points["total_items"] == 6
    # Applying the same template with the same prefix again clashes on
    # IO-point tags → 409, and NOTHING is created (transactional).
    r = client.post(f"/api/v1/projects/{project['id']}/hvac-templates/fcu/apply",
                    json={"name_prefix": "FCU-101"},
                    headers=auth_headers(tok))
    assert r.status_code == 409
    systems = client.get(f"/api/v1/projects/{project['id']}/systems?search=Level 3",
                         headers=auth_headers(tok)).json()
    assert systems["total_items"] == 1  # the failed apply created no second system
    # Unknown template → 404.
    r = client.post(f"/api/v1/projects/{project['id']}/hvac-templates/nope/apply",
                    json={}, headers=auth_headers(tok))
    assert r.status_code == 404


def test_hvac_cross_org_404(client, user_a, user_b):
    tok_a = user_a["access_token"]
    tok_b = user_b["access_token"]
    project = make_project(client, tok_a)
    profile = _create_profile(client, tok_a, project["id"])
    for url in (f"/api/v1/projects/{project['id']}/hvac-profiles",
                f"/api/v1/projects/{project['id']}/hvac-templates",
                f"/api/v1/hvac-profiles/{profile['id']}"):
        assert client.get(url, headers=auth_headers(tok_b)).status_code == 404
    assert client.post(f"/api/v1/projects/{project['id']}/hvac-templates/ahu/apply",
                       json={}, headers=auth_headers(tok_b)).status_code == 404
