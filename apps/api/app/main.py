"""BMS Engineering Pro AI — FastAPI entrypoint."""
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.api.v1 import ai, auth, health, io_points, organisations, projects
from app.core.config import get_settings

settings = get_settings()

app = FastAPI(title=settings.app_name, version="0.1.0", description="BMS Engineering Pro AI API (Phase 1)")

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
app.include_router(io_points.router, prefix="/api/v1")
app.include_router(auth.router, prefix="/api/v1")
app.include_router(ai.router, prefix="/api/v1")


@app.get("/")
def root():
    return {"service": settings.app_name, "status": "ok", "api_version": "v1"}
