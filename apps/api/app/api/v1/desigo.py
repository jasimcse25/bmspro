"""Desigo CC workspace (API_SPECIFICATION §22.2, Phase 5).

OFFLINE / import-based data organisation only. **No native Desigo
CC integration is claimed or built** — no endpoint here opens a
live network connection to a Desigo system, and there is no socket /
Desigo client code anywhere in this module (see
`tests/test_phase5.py::test_no_live_network_client_in_siemens_desigo`,
which AST-scans this module and `siemens.py`).

Identical shape to the Siemens workspace (§22.1); the two tables
are deliberately separate (DATABASE_SCHEMA §9.5). All routes are
built by the shared factory in `siemens.py`.
"""
from app.api.v1.siemens import make_workspace_router
from app.models.siemens import DesigoItem

router = make_workspace_router("desigo", DesigoItem, "Desigo item", "desigo_item")
