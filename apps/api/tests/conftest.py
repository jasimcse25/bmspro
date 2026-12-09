"""Test fixtures: in-memory SQLite DB overriding the app's get_db, so tests
never touch Postgres or the dev database file.

Auth helpers: register a user (optionally with an organisation) and return
an Authorization header. `headers()` now builds a Bearer header; the
X-Organisation-Id header is only an organisation *selection* within an
already-authenticated session (Phase 1) — it is never authentication.
"""
import os

os.environ.setdefault("DATABASE_URL", "sqlite://")
os.environ.setdefault("SECRET_KEY", "test-secret-key-do-not-use-in-production")

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.core.database import get_db
from app.main import app
from app.models import Base

engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
TestingSession = sessionmaker(bind=engine, autoflush=False, autocommit=False)


@pytest.fixture(autouse=True)
def _db():
    Base.metadata.create_all(bind=engine)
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
