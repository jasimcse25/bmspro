from fastapi import APIRouter

router = APIRouter(tags=["health"])


@router.get("/health")
def health():
    return {"status": "ok", "service": "bmspro-api"}


@router.get("/api/v1/health")
def health_v1():
    return {"status": "ok", "service": "bmspro-api", "api_version": "v1"}
