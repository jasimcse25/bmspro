"""Reports (API_SPECIFICATION §30, Phase 4).

Report types: `project_summary`, `io_list`, `test_summary`.
Status lifecycle: pending → processing → completed/failed.

**Phase 6:** generation runs as a Celery task
(`app/workers/tasks.py::generate_report_task`, `reports` queue) with
tenant context in the payload. When `CELERY_TASK_ALWAYS_EAGER=true`
the task runs synchronously and the 202 response already carries the
completed report; with a live broker it is dispatched and awaited
briefly; when no broker is reachable the endpoint falls back to the
same generators in-process so the request still succeeds. The client
still polls `GET /{id}`. A live worker run is verified only where
Redis is actually installed (see IMPLEMENTATION_STATUS.md) — no live
worker is claimed on a host without one.

Download returns a generated CSV file for all three types (CSV for
`io_list`/`test_summary`; CSV for `project_summary` too — one format,
documented in API §30). Download is audited. Files live under the
storage root at `org/<organisation_id>/reports/<report_id>.csv`.
"""
import csv
import io

from fastapi import APIRouter, Depends, Query
from fastapi.responses import StreamingResponse
from sqlalchemy.orm import Session

from app.api.v1.common import scoped_project, utcnow
from app.core.audit import write_audit
from app.core.database import get_db
from app.core.errors import ApiError
from app.core.pagination import Page, paginate
from app.core.security import TenantContext, require_roles, resolve_tenant
from app.core.storage import get_storage
from app.models.building import Building
from app.models.control_sequence import ControlSequence
from app.models.controller import Controller
from app.models.document import Document
from app.models.equipment import Equipment
from app.models.hlc import HlcRecord
from app.models.io_point import IoPoint
from app.models.project import Project
from app.models.report import Report
from app.models.requirement import Requirement
from app.models.system import System
from app.models.testing import TestCase, TestExecution
from app.schemas.report import ReportCreate, ReportRead

router = APIRouter(tags=["reports"])

_READ = Depends(resolve_tenant)
_WRITE = Depends(require_roles("owner", "admin", "engineer"))
_DELETE = Depends(require_roles("owner", "admin"))


# ------------------------------------------------------------ generation
def _csv(rows: list[list]) -> bytes:
    buf = io.StringIO()
    writer = csv.writer(buf)
    writer.writerows(rows)
    return buf.getvalue().encode("utf-8")


def _generate_io_list(db: Session, project: Project) -> bytes:
    points = (
        db.query(IoPoint)
        .filter_by(project_id=project.id, organisation_id=project.organisation_id)
        .filter(IoPoint.deleted_at.is_(None))
        .order_by(IoPoint.tag)
        .all()
    )
    rows = [["tag", "name", "point_type", "signal_type", "engineering_unit",
             "controller_id", "equipment_id", "system_id", "description", "is_critical"]]
    for pt in points:
        rows.append([pt.tag or "", pt.name or "", pt.point_type or "",
                     pt.signal_type or "", pt.engineering_unit or "",
                     pt.controller_id or "", pt.equipment_id or "", pt.system_id or "",
                     pt.description or "", "true" if pt.is_critical else "false"])
    return _csv(rows)


def _latest_execution_status(db: Session, case_id: str) -> tuple[str, str]:
    row = (
        db.query(TestExecution)
        .filter_by(test_case_id=case_id)
        .order_by(TestExecution.executed_at.desc().nullslast(),
                  TestExecution.created_at.desc())
        .first()
    )
    if row is None:
        return "", ""
    return row.status, (row.executed_at.isoformat() if row.executed_at else "")


def _generate_test_summary(db: Session, project: Project) -> bytes:
    cases = (
        db.query(TestCase)
        .filter_by(project_id=project.id, organisation_id=project.organisation_id)
        .filter(TestCase.deleted_at.is_(None))
        .order_by(TestCase.test_type, TestCase.reference)
        .all()
    )
    rows = [["reference", "test_type", "title", "status",
             "latest_execution_status", "latest_execution_at", "latest_executed_by"]]
    for case in cases:
        status, at = _latest_execution_status(db, case.id)
        latest = (
            db.query(TestExecution)
            .filter_by(test_case_id=case.id)
            .order_by(TestExecution.executed_at.desc().nullslast(),
                      TestExecution.created_at.desc())
            .first()
        )
        rows.append([case.reference, case.test_type, case.title, case.status,
                     status, at, latest.executed_by if latest else ""])
    return _csv(rows)


def _count(db: Session, model, project: Project) -> int:
    return (
        db.query(model)
        .filter_by(project_id=project.id, organisation_id=project.organisation_id)
        .filter(model.deleted_at.is_(None))
        .count()
    )


def _generate_project_summary(db: Session, project: Project) -> bytes:
    rows = [["section", "key", "value"],
            ["project", "name", project.name],
            ["project", "code", project.code or ""],
            ["project", "status", project.status],
            ["project", "client_name", project.client_name or ""],
            ["counts", "buildings", _count(db, Building, project)],
            ["counts", "systems", _count(db, System, project)],
            ["counts", "equipment", _count(db, Equipment, project)],
            ["counts", "controllers", _count(db, Controller, project)],
            ["counts", "io_points", _count(db, IoPoint, project)],
            ["counts", "documents", _count(db, Document, project)],
            ["counts", "requirements", _count(db, Requirement, project)],
            ["counts", "control_sequences", _count(db, ControlSequence, project)],
            ["counts", "hlc_records", _count(db, HlcRecord, project)],
            ["counts", "test_cases", _count(db, TestCase, project)]]
    for test_type in ("fat", "sfat", "sat"):
        rows.append(["counts", f"test_cases_{test_type}",
                     db.query(TestCase)
                     .filter_by(project_id=project.id, organisation_id=project.organisation_id,
                                test_type=test_type)
                     .filter(TestCase.deleted_at.is_(None)).count()])
    executions = (
        db.query(TestExecution)
        .join(TestCase, TestExecution.test_case_id == TestCase.id)
        .filter(TestCase.project_id == project.id,
                TestCase.organisation_id == project.organisation_id)
        .all()
    )
    for status in ("not_run", "in_progress", "passed", "failed", "blocked", "skipped"):
        rows.append(["counts", f"executions_{status}",
                     sum(1 for e in executions if e.status == status)])
    return _csv(rows)


_GENERATORS = {
    "io_list": _generate_io_list,
    "test_summary": _generate_test_summary,
    "project_summary": _generate_project_summary,
}


def _scoped_report(db: Session, org_id: str, report_id: str,
                   project_id: str | None = None) -> Report:
    q = db.query(Report).filter_by(id=report_id, organisation_id=org_id)
    if project_id is not None:
        q = q.filter_by(project_id=project_id)
    report = q.filter(Report.deleted_at.is_(None)).first()
    if report is None:
        raise ApiError(404, "not_found", "Report not found")
    return report


# --------------------------------------------------------------- endpoints
@router.post("/projects/{project_id}/reports", response_model=ReportRead, status_code=202)
def create_report(
    project_id: str,
    payload: ReportCreate,
    ctx: TenantContext = _WRITE,
    db: Session = Depends(get_db),
):
    project = scoped_project(db, ctx.organisation_id, project_id)
    report = Report(
        organisation_id=ctx.organisation_id, project_id=project_id, created_by=ctx.user.id,
        name=payload.name, report_type=payload.report_type,
        parameters=payload.parameters, status="pending",
        generated_by=ctx.user.id,
    )
    db.add(report)
    db.flush()
    db.commit()
    db.refresh(report)
    # Phase 6: generation runs as a Celery task (reports queue). In
    # eager mode the task runs synchronously and the 202 response
    # already carries the completed report (as before); with a live
    # broker the task is dispatched and awaited briefly; if no broker
    # is reachable the endpoint falls back to in-process generation
    # with the same shared generators, so the request still succeeds.
    # The client still polls GET /{id} in the async case.
    _run_report_generation(db, report, project, ctx)
    write_audit(db, action="create", resource_type="report",
                organisation_id=ctx.organisation_id, user_id=ctx.user.id,
                resource_id=report.id,
                details={"name": report.name, "report_type": report.report_type,
                         "status": report.status, "project_id": project_id})
    db.commit()
    db.refresh(report)
    return report


def _generate_in_process(db: Session, report: Report, project: Project) -> None:
    """Shared in-process generation (fallback + pre-Phase-6 behaviour)."""
    report.status = "processing"
    db.flush()
    try:
        content = _GENERATORS[report.report_type](db, project)
        storage_key = f"org/{report.organisation_id}/reports/{report.id}.csv"
        get_storage().save(storage_key, content)
        report.storage_key = storage_key
        report.status = "completed"
        report.generated_at = utcnow()
    except Exception:
        report.status = "failed"
        report.storage_key = None
    db.commit()


def _run_report_generation(db: Session, report: Report, project: Project,
                           ctx: TenantContext) -> None:
    from app.workers.dispatch import run_task_or_none
    from app.workers.tasks import generate_report_task

    result = run_task_or_none(
        generate_report_task, [report.id, ctx.organisation_id, ctx.user.id], timeout=60)
    if result is not None and result.get("status") in ("completed", "failed"):
        db.expire(report)
        db.refresh(report)
        return
    _generate_in_process(db, report, project)


@router.get("/projects/{project_id}/reports", response_model=Page[ReportRead])
def list_project_reports(
    project_id: str,
    ctx: TenantContext = _READ,
    db: Session = Depends(get_db),
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=20, ge=1, le=100),
    report_type: str | None = None,
    status: str | None = None,
):
    scoped_project(db, ctx.organisation_id, project_id)
    q = (
        db.query(Report)
        .filter_by(project_id=project_id, organisation_id=ctx.organisation_id)
        .filter(Report.deleted_at.is_(None))
    )
    if report_type:
        q = q.filter(Report.report_type == report_type)
    if status:
        q = q.filter(Report.status == status)
    return paginate(q.order_by(Report.created_at.desc()), page, page_size)


@router.get("/projects/{project_id}/reports/{report_id}", response_model=ReportRead)
def get_project_report(
    project_id: str,
    report_id: str,
    ctx: TenantContext = _READ,
    db: Session = Depends(get_db),
):
    scoped_project(db, ctx.organisation_id, project_id)
    return _scoped_report(db, ctx.organisation_id, report_id, project_id=project_id)


@router.get("/projects/{project_id}/reports/{report_id}/download")
def download_project_report(
    project_id: str,
    report_id: str,
    ctx: TenantContext = _READ,
    db: Session = Depends(get_db),
):
    scoped_project(db, ctx.organisation_id, project_id)
    report = _scoped_report(db, ctx.organisation_id, report_id, project_id=project_id)
    return _download(db, ctx, report)


@router.delete("/projects/{project_id}/reports/{report_id}", status_code=204)
def delete_project_report(
    project_id: str,
    report_id: str,
    ctx: TenantContext = _DELETE,
    db: Session = Depends(get_db),
):
    scoped_project(db, ctx.organisation_id, project_id)
    report = _scoped_report(db, ctx.organisation_id, report_id, project_id=project_id)
    report.deleted_at = utcnow()
    write_audit(db, action="delete", resource_type="report",
                organisation_id=ctx.organisation_id, user_id=ctx.user.id,
                resource_id=report.id, details={"soft_delete": True})
    db.commit()
    return None


def _download(db: Session, ctx: TenantContext, report: Report) -> StreamingResponse:
    if report.status != "completed" or not report.storage_key:
        raise ApiError(409, "conflict",
                       f"Report is not ready for download (status is '{report.status}')")
    try:
        content = get_storage().read(report.storage_key)
    except (FileNotFoundError, OSError):
        raise ApiError(404, "not_found", "Report file is no longer available")
    write_audit(db, action="read", resource_type="report",
                organisation_id=ctx.organisation_id, user_id=ctx.user.id,
                resource_id=report.id,
                details={"event": "download", "report_type": report.report_type})
    db.commit()
    return StreamingResponse(
        io.BytesIO(content),
        media_type="text/csv",
        headers={"Content-Disposition": f'attachment; filename="{report.name}.csv"'},
    )


# ------------------------------------------------- organisation-level reports
@router.get("/reports", response_model=Page[ReportRead])
def list_org_reports(
    ctx: TenantContext = _READ,
    db: Session = Depends(get_db),
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=20, ge=1, le=100),
    report_type: str | None = None,
    status: str | None = None,
):
    """Organisation-level reports (those with `project_id=null`)."""
    q = (
        db.query(Report)
        .filter_by(organisation_id=ctx.organisation_id, project_id=None)
        .filter(Report.deleted_at.is_(None))
    )
    if report_type:
        q = q.filter(Report.report_type == report_type)
    if status:
        q = q.filter(Report.status == status)
    return paginate(q.order_by(Report.created_at.desc()), page, page_size)


@router.get("/reports/{report_id}", response_model=ReportRead)
def get_org_report(report_id: str, ctx: TenantContext = _READ, db: Session = Depends(get_db)):
    return _scoped_report(db, ctx.organisation_id, report_id)


@router.get("/reports/{report_id}/download")
def download_org_report(report_id: str, ctx: TenantContext = _READ, db: Session = Depends(get_db)):
    report = _scoped_report(db, ctx.organisation_id, report_id)
    return _download(db, ctx, report)
