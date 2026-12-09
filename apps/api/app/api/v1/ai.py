from fastapi import APIRouter

from app.ai.gateway import AiGateway

router = APIRouter(prefix="/ai", tags=["ai"])


@router.get("/health")
def ai_health():
    """Honest per-provider status: configured / not_configured. No real
    provider call is made here."""
    return AiGateway().get_health()
