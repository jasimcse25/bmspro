"""AI gateway API (API_SPECIFICATION §28; AI_PROVIDER_ARCHITECTURE).

All endpoints are org-scoped and audit-logged. No endpoint accepts or
returns provider credentials. Sessions run inline in Phase 3 (no
Celery): POST returns 202 with the session's final status after inline
execution; clients poll GET /ai/sessions/{id} for the result.

Error mapping (the session is already marked failed when these raise):
- privacy gate → 422 ai_authorisation_required (no provider call made)
- quota exceeded → 403 entitlement_required
- no provider configured → 422 provider_not_configured
- provider/validation failure during the call → 202 with the session in
  status "failed" (the failure is a session outcome, readable via GET)
"""
import asyncio

from fastapi import APIRouter, Depends, Query
from sqlalchemy.orm import Session

from app.ai.errors import (
    AiAuthorisationRequiredError,
    AiCancelledError,
    AiEntitlementError,
    AiProviderError,
    AiValidationError,
    NotConfiguredError,
)
from app.ai.gateway import AiOrchestrationService, get_ai_service
from app.ai.tasks import (
    new_session,
    run_analyse_document,
    run_explain_issue,
    run_generate,
    run_review_requirements,
)
from app.api.v1.ai_common import audit_session_start, map_gateway_error, session_out, start_response
from app.api.v1.common import scoped_project, utcnow
from app.core.audit import write_audit
from app.core.database import get_db
from app.core.errors import ApiError
from app.core.pagination import Page, paginate
from app.core.security import TenantContext, require_roles, resolve_tenant
from app.models.ai import AiSession, AiUsageRecord
from app.models.document import Document
from app.models.qa_qc import QaQcIssue
from app.models.requirement import Requirement
from app.schemas.ai import (
    AiSessionCreate,
    AiSessionRead,
    AiUsageRead,
    AnalyseDocumentRequest,
    ExplainIssueRequest,
    ProviderRead,
    ReviewRequirementsRequest,
)

router = APIRouter(prefix="/ai", tags=["ai"])

_READ = Depends(resolve_tenant)
_WRITE = Depends(require_roles("owner", "admin", "engineer"))
_OWNER_ADMIN = Depends(require_roles("owner", "admin"))


def _scoped_session(db: Session, org_id: str, session_id: str) -> AiSession:
    session = (
        db.query(AiSession)
        .filter_by(id=session_id, organisation_id=org_id)
        .first()
    )
    if session is None:
        raise ApiError(404, "not_found", "AI session not found")
    return session


def _scoped_document(db: Session, org_id: str, document_id: str) -> Document:
    doc = (
        db.query(Document)
        .filter_by(id=document_id, organisation_id=org_id)
        .filter(Document.deleted_at.is_(None))
        .first()
    )
    if doc is None:
        raise ApiError(404, "not_found", "Document not found")
    return doc


@router.get("/health")
def ai_health(service: AiOrchestrationService = Depends(get_ai_service)):
    """Honest per-provider status: configured / not_configured. No real
    provider call is made here."""
    return service.get_health()


@router.get("/providers", response_model=list[ProviderRead])
async def list_providers(service: AiOrchestrationService = Depends(get_ai_service),
                         ctx: TenantContext = _READ):
    """Configured providers only, with live health (AI_PROVIDER_ARCHITECTURE
    §12: an unconfigured provider is not listed at all)."""
    return await service.list_providers_health()


@router.get("/providers/{provider}/health", response_model=ProviderRead)
async def provider_health(provider: str, ctx: TenantContext = _OWNER_ADMIN,
                          service: AiOrchestrationService = Depends(get_ai_service)):
    if provider not in service.providers:
        raise ApiError(404, "not_found", f"Unknown AI provider: {provider}")
    health = await service.check_provider_health(provider)
    return {
        "provider": provider,
        "model": service.providers[provider].model,
        "healthy": health.healthy,
        "latency_ms": health.latency_ms,
        "detail": health.detail,
        "last_checked_at": service._health.get(provider, {}).get("last_checked_at"),
    }


@router.get("/sessions", response_model=Page[AiSessionRead])
def list_sessions(
    ctx: TenantContext = _READ,
    db: Session = Depends(get_db),
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=20, ge=1, le=100),
    project_id: str | None = None,
    task_type: str | None = None,
    status: str | None = None,
    provider: str | None = None,
):
    q = db.query(AiSession).filter_by(organisation_id=ctx.organisation_id)
    if project_id:
        q = q.filter(AiSession.project_id == project_id)
    if task_type:
        q = q.filter(AiSession.task_type == task_type)
    if status:
        q = q.filter(AiSession.status == status)
    if provider:
        q = q.filter(AiSession.provider == provider)
    page_out = paginate(q.order_by(AiSession.created_at.desc()), page, page_size)
    page_out["items"] = [session_out(s) for s in page_out["items"]]
    return page_out


@router.post("/sessions", status_code=202)
async def create_session(
    payload: AiSessionCreate,
    ctx: TenantContext = _WRITE,
    db: Session = Depends(get_db),
    service: AiOrchestrationService = Depends(get_ai_service),
):
    project_id = payload.project_id
    document_id = payload.document_id
    if project_id:
        scoped_project(db, ctx.organisation_id, project_id)
    document = None
    if document_id:
        document = _scoped_document(db, ctx.organisation_id, document_id)
        if project_id is None:
            project_id = document.project_id
    task_type = payload.task_type
    if task_type in ("generate_text", "generate_structured_output") and not payload.input:
        raise ApiError(400, "validation_error", "input is required for generate tasks")
    if task_type == "analyse_document" and document is None:
        raise ApiError(400, "validation_error", "document_id is required for analyse_document")
    if task_type == "review_requirements" and project_id is None:
        raise ApiError(400, "validation_error", "project_id is required for review_requirements")
    if task_type == "explain_issue" and not payload.input:
        raise ApiError(400, "validation_error", "input is required for explain_issue")
    if task_type == "generate_structured_output" and payload.structured_schema is None:
        raise ApiError(400, "validation_error", "structured_schema is required for generate_structured_output")
    if task_type == "analyse_document" and document is not None \
            and document.project_id is None and project_id is None:
        raise ApiError(400, "validation_error",
                       "project_id is required to store extracted requirements")

    session = new_session(
        db, organisation_id=ctx.organisation_id, user_id=ctx.user.id, task_type=task_type,
        project_id=project_id, document_id=document_id,
        authorised=payload.authorised_to_send_externally,
        input_summary=(payload.input[:200] if payload.input else None),
    )
    audit_session_start(db, ctx, session)
    db.commit()
    try:
        if task_type == "analyse_document":
            await run_analyse_document(db, service, session, document, project_id,
                                       authorised=payload.authorised_to_send_externally,
                                       org_consent=ctx.organisation.ai_consent_external_providers)
        elif task_type == "review_requirements":
            if payload.input:
                # Review of caller-supplied text (no stored requirements).
                await _review_text(db, service, session, payload.input,
                                   payload.authorised_to_send_externally,
                                   ctx.organisation.ai_consent_external_providers)
            else:
                requirements = (
                    db.query(Requirement)
                    .filter_by(project_id=project_id, organisation_id=ctx.organisation_id)
                    .filter(Requirement.deleted_at.is_(None))
                    .order_by(Requirement.reference)
                    .all()
                )
                if not requirements:
                    raise ApiError(400, "validation_error", "No requirements to review in this project")
                await run_review_requirements(
                    db, service, session, requirements,
                    authorised=payload.authorised_to_send_externally,
                    org_consent=ctx.organisation.ai_consent_external_providers,
                )
        elif task_type == "explain_issue":
            await run_explain_issue(db, service, session, payload.input,
                                    authorised=payload.authorised_to_send_externally,
                                    org_consent=ctx.organisation.ai_consent_external_providers)
        else:
            await run_generate(db, service, session, task_type, payload.input,
                               authorised=payload.authorised_to_send_externally,
                               org_consent=ctx.organisation.ai_consent_external_providers,
                               provider_pref=payload.provider, model_pref=payload.model,
                               structured_schema=payload.structured_schema)
    except (AiAuthorisationRequiredError, AiEntitlementError, NotConfiguredError, AiCancelledError) as exc:
        raise map_gateway_error(exc, session) from None
    except (AiProviderError, AiValidationError):
        # Failure during/after a provider call: the session is failed and
        # the client reads the outcome via GET.
        db.refresh(session)
        return start_response(session)
    return start_response(session)


async def _review_text(db: Session, service, session: AiSession, input_text: str,
                       authorised: bool, org_consent: bool) -> dict:
    """Review caller-supplied requirement text (no stored requirements)."""
    from app.ai.prompts import REVIEW_PROMPT, REVIEW_TEMPLATE_VERSION
    from app.ai.schemas import RequirementsReviewResult
    from app.ai.tasks import complete_session

    session.prompt_template_version = REVIEW_TEMPLATE_VERSION
    db.add(session)
    db.commit()
    prompt = REVIEW_PROMPT.replace("{input_text}", input_text)
    response = await service.run_call(
        db, session, task_type="review_requirements", prompt=prompt, input_text=input_text,
        structured_schema=RequirementsReviewResult.model_json_schema(),
        structured_model=RequirementsReviewResult,
        authorised=authorised, org_consent=org_consent,
    )
    validated = RequirementsReviewResult.model_validate(response.structured or {})
    findings = [
        {"requirement_reference": f.requirement_reference,
         "severity": f.normalised_severity(), "finding_type": f.normalised_finding_type(),
         "message": f.message, "suggestion": f.suggestion}
        for f in validated.findings
    ]
    result = {"ai_generated": True, "provider": response.provider, "model": response.model,
              "fallback_used": session.fallback_used, "findings": findings,
              "count": len(findings), "advisory_only": True}
    complete_session(db, session, result, f"AI review: {len(findings)} advisory finding(s)")
    return result


@router.get("/sessions/{session_id}", response_model=AiSessionRead)
def get_session(session_id: str, ctx: TenantContext = _READ, db: Session = Depends(get_db)):
    return session_out(_scoped_session(db, ctx.organisation_id, session_id))


@router.post("/sessions/{session_id}/cancel", response_model=AiSessionRead)
async def cancel_session(session_id: str, ctx: TenantContext = _WRITE,
                         db: Session = Depends(get_db),
                         service: AiOrchestrationService = Depends(get_ai_service)):
    session = _scoped_session(db, ctx.organisation_id, session_id)
    if session.status != "running":
        raise ApiError(409, "session_not_cancellable", f"Session is {session.status}")
    live = service.cancel_running(session.id)
    if live:
        # The running task marks the session cancelled as it unwinds;
        # wait briefly (bounded) so the response reflects the outcome.
        for _ in range(100):
            await asyncio.sleep(0.05)
            db.refresh(session)
            if session.status != "running":
                break
    if session.status == "running":
        # No live task (e.g. the executing request dropped): watchdog-cancel.
        session.status = "cancelled"
        session.error_message = "cancelled by user"
        session.completed_at = utcnow()
        db.add(session)
        db.commit()
    write_audit(db, action="ai_call", resource_type="ai_session",
                organisation_id=ctx.organisation_id, user_id=ctx.user.id,
                resource_id=session.id, details={"action": "cancel", "status": session.status})
    db.commit()
    return session_out(session)


@router.get("/sessions/{session_id}/usage", response_model=Page[AiUsageRead])
def session_usage(session_id: str, ctx: TenantContext = _OWNER_ADMIN,
                  db: Session = Depends(get_db),
                  page: int = Query(default=1, ge=1),
                  page_size: int = Query(default=20, ge=1, le=100)):
    session = _scoped_session(db, ctx.organisation_id, session_id)
    q = db.query(AiUsageRecord).filter_by(ai_session_id=session.id)
    return paginate(q.order_by(AiUsageRecord.created_at), page, page_size)


@router.post("/analyse-document", status_code=202)
async def analyse_document(
    payload: AnalyseDocumentRequest,
    ctx: TenantContext = _WRITE,
    db: Session = Depends(get_db),
    service: AiOrchestrationService = Depends(get_ai_service),
):
    document = _scoped_document(db, ctx.organisation_id, payload.document_id)
    if payload.task is not None and payload.task != "analyse_document":
        raise ApiError(400, "validation_error",
                       "task must be 'analyse_document' for this endpoint")
    project_id = payload.project_id or document.project_id
    if payload.project_id and document.project_id and payload.project_id != document.project_id:
        raise ApiError(400, "validation_error", "project_id does not match the document's project")
    if project_id is None:
        raise ApiError(400, "validation_error",
                       "project_id is required to store extracted requirements")
    scoped_project(db, ctx.organisation_id, project_id)
    session = new_session(
        db, organisation_id=ctx.organisation_id, user_id=ctx.user.id,
        task_type="analyse_document", project_id=project_id, document_id=document.id,
        authorised=payload.authorised_to_send_externally,
        input_summary=f"Document: {document.name}",
    )
    audit_session_start(db, ctx, session)
    db.commit()
    try:
        await run_analyse_document(db, service, session, document, project_id,
                                   authorised=payload.authorised_to_send_externally,
                                   org_consent=ctx.organisation.ai_consent_external_providers)
    except (AiAuthorisationRequiredError, AiEntitlementError, NotConfiguredError, AiCancelledError) as exc:
        raise map_gateway_error(exc, session) from None
    except (AiProviderError, AiValidationError):
        db.refresh(session)
        return start_response(session)
    return start_response(session)


@router.post("/review-requirements", status_code=202)
async def review_requirements(
    payload: ReviewRequirementsRequest,
    ctx: TenantContext = _WRITE,
    db: Session = Depends(get_db),
    service: AiOrchestrationService = Depends(get_ai_service),
):
    scoped_project(db, ctx.organisation_id, payload.project_id)
    q = (
        db.query(Requirement)
        .filter_by(project_id=payload.project_id, organisation_id=ctx.organisation_id)
        .filter(Requirement.deleted_at.is_(None))
    )
    if payload.requirement_ids:
        q = q.filter(Requirement.id.in_(payload.requirement_ids))
    requirements = q.order_by(Requirement.reference).all()
    if payload.requirement_ids and len(requirements) != len(set(payload.requirement_ids)):
        raise ApiError(404, "not_found", "One or more requirements were not found in this project")
    if not requirements:
        raise ApiError(400, "validation_error", "No requirements to review in this project")
    session = new_session(
        db, organisation_id=ctx.organisation_id, user_id=ctx.user.id,
        task_type="review_requirements", project_id=payload.project_id,
        authorised=payload.authorised_to_send_externally,
        input_summary=f"{len(requirements)} requirement(s) to review",
    )
    audit_session_start(db, ctx, session)
    db.commit()
    try:
        await run_review_requirements(db, service, session, requirements,
                                      authorised=payload.authorised_to_send_externally,
                                      org_consent=ctx.organisation.ai_consent_external_providers)
    except (AiAuthorisationRequiredError, AiEntitlementError, NotConfiguredError, AiCancelledError) as exc:
        raise map_gateway_error(exc, session) from None
    except (AiProviderError, AiValidationError):
        db.refresh(session)
        return start_response(session)
    return start_response(session)


@router.post("/explain-issue", status_code=202)
async def explain_issue(
    payload: ExplainIssueRequest,
    # Phase 5: qa may call explain-issue (API §28); Phase 3 used the
    # owner/admin/engineer-only _WRITE dep.
    ctx: TenantContext = Depends(require_roles("owner", "admin", "engineer", "qa")),
    db: Session = Depends(get_db),
    service: AiOrchestrationService = Depends(get_ai_service),
):
    scoped_project(db, ctx.organisation_id, payload.project_id)
    # Phase 5 (roadmap §7): a real issue_id is RESOLVED to the QA/QC
    # issue — its title/description/severity/status become the
    # session input. A cross-org / unknown issue id is a 404 before
    # any provider call. The AI result stays advisory / unverified.
    if payload.issue_id:
        issue = (
            db.query(QaQcIssue)
            .filter_by(id=payload.issue_id, organisation_id=ctx.organisation_id,
                       project_id=payload.project_id)
            .filter(QaQcIssue.deleted_at.is_(None))
            .first()
        )
        if issue is None:
            raise ApiError(404, "not_found", "QA/QC issue not found in this project")
        description = (
            f"QA/QC issue {issue.reference} [{issue.severity}, status {issue.status}]: "
            f"{issue.title}"
            + (f" — {issue.description}" if issue.description else "")
        )
        if payload.description:
            description += f"\nAdditional context: {payload.description}"
    else:
        if not payload.description:
            raise ApiError(400, "validation_error",
                           "description is required when issue_id is not given")
        description = payload.description
    session = new_session(
        db, organisation_id=ctx.organisation_id, user_id=ctx.user.id,
        task_type="explain_issue", project_id=payload.project_id,
        authorised=payload.authorised_to_send_externally,
        input_summary=description[:200],
    )
    audit_session_start(db, ctx, session)
    db.commit()
    try:
        await run_explain_issue(db, service, session, description,
                                authorised=payload.authorised_to_send_externally,
                                org_consent=ctx.organisation.ai_consent_external_providers)
    except (AiAuthorisationRequiredError, AiEntitlementError, NotConfiguredError, AiCancelledError) as exc:
        raise map_gateway_error(exc, session) from None
    except (AiProviderError, AiValidationError):
        db.refresh(session)
        return start_response(session)
    return start_response(session)
