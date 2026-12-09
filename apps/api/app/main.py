"""BMS Engineering Pro AI — FastAPI entrypoint."""
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.api.v1 import (
    ai,
    audit,
    auth,
    billing,
    buildings,
    control_sequences,
    controllers,
    dashboard,
    deployment,
    desigo,
    documents,
    equipment,
    graphics,
    handover,
    health,
    hlc,
    hvac,
    io_points,
    organisations,
    projects,
    protocols,
    qa_qc,
    reports,
    requirements,
    siemens,
    systems,
    testing,
    trends,
    alarms,
    users,
)
from app.core.config import get_settings
from app.core.errors import install_error_handlers

settings = get_settings()

app = FastAPI(title=settings.app_name, version="0.7.0", description="BMS Engineering Pro AI API (Phase 6 — backend)")

install_error_handlers(app)

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(health.router)
app.include_router(organisations.router, prefix="/api/v1")
app.include_router(projects.router, prefix="/api/v1")
app.include_router(buildings.router, prefix="/api/v1")
app.include_router(systems.router, prefix="/api/v1")
app.include_router(equipment.router, prefix="/api/v1")
app.include_router(controllers.router, prefix="/api/v1")
app.include_router(io_points.router, prefix="/api/v1")
app.include_router(documents.router, prefix="/api/v1")
app.include_router(requirements.router, prefix="/api/v1")
app.include_router(control_sequences.router, prefix="/api/v1")
app.include_router(hlc.router, prefix="/api/v1")
app.include_router(dashboard.router, prefix="/api/v1")
app.include_router(audit.router, prefix="/api/v1")
app.include_router(auth.router, prefix="/api/v1")
app.include_router(users.router, prefix="/api/v1")
app.include_router(ai.router, prefix="/api/v1")
app.include_router(testing.router, prefix="/api/v1")
app.include_router(hvac.router, prefix="/api/v1")
app.include_router(protocols.router, prefix="/api/v1")
app.include_router(reports.router, prefix="/api/v1")
app.include_router(siemens.router, prefix="/api/v1")
app.include_router(desigo.router, prefix="/api/v1")
app.include_router(graphics.router, prefix="/api/v1")
app.include_router(alarms.router, prefix="/api/v1")
app.include_router(trends.router, prefix="/api/v1")
app.include_router(qa_qc.router, prefix="/api/v1")
app.include_router(handover.router, prefix="/api/v1")
app.include_router(billing.router, prefix="/api/v1")
app.include_router(deployment.router, prefix="/api/v1")


@app.get("/")
def root():
    return {"service": settings.app_name, "status": "ok", "api_version": "v1"}


@app.get("/api/v1/version")
def version():
    return {"api_version": "v1", "app_version": "0.7.0", "schema_version": "0008"}
