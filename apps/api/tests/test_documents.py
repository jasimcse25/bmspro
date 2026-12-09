"""Phase 2 document tests: upload, revision, duplicate 409, MIME/size
rejection, download tenant check, soft-delete."""
import io

from tests.conftest import auth_headers, make_project

PDF_BYTES = b"%PDF-1.4 fake pdf content for testing"
PDF_BYTES_2 = b"%PDF-1.4 different content for revision two"


def _upload(client, token, data=PDF_BYTES, filename="spec.pdf", project_id=None, name=None):
    files = {"file": (filename, io.BytesIO(data), "application/pdf")}
    form = {}
    if project_id:
        form["project_id"] = project_id
    if name:
        form["name"] = name
    return client.post("/api/v1/documents", files=files, data=form, headers=auth_headers(token))


def test_upload_and_revision_flow(client, user_a):
    tok = user_a["access_token"]
    project = make_project(client, tok)
    r = _upload(client, tok, project_id=project["id"], name="Spec Sheet")
    assert r.status_code == 201, r.text
    doc = r.json()
    assert doc["name"] == "Spec Sheet"
    assert doc["project_id"] == project["id"]
    assert doc["current_revision"] is not None
    assert doc["current_revision"]["revision_number"] == 1
    assert doc["current_revision"]["sha256"]
    assert doc["revision_count"] == 1

    # GET detail includes the revisions list.
    r = client.get(f"/api/v1/documents/{doc['id']}", headers=auth_headers(tok))
    assert r.status_code == 200
    assert len(r.json()["revisions"]) == 1

    # Same document, different bytes -> new revision (revision 2).
    r = client.post(f"/api/v1/documents/{doc['id']}/revisions",
                    files={"file": ("spec-v2.pdf", io.BytesIO(PDF_BYTES_2), "application/pdf")},
                    headers=auth_headers(tok))
    assert r.status_code == 201, r.text
    assert r.json()["revision_number"] == 2
    detail = client.get(f"/api/v1/documents/{doc['id']}", headers=auth_headers(tok)).json()
    assert detail["revision_count"] == 2
    assert detail["current_revision"]["revision_number"] == 2

    # Same document, identical bytes -> still a new revision (same-doc rule).
    r = client.post(f"/api/v1/documents/{doc['id']}/revisions",
                    files={"file": ("spec-v2.pdf", io.BytesIO(PDF_BYTES_2), "application/pdf")},
                    headers=auth_headers(tok))
    assert r.status_code == 201, r.text
    assert r.json()["revision_number"] == 3

    # Download the current revision returns the latest bytes.
    r = client.get(f"/api/v1/documents/{doc['id']}/download", headers=auth_headers(tok))
    assert r.status_code == 200 and r.content == PDF_BYTES_2
    # Download revision 1 returns the original bytes.
    rev1 = detail["revisions"][-1]["id"]
    r = client.get(f"/api/v1/documents/{doc['id']}/revisions/{rev1}/download", headers=auth_headers(tok))
    assert r.status_code == 200 and r.content == PDF_BYTES


def test_duplicate_upload_returns_409_with_existing_id(client, user_a):
    tok = user_a["access_token"]
    r = _upload(client, tok, name="First Copy")
    assert r.status_code == 201, r.text
    first_id = r.json()["id"]
    # Same bytes, different name -> 409 duplicate_document, existing id.
    r = _upload(client, tok, name="Second Copy")
    assert r.status_code == 409, r.text
    body = r.json()
    assert body["error"]["code"] == "duplicate_document"
    assert body["error"]["details"]["existing_document_id"] == first_id
    # Nothing was created: the list still has exactly one document.
    listing = client.get("/api/v1/documents", headers=auth_headers(tok)).json()
    assert listing["total_items"] == 1


def test_duplicate_is_org_scoped(client, user_a, user_b):
    # The same bytes uploaded by org B are NOT a duplicate of org A's doc.
    r = _upload(client, user_a["access_token"], name="Org A Doc")
    assert r.status_code == 201, r.text
    org_a_doc_id = r.json()["id"]
    r = _upload(client, user_b["access_token"], name="Org B Doc")
    assert r.status_code == 201, r.text
    org_b_doc_id = r.json()["id"]
    # ...and org B's 409 must point at org B's document, never org A's.
    r = _upload(client, user_b["access_token"], name="Org B Copy")
    assert r.status_code == 409
    assert r.json()["error"]["details"]["existing_document_id"] == org_b_doc_id
    assert r.json()["error"]["details"]["existing_document_id"] != org_a_doc_id


def test_mime_and_size_rejection(client, user_a):
    tok = user_a["access_token"]
    # .exe is not on the allowlist -> 415.
    r = client.post("/api/v1/documents",
                    files={"file": ("malware.exe", io.BytesIO(b"MZ..."), "application/octet-stream")},
                    headers=auth_headers(tok))
    assert r.status_code == 415, r.text
    assert r.json()["error"]["code"] == "unsupported_media_type"
    # A file over the 25 MB limit -> 413. (25 MB + 1 byte of text.)
    big = b"x" * (25 * 1024 * 1024 + 1)
    r = client.post("/api/v1/documents",
                    files={"file": ("big.txt", io.BytesIO(big), "text/plain")},
                    headers=auth_headers(tok))
    assert r.status_code == 413, r.text
    assert r.json()["error"]["code"] == "file_too_large"
    # A txt file within the limit is accepted.
    r = _upload(client, tok, data=b"hello", filename="notes.txt", name="Notes")
    assert r.status_code == 201, r.text


def test_document_tenant_checks_and_soft_delete(client, user_a, user_b):
    tok_a, tok_b = user_a["access_token"], user_b["access_token"]
    doc = _upload(client, tok_a, name="Secret Spec").json()
    # T-02/T-05: org B gets 404 on get/download, never the file.
    assert client.get(f"/api/v1/documents/{doc['id']}", headers=auth_headers(tok_b)).status_code == 404
    assert client.get(f"/api/v1/documents/{doc['id']}/download", headers=auth_headers(tok_b)).status_code == 404
    assert client.get("/api/v1/documents", headers=auth_headers(tok_b)).json()["total_items"] == 0
    # T-06: unauthenticated -> 401.
    assert client.get(f"/api/v1/documents/{doc['id']}").status_code == 401
    # Soft-delete: disappears from list/get for everyone.
    assert client.delete(f"/api/v1/documents/{doc['id']}", headers=auth_headers(tok_a)).status_code == 204
    assert client.get(f"/api/v1/documents/{doc['id']}", headers=auth_headers(tok_a)).status_code == 404
    assert client.get("/api/v1/documents", headers=auth_headers(tok_a)).json()["total_items"] == 0
    # Uploading the same bytes again after soft-delete is allowed (the
    # deleted document no longer counts as a duplicate).
    r = _upload(client, tok_a, name="Re-uploaded")
    assert r.status_code == 201, r.text
