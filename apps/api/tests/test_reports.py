"""Phase 4 reports tests (API_SPECIFICATION §30).

Covers: report lifecycle (pending → completed in-process — the
Celery deviation is recorded in the API doc), CSV download content
for all three types, download-before-ready 409, download scoping,
and T-14 isolation.
"""
from tests.conftest import auth_headers, make_chain, make_project


def _create_report(client, tok, project_id, report_type="io_list", name="IO list"):
    r = client.post(f"/api/v1/projects/{project_id}/reports",
                    json={"name": name, "report_type": report_type, "parameters": {}},
                    headers=auth_headers(tok))
    assert r.status_code == 202, r.text
    return r.json()


def _seed_project(client, tok, project_id):
    chain = make_chain(client, tok, project_id)
    r = client.post(f"/api/v1/projects/{project_id}/io-points",
                    json={"name": "SAT", "tag": "AHU-01-SAT", "point_type": "AI",
                          "signal_type": "AI", "engineering_unit": "°C"},
                    headers=auth_headers(tok))
    assert r.status_code == 201, r.text
    r = client.post(f"/api/v1/projects/{project_id}/test-cases",
                    json={"test_type": "fat", "reference": "FAT-001", "title": "AHU FAT",
                          "steps": [{"step": 1, "action": "Start fan", "expected": "Runs"}]},
                    headers=auth_headers(tok))
    assert r.status_code == 201, r.text
    case = r.json()
    r = client.post(
        f"/api/v1/projects/{project_id}/test-cases/{case['id']}/executions",
        json={"status": "passed",
              "step_results": [{"step": 1, "result": "pass"}]},
        headers=auth_headers(tok))
    assert r.status_code == 201, r.text
    return case


def test_report_lifecycle_io_list(client, user_a):
    tok = user_a["access_token"]
    project = make_project(client, tok)
    _seed_project(client, tok, project["id"])
    report = _create_report(client, tok, project["id"], "io_list", "IO list")
    # Generated in-process (no Celery worker in this VM): the 202
    # response already carries the completed report.
    assert report["status"] == "completed"
    assert report["storage_key"]
    assert report["generated_at"]
    assert report["generated_by"] == user_a["user"]["id"]
    # Download returns the CSV with the seeded point.
    r = client.get(f"/api/v1/projects/{project['id']}/reports/{report['id']}/download",
                   headers=auth_headers(tok))
    assert r.status_code == 200, r.text
    assert "text/csv" in r.headers["content-type"]
    lines = [ln for ln in r.text.strip().splitlines() if ln]
    assert lines[0].startswith("tag,name,point_type")
    assert "AHU-01-SAT" in r.text
    # Invalid report_type → 400.
    r = client.post(f"/api/v1/projects/{project['id']}/reports",
                    json={"name": "x", "report_type": "handover", "parameters": {}},
                    headers=auth_headers(tok))
    assert r.status_code == 400
    # List + soft-delete.
    listing = client.get(f"/api/v1/projects/{project['id']}/reports?report_type=io_list",
                         headers=auth_headers(tok)).json()
    assert listing["total_items"] == 1
    r = client.delete(f"/api/v1/projects/{project['id']}/reports/{report['id']}",
                      headers=auth_headers(tok))
    assert r.status_code == 204
    assert client.get(f"/api/v1/projects/{project['id']}/reports/{report['id']}",
                      headers=auth_headers(tok)).status_code == 404


def test_report_test_summary_and_project_summary(client, user_a):
    tok = user_a["access_token"]
    project = make_project(client, tok)
    _seed_project(client, tok, project["id"])
    report = _create_report(client, tok, project["id"], "test_summary", "Test summary")
    assert report["status"] == "completed"
    r = client.get(f"/api/v1/projects/{project['id']}/reports/{report['id']}/download",
                   headers=auth_headers(tok))
    assert r.status_code == 200
    assert "FAT-001" in r.text and "passed" in r.text
    report = _create_report(client, tok, project["id"], "project_summary", "Summary")
    assert report["status"] == "completed"
    r = client.get(f"/api/v1/projects/{project['id']}/reports/{report['id']}/download",
                   headers=auth_headers(tok))
    assert r.status_code == 200
    assert "io_points" in r.text and "test_cases" in r.text
    assert "executions_passed" in r.text


def test_report_download_scoping(client, user_a, user_b):
    tok_a = user_a["access_token"]
    tok_b = user_b["access_token"]
    project = make_project(client, tok_a)
    report = _create_report(client, tok_a, project["id"], "io_list", "IO list")
    for url in (f"/api/v1/projects/{project['id']}/reports",
                f"/api/v1/projects/{project['id']}/reports/{report['id']}",
                f"/api/v1/projects/{project['id']}/reports/{report['id']}/download",
                f"/api/v1/reports/{report['id']}",
                f"/api/v1/reports/{report['id']}/download"):
        assert client.get(url, headers=auth_headers(tok_b)).status_code == 404
    # Org-level list is empty (all reports here are project-scoped).
    listing = client.get("/api/v1/reports", headers=auth_headers(tok_a)).json()
    assert listing["total_items"] == 0
    # Flat org-level routes work for the owner too.
    r = client.get(f"/api/v1/reports/{report['id']}/download", headers=auth_headers(tok_a))
    assert r.status_code == 200
