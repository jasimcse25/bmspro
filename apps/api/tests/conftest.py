"""Test fixtures: in-memory SQLite DB overriding the app's get_db, so tests
never touch Postgres or the dev database file."""
import os

os.environ.setdefault("DATABASE_URL", "sqlite://")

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
    with TestClient(app) as c:
        yield c
    app.dependency_overrides.clear()


@pytest.fixture
def org(client):
    r = client.post("/api/v1/organisations", json={"name": "Acme BMS", "slug": "acme-bms"})
    assert r.status_code == 201, r.text
    return r.json()


@pytest.fixture
def org_b(client):
    r = client.post("/api/v1/organisations", json={"name": "Other Org", "slug": "other-org"})
    assert r.status_code == 201, r.text
    return r.json()


def headers(org_id: str) -> dict[str, str]:
    return {"X-Organisation-Id": org_id}
