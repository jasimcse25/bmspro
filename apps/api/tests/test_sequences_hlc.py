"""Phase 3 SDS/SOO + HLC tests (API_SPECIFICATION §§17–18).

Covers: sequence CRUD, versioning (new version on edit of approved
content), approval + supersede, AI drafting (labelled, draft until
approved), HLC CRUD with IO-point links, and T-14 isolation.
"""
from tests.conftest import auth_headers, make_chain, make_project
from tests.fakes import FakeProvider, install_fake_service


def _create_seq(client, tok, project_id, reference="SEQ-AHU-01", **overrides):
    body = {"reference": reference, "title": "AHU-01 Sequence", "sequence_type": "soo",
            "content": "1. Start the fan.\n2. Modulate the damper."}
    body.update(overrides)
    r = client.post(f"/api/v1/projects/{project_id}/control-sequences",
                    json=body, headers=auth_headers(tok))
    assert r.status_code == 201, r.text
    return r.json()


def _create_io_point(client, tok, project_id, tag="T-01"):
    r = client.post(f"/api/v1/projects/{project_id}/io-points",
                    json={"name": f"Point {tag}", "tag": tag, "point_type": "AI",
                          "signal_type": "AI", "engineering_unit": "°C"},
                    headers=auth_headers(tok))
    assert r.status_code == 201, r.text
    return r.json()


# ------------------------------------------------------- sequences: CRUD
def test_sequence_versioning_and_approval(client, user_a):
    tok = user_a["access_token"]
    project = make_project(client, tok)
    seq = _create_seq(client, tok, project["id"])
    assert seq["version"] == 1 and seq["status"] == "draft"
    assert seq["ai_generated"] is False and seq["unverified"] is False
    # Duplicate reference (version 1) is a conflict.
    r = client.post(f"/api/v1/projects/{project['id']}/control-sequences",
                    json={"reference": "SEQ-AHU-01", "title": "Dup", "sequence_type": "sds",
                          "content": "x"}, headers=auth_headers(tok))
    assert r.status_code == 409
    # Draft edit works.
    r = client.patch(f"/api/v1/control-sequences/{seq['id']}",
                     json={"content": "1. Start the fan.\n2. Modulate the damper.\n3. Stop on alarm."},
                     headers=auth_headers(tok))
    assert r.status_code == 200
    # New version copies content, version 2, draft.
    r = client.post(f"/api/v1/control-sequences/{seq['id']}/new-version",
                    headers=auth_headers(tok))
    assert r.status_code == 201, r.text
    v2 = r.json()
    assert v2["version"] == 2 and v2["status"] == "draft"
    assert v2["content"].startswith("1. Start the fan.")
    # Approve v1, then approve v2: v1 becomes superseded.
    r = client.post(f"/api/v1/control-sequences/{seq['id']}/approve",
                    json={"note": "reviewed"}, headers=auth_headers(tok))
    assert r.status_code == 200
    assert r.json()["status"] == "approved"
    assert r.json()["approved_by"] == user_a["user"]["id"]
    assert r.json()["approved_at"]
    r = client.post(f"/api/v1/control-sequences/{v2['id']}/approve",
                    json={}, headers=auth_headers(tok))
    assert r.status_code == 200
    v1 = client.get(f"/api/v1/control-sequences/{seq['id']}", headers=auth_headers(tok)).json()
    assert v1["status"] == "superseded"
    # An approved version cannot be edited in place.
    r = client.patch(f"/api/v1/control-sequences/{v2['id']}",
                     json={"content": "edited"}, headers=auth_headers(tok))
    assert r.status_code == 409
    # Approving an already-approved version is a conflict.
    r = client.post(f"/api/v1/control-sequences/{v2['id']}/approve",
                    json={}, headers=auth_headers(tok))
    assert r.status_code == 409
    # List shows both versions, newest first per reference.
    listing = client.get(f"/api/v1/projects/{project['id']}/control-sequences",
                         headers=auth_headers(tok)).json()
    assert listing["total_items"] == 2


def test_sequence_filters_and_soft_delete(client, user_a):
    tok = user_a["access_token"]
    project = make_project(client, tok)
    _create_seq(client, tok, project["id"], reference="SEQ-AHU-01", sequence_type="soo")
    _create_seq(client, tok, project["id"], reference="SEQ-CHW-01", sequence_type="sds",
                title="CHW-01 Sequence")
    listing = client.get(
        f"/api/v1/projects/{project['id']}/control-sequences?sequence_type=sds",
        headers=auth_headers(tok)).json()
    assert listing["total_items"] == 1
    listing = client.get(
        f"/api/v1/projects/{project['id']}/control-sequences?search=AHU",
        headers=auth_headers(tok)).json()
    assert listing["total_items"] == 1
    seq = listing["items"][0]
    r = client.delete(f"/api/v1/control-sequences/{seq['id']}", headers=auth_headers(tok))
    assert r.status_code == 204
    assert client.get(f"/api/v1/control-sequences/{seq['id']}",
                      headers=auth_headers(tok)).status_code == 404


def test_sequence_draft_with_fake_provider(client, user_a):
    fake = FakeProvider(name="openai",
                        text="1. Start the AHU fan.\n2. Maintain 22°C.\n3. Stop on fire alarm.")
    install_fake_service({"openai": fake})
    tok = user_a["access_token"]
    project = make_project(client, tok)
    r = client.post(f"/api/v1/projects/{project['id']}/control-sequences/draft",
                    json={"reference": "SEQ-AHU-01", "title": "AHU-01 Sequence",
                          "sequence_type": "soo", "authorised_to_send_externally": True},
                    headers=auth_headers(tok))
    assert r.status_code == 202, r.text
    body = r.json()
    assert body["status"] == "completed"
    seq = body["sequence"]
    assert seq["ai_generated"] is True
    assert seq["status"] == "draft"
    assert seq["unverified"] is True
    assert seq["disclaimer"]
    assert "Maintain 22°C" in seq["content"]
    assert seq["ai_session_id"] == body["ai_session_id"]
    # Human approval clears the unverified label.
    r = client.post(f"/api/v1/control-sequences/{seq['id']}/approve",
                    json={"note": "reviewed by engineer"}, headers=auth_headers(tok))
    assert r.status_code == 200
    assert r.json()["unverified"] is False
    assert r.json()["disclaimer"] is None


def test_sequence_draft_no_provider_422(client, user_a):
    tok = user_a["access_token"]
    project = make_project(client, tok)
    r = client.post(f"/api/v1/projects/{project['id']}/control-sequences/draft",
                    json={"reference": "SEQ-AHU-01", "title": "AHU-01", "sequence_type": "soo"},
                    headers=auth_headers(tok))
    assert r.status_code == 422
    assert r.json()["error"]["code"] == "provider_not_configured"


def test_sequence_draft_duplicate_reference_409(client, user_a):
    fake = FakeProvider(name="openai", text="draft")
    install_fake_service({"openai": fake})
    tok = user_a["access_token"]
    project = make_project(client, tok)
    _create_seq(client, tok, project["id"])
    r = client.post(f"/api/v1/projects/{project['id']}/control-sequences/draft",
                    json={"reference": "SEQ-AHU-01", "title": "AHU-01", "sequence_type": "soo",
                          "authorised_to_send_externally": True},
                    headers=auth_headers(tok))
    assert r.status_code == 409
    assert fake.calls == []  # refused before any provider call


# ---------------------------------------------------------------------- HLC
def test_hlc_crud_with_io_links(client, user_a):
    tok = user_a["access_token"]
    project = make_project(client, tok)
    chain = make_chain(client, tok, project["id"])
    seq = _create_seq(client, tok, project["id"], system_id=chain["system"]["id"])
    point = _create_io_point(client, tok, project["id"])
    r = client.post(f"/api/v1/projects/{project['id']}/hlc",
                    json={"reference": "HLC-001", "title": "AHU interlock check",
                          "check_type": "interlock", "control_sequence_id": seq["id"],
                          "io_point_ids": [point["id"]]},
                    headers=auth_headers(tok))
    assert r.status_code == 201, r.text
    hlc = r.json()
    assert hlc["status"] == "open"
    assert hlc["outcome"] == "not_run"  # Hot Loop Check outcome defaults to not_run
    assert hlc["performed_by"] is None and hlc["performed_at"] is None
    assert hlc["io_point_ids"] == [point["id"]]
    # Get includes the linked IO points.
    got = client.get(f"/api/v1/hlc/{hlc['id']}", headers=auth_headers(tok)).json()
    assert got["io_point_ids"] == [point["id"]]
    # Status/result update + link replacement.
    point2 = _create_io_point(client, tok, project["id"], tag="T-02")
    r = client.patch(f"/api/v1/hlc/{hlc['id']}",
                     json={"status": "in_progress", "result": "Interlock verified on site.",
                           "outcome": "pass", "performed_by": user_a["user"]["id"],
                           "performed_at": "2026-12-09T10:00:00Z",
                           "io_point_ids": [point["id"], point2["id"]]},
                     headers=auth_headers(tok))
    assert r.status_code == 200, r.text
    assert r.json()["status"] == "in_progress"
    assert r.json()["result"] == "Interlock verified on site."
    assert r.json()["outcome"] == "pass"
    assert r.json()["performed_by"] == user_a["user"]["id"]
    # SQLite stores naive datetimes, so the response has no "Z" suffix;
    # the date/time value itself must match.
    assert r.json()["performed_at"].startswith("2026-12-09T10:00:00")
    assert sorted(r.json()["io_point_ids"]) == sorted([point["id"], point2["id"]])
    # Filters.
    listing = client.get(f"/api/v1/projects/{project['id']}/hlc?check_type=interlock",
                         headers=auth_headers(tok)).json()
    assert listing["total_items"] == 1
    listing = client.get(
        f"/api/v1/projects/{project['id']}/hlc?control_sequence_id={seq['id']}",
        headers=auth_headers(tok)).json()
    assert listing["total_items"] == 1
    # Soft-delete.
    r = client.delete(f"/api/v1/hlc/{hlc['id']}", headers=auth_headers(tok))
    assert r.status_code == 204
    assert client.get(f"/api/v1/hlc/{hlc['id']}", headers=auth_headers(tok)).status_code == 404


def test_hlc_rejects_unknown_links(client, user_a):
    tok = user_a["access_token"]
    project = make_project(client, tok)
    r = client.post(f"/api/v1/projects/{project['id']}/hlc",
                    json={"reference": "HLC-001", "title": "Bad links",
                          "io_point_ids": ["00000000-0000-0000-0000-000000000000"]},
                    headers=auth_headers(tok))
    assert r.status_code == 400
    r = client.post(f"/api/v1/projects/{project['id']}/hlc",
                    json={"reference": "HLC-001", "title": "Bad sequence",
                          "control_sequence_id": "00000000-0000-0000-0000-000000000000"},
                    headers=auth_headers(tok))
    assert r.status_code == 404
    # Duplicate reference in the project is a conflict.
    r = client.post(f"/api/v1/projects/{project['id']}/hlc",
                    json={"reference": "HLC-001", "title": "First"}, headers=auth_headers(tok))
    assert r.status_code == 201, r.text
    r = client.post(f"/api/v1/projects/{project['id']}/hlc",
                    json={"reference": "HLC-001", "title": "Second"}, headers=auth_headers(tok))
    assert r.status_code == 409


def test_sequences_and_hlc_cross_org_404(client, user_a, user_b):
    tok_a = user_a["access_token"]
    tok_b = user_b["access_token"]
    project = make_project(client, tok_a)
    seq = _create_seq(client, tok_a, project["id"])
    r = client.post(f"/api/v1/projects/{project['id']}/hlc",
                    json={"reference": "HLC-001", "title": "Check"},
                    headers=auth_headers(tok_a))
    hlc = r.json()
    for url in (f"/api/v1/control-sequences/{seq['id']}",
                f"/api/v1/hlc/{hlc['id']}",
                f"/api/v1/projects/{project['id']}/control-sequences",
                f"/api/v1/projects/{project['id']}/hlc"):
        assert client.get(url, headers=auth_headers(tok_b)).status_code == 404
    assert client.patch(f"/api/v1/control-sequences/{seq['id']}",
                        json={"title": "x"}, headers=auth_headers(tok_b)).status_code == 404


# ------------------------------------------- Phase 4: Hot Loop Check revision
def test_hlc_hot_loop_check_revision(client, user_a):
    """Phase 4 (Step 0a): HLC = Hot Loop Check. New check_type allowlist
    (full_loop/input/output/interlock/alarm/other — Phase 3 values
    logic/energy are rejected), outcome + performed_by/performed_at."""
    tok = user_a["access_token"]
    project = make_project(client, tok)
    # Full-loop check with a pass outcome, tester and date.
    r = client.post(f"/api/v1/projects/{project['id']}/hlc",
                    json={"reference": "HLC-001", "title": "AHU-01 hot loop check",
                          "check_type": "full_loop", "outcome": "pass",
                          "performed_by": user_a["user"]["id"],
                          "performed_at": "2026-12-09T10:00:00Z"},
                    headers=auth_headers(tok))
    assert r.status_code == 201, r.text
    hlc = r.json()
    assert hlc["check_type"] == "full_loop"
    assert hlc["outcome"] == "pass"
    assert hlc["performed_by"] == user_a["user"]["id"]
    assert hlc["performed_at"].startswith("2026-12-09T10:00:00")
    # Phase 3 check_type values are no longer accepted.
    for old_type in ("logic", "energy"):
        r = client.post(f"/api/v1/projects/{project['id']}/hlc",
                        json={"reference": f"HLC-{old_type}", "title": "Old type",
                              "check_type": old_type},
                        headers=auth_headers(tok))
        assert r.status_code == 400, (old_type, r.text)
    # Invalid outcome is rejected; unknown tester is rejected.
    r = client.post(f"/api/v1/projects/{project['id']}/hlc",
                    json={"reference": "HLC-002", "title": "Bad outcome", "outcome": "ok"},
                    headers=auth_headers(tok))
    assert r.status_code == 400
    r = client.post(f"/api/v1/projects/{project['id']}/hlc",
                    json={"reference": "HLC-002", "title": "Bad tester",
                          "performed_by": "00000000-0000-0000-0000-000000000000"},
                    headers=auth_headers(tok))
    assert r.status_code == 400
    # Outcome can be updated to partial/fail via PATCH.
    r = client.patch(f"/api/v1/hlc/{hlc['id']}", json={"outcome": "partial"},
                     headers=auth_headers(tok))
    assert r.status_code == 200 and r.json()["outcome"] == "partial"
