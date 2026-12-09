"""Phase 2 pagination envelope tests (API_SPECIFICATION §3).

Every list endpoint returns {items, page, page_size, total_items,
total_pages}; page defaults to 1, page_size to 20, max 100; invalid
values return 400 validation_error.
"""
from tests.conftest import auth_headers, make_project


def _make_projects(client, token, n):
    return [make_project(client, token, name=f"P-{i:02d}", code=f"P-{i:02d}") for i in range(n)]


def test_envelope_shape_and_defaults(client, user_a):
    tok = user_a["access_token"]
    _make_projects(client, tok, 3)
    r = client.get("/api/v1/projects", headers=auth_headers(tok))
    assert r.status_code == 200, r.text
    body = r.json()
    assert set(body) == {"items", "page", "page_size", "total_items", "total_pages"}
    assert body["page"] == 1 and body["page_size"] == 20
    assert body["total_items"] == 3 and body["total_pages"] == 1
    assert len(body["items"]) == 3


def test_page_and_page_size(client, user_a):
    tok = user_a["access_token"]
    _make_projects(client, tok, 5)
    r = client.get("/api/v1/projects?page=2&page_size=2", headers=auth_headers(tok))
    body = r.json()
    assert body["page"] == 2 and body["page_size"] == 2
    assert body["total_items"] == 5 and body["total_pages"] == 3
    assert len(body["items"]) == 2
    r = client.get("/api/v1/projects?page=3&page_size=2", headers=auth_headers(tok))
    assert len(r.json()["items"]) == 1
    # Page past the end returns an empty items list, not an error.
    r = client.get("/api/v1/projects?page=99&page_size=2", headers=auth_headers(tok))
    assert r.json()["items"] == [] and r.json()["total_items"] == 5


def test_page_size_max_100_and_invalid_values_are_400(client, user_a):
    tok = user_a["access_token"]
    _make_projects(client, tok, 1)
    h = auth_headers(tok)
    assert client.get("/api/v1/projects?page_size=100", headers=h).status_code == 200
    for query in ("page_size=101", "page_size=0", "page=0", "page=-1", "page=abc", "page_size=abc"):
        r = client.get(f"/api/v1/projects?{query}", headers=h)
        assert r.status_code == 400, (query, r.text)
        assert r.json()["error"]["code"] == "validation_error"


def test_envelope_on_all_list_endpoints(client, user_a):
    tok = user_a["access_token"]
    project = make_project(client, tok)
    h = auth_headers(tok)
    client.post(f"/api/v1/projects/{project['id']}/buildings", json={"name": "B1"}, headers=h)
    endpoints = [
        "/api/v1/projects",
        f"/api/v1/projects/{project['id']}/buildings",
        f"/api/v1/projects/{project['id']}/systems",
        f"/api/v1/projects/{project['id']}/equipment",
        f"/api/v1/projects/{project['id']}/controllers",
        f"/api/v1/projects/{project['id']}/io-points",
        "/api/v1/io-points",
        "/api/v1/documents",
        "/api/v1/organisations",
        f"/api/v1/organisations/{user_a['organisations'][0]['id']}/memberships",
        f"/api/v1/organisations/{user_a['organisations'][0]['id']}/invitations",
        "/api/v1/audit",
    ]
    for url in endpoints:
        r = client.get(url, headers=h)
        assert r.status_code == 200, (url, r.text)
        body = r.json()
        assert set(body) == {"items", "page", "page_size", "total_items", "total_pages"}, url
