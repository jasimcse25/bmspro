"""Phase 3 extraction + requirements tests.

Covers: deterministic local extraction (unit + API), provider-mode
extraction with a labelled fake, invalid provider output (session
fails, nothing stored), no-extractable-text, the requirements CRUD +
verify/reject workflow, advisory-only review, and T-14 isolation.
"""
import io

import pytest

from app.ai.local_extraction import extract_requirements_local, extract_text_from_bytes
from tests.conftest import auth_headers, make_project
from tests.fakes import FakeProvider, install_fake_service

SPEC_TEXT = """# AHU Control Requirements

## 1. Temperature Control
1. The AHU shall maintain 22°C ±1°C in the occupied zones.
2. The supply air temperature setpoint shall be adjustable between 12°C and 18°C.
- The system shall raise an alarm if the zone temperature exceeds 26°C for 15 minutes.

## 2. Safety
1. The AHU shall shut down on fire alarm signal.
2. Freeze protection shall stop the fan and close the outside air damper.
"""

VALID_EXTRACTION = {
    "requirements": [
        {"text": "The AHU shall maintain 22°C ±1°C.", "source_section": "Temperature Control",
         "category": "performance", "confidence": 0.9},
        {"text": "The AHU shall shut down on fire alarm.", "source_section": "Safety",
         "category": "safety", "confidence": 0.8},
    ]
}

VALID_REVIEW = {
    "findings": [
        {"requirement_reference": "REQ-001", "severity": "minor",
         "finding_type": "ambiguity",
         "message": "The tolerance band is stated but the sensor location is not.",
         "suggestion": "State which sensor the tolerance applies to."}
    ]
}


def _upload_txt(client, token, project_id, text, filename="spec.txt"):
    files = {"file": (filename, io.BytesIO(text.encode()), "text/plain")}
    r = client.post("/api/v1/documents", files=files,
                    data={"project_id": project_id, "name": filename},
                    headers=auth_headers(token))
    assert r.status_code == 201, r.text
    return r.json()


def _upload_pdf(client, token, project_id):
    # Genuinely binary bytes (nulls + high bytes): no text parser in
    # Phase 3 can extract text from these.
    binary = b"%PDF-1.4\x00\x01\x02\xff\xfe\x80\x81" * 20
    files = {"file": ("spec.pdf", io.BytesIO(binary), "application/pdf")}
    r = client.post("/api/v1/documents", files=files,
                    data={"project_id": project_id, "name": "spec.pdf"},
                    headers=auth_headers(token))
    assert r.status_code == 201, r.text
    return r.json()


# ------------------------------------------------------- local extraction unit
def test_local_extraction_parses_headings_and_items():
    items = extract_requirements_local(SPEC_TEXT)
    assert len(items) == 5
    texts = [i["text"] for i in items]
    assert "The AHU shall maintain 22°C ±1°C in the occupied zones." in texts
    assert "The AHU shall shut down on fire alarm signal." in texts
    first = items[0]
    assert first["source_section"] == "1. Temperature Control"
    assert first["category"] == "performance"
    assert first["confidence"] == 0.9
    safety = [i for i in items if "fire alarm" in i["text"]][0]
    assert safety["category"] == "safety"


def test_extract_text_from_bytes_rejects_binary():
    assert extract_text_from_bytes(b"hello world", "a.txt") == "hello world"
    assert extract_text_from_bytes(b"\x00\x01\x02\x03" * 50, "a.pdf") is None
    assert extract_text_from_bytes(b"", "a.txt") is None


# ------------------------------------------------------------ analyse-document
def test_analyse_document_local_mode(client, user_a):
    tok = user_a["access_token"]
    project = make_project(client, tok)
    doc = _upload_txt(client, tok, project["id"], SPEC_TEXT)
    r = client.post("/api/v1/ai/analyse-document",
                    json={"document_id": doc["id"], "project_id": project["id"]},
                    headers=auth_headers(tok))
    assert r.status_code == 202, r.text
    body = r.json()
    assert body["status"] == "completed"
    # Local parsing is NEVER presented as AI output.
    assert body["ai_generated"] is False
    assert body["disclaimer"] is None
    assert body["extraction_mode"] == "local"
    assert body["result"]["label"] == "local extraction, no AI provider"
    assert body["result"]["count"] == 5
    created = body["result"]["requirements_created"]
    assert len(created) == 5
    listing = client.get(f"/api/v1/projects/{project['id']}/requirements",
                         headers=auth_headers(tok)).json()
    assert listing["total_items"] == 5
    # Regression test for the multi-item reference bug (Phase 3): every
    # extracted requirement must get a DISTINCT sequential reference.
    assert {i["reference"] for i in listing["items"]} == {
        "REQ-001", "REQ-002", "REQ-003", "REQ-004", "REQ-005"}
    first = listing["items"][0]
    assert first["reference"] == "REQ-001"
    assert first["status"] == "draft"  # unverified until human review
    assert first["ai_extracted"] is False
    assert first["ai_session_id"] == body["ai_session_id"]
    assert first["source_document_id"] == doc["id"]


def test_analyse_document_provider_mode(client, user_a):
    fake = FakeProvider(name="openai", structured=VALID_EXTRACTION)
    install_fake_service({"openai": fake})
    tok = user_a["access_token"]
    project = make_project(client, tok)
    doc = _upload_txt(client, tok, project["id"], SPEC_TEXT)
    r = client.post("/api/v1/ai/analyse-document",
                    json={"document_id": doc["id"], "project_id": project["id"],
                          "authorised_to_send_externally": True},
                    headers=auth_headers(tok))
    assert r.status_code == 202, r.text
    body = r.json()
    assert body["status"] == "completed"
    assert body["ai_generated"] is True
    assert body["extraction_mode"] == "provider"
    assert body["result"]["count"] == 2
    listing = client.get(f"/api/v1/projects/{project['id']}/requirements",
                         headers=auth_headers(tok)).json()
    assert listing["total_items"] == 2
    assert all(item["ai_extracted"] is True for item in listing["items"])
    assert listing["items"][0]["category"] == "performance"


def test_analyse_document_invalid_provider_output_stores_nothing(client, user_a):
    fake = FakeProvider(name="openai", structured={"bogus": True})
    install_fake_service({"openai": fake})
    tok = user_a["access_token"]
    project = make_project(client, tok)
    doc = _upload_txt(client, tok, project["id"], SPEC_TEXT)
    r = client.post("/api/v1/ai/analyse-document",
                    json={"document_id": doc["id"], "project_id": project["id"],
                          "authorised_to_send_externally": True},
                    headers=auth_headers(tok))
    assert r.status_code == 202, r.text
    assert r.json()["status"] == "failed"
    listing = client.get(f"/api/v1/projects/{project['id']}/requirements",
                         headers=auth_headers(tok)).json()
    assert listing["total_items"] == 0  # nothing invalid stored


def test_analyse_document_binary_doc_has_no_extractable_text(client, user_a):
    tok = user_a["access_token"]
    project = make_project(client, tok)
    doc = _upload_pdf(client, tok, project["id"])
    r = client.post("/api/v1/ai/analyse-document",
                    json={"document_id": doc["id"], "project_id": project["id"]},
                    headers=auth_headers(tok))
    assert r.status_code == 422, r.text
    assert r.json()["error"]["code"] == "no_extractable_text"


def test_analyse_document_cross_org_404(client, user_a, user_b):
    tok_a = user_a["access_token"]
    tok_b = user_b["access_token"]
    project = make_project(client, tok_a)
    doc = _upload_txt(client, tok_a, project["id"], SPEC_TEXT)
    # Org B cannot analyse Org A's document (T-14).
    r = client.post("/api/v1/ai/analyse-document",
                    json={"document_id": doc["id"], "project_id": project["id"]},
                    headers=auth_headers(tok_b))
    assert r.status_code == 404


def test_extract_endpoint_under_project(client, user_a):
    tok = user_a["access_token"]
    project = make_project(client, tok)
    doc = _upload_txt(client, tok, project["id"], SPEC_TEXT)
    r = client.post(f"/api/v1/projects/{project['id']}/requirements/extract",
                    json={"document_id": doc["id"]}, headers=auth_headers(tok))
    assert r.status_code == 202, r.text
    assert r.json()["status"] == "completed"
    assert r.json()["result"]["count"] == 5


# ---------------------------------------------------------------- requirements
def _create_req(client, tok, project_id, reference="REQ-001"):
    r = client.post(f"/api/v1/projects/{project_id}/requirements",
                    json={"reference": reference, "title": "Maintain 22°C",
                          "category": "performance", "priority": "high"},
                    headers=auth_headers(tok))
    assert r.status_code == 201, r.text
    return r.json()


def test_requirements_crud_and_reference_uniqueness(client, user_a):
    tok = user_a["access_token"]
    project = make_project(client, tok)
    req = _create_req(client, tok, project["id"])
    assert req["status"] == "draft" and req["ai_extracted"] is False
    r = client.post(f"/api/v1/projects/{project['id']}/requirements",
                    json={"reference": "REQ-001", "title": "Duplicate"},
                    headers=auth_headers(tok))
    assert r.status_code == 409
    listing = client.get(f"/api/v1/projects/{project['id']}/requirements?category=performance",
                         headers=auth_headers(tok)).json()
    assert listing["total_items"] == 1
    listing = client.get(f"/api/v1/projects/{project['id']}/requirements?search=22",
                         headers=auth_headers(tok)).json()
    assert listing["total_items"] == 1
    r = client.patch(f"/api/v1/requirements/{req['id']}",
                     json={"title": "Maintain 22°C ±1°C"}, headers=auth_headers(tok))
    assert r.status_code == 200 and r.json()["title"] == "Maintain 22°C ±1°C"
    # PATCH cannot set verified/rejected directly — use the endpoints.
    r = client.patch(f"/api/v1/requirements/{req['id']}",
                     json={"status": "verified"}, headers=auth_headers(tok))
    assert r.status_code == 400
    r = client.delete(f"/api/v1/requirements/{req['id']}", headers=auth_headers(tok))
    assert r.status_code == 204
    r = client.get(f"/api/v1/requirements/{req['id']}", headers=auth_headers(tok))
    assert r.status_code == 404


def test_requirement_verify_reject_and_qa_scope(client, user_a):
    tok = user_a["access_token"]
    project = make_project(client, tok)
    req = _create_req(client, tok, project["id"])
    # Verify records the reviewer.
    r = client.post(f"/api/v1/requirements/{req['id']}/verify",
                    json={"note": "checked against spec"}, headers=auth_headers(tok))
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["status"] == "verified"
    assert body["verified_by"] == user_a["user"]["id"]
    assert body["verified_at"]
    # Reject records the reviewer too.
    req2 = _create_req(client, tok, project["id"], reference="REQ-002")
    r = client.post(f"/api/v1/requirements/{req2['id']}/reject",
                    json={"note": "not applicable"}, headers=auth_headers(tok))
    assert r.status_code == 200
    assert r.json()["status"] == "rejected"
    assert r.json()["verified_by"] == user_a["user"]["id"]


def test_requirement_qa_may_patch_status_only(client, user_a):
    """qa role: PATCH status is allowed, other fields are 403. The owner
    invites a second user as qa; the invite is accepted on register."""
    tok = user_a["access_token"]
    project = make_project(client, tok)
    org_id = user_a["organisations"][0]["id"]
    r = client.post(f"/api/v1/organisations/{org_id}/memberships",
                    json={"email": "qa@example.com", "role": "qa"}, headers=auth_headers(tok))
    assert r.status_code == 201, r.text
    from tests.conftest import register

    qa = register(client, "qa@example.com")
    qa_tok = qa["access_token"]
    req = _create_req(client, tok, project["id"])
    r = client.patch(f"/api/v1/requirements/{req['id']}",
                     json={"title": "qa tries to edit"}, headers=auth_headers(qa_tok))
    assert r.status_code == 403
    r = client.patch(f"/api/v1/requirements/{req['id']}",
                     json={"status": "in_review"}, headers=auth_headers(qa_tok))
    assert r.status_code == 200
    assert r.json()["status"] == "in_review"


def test_requirements_cross_org_404(client, user_a, user_b):
    tok_a = user_a["access_token"]
    tok_b = user_b["access_token"]
    project = make_project(client, tok_a)
    req = _create_req(client, tok_a, project["id"])
    r = client.get(f"/api/v1/requirements/{req['id']}", headers=auth_headers(tok_b))
    assert r.status_code == 404
    r = client.get(f"/api/v1/projects/{project['id']}/requirements", headers=auth_headers(tok_b))
    assert r.status_code == 404


# --------------------------------------------------------------------- review
def test_review_requirements_is_advisory_only(client, user_a):
    fake = FakeProvider(name="openai", structured=VALID_REVIEW)
    install_fake_service({"openai": fake})
    tok = user_a["access_token"]
    project = make_project(client, tok)
    req = _create_req(client, tok, project["id"])
    r = client.post("/api/v1/ai/review-requirements",
                    json={"project_id": project["id"], "authorised_to_send_externally": True},
                    headers=auth_headers(tok))
    assert r.status_code == 202, r.text
    body = r.json()
    assert body["status"] == "completed"
    assert body["result"]["count"] == 1
    assert body["result"]["advisory_only"] is True
    finding = body["result"]["findings"][0]
    assert finding["requirement_reference"] == "REQ-001"
    assert finding["severity"] == "minor"
    # The finding did NOT change the requirement's status.
    after = client.get(f"/api/v1/requirements/{req['id']}", headers=auth_headers(tok)).json()
    assert after["status"] == "draft"


def test_review_requirements_needs_a_provider(client, user_a):
    tok = user_a["access_token"]
    project = make_project(client, tok)
    _create_req(client, tok, project["id"])
    r = client.post("/api/v1/ai/review-requirements",
                    json={"project_id": project["id"], "authorised_to_send_externally": True},
                    headers=auth_headers(tok))
    assert r.status_code == 422  # no local review mode; honest refusal
    assert r.json()["error"]["code"] == "provider_not_configured"


def test_explain_issue_labelled_and_advisory(client, user_a):
    fake = FakeProvider(name="openai", text="The alarm likely means the sensor drifted.")
    install_fake_service({"openai": fake})
    tok = user_a["access_token"]
    project = make_project(client, tok)
    r = client.post("/api/v1/ai/explain-issue",
                    json={"project_id": project["id"],
                          "description": "AHU-01 high temperature alarm at 02:00",
                          "authorised_to_send_externally": True},
                    headers=auth_headers(tok))
    assert r.status_code == 202, r.text
    body = r.json()
    assert body["status"] == "completed"
    assert body["ai_generated"] is True
    assert body["unverified"] is True
    assert body["disclaimer"]
    assert "sensor drifted" in body["result"]["explanation"]
