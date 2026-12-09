"""Test fixtures: in-memory SQLite DB overriding the app's get_db, so tests
never touch Postgres or the dev database file.

Auth helpers: register a user (optionally with an organisation) and return
an Authorization header. `headers()` now builds a Bearer header; the
X-Organisation-Id header is only an organisation *selection* within an
already-authenticated session (Phase 1) — it is never authentication.
"""
import os
import tempfile

os.environ.setdefault("DATABASE_URL", "sqlite://")
os.environ.setdefault("SECRET_KEY", "test-secret-key-do-not-use-in-production")
# Phase 2: document uploads go to a throwaway temp dir, never ./storage.
os.environ.setdefault("STORAGE_PATH", tempfile.mkdtemp(prefix="bmspro-test-storage-"))
# Phase 5: provider keys must not leak from a developer's local .env
# into the suite — the "no provider configured" tests assert
# unconfigured behaviour, and a real key in apps/api/.env (e.g. a
# valid GOOGLE_API_KEY) otherwise makes 11 of them fail. Force the
# keys empty for the test session; tests that need a configured
# provider set their own values via monkeypatch. This changes nothing
# about the app — Settings still reads .env in normal runs.
for _key in ("GOOGLE_API_KEY", "OPENAI_API_KEY", "ANTHROPIC_API_KEY"):
    os.environ[_key] = ""

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.core.database import get_db
from app.core.rate_limit import reset_rate_limits
from app.main import app
from app.models import Base

engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
TestingSession = sessionmaker(bind=engine, autoflush=False, autocommit=False)


@pytest.fixture(autouse=True)
def _db():
    Base.metadata.create_all(bind=engine)
    reset_rate_limits()  # Phase 2: login/register limits are per-test.
    yield
    Base.metadata.drop_all(bind=engine)


@pytest.fixture
def client():
    def override_get_db():
        db = TestingSession()
        try:
            yield db
        finally:
            db.close()

    app.dependency_overrides[get_db] = override_get_db
    with TestClient(app, raise_server_exceptions=False) as c:
        yield c
    app.dependency_overrides.clear()


def register(client, email, password="Password123!", name="Test User", org_name=None):
    body = {"email": email, "full_name": name, "password": password}
    if org_name:
        body["organisation_name"] = org_name
    r = client.post("/api/v1/auth/register", json=body)
    assert r.status_code == 201, r.text
    return r.json()


def auth_headers(token: str, org_id: str | None = None) -> dict[str, str]:
    h = {"Authorization": f"Bearer {token}"}
    if org_id:
        h["X-Organisation-Id"] = org_id
    return h


@pytest.fixture
def user_a(client):
    """Owner of Org A with one project."""
    data = register(client, "owner-a@example.com", org_name="Acme BMS")
    return data


@pytest.fixture
def user_b(client):
    data = register(client, "owner-b@example.com", org_name="Other Org")
    return data


@pytest.fixture
def org(client, user_a):
    return user_a["organisations"][0]


@pytest.fixture
def org_b(client, user_b):
    return user_b["organisations"][0]


def headers(org_id: str) -> dict[str, str]:
    """Backwards-compatible name: kept only for tests that explicitly pass
    an organisation selection alongside a Bearer token (see auth_headers).
    A bare X-Organisation-Id header is NOT authentication in Phase 1."""
    return {"X-Organisation-Id": org_id}


def make_project(client, token, name="Tower A BMS", code="TOWER-A"):
    """Create a project for the token owner; returns the project dict."""
    r = client.post("/api/v1/projects", json={"name": name, "code": code}, headers=auth_headers(token))
    assert r.status_code == 201, r.text
    return r.json()


def make_chain(client, token, project_id):
    """Create building -> system -> equipment -> controller in one project.

    Returns {"building": ..., "system": ..., "equipment": ..., "controller": ...}.
    """
    h = auth_headers(token)
    r = client.post(f"/api/v1/projects/{project_id}/buildings",
                    json={"name": "Tower A", "code": "TWR-A", "floors": 12}, headers=h)
    assert r.status_code == 201, r.text
    building = r.json()
    r = client.post(f"/api/v1/projects/{project_id}/systems",
                    json={"name": "AHU System", "system_type": "hvac", "building_id": building["id"]}, headers=h)
    assert r.status_code == 201, r.text
    system = r.json()
    r = client.post(f"/api/v1/projects/{project_id}/equipment",
                    json={"name": "AHU-01", "tag": "AHU-01", "equipment_type": "ahu",
                          "system_id": system["id"], "building_id": building["id"]}, headers=h)
    assert r.status_code == 201, r.text
    equipment = r.json()
    r = client.post(f"/api/v1/projects/{project_id}/controllers",
                    json={"name": "DDC-01", "controller_type": "ddc", "system_id": system["id"],
                          "equipment_id": equipment["id"], "vendor": "Siemens"}, headers=h)
    assert r.status_code == 201, r.text
    controller = r.json()
    return {"building": building, "system": system, "equipment": equipment, "controller": controller}
