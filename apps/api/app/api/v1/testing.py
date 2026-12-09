"""Test cases and executions — FAT/SFAT/SAT (API_SPECIFICATION §19, Phase 4).

One `test_cases` table discriminated by `test_type` (`fat`/`sfat`/
`sat`); "test plans" are the per-type grouping of test cases — there
is no separate `test_plans` table (DATABASE_SCHEMA §8).

Executions are IMMUTABLE history: there is deliberately no PATCH and
no DELETE endpoint for them. Execution create accepts `step_results`
(JSON list of `{step, result, notes?}`) and the record carries it.
Sign-off (`POST .../executions/{id}/sign-off`, body
`{role: "witness"|"approver"}`) sets `witnessed_by`/`witnessed_at` or
`approved_by`/`approved_at` to the current user — once only per role
(second sign-off same role → 409), and only when the execution status
is `passed` (else 422).

Pagination: test-case lists use the Phase 2 envelope (§3); the
executions list uses cursor pagination as §19.2 states
(`?cursor=<execution id>&limit=`, response `{items, next_cursor,
limit}`) — the one list endpoint in the API that does not use the
page envelope.
"""
from fastapi import APIRouter, Depends, Query
from sqlalchemy.orm import Session

from app.api.v1.common import scoped_project, utcnow
from app.core.audit import write_audit
from app.core.database import get_db
from app.core.errors import ApiError
from app.core.pagination import Page, paginate
from app.core.security import TenantContext, require_roles, resolve_tenant
from app.models.io_point import IoPoint
from app.models.requirement import Requirement
from app.models.testing import (
    TestCase,
    TestCaseIoPoint,
    TestCaseRequirement,
    TestExecution,
)
from app.schemas.testing import (
    ExecutionCreate,
    ExecutionRead,
    LatestExecutionSummary,
    SignOffRequest,
    TestCaseCreate,
    TestCaseRead,
    TestCaseUpdate,
)

router = APIRouter(tags=["testing"])

_READ = Depends(resolve_tenant)
_WRITE = Depends(require_roles("owner", "admin", "engineer", "qa"))
_DELETE = Depends(require_roles("owner", "admin"))


# ------------------------------------------------------------------ helpers
def _scoped_case(db: Session, org_id: str, project_id: str, test_case_id: str) -> TestCase:
    case = (
        db.query(TestCase)
        .filter_by(id=test_case_id, organisation_id=org_id, project_id=project_id)
        .filter(TestCase.deleted_at.is_(None))
        .first()
    )
    if case is None:
        raise ApiError(404, "not_found", "Test case not found")
    return case


def _scoped_execution(db: Session, case: TestCase, execution_id: str) -> TestExecution:
    execution = (
        db.query(TestExecution)
        .filter_by(id=execution_id, test_case_id=case.id)
        .first()
    )
    if execution is None:
        raise ApiError(404, "not_found", "Test execution not found")
    return execution


def _requirement_ids(db: Session, case_id: str) -> list[str]:
    return [r[0] for r in db.query(TestCaseRequirement.requirement_id)
            .filter_by(test_case_id=case_id).all()]


def _io_point_ids(db: Session, case_id: str) -> list[str]:
    return [r[0] for r in db.query(TestCaseIoPoint.io_point_id)
            .filter_by(test_case_id=case_id).all()]


def _latest_execution(db: Session, case_id: str) -> LatestExecutionSummary | None:
    row = (
        db.query(TestExecution)
        .filter_by(test_case_id=case_id)
        .order_by(TestExecution.executed_at.desc().nullslast(),
                  TestExecution.created_at.desc())
        .first()
    )
    if row is None:
        return None
    return LatestExecutionSummary(id=row.id, status=row.status,
                                  executed_at=row.executed_at,
                                  executed_by=row.executed_by)


def _to_read(db: Session, case: TestCase) -> dict:
    data = TestCaseRead.model_validate(case).model_dump()
    data["requirement_ids"] = _requirement_ids(db, case.id)
    data["io_point_ids"] = _io_point_ids(db, case.id)
    latest = _latest_execution(db, case.id)
    data["latest_execution"] = latest.model_dump() if latest else None
    return data


def _check_reference_unique(db: Session, project_id: str, test_type: str, reference: str) -> None:
    existing = (
        db.query(TestCase)
        .filter_by(project_id=project_id, test_type=test_type, reference=reference)
        .filter(TestCase.deleted_at.is_(None))
        .first()
    )
    if existing is not None:
        raise ApiError(409, "conflict",
                       f"Reference '{reference}' already exists for {test_type.upper()} in this project")


def _validate_steps(steps: list) -> None:
    if not isinstance(steps, list):
        raise ApiError(400, "validation_error", "steps must be a list")
    for step in steps:
        if not isinstance(step, dict) or not isinstance(step.get("step"), int) \
                or not isinstance(step.get("action"), str) or not step.get("action"):
            raise ApiError(400, "validation_error",
                           "each step must be an object with an integer 'step' and a non-empty 'action'")


def _validate_links(db: Session, org_id: str, project_id: str,
                    requirement_ids: list[str], io_point_ids: list[str]) -> None:
    for requirement_id in requirement_ids:
        req = (
            db.query(Requirement)
            .filter_by(id=requirement_id, organisation_id=org_id, project_id=project_id)
            .filter(Requirement.deleted_at.is_(None))
            .first()
        )
        if req is None:
            raise ApiError(400, "validation_error",
                           f"Requirement {requirement_id} was not found in this project")
    for io_point_id in io_point_ids:
        point = (
            db.query(IoPoint)
            .filter_by(id=io_point_id, organisation_id=org_id, project_id=project_id)
            .filter(IoPoint.deleted_at.is_(None))
            .first()
        )
        if point is None:
            raise ApiError(400, "validation_error",
                           f"IO point {io_point_id} was not found in this project")


def _set_links(db: Session, case_id: str, requirement_ids: list[str], io_point_ids: list[str]) -> None:
    db.query(TestCaseRequirement).filter_by(test_case_id=case_id).delete()
    db.query(TestCaseIoPoint).filter_by(test_case_id=case_id).delete()
    for requirement_id in dict.fromkeys(requirement_ids):
        db.add(TestCaseRequirement(test_case_id=case_id, requirement_id=requirement_id))
    for io_point_id in dict.fromkeys(io_point_ids):
        db.add(TestCaseIoPoint(test_case_id=case_id, io_point_id=io_point_id))


# --------------------------------------------------------------- test cases
@router.post("/projects/{project_id}/test-cases", response_model=TestCaseRead, status_code=201)
def create_test_case(
    project_id: str,
    payload: TestCaseCreate,
    ctx: TenantContext = _WRITE,
    db: Session = Depends(get_db),
):
    scoped_project(db, ctx.organisation_id, project_id)
    _check_reference_unique(db, project_id, payload.test_type, payload.reference)
    _validate_steps(payload.steps)
    _validate_links(db, ctx.organisation_id, project_id,
                    payload.requirement_ids, payload.io_point_ids)
    case = TestCase(
        organisation_id=ctx.organisation_id, project_id=project_id, created_by=ctx.user.id,
        test_type=payload.test_type, reference=payload.reference, title=payload.title,
        description=payload.description, preconditions=payload.preconditions,
        steps=payload.steps, expected_result=payload.expected_result, status="draft",
    )
    db.add(case)
    db.flush()
    _set_links(db, case.id, payload.requirement_ids, payload.io_point_ids)
    write_audit(db, action="create", resource_type="test_case",
                organisation_id=ctx.organisation_id, user_id=ctx.user.id,
                resource_id=case.id,
                details={"reference": case.reference, "test_type": case.test_type,
                         "project_id": project_id})
    db.commit()
    db.refresh(case)
    return _to_read(db, case)


@router.get("/projects/{project_id}/test-cases", response_model=Page[TestCaseRead])
def list_test_cases(
    project_id: str,
    ctx: TenantContext = _READ,
    db: Session = Depends(get_db),
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=20, ge=1, le=100),
    test_type: str | None = None,
    status: str | None = None,
    search: str | None = None,
):
    scoped_project(db, ctx.organisation_id, project_id)
    q = (
        db.query(TestCase)
        .filter_by(project_id=project_id, organisation_id=ctx.organisation_id)
        .filter(TestCase.deleted_at.is_(None))
    )
    if test_type:
        q = q.filter(TestCase.test_type == test_type)
    if status:
        q = q.filter(TestCase.status == status)
    if search:
        like = f"%{search}%"
        q = q.filter(TestCase.reference.ilike(like) | TestCase.title.ilike(like)
                     | TestCase.description.ilike(like))
    page_out = paginate(q.order_by(TestCase.reference, TestCase.created_at), page, page_size)
    page_out["items"] = [_to_read(db, r) for r in page_out["items"]]
    return page_out


@router.get("/projects/{project_id}/test-cases/{test_case_id}", response_model=TestCaseRead)
def get_test_case(
    project_id: str,
    test_case_id: str,
    ctx: TenantContext = _READ,
    db: Session = Depends(get_db),
):
    scoped_project(db, ctx.organisation_id, project_id)
    return _to_read(db, _scoped_case(db, ctx.organisation_id, project_id, test_case_id))


@router.patch("/projects/{project_id}/test-cases/{test_case_id}", response_model=TestCaseRead)
def update_test_case(
    project_id: str,
    test_case_id: str,
    payload: TestCaseUpdate,
    ctx: TenantContext = _WRITE,
    db: Session = Depends(get_db),
):
    scoped_project(db, ctx.organisation_id, project_id)
    case = _scoped_case(db, ctx.organisation_id, project_id, test_case_id)
    fields = payload.model_dump(exclude_unset=True)
    requirement_ids = fields.pop("requirement_ids", None)
    io_point_ids = fields.pop("io_point_ids", None)
    if "steps" in fields:
        _validate_steps(fields["steps"])
    if requirement_ids is not None or io_point_ids is not None:
        _validate_links(db, ctx.organisation_id, project_id,
                        requirement_ids if requirement_ids is not None else _requirement_ids(db, case.id),
                        io_point_ids if io_point_ids is not None else _io_point_ids(db, case.id))
    changed = []
    for field, value in fields.items():
        setattr(case, field, value)
        changed.append(field)
    if requirement_ids is not None or io_point_ids is not None:
        _set_links(db, case.id,
                   requirement_ids if requirement_ids is not None else _requirement_ids(db, case.id),
                   io_point_ids if io_point_ids is not None else _io_point_ids(db, case.id))
        changed.append("links")
    write_audit(db, action="update", resource_type="test_case",
                organisation_id=ctx.organisation_id, user_id=ctx.user.id,
                resource_id=case.id, details={"fields": changed})
    db.commit()
    db.refresh(case)
    return _to_read(db, case)


@router.delete("/projects/{project_id}/test-cases/{test_case_id}", status_code=204)
def delete_test_case(
    project_id: str,
    test_case_id: str,
    ctx: TenantContext = _DELETE,
    db: Session = Depends(get_db),
):
    scoped_project(db, ctx.organisation_id, project_id)
    case = _scoped_case(db, ctx.organisation_id, project_id, test_case_id)
    case.deleted_at = utcnow()
    write_audit(db, action="delete", resource_type="test_case",
                organisation_id=ctx.organisation_id, user_id=ctx.user.id,
                resource_id=case.id, details={"soft_delete": True})
    db.commit()
    return None


# --------------------------------------------------------------- executions
@router.get("/projects/{project_id}/test-cases/{test_case_id}/executions")
def list_executions(
    project_id: str,
    test_case_id: str,
    ctx: TenantContext = _READ,
    db: Session = Depends(get_db),
    cursor: str | None = None,
    limit: int = Query(default=50, ge=1, le=100),
    status: str | None = None,
):
    """Cursor pagination (§19.2): newest first; `cursor` is the last
    execution id of the previous page; response is
    `{items, next_cursor, limit}`."""
    scoped_project(db, ctx.organisation_id, project_id)
    case = _scoped_case(db, ctx.organisation_id, project_id, test_case_id)
    q = db.query(TestExecution).filter_by(test_case_id=case.id)
    if status:
        q = q.filter(TestExecution.status == status)
    rows = q.order_by(TestExecution.created_at.desc(), TestExecution.id.desc()).all()
    if cursor:
        ids = [r.id for r in rows]
        if cursor in ids:
            rows = rows[ids.index(cursor) + 1:]
        else:
            rows = []
    page_rows = rows[:limit]
    next_cursor = page_rows[-1].id if len(rows) > limit else None
    return {"items": [ExecutionRead.model_validate(r).model_dump() for r in page_rows],
            "next_cursor": next_cursor, "limit": limit}


@router.post("/projects/{project_id}/test-cases/{test_case_id}/executions",
             response_model=ExecutionRead, status_code=201)
def create_execution(
    project_id: str,
    test_case_id: str,
    payload: ExecutionCreate,
    ctx: TenantContext = _WRITE,
    db: Session = Depends(get_db),
):
    scoped_project(db, ctx.organisation_id, project_id)
    case = _scoped_case(db, ctx.organisation_id, project_id, test_case_id)
    execution = TestExecution(
        test_case_id=case.id, executed_by=ctx.user.id, created_by=ctx.user.id,
        status=payload.status, result_notes=payload.result_notes,
        step_results=[s.model_dump() for s in payload.step_results],
        executed_at=payload.executed_at or utcnow(),
    )
    db.add(execution)
    db.flush()
    write_audit(db, action="create", resource_type="test_execution",
                organisation_id=ctx.organisation_id, user_id=ctx.user.id,
                resource_id=execution.id,
                details={"test_case_id": case.id, "status": execution.status,
                         "project_id": project_id})
    db.commit()
    db.refresh(execution)
    return execution


@router.get("/projects/{project_id}/test-cases/{test_case_id}/executions/{execution_id}",
            response_model=ExecutionRead)
def get_execution(
    project_id: str,
    test_case_id: str,
    execution_id: str,
    ctx: TenantContext = _READ,
    db: Session = Depends(get_db),
):
    scoped_project(db, ctx.organisation_id, project_id)
    case = _scoped_case(db, ctx.organisation_id, project_id, test_case_id)
    return _scoped_execution(db, case, execution_id)


@router.post("/projects/{project_id}/test-cases/{test_case_id}/executions/{execution_id}/sign-off",
             response_model=ExecutionRead)
def sign_off_execution(
    project_id: str,
    test_case_id: str,
    execution_id: str,
    payload: SignOffRequest,
    ctx: TenantContext = _WRITE,
    db: Session = Depends(get_db),
):
    """Witness/approver sign-off. Only when the execution `passed`;
    one sign-off per role (second → 409)."""
    scoped_project(db, ctx.organisation_id, project_id)
    case = _scoped_case(db, ctx.organisation_id, project_id, test_case_id)
    execution = _scoped_execution(db, case, execution_id)
    if execution.status != "passed":
        raise ApiError(422, "validation_error",
                       f"Only a passed execution can be signed off (status is '{execution.status}')")
    now = utcnow()
    if payload.role == "witness":
        if execution.witnessed_by is not None:
            raise ApiError(409, "conflict", "This execution has already been witnessed")
        execution.witnessed_by = ctx.user.id
        execution.witnessed_at = now
    else:
        if execution.approved_by is not None:
            raise ApiError(409, "conflict", "This execution has already been approved")
        execution.approved_by = ctx.user.id
        execution.approved_at = now
    write_audit(db, action="update", resource_type="test_execution",
                organisation_id=ctx.organisation_id, user_id=ctx.user.id,
                resource_id=execution.id,
                details={"event": "sign_off", "role": payload.role, "test_case_id": case.id})
    db.commit()
    db.refresh(execution)
    return execution
