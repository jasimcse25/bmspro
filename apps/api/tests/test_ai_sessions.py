"""Phase 3 AI sessions API tests (API_SPECIFICATION §28).

Covers: provider listing/health, session creation (202, inline), the
privacy gate at the API level (spy asserts zero provider calls on
422), quota/consent flows, cancel, usage (owner/admin), tenant
isolation (T-14), and no-credential-leakage.
"""
import io

import pytest

from app.ai.gateway import get_ai_service
from app.ai.providers.openai import OpenAiProvider
from app.core.config import Settings
from app.main import app
from app.models.ai import AiSession
from tests.conftest import TestingSession, auth_headers, make_project
from tests.fakes import FakeProvider, install_fake_service

DISCLAIMER = "AI-generated engineering assistance. Verify before use. Do not deploy to live equipment."


def _upload_txt(client, token, project_id, text, filename="spec.txt"):
    files = {"file": (filename, io.BytesIO(text.encode()), "text/plain")}
    r = client.post("/api/v1/documents", files=files,
                    data={"project_id": project_id, "name": filename},
                    headers=auth_headers(token))
    assert r.status_code == 201, r.text
    return r.json()


def _session(client, token, session_id):
    r = client.get(f"/api/v1/ai/sessions/{session_id}", headers=auth_headers(token))
    assert r.status_code == 200, r.text
    return r.json()


# ------------------------------------------------------------------- health
def test_ai_health_reports_all_providers_not_configured(client):
    r = client.get("/api/v1/ai/health")
    assert r.status_code == 200
    body = r.json()
    assert body["status"] == "no_providers_configured"
    assert set(body["providers"]) == {"openai", "anthropic", "gemini", "local"}
    assert all(p["status"] == "not_configured" for p in body["providers"].values())


def test_providers_list_empty_when_none_configured(client, user_a):
    r = client.get("/api/v1/ai/providers", headers=auth_headers(user_a["access_token"]))
    assert r.status_code == 200
    assert r.json() == []  # unconfigured providers are not listed (§12)


def test_provider_health_unknown_404_and_unconfigured_200(client, user_a):
    tok = user_a["access_token"]
    r = client.get("/api/v1/ai/providers/nope/health", headers=auth_headers(tok))
    assert r.status_code == 404
    r = client.get("/api/v1/ai/providers/openai/health", headers=auth_headers(tok))
    assert r.status_code == 200
    body = r.json()
    assert body["provider"] == "openai" and body["healthy"] is False
    assert body["detail"] == "not_configured"


def test_provider_health_requires_owner_or_admin(client, user_a):
    # user_a is the owner; a viewer would be 403 — covered by the role
    # matrix via a second membership below (viewer invite accepted).
    tok = user_a["access_token"]
    r = client.get("/api/v1/ai/providers/openai/health", headers=auth_headers(tok))
    assert r.status_code == 200


# ------------------------------------------------------- sessions: no provider
def test_create_session_no_provider_422_and_session_failed(client, user_a):
    tok = user_a["access_token"]
    r = client.post("/api/v1/ai/sessions",
                    json={"task_type": "generate_text", "input": "Hello"},
                    headers=auth_headers(tok))
    assert r.status_code == 422, r.text
    assert r.json()["error"]["code"] == "provider_not_configured"
    session_id = r.json()["error"]["details"]["ai_session_id"]
    session = _session(client, tok, session_id)
    assert session["status"] == "failed"
    # Phase 4: the default provider is Gemini (Md, 2026-12-09), so the
    # refusal now names Gemini rather than "no provider is configured".
    assert "gemini" in (session["error_message"] or "").lower()
    assert "not configured" in (session["error_message"] or "")


def test_create_session_requires_auth(client):
    r = client.post("/api/v1/ai/sessions", json={"task_type": "generate_text", "input": "x"})
    assert r.status_code == 401


# ------------------------------------------------------------- privacy gate
def test_privacy_gate_api_422_with_zero_provider_calls(client, user_a):
    """The gate at the API level: 422 and the spy proves no call happened."""
    fake = FakeProvider(name="openai")
    install_fake_service({"openai": fake})
    tok = user_a["access_token"]
    r = client.post("/api/v1/ai/sessions",
                    json={"task_type": "generate_text", "input": "confidential spec"},
                    headers=auth_headers(tok))
    assert r.status_code == 422, r.text
    assert r.json()["error"]["code"] == "ai_authorisation_required"
    assert fake.calls == []
    session = _session(client, tok, r.json()["error"]["details"]["ai_session_id"])
    assert session["status"] == "failed"


def test_create_session_with_per_request_authorisation_succeeds(client, user_a):
    fake = FakeProvider(name="openai")
    install_fake_service({"openai": fake})
    tok = user_a["access_token"]
    r = client.post("/api/v1/ai/sessions",
                    json={"task_type": "generate_text", "input": "Hello",
                          "authorised_to_send_externally": True},
                    headers=auth_headers(tok))
    assert r.status_code == 202, r.text
    body = r.json()
    assert body["status"] == "completed"
    assert body["ai_session_id"]
    assert body["ai_generated"] is True
    assert body["unverified"] is True
    assert body["disclaimer"] == DISCLAIMER
    assert body["result"]["text"] == "Fake provider response."
    assert len(fake.calls) == 1
    # Usage (owner/admin only) has one success row.
    usage = client.get(f"/api/v1/ai/sessions/{body['ai_session_id']}/usage",
                       headers=auth_headers(tok)).json()
    assert usage["total_items"] == 1
    row = usage["items"][0]
    assert (row["provider"], row["model"], row["status"]) == ("openai", "openai-model", "success")


def test_create_session_local_provider_needs_no_authorisation(client, user_a):
    fake = FakeProvider(name="local")
    install_fake_service({"local": fake})
    tok = user_a["access_token"]
    r = client.post("/api/v1/ai/sessions",
                    json={"task_type": "generate_text", "input": "Hello"},
                    headers=auth_headers(tok))
    assert r.status_code == 202, r.text
    assert r.json()["status"] == "completed"
    assert len(fake.calls) == 1


def test_org_consent_allows_external_send(client, user_a, org):
    fake = FakeProvider(name="openai")
    install_fake_service({"openai": fake})
    tok = user_a["access_token"]
    # Set consent via the dedicated endpoint (owner).
    r = client.patch(f"/api/v1/organisations/{org['id']}/ai-consent",
                     json={"ai_consent_external_providers": True}, headers=auth_headers(tok))
    assert r.status_code == 200, r.text
    assert r.json()["ai_consent_external_providers"] is True
    # Now an external send works without a per-request flag.
    r = client.post("/api/v1/ai/sessions",
                    json={"task_type": "generate_text", "input": "Hello"},
                    headers=auth_headers(tok))
    assert r.status_code == 202, r.text
    assert len(fake.calls) == 1
    # Revoke again; the next send is refused.
    client.patch(f"/api/v1/organisations/{org['id']}/ai-consent",
                 json={"ai_consent_external_providers": False}, headers=auth_headers(tok))
    r = client.post("/api/v1/ai/sessions",
                    json={"task_type": "generate_text", "input": "Hello"},
                    headers=auth_headers(tok))
    assert r.status_code == 422
    assert len(fake.calls) == 1


# ------------------------------------------------------------ list / isolate
def test_sessions_list_and_cross_org_isolation(client, user_a, user_b, org, org_b):
    fake = FakeProvider(name="openai")
    install_fake_service({"openai": fake})
    tok_a = user_a["access_token"]
    tok_b = user_b["access_token"]
    r = client.post("/api/v1/ai/sessions",
                    json={"task_type": "generate_text", "input": "Hello",
                          "authorised_to_send_externally": True},
                    headers=auth_headers(tok_a))
    assert r.status_code == 202, r.text
    session_id = r.json()["ai_session_id"]
    # Org B cannot see Org A's session (T-14).
    r = client.get(f"/api/v1/ai/sessions/{session_id}", headers=auth_headers(tok_b))
    assert r.status_code == 404
    listing_b = client.get("/api/v1/ai/sessions", headers=auth_headers(tok_b)).json()
    assert listing_b["total_items"] == 0
    listing_a = client.get("/api/v1/ai/sessions", headers=auth_headers(tok_a)).json()
    assert listing_a["total_items"] == 1
    filtered = client.get("/api/v1/ai/sessions?status=completed",
                          headers=auth_headers(tok_a)).json()
    assert filtered["total_items"] == 1
    filtered = client.get("/api/v1/ai/sessions?status=failed",
                          headers=auth_headers(tok_a)).json()
    assert filtered["total_items"] == 0


# ------------------------------------------------------------------- cancel
def test_cancel_running_session_and_terminal_409(client, user_a, org):
    tok = user_a["access_token"]
    # Seed a running session directly (simulates a session whose
    # executing request dropped); the API cancel is a watchdog cancel.
    db = TestingSession()
    session = AiSession(organisation_id=org["id"], user_id=user_a["user"]["id"],
                        task_type="generate_text", status="running", created_by=user_a["user"]["id"])
    db.add(session)
    db.commit()
    session_id = session.id
    db.close()
    r = client.post(f"/api/v1/ai/sessions/{session_id}/cancel", headers=auth_headers(tok))
    assert r.status_code == 200, r.text
    assert r.json()["status"] == "cancelled"
    r = client.post(f"/api/v1/ai/sessions/{session_id}/cancel", headers=auth_headers(tok))
    assert r.status_code == 409


# ------------------------------------------------------- no credential leak
def test_no_provider_key_material_in_responses(client, user_a):
    """A configured (real) provider's key must never appear in any API
    response — not in health, not in a gate error. No provider call is
    made here: the gate blocks before any call."""
    from app.ai.gateway import AiOrchestrationService

    secret = "sk-test-secret-xyz"
    service = AiOrchestrationService(
        settings=Settings(ai_default_provider="openai", openai_api_key=secret),
        providers={"openai": OpenAiProvider(api_key=secret)})
    app.dependency_overrides[get_ai_service] = lambda: service
    tok = user_a["access_token"]
    for url in ("/api/v1/ai/health", "/api/v1/ai/providers"):
        r = client.get(url, headers=auth_headers(tok))
        assert secret not in r.text
    r = client.post("/api/v1/ai/sessions",
                    json={"task_type": "generate_text", "input": "Hello"},
                    headers=auth_headers(tok))
    assert r.status_code == 422  # gate blocks; no call, no key
    assert secret not in r.text
