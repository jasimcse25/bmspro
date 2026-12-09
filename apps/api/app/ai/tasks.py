"""AI task handlers (Phase 3).

Thin task-specific layers over `AiOrchestrationService.run_call`:
they assemble prompts, run the gateway call, validate/persist the
result, and complete the session. They never call a provider directly.

Two extraction modes for `analyse_document`:
(a) a provider is configured → the provider extracts structured
    requirements (Pydantic-validated); rows carry `ai_extracted=True`;
(b) no provider is configured → deterministic local text parsing
    (`app/ai/local_extraction.py`); rows carry `ai_extracted=False`
    and the result is labelled "local extraction, no AI provider".
    Local parsing is never presented as AI output.

Sessions run inline in Phase 3 (no Celery): the API endpoint awaits
these handlers and returns 202 with the session's final status.
"""
import re

from sqlalchemy.orm import Session

from app.ai.local_extraction import (
    LOCAL_EXTRACTION_LABEL,
    MAX_INPUT_CHARS,
    extract_requirements_local,
    extract_text_from_bytes,
)
from app.ai.prompts import (
    EXPLAIN_PROMPT,
    EXPLAIN_TEMPLATE_VERSION,
    EXTRACTION_PROMPT,
    EXTRACTION_TEMPLATE_VERSION,
    REVIEW_PROMPT,
    REVIEW_TEMPLATE_VERSION,
    SEQUENCE_DRAFT_PROMPT,
    SEQUENCE_DRAFT_TEMPLATE_VERSION,
)
from app.ai.schemas import RequirementExtractionResult, RequirementsReviewResult
from app.core.audit import write_audit
from app.core.errors import ApiError
from app.core.storage import get_storage
from app.models.ai import AiSession
from app.models.control_sequence import ControlSequence
from app.models.document import Document, DocumentRevision
from app.models.requirement import Requirement


def new_session(db: Session, *, organisation_id: str, user_id: str, task_type: str,
                project_id: str | None = None, document_id: str | None = None,
                authorised: bool = False, input_summary: str | None = None,
                prompt_template_version: str | None = None) -> AiSession:
    session = AiSession(
        organisation_id=organisation_id,
        project_id=project_id,
        user_id=user_id,
        task_type=task_type,
        status="running",
        document_id=document_id,
        authorised_to_send_externally=authorised,
        input_summary=input_summary,
        prompt_template_version=prompt_template_version,
        created_by=user_id,
    )
    db.add(session)
    db.commit()
    db.refresh(session)
    return session


def complete_session(db: Session, session: AiSession, result: dict, output_summary: str) -> None:
    from app.ai.gateway import _utcnow

    session.status = "completed"
    session.result_json = result
    session.output_summary = output_summary
    session.completed_at = _utcnow()
    db.add(session)
    db.commit()


def fail_session(db: Session, session: AiSession, message: str) -> None:
    from app.ai.gateway import _utcnow

    session.status = "failed"
    session.error_message = message
    session.completed_at = _utcnow()
    db.add(session)
    db.commit()


def _next_requirement_number(db: Session, project_id: str) -> int:
    """One past the highest existing REQ-nnn reference in the project
    (soft-deleted rows ignored). Callers assign references sequentially
    from this number — see _create_requirement_rows."""
    refs = [
        r[0] for r in db.query(Requirement.reference)
        .filter_by(project_id=project_id)
        .filter(Requirement.deleted_at.is_(None)).all()
    ]
    max_n = 0
    for ref in refs:
        match = re.fullmatch(r"REQ-(\d+)", ref or "")
        if match:
            max_n = max(max_n, int(match.group(1)))
    return max_n + 1


def _create_requirement_rows(db: Session, *, organisation_id: str, project_id: str,
                             document_id: str | None, session_id: str,
                             items: list[dict], ai_extracted: bool) -> list[Requirement]:
    # Assign references sequentially from one base number. The session is
    # flushed only after the loop, so querying the next reference per item
    # would return the same value every time (unflushed rows are invisible
    # to the query) and every row would get REQ-001 → UNIQUE violation.
    next_n = _next_requirement_number(db, project_id)
    rows: list[Requirement] = []
    for item in items:
        reference = f"REQ-{next_n:03d}"
        next_n += 1
        source_section = item.get("source_section")
        confidence = item.get("confidence")
        description_parts = []
        if source_section:
            description_parts.append(f"Source section: {source_section}")
        if confidence is not None:
            description_parts.append(f"Confidence: {confidence:.2f}")
        row = Requirement(
            organisation_id=organisation_id,
            project_id=project_id,
            source_document_id=document_id,
            reference=reference,
            title=item["text"],
            description="; ".join(description_parts) or None,
            category=item.get("category") or "other",
            status="draft",
            ai_extracted=ai_extracted,
            ai_session_id=session_id,
        )
        db.add(row)
        rows.append(row)
    db.flush()
    return rows


def _document_text(db: Session, document: Document) -> str | None:
    """Extracted text of the document's current revision, or None when
    the file has no extractable text in Phase 3 (e.g. PDF/DOCX binary)."""
    if not document.current_revision_id:
        return None
    revision = db.get(DocumentRevision, document.current_revision_id)
    if revision is None:
        return None
    try:
        data = get_storage().read(revision.storage_path)
    except (FileNotFoundError, OSError, ValueError):
        return None
    return extract_text_from_bytes(data, revision.filename)


async def run_analyse_document(db: Session, service, session: AiSession,
                               document: Document, project_id: str, *,
                               authorised: bool, org_consent: bool) -> dict:
    """Extract requirements from a document into draft requirements.

    Returns the session result dict. Raises ApiError (422) when the
    document has no extractable text; the session is marked failed.
    Provider failures raise the gateway's AiError (session already failed)."""
    text = _document_text(db, document)
    if not text:
        fail_session(db, session, "no_extractable_text: the document has no text "
                                  "that Phase 3 can extract (PDF/DOCX parsing is not implemented)")
        raise ApiError(422, "no_extractable_text",
                       "This document has no extractable text (Phase 3 reads text-based "
                       "documents; PDF/DOCX parsing is not implemented).",
                       details={"ai_session_id": session.id})
    truncated = len(text) > MAX_INPUT_CHARS
    usable_text = text[:MAX_INPUT_CHARS]

    if not service.has_configured_provider():
        # Mode (b): deterministic local parsing — never presented as AI.
        items = extract_requirements_local(usable_text)
        rows = _create_requirement_rows(
            db, organisation_id=session.organisation_id, project_id=project_id,
            document_id=document.id, session_id=session.id, items=items, ai_extracted=False)
        db.commit()
        result = {
            "extraction_mode": "local",
            "label": LOCAL_EXTRACTION_LABEL,
            "ai_generated": False,
            "requirements_created": [r.id for r in rows],
            "count": len(rows),
            "truncated": truncated,
        }
        complete_session(db, session, result,
                         f"Local extraction: {len(rows)} draft requirement(s) from {document.name}")
        write_audit(db, action="ai_call", resource_type="ai_session",
                    organisation_id=session.organisation_id, user_id=session.user_id,
                    resource_id=session.id,
                    details={"task_type": "analyse_document", "extraction_mode": "local",
                             "document_id": document.id, "requirements_created": len(rows)})
        db.commit()
        return result

    # Mode (a): provider extraction, Pydantic-validated.
    session.prompt_template_version = EXTRACTION_TEMPLATE_VERSION
    db.add(session)
    db.commit()
    prompt = EXTRACTION_PROMPT.replace("{document_text}", usable_text)
    response = await service.run_call(
        db, session, task_type="analyse_document", prompt=prompt,
        input_text=usable_text, document_id=document.id,
        structured_schema=RequirementExtractionResult.model_json_schema(),
        structured_model=RequirementExtractionResult,
        authorised=authorised, org_consent=org_consent,
    )
    validated = RequirementExtractionResult.model_validate(response.structured or {})
    items = [
        {"text": item.text, "source_section": item.source_section,
         "category": item.normalised_category(), "confidence": item.confidence}
        for item in validated.requirements
    ]
    rows = _create_requirement_rows(
        db, organisation_id=session.organisation_id, project_id=project_id,
        document_id=document.id, session_id=session.id, items=items, ai_extracted=True)
    db.commit()
    result = {
        "extraction_mode": "provider",
        "ai_generated": True,
        "provider": response.provider,
        "model": response.model,
        "fallback_used": session.fallback_used,
        "requirements_created": [r.id for r in rows],
        "count": len(rows),
        "truncated": truncated,
    }
    complete_session(db, session, result,
                     f"AI extraction: {len(rows)} draft requirement(s) from {document.name}")
    write_audit(db, action="ai_call", resource_type="ai_session",
                organisation_id=session.organisation_id, user_id=session.user_id,
                resource_id=session.id,
                details={"task_type": "analyse_document", "extraction_mode": "provider",
                         "provider": response.provider, "model": response.model,
                         "document_id": document.id, "requirements_created": len(rows)})
    db.commit()
    return result


async def run_review_requirements(db: Session, service, session: AiSession,
                                  requirements: list[Requirement], *,
                                  authorised: bool, org_consent: bool) -> dict:
    """Review requirements; findings are advisory only and do NOT change
    any requirement's status."""
    lines = []
    for req in requirements:
        line = f"{req.reference}: {req.title}"
        if req.description:
            line += f" — {req.description}"
        lines.append(line)
    input_text = "\n".join(lines)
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
         "severity": f.normalised_severity(),
         "finding_type": f.normalised_finding_type(),
         "message": f.message, "suggestion": f.suggestion}
        for f in validated.findings
    ]
    result = {
        "ai_generated": True,
        "provider": response.provider,
        "model": response.model,
        "fallback_used": session.fallback_used,
        "findings": findings,
        "count": len(findings),
        "advisory_only": True,
    }
    complete_session(db, session, result,
                     f"AI review: {len(findings)} advisory finding(s) on {len(requirements)} requirement(s)")
    write_audit(db, action="ai_call", resource_type="ai_session",
                organisation_id=session.organisation_id, user_id=session.user_id,
                resource_id=session.id,
                details={"task_type": "review_requirements", "provider": response.provider,
                         "model": response.model, "findings": len(findings)})
    db.commit()
    return result


async def run_explain_issue(db: Session, service, session: AiSession, description: str, *,
                            authorised: bool, org_consent: bool) -> dict:
    """Explain an engineering issue in plain language (advisory only)."""
    session.prompt_template_version = EXPLAIN_TEMPLATE_VERSION
    db.add(session)
    db.commit()
    prompt = EXPLAIN_PROMPT.replace("{input_text}", description)
    response = await service.run_call(
        db, session, task_type="explain_issue", prompt=prompt, input_text=description,
        authorised=authorised, org_consent=org_consent,
    )
    result = {
        "ai_generated": True,
        "provider": response.provider,
        "model": response.model,
        "fallback_used": session.fallback_used,
        "explanation": response.text,
    }
    complete_session(db, session, result, "AI explanation of an engineering issue")
    write_audit(db, action="ai_call", resource_type="ai_session",
                organisation_id=session.organisation_id, user_id=session.user_id,
                resource_id=session.id,
                details={"task_type": "explain_issue", "provider": response.provider,
                         "model": response.model})
    db.commit()
    return result


async def run_generate(db: Session, service, session: AiSession, task_type: str,
                       input_text: str, *, authorised: bool, org_consent: bool,
                       provider_pref: str | None = None, model_pref: str | None = None,
                       structured_schema: dict | None = None) -> dict:
    """Generic generate_text / generate_structured_output session.

    A caller-supplied JSON schema is parsed by the adapter but has no
    task Pydantic model, so the parsed dict is returned as-is (labelled);
    task-specific flows (extraction, review) always validate."""
    response = await service.run_call(
        db, session, task_type=task_type, prompt=input_text, input_text=input_text,
        structured_schema=structured_schema,
        provider_pref=provider_pref, model_pref=model_pref,
        authorised=authorised, org_consent=org_consent,
    )
    if task_type == "generate_structured_output":
        result = {"ai_generated": True, "provider": response.provider, "model": response.model,
                  "fallback_used": session.fallback_used, "structured": response.structured,
                  "text": response.text}
        summary = "AI structured generation"
    else:
        result = {"ai_generated": True, "provider": response.provider, "model": response.model,
                  "fallback_used": session.fallback_used, "text": response.text}
        summary = "AI text generation"
    complete_session(db, session, result, summary)
    write_audit(db, action="ai_call", resource_type="ai_session",
                organisation_id=session.organisation_id, user_id=session.user_id,
                resource_id=session.id,
                details={"task_type": task_type, "provider": response.provider,
                         "model": response.model})
    db.commit()
    return result


async def run_draft_sequence(db: Session, service, session: AiSession, *,
                             organisation_id: str, project_id: str, reference: str,
                             title: str, sequence_type: str, system_id: str | None,
                             source_document_id: str | None, context: str,
                             authorised: bool, org_consent: bool,
                             provider_pref: str | None = None,
                             model_pref: str | None = None) -> dict:
    """Draft a control sequence via the gateway. The created sequence is
    ai_generated=True, status draft, unverified until a human approves it.
    No provider → honest refusal (a deterministic local template would
    be fake AI for control logic, so local drafting is not offered)."""
    session.prompt_template_version = SEQUENCE_DRAFT_TEMPLATE_VERSION
    db.add(session)
    db.commit()
    prompt = (
        SEQUENCE_DRAFT_PROMPT.replace("{sequence_type}", sequence_type.upper())
        .replace("{title}", title)
        .replace("{context}", context)
    )
    response = await service.run_call(
        db, session, task_type="generate_text", prompt=prompt, input_text=context,
        document_id=source_document_id,
        provider_pref=provider_pref, model_pref=model_pref,
        authorised=authorised, org_consent=org_consent,
    )
    sequence = ControlSequence(
        organisation_id=organisation_id,
        project_id=project_id,
        system_id=system_id,
        reference=reference,
        title=title,
        sequence_type=sequence_type,
        version=1,
        content=response.text,
        status="draft",
        source_document_id=source_document_id,
        ai_generated=True,
        ai_session_id=session.id,
        created_by=session.user_id,
    )
    db.add(sequence)
    db.commit()
    db.refresh(sequence)
    result = {
        "ai_generated": True,
        "provider": response.provider,
        "model": response.model,
        "fallback_used": session.fallback_used,
        "sequence_id": sequence.id,
        "reference": reference,
        "version": 1,
    }
    complete_session(db, session, result, f"AI-drafted {sequence_type.upper()} {reference} (draft, unverified)")
    write_audit(db, action="ai_call", resource_type="ai_session",
                organisation_id=organisation_id, user_id=session.user_id,
                resource_id=session.id,
                details={"task_type": "draft_sequence", "provider": response.provider,
                         "model": response.model, "sequence_id": sequence.id})
    db.commit()
    return result
