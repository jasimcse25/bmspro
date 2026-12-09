"""Phase 2 IO import/export/validation tests."""
import io

from tests.conftest import auth_headers, make_chain, make_project

HEADER = "tag,project_id,project_code,controller_tag,controller_id,equipment_tag,equipment_id,system_tag,signal_type,engineering_unit,description,is_critical\r\n"


def _csv(rows: str) -> bytes:
    return (HEADER + rows).encode("utf-8")


def _import(client, token, data: bytes):
    return client.post("/api/v1/io-points/import",
                       files={"file": ("io.csv", io.BytesIO(data), "text/csv")},
                       headers=auth_headers(token))


def test_template_has_header_row(client, user_a):
    r = client.get("/api/v1/io-points/template", headers=auth_headers(user_a["access_token"]))
    assert r.status_code == 200
    assert r.headers["content-type"].startswith("text/csv")
    lines = r.text.strip().splitlines()
    assert lines[0].startswith("tag,project_id,project_code,controller_tag")
    assert "signal_type" in lines[0] and "is_critical" in lines[0]


def test_valid_import_and_update_in_place(client, user_a):
    tok = user_a["access_token"]
    project = make_project(client, tok, code="RIV-01")
    body = _csv(
        f"T-01,,{project['code']},,,,,,AI,°C,Supply temp,false\r\n"
        f"T-02,,{project['code']},,,,,,DI,,Damper status,true\r\n"
    )
    r = _import(client, tok, body)
    assert r.status_code == 200, r.text
    summary = r.json()
    assert summary == {"imported": 2, "updated": 0, "skipped": 0, "failed": 0, "errors": []}
    # Re-import with a changed description for T-01 -> update in place.
    body = _csv(f"T-01,,{project['code']},,,,,,AI,°C,Supply temp UPDATED,false\r\n")
    r = _import(client, tok, body)
    assert r.json()["updated"] == 1 and r.json()["imported"] == 0
    points = client.get("/api/v1/io-points", headers=auth_headers(tok)).json()
    assert points["total_items"] == 2
    t01 = [p for p in points["items"] if p["tag"] == "T-01"][0]
    assert t01["description"] == "Supply temp UPDATED"


def test_import_reports_per_row_errors_without_failing_file(client, user_a):
    tok = user_a["access_token"]
    project = make_project(client, tok, code="RIV-02")
    chain = make_chain(client, tok, project["id"])
    rows = (
        f"T-10,,{project['code']},,,,,,AI,°C,Good row,false\r\n"
        f",,{project['code']},,,,,,AI,°C,Missing tag,false\r\n"
        f"T-12,,{project['code']},,,,,,XX,°C,Bad signal type,false\r\n"
        f"T-13,,{project['code']},,,,,,AI,furlongs,Bad unit,false\r\n"
        f"T-14,,{project['code']},,,,,,AI,°C,Bad bool,maybe\r\n"
        f"T-15,,{project['code']},NOPE,,,,,,AI,°C,Unknown controller,false\r\n"
        f"T-10,,{project['code']},,,,,,AI,°C,Duplicate tag in file,false\r\n"
        f"T-16,,NOPE-CODE,,,,,,AI,°C,Unknown project,false\r\n"
    )
    r = _import(client, tok, _csv(rows))
    assert r.status_code == 200, r.text
    summary = r.json()
    assert summary["imported"] == 1, summary
    assert summary["failed"] == 7, summary
    assert summary["skipped"] == 0
    by_row = {e["row"]: e for e in summary["errors"]}
    assert by_row[3]["errors"] == ["tag is required"]
    assert any("invalid signal_type 'XX'" in e for e in by_row[4]["errors"])
    assert any("invalid engineering_unit 'furlongs'" in e for e in by_row[5]["errors"])
    assert any("invalid is_critical" in e for e in by_row[6]["errors"])
    assert any("unknown controller 'NOPE'" in e for e in by_row[7]["errors"])
    assert any("duplicate tag 'T-10' within the file" in e for e in by_row[8]["errors"])
    assert any("unknown project_code 'NOPE-CODE'" in e for e in by_row[9]["errors"])
    # Only the valid row was created.
    points = client.get("/api/v1/io-points", headers=auth_headers(tok)).json()
    assert points["total_items"] == 1
    assert points["items"][0]["tag"] == "T-10"


def test_import_resolves_references(client, user_a):
    tok = user_a["access_token"]
    project = make_project(client, tok, code="RIV-03")
    chain = make_chain(client, tok, project["id"])
    ctrl, eq, sys = chain["controller"], chain["equipment"], chain["system"]
    body = _csv(
        f"P-01,,{project['code']},{ctrl['code'] or ctrl['name']},,{eq['tag']},,{sys['name']},AO,kW,Pump cmd,false\r\n"
    )
    r = _import(client, tok, body)
    assert r.status_code == 200, r.text
    assert r.json()["imported"] == 1, r.json()
    point = client.get("/api/v1/io-points", headers=auth_headers(tok)).json()["items"][0]
    assert point["controller_id"] == ctrl["id"]
    assert point["equipment_id"] == eq["id"]
    assert point["system_id"] == sys["id"]


def test_export_is_scoped_to_active_org(client, user_a, user_b):
    tok_a, tok_b = user_a["access_token"], user_b["access_token"]
    project_a = make_project(client, tok_a, code="EXP-A")
    project_b = make_project(client, tok_b, code="EXP-B")
    _import(client, tok_a, _csv(f"A-01,,{project_a['code']},,,,,,AI,°C,A point,false\r\n"))
    _import(client, tok_b, _csv(f"B-01,,{project_b['code']},,,,,,AI,°C,B point,false\r\n"))
    # T-17: org A's export contains only org A's rows.
    r = client.post("/api/v1/io-points/export", json={}, headers=auth_headers(tok_a))
    assert r.status_code == 200
    assert "A-01" in r.text and "B-01" not in r.text
    assert "B point" not in r.text
    # Export filtered to a project, and cross-org project filter -> 404.
    r = client.post("/api/v1/io-points/export", json={"project_id": project_a["id"]}, headers=auth_headers(tok_a))
    assert "A-01" in r.text
    r = client.post("/api/v1/io-points/export", json={"project_id": project_b["id"]}, headers=auth_headers(tok_a))
    assert r.status_code == 404


def test_validate_endpoint_json_rows(client, user_a):
    tok = user_a["access_token"]
    project = make_project(client, tok, code="VAL-01")
    r = client.post("/api/v1/io-points/validate",
                    json={"project_id": project["id"], "rows": [
                        {"tag": "V-01", "signal_type": "AI", "engineering_unit": "°C"},
                        {"tag": "V-02", "signal_type": "ZZ"},
                        {"signal_type": "AI"},
                        {"tag": "V-01", "signal_type": "AI"},
                    ]},
                    headers=auth_headers(tok))
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["total_rows"] == 4
    assert body["rows_with_issues"] == 3
    by_row = {i["row"]: i for i in body["issues"]}
    assert any("invalid signal_type 'ZZ'" in e for e in by_row[2]["errors"])
    assert by_row[3]["errors"] == ["tag is required"]
    assert any("duplicate tag 'V-01' within the file" in e for e in by_row[4]["errors"])
    # A tag that already exists in the DB is reported by /validate.
    client.post(f"/api/v1/projects/{project['id']}/io-points",
                json={"name": "Existing", "tag": "DB-01", "point_type": "AI"}, headers=auth_headers(tok))
    r = client.post("/api/v1/io-points/validate",
                    json={"project_id": project["id"], "rows": [{"tag": "DB-01", "signal_type": "AI"}]},
                    headers=auth_headers(tok))
    assert any("already exists" in e for i in r.json()["issues"] for e in i["errors"])
    # qa may validate but viewer may not.
    from tests.conftest import register
    register(client, "qa-v@example.com")
    client.post(f"/api/v1/organisations/{user_a['organisations'][0]['id']}/memberships",
                json={"email": "qa-v@example.com", "role": "qa"}, headers=auth_headers(tok))
    qa_tok = client.post("/api/v1/auth/login",
                         json={"email": "qa-v@example.com", "password": "Password123!"}).json()["access_token"]
    r = client.post("/api/v1/io-points/validate", json={"rows": []}, headers=auth_headers(qa_tok))
    assert r.status_code == 200
