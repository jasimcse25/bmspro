"""Celery tasks (Phase 6).

Report generation + trend analysis run as Celery tasks. Every task
carries `organisation_id` (+ `user_id`) in its payload and
re-establishes the tenant context (RLS session variable + explicit
`organisation_id` filters) before touching data — a task must never
run with a cross-tenant or unset tenant context (TENANT_SECURITY_DESIGN
§2.7, test T-13 pattern).

`SessionLocal` is a module attribute so tests can point it at the
test session factory (the in-memory SQLite test DB); in production it
is the app's normal session factory.
"""
from app.core.audit import write_audit
from app.core.database import SessionLocal
from app.core.security import set_tenant_context
from app.core.trend_analysis import compute_trend_analysis
from app.models.graphics import Trend, TrendSeries
from app.models.project import Project
from app.models.report import Report
from app.workers.celery_app import celery_app


@celery_app.task(name="app.workers.tasks.generate_report_task")
def generate_report_task(report_id: str, organisation_id: str, user_id: str | None) -> dict:
    """Generate a report's CSV file. Returns {report_id, status}."""
    from app.api.v1.reports import _GENERATORS
    from app.core.storage import get_storage

    db = SessionLocal()
    try:
        set_tenant_context(db, user_id or "", organisation_id)
        report = (
            db.query(Report)
            .filter_by(id=report_id, organisation_id=organisation_id)
            .filter(Report.deleted_at.is_(None))
            .first()
        )
        if report is None:
            return {"report_id": report_id, "status": "not_found"}
        project = db.get(Project, report.project_id) if report.project_id else None
        report.status = "processing"
        db.flush()
        try:
            if project is None:
                raise ValueError("Report has no project")
            content = _GENERATORS[report.report_type](db, project)
            storage_key = f"org/{organisation_id}/reports/{report.id}.csv"
            get_storage().save(storage_key, content)
            report.storage_key = storage_key
            report.status = "completed"
            from app.api.v1.common import utcnow

            report.generated_at = utcnow()
        except Exception:
            report.status = "failed"
            report.storage_key = None
        write_audit(db, action="update", resource_type="report",
                    organisation_id=organisation_id, user_id=user_id,
                    resource_id=report.id,
                    details={"event": "generate", "status": report.status,
                             "via": "celery"})
        db.commit()
        return {"report_id": report.id, "status": report.status}
    finally:
        db.close()


@celery_app.task(name="app.workers.tasks.analyse_trend_task")
def analyse_trend_task(trend_id: str, organisation_id: str, user_id: str | None) -> dict:
    """Recompute a trend's analysis and store it on the trend row.
    Returns the analysis dict (TrendAnalysis fields)."""
    db = SessionLocal()
    try:
        set_tenant_context(db, user_id or "", organisation_id)
        trend = (
            db.query(Trend)
            .filter_by(id=trend_id, organisation_id=organisation_id)
            .filter(Trend.deleted_at.is_(None))
            .first()
        )
        if trend is None:
            return {"count": 0, "min": None, "max": None, "mean": None,
                    "stddev": None, "bad_quality_count": 0, "gaps": [],
                    "anomalies": [], "error": "trend_not_found"}
        rows = (
            db.query(TrendSeries)
            .filter_by(trend_id=trend.id)
            .order_by(TrendSeries.sampled_at.asc())
            .all()
        )
        analysis = compute_trend_analysis(rows, trend.interval_seconds)
        trend.analysis_result = analysis.model_dump(mode="json")
        write_audit(db, action="update", resource_type="trend",
                    organisation_id=organisation_id, user_id=user_id,
                    resource_id=trend.id,
                    details={"event": "analyse", "count": len(rows), "via": "celery"})
        db.commit()
        return analysis.model_dump(mode="json")
    finally:
        db.close()
