"""Shared helpers for the AI routers (ai.py, requirements.py,
control_sequences.py): session response labelling and gateway-error
mapping, so all three map the same errors the same way.

Error mapping (the session is already marked failed when these raise):
- privacy gate → 422 ai_authorisation_required (no provider call made)
- quota exceeded → 403 entitlement_required
- no provider configured → 422 provider_not_configured
- provider/validation failure during the call → the caller returns 202
  with the session in status "failed" (a session outcome, readable via
  GET /ai/sessions/{id})
"""
from app.ai.errors import (
    AiAuthorisationRequiredError,
    AiCancelledError,
    AiEntitlementError,
    NotConfiguredError,
)
from app.core.audit import write_audit
from app.core.errors import ApiError
from app.models.ai import AiSession

DISCLAIMER = "AI-generated engineering assistance. Verify before use. Do not deploy to live equipment."


def session_out(session: AiSession) -> dict:
    """Session read with the §14 labelling. Local extraction is NOT
    AI-generated: its result carries ai_generated=False and no disclaimer."""
    result = dict(session.result_json or {})
    ai_generated = bool(result.get("ai_generated", False))
    return {
        "id": session.id,
        "organisation_id": session.organisation_id,
        "project_id": session.project_id,
        "user_id": session.user_id,
        "task_type": session.task_type,
        "provider": session.provider,
        "model": session.model,
        "status": session.status,
        "input_summary": session.input_summary,
        "output_summary": session.output_summary,
        "result": result or None,
        "document_id": session.document_id,
        "authorised_to_send_externally": session.authorised_to_send_externally,
        "fallback_used": session.fallback_used,
        "prompt_template_version": session.prompt_template_version,
        "error_message": session.error_message,
        "ai_generated": ai_generated,
        "unverified": ai_generated,
        "disclaimer": DISCLAIMER if ai_generated else None,
        "extraction_mode": result.get("extraction_mode"),
        "started_at": session.started_at,
        "completed_at": session.completed_at,
        "created_at": session.created_at,
        "updated_at": session.updated_at,
    }


def start_response(session: AiSession) -> dict:
    """POST responses carry both `ai_session_id` (the §28 contract) and
    the full session read."""
    out = session_out(session)
    out["ai_session_id"] = session.id
    return out


def map_gateway_error(exc: Exception, session: AiSession) -> ApiError:
    if isinstance(exc, AiAuthorisationRequiredError):
        return ApiError(422, "ai_authorisation_required", str(exc),
                        details={"ai_session_id": session.id})
    if isinstance(exc, AiEntitlementError):
        return ApiError(403, "entitlement_required", str(exc),
                        details={"ai_session_id": session.id})
    if isinstance(exc, NotConfiguredError):
        return ApiError(422, "provider_not_configured", str(exc),
                        details={"ai_session_id": session.id})
    if isinstance(exc, AiCancelledError):
        return ApiError(409, "session_cancelled", "AI session was cancelled",
                        details={"ai_session_id": session.id})
    raise exc  # AiProviderError / AiValidationError are session outcomes


def audit_session_start(db, ctx, session: AiSession, extra: dict | None = None) -> None:
    details = {"task_type": session.task_type}
    if extra:
        details.update(extra)
    write_audit(db, action="ai_call", resource_type="ai_session",
                organisation_id=ctx.organisation_id, user_id=ctx.user.id,
                resource_id=session.id, details=details)
