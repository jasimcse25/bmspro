"""Phase 5 backend tests (API_SPECIFICATION §§22–28).

Covers: Siemens/Desigo CRUD + CSV import per-row errors + validate
+ export + no-live-network AST scan; graphics binding validation;
alarms state machine + history from audit; trends JSON + CSV ingest
(upsert), cursor pagination, analyse maths (fixture with known
min/max/mean + a gap + an anomaly); QA/QC lifecycle + reference
409 + comments; handover readiness + sign-off + manifest;
explain-issue resolving a real QA/QC issue; cross-org 404 +
unauthenticated 401 for every new resource type.
"""
import io
import pathlib

from tests.conftest import auth_headers, make_chain, make_project
from tests.fakes import FakeProvider, install_fake_service

SIEMENS_CSV = """reference,title,item_type,io_point_tag,equipment_tag,source
SI-001,Supply temp,datapoint,AHU-01-SAT,AHU-01,imported file
SI-002,Bad point,datapoint,NO-SUCH-TAG,,imported file
SI-003,Bad type,mystery,,,
,No reference,datapoint,,,
"""


def _io_point(client, tok, project_id, tag="AHU-01-SAT"):
    r = client.post(f"/api/v1/projects/{project_id}/io-points",
                    json={"name": "SAT", "tag": tag, "point_type": "AI",
                          "signal_type": "AI", "engineering_unit": "°C"},
                    headers=auth_headers(tok))
    assert r.status_code == 201, r.text
    return r.json()


def _upload_doc(client, tok, project_id):
    files = {"file": ("spec.pdf", io.BytesIO(b"%PDF-1.4 handover doc"), "application/pdf")}
    r = client.post("/api/v1/documents", files=files,
                    data={"project_id": project_id, "name": "Handover Spec"},
                    headers=auth_headers(tok))
    assert r.status_code == 201, r.text
    return r.json()


# ------------------------------------------------------- Siemens / Desigo
def test_siemens_crud_and_cross_org(client, user_a, user_b):
    tok = user_a["access_token"]
    tok_b = user_b["access_token"]
    project = make_project(client, tok)
    chain = make_chain(client, tok, project["id"])
    point = _io_point(client, tok, project["id"])
    base = f"/api/v1/projects/{project['id']}/siemens-items"
    body = {"reference": "SI-001", "title": "Supply temp", "item_type": "datapoint",
            "io_point_id": point["id"], "equipment_id": chain["equipment"]["id"],
            "source": "manual"}
    r = client.post(base, json=body, headers=auth_headers(tok))
    assert r.status_code == 201, r.text
    item = r.json()
    assert item["source"] == "manual"
    # Bad item_type / cross-project io point → 400.
    assert client.post(base, json={**body, "reference": "SI-002", "item_type": "mystery"},
                       headers=auth_headers(tok)).status_code == 400
    assert client.post(base, json={**body, "reference": "SI-003",
                                   "io_point_id": "00000000-0000-0000-0000-000000000000"},
                       headers=auth_headers(tok)).status_code == 400
    # List + get + PATCH + soft-delete.
    listing = client.get(base, headers=auth_headers(tok)).json()
    assert listing["total_items"] == 1 and listing["items"][0]["reference"] == "SI-001"
    r = client.patch(f"/api/v1/siemens-items/{item['id']}",
                     json={"title": "Supply air temp"}, headers=auth_headers(tok))
    assert r.status_code == 200 and r.json()["title"] == "Supply air temp"
    # Cross-org 404 + unauthenticated 401.
    assert client.get(f"/api/v1/siemens-items/{item['id']}",
                      headers=auth_headers(tok_b)).status_code == 404
    assert client.get(f"/api/v1/siemens-items/{item['id']}").status_code == 401
    assert client.get(base, headers=auth_headers(tok_b)).status_code == 404
    assert client.patch(f"/api/v1/siemens-items/{item['id']}", json={"title": "x"},
                        headers=auth_headers(tok_b)).status_code == 404
    r = client.delete(f"/api/v1/siemens-items/{item['id']}", headers=auth_headers(tok))
    assert r.status_code == 204
    assert client.get(f"/api/v1/siemens-items/{item['id']}",
                      headers=auth_headers(tok)).status_code == 404


def test_siemens_csv_import_validate_export(client, user_a):
    tok = user_a["access_token"]
    project = make_project(client, tok)
    chain = make_chain(client, tok, project["id"])
    _io_point(client, tok, project["id"])
    base = f"/api/v1/projects/{project['id']}/siemens-items"
    # JSON validate: unknown tag, unknown type, missing reference.
    r = client.post(f"{base}/validate",
                    json={"rows": [{"reference": "SI-001", "item_type": "datapoint",
                                    "io_point_tag": "AHU-01-SAT", "equipment_tag": "AHU-01"},
                                   {"reference": "SI-002", "item_type": "datapoint",
                                    "io_point_tag": "NO-SUCH-TAG"},
                                   {"reference": "SI-003", "item_type": "mystery"},
                                   {"item_type": "datapoint"}]},
                    headers=auth_headers(tok))
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["total_rows"] == 4 and body["rows_with_issues"] == 3
    assert [i["row"] for i in body["issues"]] == [2, 3, 4]
    # CSV import: 1 created, 3 failed (file rows are 1-based lines).
    r = client.post(f"{base}/import",
                    files={"file": ("siemens.csv", io.BytesIO(SIEMENS_CSV.encode()), "text/csv")},
                    headers=auth_headers(tok))
    assert r.status_code == 200, r.text
    summary = r.json()
    assert summary["created"] == 1 and summary["skipped"] == 0
    assert [e["row"] for e in summary["errors"]] == [3, 4, 5]
    assert "NO-SUCH-TAG" in str(summary["errors"])
    # Export contains only the created row.
    r = client.get(f"{base}/export", headers=auth_headers(tok))
    assert r.status_code == 200
    lines = [ln for ln in r.text.strip().splitlines() if ln]
    assert lines[0].startswith("reference,title,item_type")
    assert len(lines) == 2 and "SI-001" in r.text


def test_desigo_crud_and_cross_org(client, user_a, user_b):
    tok = user_a["access_token"]
    project = make_project(client, tok)
    base = f"/api/v1/projects/{project['id']}/desigo-items"
    r = client.post(base, json={"reference": "DE-001", "title": "Graphic",
                                "item_type": "graphic"}, headers=auth_headers(tok))
    assert r.status_code == 201, r.text
    item = r.json()
    assert client.post(base, json={"reference": "DE-002", "item_type": "program"},
                       headers=auth_headers(tok)).status_code == 400  # not a Desigo type
    assert client.get(f"/api/v1/desigo-items/{item['id']}",
                      headers=auth_headers(user_b["access_token"])).status_code == 404
    assert client.get(f"/api/v1/desigo-items/{item['id']}").status_code == 401
    assert client.delete(f"/api/v1/desigo-items/{item['id']}",
                         headers=auth_headers(tok)).status_code == 204


def test_no_live_network_client_in_siemens_desigo():
    """Roadmap §7: no Siemens/Desigo copy claims or builds a live
    integration. The workspace modules must not import a socket /
    network client or a Siemens/Desigo library (AST import scan,
    same pattern as Phase 4's protocols test)."""
    import ast

    api_dir = pathlib.Path(__file__).resolve().parents[1]
    files = [
        api_dir / "app" / "api" / "v1" / "siemens.py",
        api_dir / "app" / "api" / "v1" / "desigo.py",
        api_dir / "app" / "core" / "workspace_validation.py",
        api_dir / "app" / "models" / "siemens.py",
    ]
    banned = {"socket", "siemens", "desigo", "pyads", "BAC0", "opcua"}
    for path in files:
        tree = ast.parse(path.read_text())
        for node in ast.walk(tree):
            if isinstance(node, ast.Import):
                for alias in node.names:
                    assert alias.name.split(".")[0] not in banned, (path, alias.name)
            elif isinstance(node, ast.ImportFrom):
                assert (node.module or "").split(".")[0] not in banned, (path, node.module)
            elif isinstance(node, ast.Attribute):
                if isinstance(node.value, ast.Name) and node.value.id == "socket":
                    raise AssertionError(f"{path}: socket attribute use")


def test_no_live_integration_claim_in_workspace_copy():
    """No endpoint description / docstring in the workspace modules
    may claim a live/native Siemens ABT Site or Desigo CC integration
    works."""
    api_dir = pathlib.Path(__file__).resolve().parents[1]
    for name in ("siemens.py", "desigo.py"):
        text = (api_dir / "app" / "api" / "v1" / name).read_text().lower()
        assert "no native siemens" in text or "no native desigo" in text
        assert "live network connection" in text


# ---------------------------------------------------------------- graphics
def test_graphics_binding_validation(client, user_a, user_b):
    tok = user_a["access_token"]
    project = make_project(client, tok)
    point = _io_point(client, tok, project["id"])
    base = f"/api/v1/projects/{project['id']}/graphics"
    definition = {"elements": [
        {"element_id": "e1", "label": "SAT", "x": 10, "y": 20, "io_point_id": point["id"]},
        {"element_id": "e2", "label": "Note", "x": 30, "y": 40}]}
    r = client.post(base, json={"name": "AHU schematic", "graphic_type": "system_schematic",
                                "definition": definition}, headers=auth_headers(tok))
    assert r.status_code == 201, r.text
    graphic = r.json()
    assert graphic["definition"]["elements"][0]["io_point_id"] == point["id"]
    # Unknown io_point_id → 400; duplicate element_id → 400;
    # duplicate io_point binding → 400.
    bad = {"elements": [{"element_id": "e1", "label": "x", "x": 0, "y": 0,
                         "io_point_id": "00000000-0000-0000-0000-000000000000"}]}
    assert client.post(base, json={"name": "bad", "graphic_type": "dashboard",
                                   "definition": bad}, headers=auth_headers(tok)).status_code == 400
    dup_id = {"elements": [{"element_id": "e1", "label": "a", "x": 0, "y": 0},
                            {"element_id": "e1", "label": "b", "x": 1, "y": 1}]}
    assert client.post(base, json={"name": "bad", "graphic_type": "dashboard",
                                   "definition": dup_id}, headers=auth_headers(tok)).status_code == 400
    dup_point = {"elements": [{"element_id": "e1", "label": "a", "x": 0, "y": 0,
                                "io_point_id": point["id"]},
                               {"element_id": "e2", "label": "b", "x": 1, "y": 1,
                                "io_point_id": point["id"]}]}
    assert client.post(base, json={"name": "bad", "graphic_type": "dashboard",
                                   "definition": dup_point}, headers=auth_headers(tok)).status_code == 400
    # PATCH with a bad binding → 400; cross-org 404; unauthenticated 401.
    assert client.patch(f"/api/v1/graphics/{graphic['id']}", json={"definition": bad},
                        headers=auth_headers(tok)).status_code == 400
    assert client.get(f"/api/v1/graphics/{graphic['id']}",
                      headers=auth_headers(user_b["access_token"])).status_code == 404
    assert client.get(f"/api/v1/graphics/{graphic['id']}").status_code == 401
    assert client.delete(f"/api/v1/graphics/{graphic['id']}",
                         headers=auth_headers(tok)).status_code == 204


# ------------------------------------------------------------------ alarms
def test_alarm_state_machine_and_history(client, user_a, user_b):
    tok = user_a["access_token"]
    project = make_project(client, tok)
    point = _io_point(client, tok, project["id"])
    base = f"/api/v1/projects/{project['id']}/alarms"
    r = client.post(base, json={"name": "High SAT", "severity": "critical",
                                "io_point_id": point["id"], "condition": "SAT > 28°C",
                                "threshold_value": 28}, headers=auth_headers(tok))
    assert r.status_code == 201, r.text
    alarm = r.json()
    assert alarm["state"] == "active"
    url = f"{base}/{alarm['id']}"
    # Resolve straight from active is allowed; acknowledge after resolve → 409.
    r = client.post(f"{url}/resolve", headers=auth_headers(tok))
    assert r.status_code == 200 and r.json()["state"] == "resolved"
    assert r.json()["resolved_at"]
    assert client.post(f"{url}/acknowledge", headers=auth_headers(tok)).status_code == 409
    assert client.post(f"{url}/resolve", headers=auth_headers(tok)).status_code == 409
    # Second alarm: acknowledge then resolve; PATCH cannot set state.
    r = client.post(base, json={"name": "Low flow", "severity": "high"},
                    headers=auth_headers(tok))
    alarm2 = r.json()
    url2 = f"{base}/{alarm2['id']}"
    assert client.patch(url2, json={"state": "resolved"},
                        headers=auth_headers(tok)).status_code == 400
    r = client.post(f"{url2}/acknowledge", headers=auth_headers(tok))
    assert r.status_code == 200 and r.json()["state"] == "acknowledged"
    assert r.json()["acknowledged_by"] and r.json()["acknowledged_at"]
    assert client.post(f"{url2}/acknowledge", headers=auth_headers(tok)).status_code == 409
    r = client.post(f"{url2}/resolve", headers=auth_headers(tok))
    assert r.status_code == 200 and r.json()["state"] == "resolved"
    # History (newest first) shows raised → acknowledged → resolved.
    history = client.get(f"{url2}/history", headers=auth_headers(tok)).json()
    events = [e["event"] for e in history["items"]]
    assert events == ["resolved", "acknowledged", "raised"], events
    assert history["items"][0]["to_state"] == "resolved"
    assert history["items"][0]["from_state"] == "acknowledged"
    # Cross-org 404 + unauthenticated 401.
    assert client.get(url2, headers=auth_headers(user_b["access_token"])).status_code == 404
    assert client.get(url2).status_code == 401
    assert client.get(f"{url2}/history",
                      headers=auth_headers(user_b["access_token"])).status_code == 404


# ------------------------------------------------------------------ trends
TREND_SAMPLES = [
    # 10 samples, 60s apart, values 20..29 except one gap and one anomaly.
    {"sampled_at": "2026-12-09T00:00:00Z", "value": 20, "quality": "good"},
    {"sampled_at": "2026-12-09T00:01:00Z", "value": 21, "quality": "good"},
    {"sampled_at": "2026-12-09T00:02:00Z", "value": 22, "quality": "good"},
    {"sampled_at": "2026-12-09T00:03:00Z", "value": 23, "quality": "good"},
    {"sampled_at": "2026-12-09T00:04:00Z", "value": 24, "quality": "good"},
    {"sampled_at": "2026-12-09T00:09:00Z", "value": 25, "quality": "good"},  # 300s gap
    {"sampled_at": "2026-12-09T00:10:00Z", "value": 26, "quality": "good"},
    {"sampled_at": "2026-12-09T00:11:00Z", "value": 27, "quality": "good"},
    {"sampled_at": "2026-12-09T00:12:00Z", "value": 28, "quality": "bad"},
    {"sampled_at": "2026-12-09T00:13:00Z", "value": 100, "quality": "good"},  # anomaly
]


def _trend(client, tok, project_id):
    r = client.post(f"/api/v1/projects/{project_id}/trends",
                    json={"name": "SAT trend", "interval_seconds": 60, "unit": "°C"},
                    headers=auth_headers(tok))
    assert r.status_code == 201, r.text
    return r.json()


def test_trend_ingest_cursor_and_analyse(client, user_a, user_b):
    tok = user_a["access_token"]
    project = make_project(client, tok)
    trend = _trend(client, tok, project["id"])
    base = f"/api/v1/projects/{project['id']}/trends/{trend['id']}"
    # JSON ingest: all 10 samples.
    r = client.post(f"{base}/series", json={"samples": TREND_SAMPLES},
                    headers=auth_headers(tok))
    assert r.status_code == 201, r.text
    assert r.json() == {"created": 10, "updated": 0, "skipped": 0, "errors": []}
    # Duplicate sampled_at → upsert (updates value), not a new row.
    r = client.post(f"{base}/series",
                    json={"samples": [{"sampled_at": "2026-12-09T00:00:00Z",
                                       "value": 20.5, "quality": "suspect"},
                                      {"sampled_at": "not-a-date", "value": 1}]},
                    headers=auth_headers(tok))
    assert r.status_code == 201, r.text
    assert r.json()["created"] == 0 and r.json()["updated"] == 1
    assert len(r.json()["errors"]) == 1
    # CSV ingest: one new sample + one upsert + one bad row.
    csv_body = ("sampled_at,value,quality\n"
                "2026-12-09T00:14:00Z,29,good\n"
                "2026-12-09T00:01:00Z,21.5,good\n"
                "bad-date,5,good\n")
    r = client.post(f"{base}/series",
                    files={"file": ("series.csv", io.BytesIO(csv_body.encode()), "text/csv")},
                    headers=auth_headers(tok))
    assert r.status_code == 201, r.text
    assert r.json()["created"] == 1 and r.json()["updated"] == 1
    assert len(r.json()["errors"]) == 1
    # Cursor pagination, limit 4: 11 rows → 4 + 4 + 3.
    items, cursor = [], None
    for _ in range(3):
        url = f"{base}/series?limit=4" + (f"&cursor={cursor}" if cursor else "")
        page = client.get(url, headers=auth_headers(tok)).json()
        items.extend(page["items"])
        cursor = page["next_cursor"]
    assert len(items) == 11 and cursor is None
    assert items[0]["sampled_at"].startswith("2026-12-09T00:00")
    assert items[0]["value"] == 20.5  # upserted value
    # from/to filter.
    page = client.get(f"{base}/series?from=2026-12-09T00:12:00Z&to=2026-12-09T00:13:00Z",
                      headers=auth_headers(tok)).json()
    assert len(page["items"]) == 2
    # Analyse: values now 20.5, 21.5, 22, 23, 24, 25, 26, 27, 28, 100, 29
    # sum 316 → mean 28.727..., min 20.5, max 100, one 300s gap, one anomaly.
    r = client.post(f"{base}/analyse", headers=auth_headers(tok))
    assert r.status_code == 200, r.text
    analysis = r.json()
    assert analysis["count"] == 11
    assert analysis["min"] == 20.5 and analysis["max"] == 100
    assert abs(analysis["mean"] - 346 / 11) < 1e-6
    assert analysis["bad_quality_count"] == 1
    assert len(analysis["gaps"]) == 1
    assert analysis["gaps"][0]["gap_seconds"] == 300
    assert len(analysis["anomalies"]) == 1
    assert analysis["anomalies"][0]["value"] == 100
    # Stored on the trend + cross-org 404 + unauthenticated 401.
    detail = client.get(base, headers=auth_headers(tok)).json()
    assert detail["analysis_result"]["count"] == 11
    assert client.get(base, headers=auth_headers(user_b["access_token"])).status_code == 404
    assert client.get(base).status_code == 401


# ------------------------------------------------------------------- QA/QC
def _issue(client, tok, project_id, reference="QC-001", **overrides):
    body = {"reference": reference, "title": "Loose wiring on AHU-01",
            "description": "Terminal block screws not torqued.",
            "severity": "major", "category": "wiring"}
    body.update(overrides)
    r = client.post(f"/api/v1/projects/{project_id}/qa-qc-issues",
                    json=body, headers=auth_headers(tok))
    assert r.status_code == 201, r.text
    return r.json()


def test_qa_qc_lifecycle_reference_and_comments(client, user_a, user_b):
    tok = user_a["access_token"]
    project = make_project(client, tok)
    chain = make_chain(client, tok, project["id"])
    point = _io_point(client, tok, project["id"])
    base = f"/api/v1/projects/{project['id']}/qa-qc-issues"
    issue = _issue(client, tok, project["id"],
                   related_io_point_id=point["id"],
                   related_equipment_id=chain["equipment"]["id"],
                   assigned_to=user_a["user"]["id"])
    assert issue["status"] == "open"
    # Duplicate reference → 409; cross-project related id → 400;
    # non-member assignee → 400.
    assert client.post(base, json={"reference": "QC-001", "title": "dup"},
                       headers=auth_headers(tok)).status_code == 409
    assert client.post(base, json={"reference": "QC-002", "title": "x",
                                   "related_io_point_id": "00000000-0000-0000-0000-000000000000"},
                       headers=auth_headers(tok)).status_code == 400
    assert client.post(base, json={"reference": "QC-002", "title": "x",
                                   "assigned_to": user_b["user"]["id"]},
                       headers=auth_headers(tok)).status_code == 400
    url = f"{base}/{issue['id']}"
    # Illegal transition open → resolved → 422; legal path to closed.
    assert client.patch(url, json={"status": "resolved"},
                        headers=auth_headers(tok)).status_code == 422
    r = client.patch(url, json={"status": "in_progress"}, headers=auth_headers(tok))
    assert r.status_code == 200 and r.json()["status"] == "in_progress"
    r = client.patch(url, json={"status": "resolved"}, headers=auth_headers(tok))
    assert r.status_code == 200 and r.json()["resolved_at"]
    r = client.patch(url, json={"status": "verified"}, headers=auth_headers(tok))
    assert r.status_code == 200 and r.json()["verified_at"]
    assert client.patch(url, json={"status": "open"},
                        headers=auth_headers(tok)).status_code == 422
    r = client.patch(url, json={"status": "closed"}, headers=auth_headers(tok))
    assert r.status_code == 200 and r.json()["status"] == "closed"
    assert client.patch(url, json={"status": "open"},
                        headers=auth_headers(tok)).status_code == 422
    # Comments: real mechanism with author + timestamp.
    r = client.post(f"{url}/comments", json={"text": "Torque checked, 2.5 Nm."},
                    headers=auth_headers(tok))
    assert r.status_code == 201, r.text
    comment = r.json()
    assert comment["author_id"] == user_a["user"]["id"] and comment["text"].startswith("Torque")
    comments = client.get(f"{url}/comments", headers=auth_headers(tok)).json()
    assert comments["total_items"] == 1
    # Cross-org 404 + unauthenticated 401.
    assert client.get(url, headers=auth_headers(user_b["access_token"])).status_code == 404
    assert client.get(url).status_code == 401
    assert client.get(f"{url}/comments",
                      headers=auth_headers(user_b["access_token"])).status_code == 404


# ----------------------------------------------------------------- handover
def _case_with_pass(client, tok, project_id):
    r = client.post(f"/api/v1/projects/{project_id}/test-cases",
                    json={"test_type": "fat", "reference": "FAT-001", "title": "AHU FAT",
                          "steps": [{"step": 1, "action": "Start fan"}]},
                    headers=auth_headers(tok))
    assert r.status_code == 201, r.text
    case = r.json()
    r = client.post(f"/api/v1/projects/{project_id}/test-cases/{case['id']}/executions",
                    json={"status": "passed"}, headers=auth_headers(tok))
    assert r.status_code == 201, r.text
    return case


def _hlc(client, tok, project_id, reference="HLC-001", outcome="pass"):
    r = client.post(f"/api/v1/projects/{project_id}/hlc",
                    json={"reference": reference, "title": "Loop check AHU-01",
                          "check_type": "full_loop", "outcome": outcome},
                    headers=auth_headers(tok))
    assert r.status_code == 201, r.text
    return r.json()


def test_handover_readiness_signoff_manifest(client, user_a, user_b):
    tok = user_a["access_token"]
    project = make_project(client, tok)
    doc = _upload_doc(client, tok, project["id"])
    base = f"/api/v1/projects/{project['id']}/handover-packages"
    r = client.post(base, json={"name": "Tower A handover", "document_ids": [doc["id"]],
                                "checklist": [{"item": "O&M manuals delivered", "done": True},
                                              {"item": "Training completed", "done": False}]},
                    headers=auth_headers(tok))
    assert r.status_code == 201, r.text
    package = r.json()
    # Done checklist item was stamped server-side.
    done_item = package["checklist"][0]
    assert done_item["done_by"] == user_a["user"]["id"] and done_item["done_at"]
    assert package["checklist"][1]["done_by"] is None
    url = f"{base}/{package['id']}"
    # Readiness: no test cases / HLC yet and no open QA issues → ready.
    assert package["readiness"]["ready"] is True
    # An open QA issue blocks readiness; closing the loop unblocks it.
    issue = _issue(client, tok, project["id"])
    detail = client.get(url, headers=auth_headers(tok)).json()
    assert detail["readiness"]["ready"] is False
    assert any("QC-001" in m for m in detail["readiness"]["missing"])
    # A test case without a passed execution blocks too.
    _case_with_pass(client, tok, project["id"])  # passed → not blocking
    _hlc(client, tok, project["id"], outcome="fail")  # failing HLC blocks
    detail = client.get(url, headers=auth_headers(tok)).json()
    assert any("HLC-001" in m for m in detail["readiness"]["missing"])
    # Sign-off from draft → 422; from ready → 200; repeat → 409.
    assert client.post(f"{url}/sign-off", json={},
                       headers=auth_headers(tok)).status_code == 422
    for status in ("in_progress", "resolved", "verified", "closed"):
        assert client.patch(f"/api/v1/projects/{project['id']}/qa-qc-issues/{issue['id']}",
                            json={"status": status}, headers=auth_headers(tok)).status_code == 200
    # Fix the HLC outcome to pass (flat /hlc/{id} route, API §18).
    assert client.patch(f"/api/v1/hlc/{_hlc_id(client, tok, project['id'])}",
                        json={"outcome": "pass"}, headers=auth_headers(tok)).status_code == 200
    detail = client.get(url, headers=auth_headers(tok)).json()
    assert detail["readiness"]["ready"] is True, detail["readiness"]
    assert client.patch(url, json={"status": "ready"},
                        headers=auth_headers(tok)).status_code == 200
    r = client.post(f"{url}/sign-off", json={"note": "Signed off by owner."},
                    headers=auth_headers(tok))
    assert r.status_code == 200, r.text
    assert r.json()["status"] == "signed_off"
    assert r.json()["signed_off_by"] == user_a["user"]["id"] and r.json()["signed_off_at"]
    assert client.post(f"{url}/sign-off", json={},
                       headers=auth_headers(tok)).status_code == 409
    # Manifest JSON + CSV.
    manifest = client.get(f"{url}/manifest", headers=auth_headers(tok)).json()
    assert manifest["package"]["name"] == "Tower A handover"
    assert len(manifest["documents"]) == 1
    assert manifest["qa_qc_summary"]["total"] == 1
    assert manifest["test_summary"]["total_cases"] == 1
    assert manifest["test_summary"]["cases_with_passed_execution"] == 1
    assert manifest["hlc_summary"]["passed"] == 1
    r = client.get(f"{url}/manifest.csv", headers=auth_headers(tok))
    assert r.status_code == 200 and "Tower A handover" in r.text
    assert "qa_qc_summary" in r.text
    # Cross-org 404 + unauthenticated 401.
    assert client.get(url, headers=auth_headers(user_b["access_token"])).status_code == 404
    assert client.get(url).status_code == 401


def _hlc_id(client, tok, project_id):
    listing = client.get(f"/api/v1/projects/{project_id}/hlc",
                         headers=auth_headers(tok)).json()
    return listing["items"][0]["id"]


# ------------------------------------------------------------- explain-issue
def test_explain_issue_resolves_real_qa_qc_issue(client, user_a, user_b):
    fake = FakeProvider(name="openai", text="Tighten the terminals and re-test.")
    install_fake_service({"openai": fake})
    tok = user_a["access_token"]
    project = make_project(client, tok)
    issue = _issue(client, tok, project["id"])
    # With a real issue_id, description is optional — the issue's own
    # title/description/severity/status become the session input.
    r = client.post("/api/v1/ai/explain-issue",
                    json={"project_id": project["id"], "issue_id": issue["id"],
                          "authorised_to_send_externally": True},
                    headers=auth_headers(tok))
    assert r.status_code == 202, r.text
    body = r.json()
    assert body["status"] == "completed"
    assert body["unverified"] is True  # advisory, labelled unverified
    # The provider received the resolved issue context, not just the id.
    assert fake.calls, "provider should have been called"
    sent = fake.calls[-1].prompt
    assert "QC-001" in sent and "Loose wiring" in sent and "major" in sent
    # Unknown / cross-org issue id → 404 before any provider call.
    before = len(fake.calls)
    r = client.post("/api/v1/ai/explain-issue",
                    json={"project_id": project["id"],
                          "issue_id": "00000000-0000-0000-0000-000000000000"},
                    headers=auth_headers(tok))
    assert r.status_code == 404
    assert len(fake.calls) == before
    # No issue_id and no description → 400.
    r = client.post("/api/v1/ai/explain-issue",
                    json={"project_id": project["id"]},
                    headers=auth_headers(tok))
    assert r.status_code == 400


def test_viewer_cannot_write_phase5_resources(client, user_a):
    """T-08: a viewer gets 403 on writes for every new resource type."""
    from tests.conftest import register

    tok = user_a["access_token"]
    org_id = user_a["organisations"][0]["id"]
    project = make_project(client, tok)
    register(client, "viewer@example.com")
    r = client.post(f"/api/v1/organisations/{org_id}/memberships",
                    json={"email": "viewer@example.com", "role": "viewer"},
                    headers=auth_headers(tok))
    assert r.status_code == 201, r.text
    viewer_tok = client.post("/api/v1/auth/login",
                             json={"email": "viewer@example.com",
                                   "password": "Password123!"}).json()["access_token"]
    viewer_headers = auth_headers(viewer_tok, org_id)
    pid = project["id"]
    for method, url, body in [
        ("POST", f"/api/v1/projects/{pid}/siemens-items", {"reference": "X", "title": "x"}),
        ("POST", f"/api/v1/projects/{pid}/desigo-items", {"reference": "X", "title": "x"}),
        ("POST", f"/api/v1/projects/{pid}/graphics", {"name": "x", "graphic_type": "dashboard"}),
        ("POST", f"/api/v1/projects/{pid}/alarms", {"name": "x"}),
        ("POST", f"/api/v1/projects/{pid}/trends", {"name": "x"}),
        ("POST", f"/api/v1/projects/{pid}/qa-qc-issues", {"reference": "X", "title": "x"}),
        ("POST", f"/api/v1/projects/{pid}/handover-packages", {"name": "x"}),
    ]:
        r = client.request(method, url, json=body, headers=viewer_headers)
        assert r.status_code == 403, (method, url, r.text)
