"""Phase 6 backend tests: subscriptions/billing, entitlements, AI
proxy config, Edge Connector foundations, deployment configs,
Celery tasks (eager), health readiness, and the no-live-network AST
check. Isolation cases follow the T-01–T-18 pattern (cross-org 404,
viewer-write 403, unauthenticated 401).
"""
import ast
import os
import pathlib

import pytest

from app.ai.errors import AiEntitlementError
from app.ai.gateway import AiOrchestrationService
from app.core.config import Settings, get_settings
from app.models.billing import PLAN_KEYS, PLAN_LIMITS, Subscription, SubscriptionPlan
from tests.conftest import TestingSession, auth_headers, make_project, register
from tests.fakes import FakeProvider
from tests.test_ai_gateway import _new_session, _service, _usage_rows


@pytest.fixture
def db():
    session = TestingSession()
    try:
        yield session
    finally:
        session.close()


@pytest.fixture
def seed_plans(db):
    for key in PLAN_KEYS:
        limits = PLAN_LIMITS[key]
        db.add(SubscriptionPlan(
            key=key, name=key.title(), description=f"{key} plan",
            seats=limits["seats"], max_projects=limits["projects"],
            max_io_points=limits["io_points"],
            ai_calls_per_month=limits["ai_calls_per_month"], is_active=True))
    db.commit()


def _billing_headers(user):
    return auth_headers(user["access_token"])


# ------------------------------------------------------------------ billing
def test_plans_list(client, user_a, seed_plans):
    r = client.get("/api/v1/billing/plans", headers=_billing_headers(user_a))
    assert r.status_code == 200, r.text
    keys = {p["key"] for p in r.json()}
    assert keys == {"trial", "starter", "professional", "enterprise"}
    trial = next(p for p in r.json() if p["key"] == "trial")
    assert trial["max_projects"] == PLAN_LIMITS["trial"]["projects"]
    assert trial["ai_calls_per_month"] == PLAN_LIMITS["trial"]["ai_calls_per_month"]


def test_subscription_defaults_to_trial(client, user_a, seed_plans):
    r = client.get("/api/v1/billing/subscriptions", headers=_billing_headers(user_a))
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["plan_key"] == "trial" and body["status"] == "trialing"
    assert body["billing_provider"] == "stub"
    # Second GET returns the same (lazy) subscription, not a second one.
    r2 = client.get("/api/v1/billing/subscriptions", headers=_billing_headers(user_a))
    assert r2.json()["id"] == body["id"]


def test_start_subscription_uses_stub_provider(client, user_a, seed_plans):
    r = client.post("/api/v1/billing/subscriptions", json={"plan_key": "starter"},
                    headers=_billing_headers(user_a))
    assert r.status_code == 201, r.text
    body = r.json()
    assert body["plan_key"] == "starter" and body["status"] == "active"
    assert body["external_subscription_id"].startswith("stub_sub_")
    assert body["external_customer_id"].startswith("stub_cus_")
    # Starting the same plan again is a conflict, not a second live sub.
    r2 = client.post("/api/v1/billing/subscriptions", json={"plan_key": "starter"},
                     headers=_billing_headers(user_a))
    assert r2.status_code == 409


def test_change_plan_and_cancel(client, user_a, seed_plans):
    r = client.post("/api/v1/billing/subscriptions", json={"plan_key": "starter"},
                    headers=_billing_headers(user_a))
    sub_id = r.json()["id"]
    r = client.post(f"/api/v1/billing/subscriptions/{sub_id}/change-plan",
                    json={"plan_key": "professional"}, headers=_billing_headers(user_a))
    assert r.status_code == 200, r.text
    assert r.json()["plan_key"] == "professional"
    r = client.post(f"/api/v1/billing/subscriptions/{sub_id}/cancel",
                    headers=_billing_headers(user_a))
    assert r.status_code == 200, r.text
    assert r.json()["status"] == "cancelled"
    assert r.json()["cancelled_at"]
    r = client.post(f"/api/v1/billing/subscriptions/{sub_id}/cancel",
                    headers=_billing_headers(user_a))
    assert r.status_code == 409


def test_cancelled_subscription_is_not_replaced_by_fresh_trial(client, user_a, seed_plans):
    """Coordinator fix (Phase 6): after cancel, GET must return the
    cancelled record — not silently mint a fresh trial. The frontend
    found the old behaviour live (cancel never stuck visibly)."""
    r = client.get("/api/v1/billing/subscriptions", headers=_billing_headers(user_a))
    sub_id = r.json()["id"]
    r = client.post(f"/api/v1/billing/subscriptions/{sub_id}/cancel",
                    headers=_billing_headers(user_a))
    assert r.status_code == 200, r.text
    r = client.get("/api/v1/billing/subscriptions", headers=_billing_headers(user_a))
    assert r.status_code == 200, r.text
    assert r.json()["id"] == sub_id
    assert r.json()["status"] == "cancelled"
    r = client.get("/api/v1/billing/usage", headers=_billing_headers(user_a))
    assert r.status_code == 200, r.text
    assert r.json()["status"] == "cancelled"


def test_second_live_subscription_is_blocked_by_partial_unique_index(db, user_a, seed_plans):
    """The partial unique index behind the lazy-trial race guard: a
    second live subscription for the same org cannot be inserted, so
    the IntegrityError path in get_or_create_trial_subscription is
    reachable and returns the winning row instead of 500ing."""
    from sqlalchemy.exc import IntegrityError

    from app.core.entitlements import get_or_create_trial_subscription

    org_id = user_a["organisations"][0]["id"]
    user_id = user_a["user"]["id"]
    first = get_or_create_trial_subscription(db, org_id, user_id)
    db.commit()
    # Idempotent: a second call returns the same row, no new insert.
    second = get_or_create_trial_subscription(db, org_id, user_id)
    assert second.id == first.id
    # A direct second live insert is rejected by the index.
    dup = Subscription(organisation_id=org_id, plan_key="starter",
                       status="active", seats=5, billing_provider="stub",
                       created_by=user_id)
    db.add(dup)
    with pytest.raises(IntegrityError):
        db.flush()
    db.rollback()
    assert get_or_create_trial_subscription(db, org_id, user_id).id == first.id


def test_subscription_unknown_plan_400(client, user_a, seed_plans):
    r = client.post("/api/v1/billing/subscriptions", json={"plan_key": "platinum"},
                    headers=_billing_headers(user_a))
    assert r.status_code == 400
    assert r.json()["error"]["code"] == "validation_error"


def test_subscription_cross_org_404(client, user_a, user_b, seed_plans):
    r = client.post("/api/v1/billing/subscriptions", json={"plan_key": "starter"},
                    headers=_billing_headers(user_a))
    sub_id = r.json()["id"]
    r = client.post(f"/api/v1/billing/subscriptions/{sub_id}/cancel",
                    headers=_billing_headers(user_b))
    assert r.status_code == 404  # T-02: cross-org id is not found, not forbidden


def test_subscription_viewer_forbidden(client, user_a, seed_plans):
    # A viewer may read plans but not billing.
    org_id = user_a["organisations"][0]["id"]
    r = client.post(f"/api/v1/organisations/{org_id}/memberships",
                    json={"email": "viewer@example.com", "role": "viewer"},
                    headers=_billing_headers(user_a))
    assert r.status_code == 201, r.text
    viewer = register(client, "viewer@example.com", org_name=None)
    # viewer registered without an org; switch into org A via invite accept
    # is implicit on register with the invited email.
    r = client.get("/api/v1/billing/subscriptions",
                   headers=auth_headers(viewer["access_token"]))
    assert r.status_code == 403


def test_usage_endpoint(client, user_a, seed_plans):
    tok = user_a["access_token"]
    make_project(client, tok)
    r = client.get("/api/v1/billing/usage", headers=_billing_headers(user_a))
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["plan_key"] == "trial"
    assert body["projects_used"] == 1
    assert body["projects_limit"] == PLAN_LIMITS["trial"]["projects"]
    assert body["seats_used"] == 1
    assert body["ai_calls"] == 0
    assert body["ai_calls_quota"] == PLAN_LIMITS["trial"]["ai_calls_per_month"]


def test_billing_unauthenticated_401(client):
    assert client.get("/api/v1/billing/subscriptions").status_code == 401
    assert client.get("/api/v1/billing/usage").status_code == 401


# ------------------------------------------------------------- entitlements
def test_project_limit_403(client, user_a, seed_plans):
    tok = user_a["access_token"]
    for i in range(PLAN_LIMITS["trial"]["projects"]):
        r = client.post("/api/v1/projects", json={"name": f"P-{i}", "code": f"P-{i}"},
                        headers=auth_headers(tok))
        assert r.status_code == 201, r.text
    r = client.post("/api/v1/projects", json={"name": "P-over", "code": "P-OVER"},
                    headers=auth_headers(tok))
    assert r.status_code == 403
    assert r.json()["error"]["code"] == "entitlement_required"


def test_seat_limit_403(client, user_a, seed_plans):
    org_id = user_a["organisations"][0]["id"]
    h = _billing_headers(user_a)
    # Trial seats = 3: owner + 2 invites fit, the 3rd invite is refused.
    for i in range(2):
        r = client.post(f"/api/v1/organisations/{org_id}/memberships",
                        json={"email": f"member{i}@example.com", "role": "viewer"}, headers=h)
        assert r.status_code == 201, r.text
    r = client.post(f"/api/v1/organisations/{org_id}/memberships",
                    json={"email": "member2@example.com", "role": "viewer"}, headers=h)
    assert r.status_code == 403
    assert r.json()["error"]["code"] == "entitlement_required"


def test_io_point_limit_403(client, user_a, seed_plans, db):
    # Lower the trial IO limit to 1 in the DB, then verify enforcement.
    plan = db.query(SubscriptionPlan).filter_by(key="trial").first()
    plan.max_io_points = 1
    db.commit()
    tok = user_a["access_token"]
    project = make_project(client, tok)
    body = {"name": "SAT", "tag": "AHU-01-SAT", "point_type": "AI",
            "signal_type": "AI", "engineering_unit": "°C"}
    r = client.post(f"/api/v1/projects/{project['id']}/io-points", json=body,
                    headers=auth_headers(tok))
    assert r.status_code == 201, r.text
    body2 = dict(body, tag="AHU-01-SAT2", name="SAT2")
    r = client.post(f"/api/v1/projects/{project['id']}/io-points", json=body2,
                    headers=auth_headers(tok))
    assert r.status_code == 403
    assert r.json()["error"]["code"] == "entitlement_required"


@pytest.mark.asyncio
async def test_ai_quota_uses_plan_limit(db, user_a, org, seed_plans):
    # Trial plan seeded with ai_calls_per_month=1: one call succeeds,
    # the second is refused by the plan quota (403), before any call.
    plan = db.query(SubscriptionPlan).filter_by(key="trial").first()
    plan.ai_calls_per_month = 1
    db.add(Subscription(organisation_id=org["id"], plan_key="trial", status="trialing",
                        seats=3, billing_provider="stub"))
    db.commit()
    fake = FakeProvider(name="openai")
    service = _service(db, org, user_a, {"openai": fake},
                       ai_monthly_call_quota_per_org=1000)
    first = _new_session(db, org, user_a)
    await service.run_call(db, first, task_type="generate_text", prompt="one",
                           authorised=True, org_consent=False)
    assert len(_usage_rows(db, first.id)) == 1
    second = _new_session(db, org, user_a)
    with pytest.raises(AiEntitlementError, match="quota"):
        await service.run_call(db, second, task_type="generate_text", prompt="two",
                               authorised=True, org_consent=False)
    assert len(fake.calls) == 1  # no provider call was made for the refused call


# ------------------------------------------------------------- AI proxy config
def test_proxy_config_unset_by_default(monkeypatch):
    monkeypatch.delenv("AI_HTTP_PROXY", raising=False)
    monkeypatch.delenv("AI_HTTPS_PROXY", raising=False)
    get_settings.cache_clear()
    from app.ai.providers._http import client_kwargs

    kwargs = client_kwargs(10.0)
    assert kwargs == {"timeout": 10.0, "trust_env": False}
    get_settings.cache_clear()


def test_proxy_config_https_wins(monkeypatch):
    monkeypatch.setenv("AI_HTTP_PROXY", "http://proxy.local:8080")
    monkeypatch.setenv("AI_HTTPS_PROXY", "http://secure-proxy.local:8443")
    get_settings.cache_clear()
    from app.ai.providers._http import client_kwargs

    kwargs = client_kwargs(10.0)
    assert kwargs["proxy"] == "http://secure-proxy.local:8443"
    assert kwargs["trust_env"] is False
    get_settings.cache_clear()


def test_proxy_config_http_only(monkeypatch):
    monkeypatch.delenv("AI_HTTPS_PROXY", raising=False)
    monkeypatch.setenv("AI_HTTP_PROXY", "http://proxy.local:8080")
    get_settings.cache_clear()
    from app.ai.providers._http import client_kwargs

    assert client_kwargs(5.0)["proxy"] == "http://proxy.local:8080"
    get_settings.cache_clear()


@pytest.mark.asyncio
async def test_post_json_uses_configured_proxy(monkeypatch):
    """post_json builds the httpx client with the configured proxy."""
    import httpx

    from app.ai.providers import _http as http_mod

    monkeypatch.setenv("AI_HTTPS_PROXY", "http://proxy.local:8443")
    get_settings.cache_clear()
    seen: dict = {}

    class FakeClient:
        def __init__(self, **kwargs):
            seen.update(kwargs)

        async def __aenter__(self):
            return self

        async def __aexit__(self, *exc):
            return False

        async def post(self, url, **kwargs):
            class Resp:
                def raise_for_status(self):
                    pass

                def json(self):
                    return {"ok": True}

            return Resp()

    monkeypatch.setattr(httpx, "AsyncClient", FakeClient)
    body, _ = await http_mod.post_json("https://example.invalid/v1/x", {"a": 1},
                                       {}, 5.0, "fake")
    assert body == {"ok": True}
    assert seen["proxy"] == "http://proxy.local:8443"
    assert seen["trust_env"] is False
    get_settings.cache_clear()


# ------------------------------------------------------- deployment configs
def test_deployment_config_crud_and_validation(client, user_a):
    h = _billing_headers(user_a)
    # A URL / secret-looking ref is rejected.
    r = client.post("/api/v1/deployment-configs",
                    json={"edition": "enterprise",
                          "database_ref": "postgresql://user:pass@host/db"},
                    headers=h)
    assert r.status_code == 400
    r = client.post("/api/v1/deployment-configs",
                    json={"edition": "enterprise", "database_ref": "bmspro-customer-a",
                          "storage_bucket_ref": "bmspro-customer-a",
                          "redis_ref": "redis-customer-a",
                          "ai_credentials_ref": "ai-creds-customer-a",
                          "backup_schedule_cron": "0 2 * * *",
                          "backup_retention_days": 30},
                    headers=h)
    assert r.status_code == 201, r.text
    cfg = r.json()
    assert cfg["edition"] == "enterprise"
    assert cfg["database_ref"] == "bmspro-customer-a"
    # One active config per organisation.
    r = client.post("/api/v1/deployment-configs",
                    json={"edition": "saas"}, headers=h)
    assert r.status_code == 409
    r = client.get("/api/v1/deployment-configs/current", headers=h)
    assert r.status_code == 200 and r.json()["id"] == cfg["id"]
    r = client.patch(f"/api/v1/deployment-configs/{cfg['id']}",
                     json={"backup_retention_days": 90}, headers=h)
    assert r.status_code == 200 and r.json()["backup_retention_days"] == 90
    # Cross-org: user B cannot read it.
    r = client.get(f"/api/v1/deployment-configs/{cfg['id']}",
                   headers=_billing_headers(register(client, "other@example.com",
                                                     org_name="Other Org")))
    assert r.status_code == 404


def test_deployment_config_requires_admin(client, user_a):
    org_id = user_a["organisations"][0]["id"]
    client.post(f"/api/v1/organisations/{org_id}/memberships",
                json={"email": "eng@example.com", "role": "engineer"},
                headers=_billing_headers(user_a))
    eng = register(client, "eng@example.com", org_name=None)
    r = client.post("/api/v1/deployment-configs", json={"edition": "saas"},
                    headers=auth_headers(eng["access_token"]))
    assert r.status_code == 403


# ---------------------------------------------------------- edge connectors
def test_edge_connector_lifecycle(client, user_a):
    h = _billing_headers(user_a)
    r = client.post("/api/v1/edge-connectors",
                    json={"name": "Site A connector",
                          "allowlist": ["bacnet:read", "trend:read"]},
                    headers=h)
    assert r.status_code == 201, r.text
    conn = r.json()
    assert conn["status"] == "registered"
    assert conn["outbound_only"] is True and conn["read_only"] is True
    assert conn["last_seen_at"] is None
    # Health report records last_seen_at and flips status.
    r = client.post(f"/api/v1/edge-connectors/{conn['id']}/health",
                    json={"status": "active", "details": {"version": "0.1.0"}},
                    headers=h)
    assert r.status_code == 200, r.text
    assert r.json()["status"] == "active"
    assert r.json()["last_seen_at"]
    assert r.json()["last_health"]["version"] == "0.1.0"
    # Read-only connector refuses every command.
    r = client.post(f"/api/v1/edge-connectors/{conn['id']}/commands",
                    json={"command": "bacnet:read", "payload": {}}, headers=h)
    assert r.status_code == 403
    # Make it writable + allowlisted, then a listed command is queued.
    r = client.patch(f"/api/v1/edge-connectors/{conn['id']}",
                     json={"read_only": False}, headers=h)
    assert r.status_code == 200
    r = client.post(f"/api/v1/edge-connectors/{conn['id']}/commands",
                    json={"command": "bacnet:read", "payload": {"object": "AI-1"}},
                    headers=h)
    assert r.status_code == 201, r.text
    assert r.json()["status"] == "pending"
    # A command outside the allowlist is refused.
    r = client.post(f"/api/v1/edge-connectors/{conn['id']}/commands",
                    json={"command": "modbus:write", "payload": {}}, headers=h)
    assert r.status_code == 403
    # Cross-org read is 404 (T-02).
    other = register(client, "other2@example.com", org_name="Other Org 2")
    r = client.get(f"/api/v1/edge-connectors/{conn['id']}",
                   headers=auth_headers(other["access_token"]))
    assert r.status_code == 404
    # Bad allowlist entry is rejected at registration.
    r = client.post("/api/v1/edge-connectors",
                    json={"name": "bad", "allowlist": ["not a command"]}, headers=h)
    assert r.status_code == 400


# ------------------------------------------------------------- celery tasks
def test_celery_report_task_eager(client, user_a, monkeypatch):
    from app.workers.tasks import generate_report_task

    monkeypatch.setattr("app.workers.tasks.SessionLocal", TestingSession)
    tok = user_a["access_token"]
    project = make_project(client, tok)
    r = client.post(f"/api/v1/projects/{project['id']}/io-points",
                    json={"name": "SAT", "tag": "AHU-01-SAT", "point_type": "AI",
                          "signal_type": "AI", "engineering_unit": "°C"},
                    headers=auth_headers(tok))
    assert r.status_code == 201, r.text
    r = client.post(f"/api/v1/projects/{project['id']}/reports",
                    json={"name": "IO list", "report_type": "io_list", "parameters": {}},
                    headers=auth_headers(tok))
    assert r.status_code == 202, r.text
    report = r.json()
    # The task re-runs generation eagerly and completes the report.
    result = generate_report_task.apply(
        args=[report["id"], user_a["organisations"][0]["id"], user_a["user"]["id"]]).get()
    assert result["status"] == "completed"
    r = client.get(f"/api/v1/projects/{project['id']}/reports/{report['id']}",
                   headers=auth_headers(tok))
    assert r.json()["status"] == "completed"


def test_celery_trend_task_eager(client, user_a, monkeypatch):
    from app.workers.tasks import analyse_trend_task

    monkeypatch.setattr("app.workers.tasks.SessionLocal", TestingSession)
    tok = user_a["access_token"]
    project = make_project(client, tok)
    r = client.post(f"/api/v1/projects/{project['id']}/trends",
                    json={"name": "Supply temp", "interval_seconds": 60},
                    headers=auth_headers(tok))
    assert r.status_code == 201, r.text
    trend = r.json()
    samples = [{"sampled_at": f"2026-12-09T0{i}:00:00Z", "value": 20.0 + i}
               for i in range(5)]
    r = client.post(f"/api/v1/projects/{project['id']}/trends/{trend['id']}/series",
                    json={"samples": samples}, headers=auth_headers(tok))
    assert r.status_code == 201, r.text
    result = analyse_trend_task.apply(
        args=[trend["id"], user_a["organisations"][0]["id"], user_a["user"]["id"]]).get()
    assert result["count"] == 5
    assert result["min"] == 20.0 and result["max"] == 24.0
    r = client.get(f"/api/v1/projects/{project['id']}/trends/{trend['id']}",
                   headers=auth_headers(tok))
    assert r.json()["analysis_result"]["count"] == 5


def test_report_endpoint_uses_eager_task(client, user_a, monkeypatch):
    """With CELERY_TASK_ALWAYS_EAGER the POST /reports path runs the
    Celery task (not the in-process fallback) and still completes."""
    from app.workers import dispatch

    monkeypatch.setattr("app.workers.tasks.SessionLocal", TestingSession)
    monkeypatch.setattr(dispatch, "get_settings",
                        lambda: Settings(celery_task_always_eager=True))
    tok = user_a["access_token"]
    project = make_project(client, tok)
    r = client.post(f"/api/v1/projects/{project['id']}/reports",
                    json={"name": "Summary", "report_type": "project_summary",
                          "parameters": {}}, headers=auth_headers(tok))
    assert r.status_code == 202, r.text
    assert r.json()["status"] == "completed"


# ------------------------------------------------------------------- health
def test_health_readiness_reports_dependencies(client):
    r = client.get("/api/v1/health")
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["status"] == "ok"
    assert body["database"] == "ok"
    assert body["storage"] == "ok"


# ------------------------------------------------------- no live network code
def test_no_live_network_client_in_phase6_modules():
    """Phase 6 adds no socket/BACnet/Modbus/Siemens client code — the
    Edge Connector does not exist yet (same AST pattern as Phase 4)."""
    api_dir = pathlib.Path(__file__).resolve().parents[1] / "app"
    forbidden = {"socket", "bacpypes", "pymodbus", "pyserial", "asyncio_dgram"}
    checked = []
    for path in list((api_dir / "billing").glob("*.py")) + \
            [api_dir / "api" / "v1" / "billing.py",
             api_dir / "api" / "v1" / "deployment.py",
             api_dir / "models" / "billing.py",
             api_dir / "models" / "deployment.py",
             api_dir / "workers" / "tasks.py",
             api_dir / "workers" / "celery_app.py",
             api_dir / "core" / "entitlements.py"]:
        tree = ast.parse(path.read_text())
        checked.append(path.name)
        for node in ast.walk(tree):
            if isinstance(node, ast.Import):
                for alias in node.names:
                    assert alias.name.split(".")[0] not in forbidden, path
            elif isinstance(node, ast.ImportFrom):
                assert (node.module or "").split(".")[0] not in forbidden, path
    assert len(checked) >= 8
    # The reserved actor_type is never emitted by the app: no code
    # writes an audit row with actor_type 'edge_connector'.
    for path in api_dir.rglob("*.py"):
        if "__pycache__" in str(path):
            continue
        text = path.read_text()
        assert 'actor_type="edge_connector"' not in text, path
        assert "actor_type='edge_connector'" not in text, path
    audit_src = (api_dir / "core" / "audit.py").read_text()
    assert "edge_connector" not in audit_src
