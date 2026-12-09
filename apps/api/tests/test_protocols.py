"""Phase 4 BACnet/Modbus offline-tools tests (API_SPECIFICATION §21).

Covers: CRUD, validation rules (ranges, allowlists, duplicates in DB
and in file), CSV import (per-row errors, no whole-file failure),
CSV export (org-scoped), and the no-live-network assertion (source
scan of the protocols modules for socket/bacpypes/pymodbus).
"""
import io
import pathlib

from tests.conftest import auth_headers, make_project

BACNET_CSV = """io_point_id,device_instance,object_type,object_instance,object_name
,1001,analog-input,1,SAT
,1001,analog-input,2,RAT
,1001,analog-input,1,DUPLICATE-IN-FILE
,-1,analog-input,3,BAD-DEVICE
,1002,analog-mystery,4,BAD-TYPE
"""

MODBUS_CSV = """io_point_id,device_address,register_type,register_address,data_type
,1,holding_register,40001,uint16
,1,holding_register,40002,float32
,1,holding_register,40001,DUPLICATE-IN-FILE
,300,holding_register,40003,uint16
,2,coil,5,not-a-type
"""


def test_bacnet_crud_and_duplicate_409(client, user_a):
    tok = user_a["access_token"]
    project = make_project(client, tok)
    body = {"device_instance": 1001, "object_type": "analog-input",
            "object_instance": 1, "object_name": "SAT"}
    r = client.post(f"/api/v1/projects/{project['id']}/bacnet-mappings",
                    json=body, headers=auth_headers(tok))
    assert r.status_code == 201, r.text
    mapping = r.json()
    assert mapping["object_name"] == "SAT"
    # Duplicate key in the project → 409.
    r = client.post(f"/api/v1/projects/{project['id']}/bacnet-mappings",
                    json=body, headers=auth_headers(tok))
    assert r.status_code == 409
    # Invalid object_type → 400; negative instance → 400.
    r = client.post(f"/api/v1/projects/{project['id']}/bacnet-mappings",
                    json={"device_instance": 1, "object_type": "analog-mystery",
                          "object_instance": 1}, headers=auth_headers(tok))
    assert r.status_code == 400
    r = client.post(f"/api/v1/projects/{project['id']}/bacnet-mappings",
                    json={"device_instance": -1, "object_type": "analog-input",
                          "object_instance": 1}, headers=auth_headers(tok))
    assert r.status_code == 400
    # PATCH + soft-delete.
    r = client.patch(f"/api/v1/bacnet-mappings/{mapping['id']}",
                     json={"object_name": "Supply Air Temp"}, headers=auth_headers(tok))
    assert r.status_code == 200 and r.json()["object_name"] == "Supply Air Temp"
    r = client.delete(f"/api/v1/bacnet-mappings/{mapping['id']}", headers=auth_headers(tok))
    assert r.status_code == 204
    assert client.get(f"/api/v1/bacnet-mappings/{mapping['id']}",
                      headers=auth_headers(tok)).status_code == 404


def test_bacnet_validate_and_import(client, user_a):
    tok = user_a["access_token"]
    project = make_project(client, tok)
    base = f"/api/v1/projects/{project['id']}/bacnet-mappings"
    # JSON validate: duplicate-in-file, bad device, bad type.
    r = client.post(f"{base}/validate",
                    json={"rows": [
                        {"device_instance": 1001, "object_type": "analog-input",
                         "object_instance": 1, "object_name": "SAT"},
                        {"device_instance": 1001, "object_type": "analog-input",
                         "object_instance": 1, "object_name": "DUP"},
                        {"device_instance": -1, "object_type": "analog-input",
                         "object_instance": 3, "object_name": "BAD"},
                        {"device_instance": 1002, "object_type": "analog-mystery",
                         "object_instance": 4, "object_name": "BAD2"},
                    ]}, headers=auth_headers(tok))
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["total_rows"] == 4 and body["rows_with_issues"] == 3
    assert body["issues"][0]["row"] == 2  # duplicate within the file
    assert body["issues"][1]["row"] == 3  # device_instance < 0
    assert body["issues"][2]["row"] == 4  # unknown object_type
    # CSV import: 2 created, 3 failed (rows are 1-based file lines).
    r = client.post(f"{base}/import",
                    files={"file": ("bacnet.csv", io.BytesIO(BACNET_CSV.encode()), "text/csv")},
                    headers=auth_headers(tok))
    assert r.status_code == 200, r.text
    summary = r.json()
    assert summary["created"] == 2 and summary["skipped"] == 0
    assert len(summary["errors"]) == 3
    assert [e["row"] for e in summary["errors"]] == [4, 5, 6]
    # Re-importing the same file now fails the two valid rows as
    # duplicates against the DB.
    r = client.post(f"{base}/import",
                    files={"file": ("bacnet.csv", io.BytesIO(BACNET_CSV.encode()), "text/csv")},
                    headers=auth_headers(tok))
    assert r.json()["created"] == 0
    assert len(r.json()["errors"]) == 5
    # Export contains only the two created rows.
    r = client.get(f"{base}/export", headers=auth_headers(tok))
    assert r.status_code == 200
    lines = [ln for ln in r.text.strip().splitlines() if ln]
    assert lines[0] == "io_point_id,device_instance,object_type,object_instance,object_name"
    assert len(lines) == 3
    assert "SAT" in r.text and "RAT" in r.text


def test_modbus_crud_validate_import_export(client, user_a):
    tok = user_a["access_token"]
    project = make_project(client, tok)
    base = f"/api/v1/projects/{project['id']}/modbus-mappings"
    body = {"device_address": 1, "register_type": "holding_register",
            "register_address": 40001, "data_type": "uint16"}
    r = client.post(base, json=body, headers=auth_headers(tok))
    assert r.status_code == 201, r.text
    mapping = r.json()
    # Duplicate → 409; address 248 → 400; bad register_type → 400.
    assert client.post(base, json=body, headers=auth_headers(tok)).status_code == 409
    assert client.post(base, json={**body, "device_address": 248},
                       headers=auth_headers(tok)).status_code == 400
    assert client.post(base, json={**body, "register_type": "holding",
                                   "register_address": 40002},
                       headers=auth_headers(tok)).status_code == 400
    # JSON validate: bad address, bad data_type.
    r = client.post(f"{base}/validate",
                    json={"rows": [
                        {"device_address": 300, "register_type": "coil",
                         "register_address": 1, "data_type": "bool"},
                        {"device_address": 2, "register_type": "coil",
                         "register_address": 5, "data_type": "not-a-type"},
                    ]}, headers=auth_headers(tok))
    body = r.json()
    assert body["total_rows"] == 2 and body["rows_with_issues"] == 2
    # CSV import into a fresh project: 2 created, 3 failed.
    project2 = make_project(client, tok, name="Tower B BMS", code="TOWER-B")
    base2 = f"/api/v1/projects/{project2['id']}/modbus-mappings"
    r = client.post(f"{base2}/import",
                    files={"file": ("modbus.csv", io.BytesIO(MODBUS_CSV.encode()), "text/csv")},
                    headers=auth_headers(tok))
    assert r.status_code == 200, r.text
    summary = r.json()
    assert summary["created"] == 2
    assert [e["row"] for e in summary["errors"]] == [4, 5, 6]
    r = client.get(f"{base2}/export", headers=auth_headers(tok))
    assert r.status_code == 200
    lines = [ln for ln in r.text.strip().splitlines() if ln]
    assert lines[0] == "io_point_id,device_address,register_type,register_address,data_type"
    assert len(lines) == 3
    # The first project's mapping is untouched (per-project scoping).
    listing = client.get(base, headers=auth_headers(tok)).json()
    assert listing["total_items"] == 1


def test_protocols_cross_org_404(client, user_a, user_b):
    tok_a = user_a["access_token"]
    tok_b = user_b["access_token"]
    project = make_project(client, tok_a)
    r = client.post(f"/api/v1/projects/{project['id']}/bacnet-mappings",
                    json={"device_instance": 1, "object_type": "analog-input",
                          "object_instance": 1, "object_name": "SAT"},
                    headers=auth_headers(tok_a))
    mapping = r.json()
    r = client.post(f"/api/v1/projects/{project['id']}/modbus-mappings",
                    json={"device_address": 1, "register_type": "coil",
                          "register_address": 1, "data_type": "bool"},
                    headers=auth_headers(tok_a))
    modbus = r.json()
    for url in (f"/api/v1/projects/{project['id']}/bacnet-mappings",
                f"/api/v1/projects/{project['id']}/modbus-mappings",
                f"/api/v1/bacnet-mappings/{mapping['id']}",
                f"/api/v1/modbus-mappings/{modbus['id']}",
                f"/api/v1/projects/{project['id']}/bacnet-mappings/export",
                f"/api/v1/projects/{project['id']}/modbus-mappings/export"):
        assert client.get(url, headers=auth_headers(tok_b)).status_code == 404


def test_no_live_network_client_in_protocols():
    """Roadmap §6 exit criterion: no code path in this phase opens a
    live network connection to a device. The protocols modules must
    not import a socket/network client or a BACnet/Modbus library.
    Checked on the AST (imports only), so docstrings that *name* the
    banned libraries do not trip the check."""
    import ast

    api_dir = pathlib.Path(__file__).resolve().parents[1]
    files = [
        api_dir / "app" / "api" / "v1" / "protocols.py",
        api_dir / "app" / "core" / "protocol_validation.py",
        api_dir / "app" / "models" / "protocols.py",
    ]
    banned = {"socket", "bacpypes", "pymodbus", "BAC0", "minimalmodbus"}
    for path in files:
        tree = ast.parse(path.read_text())
        for node in ast.walk(tree):
            if isinstance(node, ast.Import):
                for alias in node.names:
                    assert alias.name.split(".")[0] not in banned, (path, alias.name)
            elif isinstance(node, ast.ImportFrom):
                assert (node.module or "").split(".")[0] not in banned, (path, node.module)
            elif isinstance(node, ast.Attribute):
                # `socket.<anything>` requires the socket module; also
                # forbid calling a bare `socket` name as a constructor.
                if isinstance(node.value, ast.Name) and node.value.id == "socket":
                    raise AssertionError(f"{path}: socket attribute use")
