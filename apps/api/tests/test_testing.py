"""Phase 4 testing tests (API_SPECIFICATION §19).

Covers: test case CRUD + link tables, reference uniqueness per
type, execution lifecycle with step_results, sign-off rules
(passed-only, once per role, 409 on repeat), execution immutability
(no PATCH route), latest_execution summary, and T-14 isolation.
"""
from tests.conftest import auth_headers, make_chain, make_project


def _create_case(client, tok, project_id, test_type="fat", reference="FAT-001", **overrides):
    body = {"test_type": test_type, "reference": reference, "title": "AHU-01 FAT",
            "description": "Factory acceptance test for AHU-01",
            "preconditions": "AHU installed and powered.",
            "steps": [{"step": 1, "action": "Start the fan", "expected": "Fan runs"},
                      {"step": 2, "action": "Check SAT", "expected": "22°C ±1°C"}],
            "expected_result": "AHU maintains setpoint."}
    body.update(overrides)
    r = client.post(f"/api/v1/projects/{project_id}/test-cases",
                    json=body, headers=auth_headers(tok))
    assert r.status_code == 201, r.text
    return r.json()


def _create_execution(client, tok, project_id, case_id, status="passed", **overrides):
    body = {"status": status,
            "step_results": [{"step": 1, "result": "pass"},
                             {"step": 2, "result": "pass", "notes": "22.1°C"}],
            "result_notes": "All steps passed."}
    body.update(overrides)
    r = client.post(f"/api/v1/projects/{project_id}/test-cases/{case_id}/executions",
                    json=body, headers=auth_headers(tok))
    assert r.status_code == 201, r.text
    return r.json()


# ------------------------------------------------------- test cases: CRUD
def test_test_case_crud_and_links(client, user_a):
    tok = user_a["access_token"]
    project = make_project(client, tok)
    chain = make_chain(client, tok, project["id"])
    # Requirement + IO point to link.
    r = client.post(f"/api/v1/projects/{project['id']}/requirements",
                    json={"reference": "REQ-001", "title": "AHU shall maintain 22°C"},
                    headers=auth_headers(tok))
    assert r.status_code == 201, r.text
    req = r.json()
    r = client.post(f"/api/v1/projects/{project['id']}/io-points",
                    json={"name": "SAT", "tag": "AHU-01-SAT", "point_type": "AI",
                          "signal_type": "AI", "engineering_unit": "°C"},
                    headers=auth_headers(tok))
    assert r.status_code == 201, r.text
    point = r.json()
    case = _create_case(client, tok, project["id"],
                        requirement_ids=[req["id"]], io_point_ids=[point["id"]])
    assert case["status"] == "draft"
    assert case["requirement_ids"] == [req["id"]]
    assert case["io_point_ids"] == [point["id"]]
    assert case["latest_execution"] is None
    # Same reference for a different test_type is allowed; same type → 409.
    _create_case(client, tok, project["id"], test_type="sat", reference="FAT-001")
    r = client.post(f"/api/v1/projects/{project['id']}/test-cases",
                    json={"test_type": "fat", "reference": "FAT-001", "title": "Dup",
                          "steps": []}, headers=auth_headers(tok))
    assert r.status_code == 409
    # Unknown test_type / bad step shape → 400.
    r = client.post(f"/api/v1/projects/{project['id']}/test-cases",
                    json={"test_type": "uat", "reference": "UAT-001", "title": "x",
                          "steps": []}, headers=auth_headers(tok))
    assert r.status_code == 400
    r = client.post(f"/api/v1/projects/{project['id']}/test-cases",
                    json={"test_type": "fat", "reference": "FAT-002", "title": "x",
                          "steps": [{"step": "one", "action": "x"}]},
                    headers=auth_headers(tok))
    assert r.status_code == 400
    # Filters + PATCH + soft-delete.
    listing = client.get(f"/api/v1/projects/{project['id']}/test-cases?test_type=fat",
                         headers=auth_headers(tok)).json()
    assert listing["total_items"] == 1
    r = client.patch(f"/api/v1/projects/{project['id']}/test-cases/{case['id']}",
                     json={"status": "ready"}, headers=auth_headers(tok))
    assert r.status_code == 200 and r.json()["status"] == "ready"
    r = client.delete(f"/api/v1/projects/{project['id']}/test-cases/{case['id']}",
                      headers=auth_headers(tok))
    assert r.status_code == 204
    assert client.get(f"/api/v1/projects/{project['id']}/test-cases/{case['id']}",
                      headers=auth_headers(tok)).status_code == 404


def test_test_case_rejects_unknown_links(client, user_a):
    tok = user_a["access_token"]
    project = make_project(client, tok)
    r = client.post(f"/api/v1/projects/{project['id']}/test-cases",
                    json={"test_type": "fat", "reference": "FAT-001", "title": "Bad links",
                          "steps": [],
                          "requirement_ids": ["00000000-0000-0000-0000-000000000000"]},
                    headers=auth_headers(tok))
    assert r.status_code == 400
    r = client.post(f"/api/v1/projects/{project['id']}/test-cases",
                    json={"test_type": "fat", "reference": "FAT-001", "title": "Bad links",
                          "steps": [],
                          "io_point_ids": ["00000000-0000-0000-0000-000000000000"]},
                    headers=auth_headers(tok))
    assert r.status_code == 400


# ------------------------------------------------------------ executions
def test_execution_lifecycle_step_results_and_sign_off(client, user_a):
    tok = user_a["access_token"]
    project = make_project(client, tok)
    case = _create_case(client, tok, project["id"])
    execution = _create_execution(client, tok, project["id"], case["id"])
    assert execution["status"] == "passed"
    assert execution["executed_by"] == user_a["user"]["id"]
    assert execution["step_results"] == [
        {"step": 1, "result": "pass", "notes": None},
        {"step": 2, "result": "pass", "notes": "22.1°C"},
    ]
    assert execution["witnessed_by"] is None and execution["approved_by"] is None
    # Test-case GET carries the latest execution summary.
    got = client.get(f"/api/v1/projects/{project['id']}/test-cases/{case['id']}",
                     headers=auth_headers(tok)).json()
    assert got["latest_execution"]["id"] == execution["id"]
    assert got["latest_execution"]["status"] == "passed"
    assert got["latest_execution"]["executed_by"] == user_a["user"]["id"]
    assert got["latest_execution"]["executed_at"]
    # Sign off as witness, then as approver.
    url = (f"/api/v1/projects/{project['id']}/test-cases/{case['id']}"
           f"/executions/{execution['id']}/sign-off")
    r = client.post(url, json={"role": "witness"}, headers=auth_headers(tok))
    assert r.status_code == 200, r.text
    assert r.json()["witnessed_by"] == user_a["user"]["id"]
    assert r.json()["witnessed_at"]
    # Second witness sign-off → 409.
    r = client.post(url, json={"role": "witness"}, headers=auth_headers(tok))
    assert r.status_code == 409
    r = client.post(url, json={"role": "approver"}, headers=auth_headers(tok))
    assert r.status_code == 200
    assert r.json()["approved_by"] == user_a["user"]["id"]
    assert r.json()["approved_at"]
    r = client.post(url, json={"role": "approver"}, headers=auth_headers(tok))
    assert r.status_code == 409
    # Invalid role → 400.
    r = client.post(url, json={"role": "tester"}, headers=auth_headers(tok))
    assert r.status_code == 400


def test_sign_off_requires_passed_execution(client, user_a):
    tok = user_a["access_token"]
    project = make_project(client, tok)
    case = _create_case(client, tok, project["id"])
    execution = _create_execution(client, tok, project["id"], case["id"], status="failed")
    url = (f"/api/v1/projects/{project['id']}/test-cases/{case['id']}"
           f"/executions/{execution['id']}/sign-off")
    r = client.post(url, json={"role": "witness"}, headers=auth_headers(tok))
    assert r.status_code == 422
    assert r.json()["error"]["code"] == "validation_error"


def test_execution_is_immutable_no_patch_route(client, user_a):
    tok = user_a["access_token"]
    project = make_project(client, tok)
    case = _create_case(client, tok, project["id"])
    execution = _create_execution(client, tok, project["id"], case["id"])
    base = (f"/api/v1/projects/{project['id']}/test-cases/{case['id']}"
            f"/executions/{execution['id']}")
    r = client.patch(base, json={"status": "failed"}, headers=auth_headers(tok))
    assert r.status_code == 405
    r = client.delete(base, headers=auth_headers(tok))
    assert r.status_code == 405
    # The execution is unchanged.
    got = client.get(base, headers=auth_headers(tok)).json()
    assert got["status"] == "passed"


def test_execution_list_cursor_pagination(client, user_a):
    tok = user_a["access_token"]
    project = make_project(client, tok)
    case = _create_case(client, tok, project["id"])
    ids = [_create_execution(client, tok, project["id"], case["id"], status="passed")["id"]
           for _ in range(3)]
    url = f"/api/v1/projects/{project['id']}/test-cases/{case['id']}/executions"
    page1 = client.get(f"{url}?limit=2", headers=auth_headers(tok)).json()
    assert len(page1["items"]) == 2
    assert page1["next_cursor"]
    assert page1["items"][0]["id"] == ids[-1]  # newest first
    page2 = client.get(f"{url}?limit=2&cursor={page1['next_cursor']}",
                       headers=auth_headers(tok)).json()
    assert len(page2["items"]) == 1
    assert page2["next_cursor"] is None
    assert page2["items"][0]["id"] == ids[0]
    # Status filter.
    failed = client.get(f"{url}?status=failed", headers=auth_headers(tok)).json()
    assert failed["items"] == []


def test_test_cases_cross_org_404(client, user_a, user_b):
    tok_a = user_a["access_token"]
    tok_b = user_b["access_token"]
    project = make_project(client, tok_a)
    case = _create_case(client, tok_a, project["id"])
    execution = _create_execution(client, tok_a, project["id"], case["id"])
    for url in (f"/api/v1/projects/{project['id']}/test-cases",
                f"/api/v1/projects/{project['id']}/test-cases/{case['id']}",
                f"/api/v1/projects/{project['id']}/test-cases/{case['id']}/executions",
                f"/api/v1/projects/{project['id']}/test-cases/{case['id']}/executions/{execution['id']}"):
        assert client.get(url, headers=auth_headers(tok_b)).status_code == 404
    assert client.post(f"/api/v1/projects/{project['id']}/test-cases",
                       json={"test_type": "fat", "reference": "FAT-002", "title": "x",
                             "steps": []}, headers=auth_headers(tok_b)).status_code == 404
    assert client.post(
        f"/api/v1/projects/{project['id']}/test-cases/{case['id']}/executions",
        json={"status": "passed"}, headers=auth_headers(tok_b)).status_code == 404
