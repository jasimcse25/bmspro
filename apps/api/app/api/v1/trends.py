"""Trends (API_SPECIFICATION §25, Phase 5).

Trend definitions + series ingest + analysis. All OFFLINE — no
live polling, no polling code anywhere in this module; samples
arrive only as bulk JSON or a CSV upload.

Ingest (`POST .../series`): accepts bulk JSON
`{samples: [{sampled_at, value, quality?}]}` OR a multipart CSV
upload (columns `sampled_at,value,quality`). Per-row errors are
reported without failing the file. **Duplicate
`(trend_id, sampled_at)` is an UPSERT**: the later sample updates
the stored `value`/`quality` (documented in API §25; enforced by
the unique index in migration 0007).

Series listing (`GET .../series`): cursor pagination
`{items: [{sampled_at, value, quality}], next_cursor}` — `cursor`
is the `sampled_at` (ISO 8601) of the last item of the previous
page; rows are returned oldest first. Filters `from` / `to`
(ISO 8601), `limit` (1–100, default 50).

Analysis (`POST .../analyse`): computes min / max / mean / count
+ gap detection + anomaly flags over the stored samples and stores
the result in `trends.analysis_result`. Gaps are intervals between
consecutive samples longer than 2× `interval_seconds` (or, when no
interval is configured, 2× the median observed interval), capped
at the first 50. An anomaly is a non-NULL sample whose value lies
outside mean ± 3× standard deviation; rows with `quality='bad'`
are counted separately (`bad_quality_count`) and are NOT treated
as anomalies by themselves.
"""
import base64
import csv
import io
import math
import statistics
from datetime import datetime, timezone
from decimal import Decimal, InvalidOperation

from fastapi import APIRouter, Depends, Query, Request
from fastapi.responses import JSONResponse
from sqlalchemy.orm import Session

from app.api.v1.common import scoped_project, scoped_row, utcnow
from app.core.audit import write_audit
from app.core.database import get_db
from app.core.errors import ApiError
from app.core.pagination import Page, paginate
from app.core.security import TenantContext, require_roles, resolve_tenant
from app.models.graphics import TREND_QUALITIES, Trend, TrendSeries
from app.models.io_point import IoPoint
from app.schemas.graphics import (
    TrendAnalysis,
    TrendCreate,
    TrendRead,
    TrendSeriesIngestResponse,
    TrendSeriesItem,
    TrendUpdate,
)

router = APIRouter(tags=["trends"])

_READ = Depends(resolve_tenant)
_WRITE = Depends(require_roles("owner", "admin", "engineer"))
_DELETE = Depends(require_roles("owner", "admin"))


def _scoped_trend(db: Session, org_id: str, project_id: str, trend_id: str) -> Trend:
    trend = (
        db.query(Trend)
        .filter_by(id=trend_id, organisation_id=org_id, project_id=project_id)
        .filter(Trend.deleted_at.is_(None))
        .first()
    )
    if trend is None:
        raise ApiError(404, "not_found", "Trend not found")
    return trend


def _parse_sampled_at(raw, errors: list[str]) -> datetime | None:
    if raw is None or raw == "":
        errors.append("sampled_at is required")
        return None
    if isinstance(raw, datetime):
        return raw if raw.tzinfo else raw.replace(tzinfo=timezone.utc)
    try:
        value = datetime.fromisoformat(str(raw).replace("Z", "+00:00"))
    except ValueError:
        errors.append(f"sampled_at '{raw}' is not ISO 8601")
        return None
    return value if value.tzinfo else value.replace(tzinfo=timezone.utc)


def _parse_value(raw, errors: list[str]) -> Decimal | None:
    if raw is None or raw == "":
        return None
    try:
        return Decimal(str(raw))
    except InvalidOperation:
        errors.append(f"value '{raw}' is not a number")
        return None


def _coerce_sample(raw: dict) -> tuple[dict | None, list[str]]:
    """Validate one sample dict; returns (typed sample, errors)."""
    errors: list[str] = []
    sampled_at = _parse_sampled_at(raw.get("sampled_at"), errors)
    value = _parse_value(raw.get("value"), errors)
    quality = raw.get("quality")
    if quality not in (None, "") and quality not in TREND_QUALITIES:
        errors.append(f"quality must be one of {', '.join(TREND_QUALITIES)}")
    if errors:
        return None, errors
    return {"sampled_at": sampled_at, "value": value,
            "quality": quality or None}, []


def _ingest_samples(db: Session, trend: Trend, raws: list[dict], row_offset: int = 0):
    """Upsert validated samples; returns (created, updated, errors)."""
    created = updated = 0
    errors: list[dict] = []
    for idx, raw in enumerate(raws):
        sample, sample_errors = _coerce_sample(raw)
        if sample is None:
            errors.append({"row": idx + 1 + row_offset, "errors": sample_errors})
            continue
        existing = (
            db.query(TrendSeries)
            .filter_by(trend_id=trend.id, sampled_at=sample["sampled_at"])
            .first()
        )
        if existing is None:
            db.add(TrendSeries(trend_id=trend.id, **sample))
            created += 1
        else:
            existing.value = sample["value"]
            existing.quality = sample["quality"]
            updated += 1
    return created, updated, errors


def _parse_csv_samples(raw: bytes) -> tuple[list[dict], list[dict]]:
    try:
        text = raw.decode("utf-8-sig")
    except UnicodeDecodeError:
        raise ApiError(400, "validation_error", "CSV file must be UTF-8 encoded")
    reader = csv.DictReader(io.StringIO(text))
    if reader.fieldnames is None:
        raise ApiError(400, "validation_error", "CSV must have a header row")
    rows: list[dict] = []
    skipped: list[dict] = []
    for idx, raw_row in enumerate(reader):
        row = {(k.strip() if k else k): (v.strip() if isinstance(v, str) else v)
               for k, v in raw_row.items() if k}
        if not any(v not in (None, "") for v in row.values()):
            skipped.append({"row": idx + 2, "errors": ["blank row skipped"]})
            continue
        rows.append(row)
    return rows, skipped


def _encode_cursor(sampled_at: datetime) -> str:
    return base64.urlsafe_b64encode(sampled_at.isoformat().encode()).decode()


def _decode_cursor(cursor: str) -> datetime:
    try:
        text = base64.urlsafe_b64decode(cursor.encode()).decode()
        return _parse_sampled_at(text, [])
    except Exception:
        raise ApiError(400, "validation_error", "cursor is not valid") from None


# ---------------------------------------------------------------- definitions
@router.post("/projects/{project_id}/trends", response_model=TrendRead, status_code=201)
def create_trend(project_id: str, payload: TrendCreate,
                 ctx: TenantContext = _WRITE, db: Session = Depends(get_db)):
    scoped_project(db, ctx.organisation_id, project_id)
    if payload.io_point_id:
        point = (
            db.query(IoPoint)
            .filter_by(id=payload.io_point_id, organisation_id=ctx.organisation_id,
                       project_id=project_id)
            .filter(IoPoint.deleted_at.is_(None))
            .first()
        )
        if point is None:
            raise ApiError(400, "validation_error",
                           f"io_point_id {payload.io_point_id} was not found in this project")
    trend = Trend(organisation_id=ctx.organisation_id, project_id=project_id,
                  created_by=ctx.user.id, name=payload.name,
                  io_point_id=payload.io_point_id,
                  interval_seconds=payload.interval_seconds, unit=payload.unit)
    db.add(trend)
    write_audit(db, action="create", resource_type="trend",
                organisation_id=ctx.organisation_id, user_id=ctx.user.id,
                resource_id=trend.id,
                details={"name": trend.name, "project_id": project_id})
    db.commit()
    db.refresh(trend)
    return trend


@router.get("/projects/{project_id}/trends", response_model=Page[TrendRead])
def list_trends(project_id: str, ctx: TenantContext = _READ, db: Session = Depends(get_db),
                page: int = Query(default=1, ge=1), page_size: int = Query(default=20, ge=1, le=100),
                io_point_id: str | None = None, search: str | None = None):
    scoped_project(db, ctx.organisation_id, project_id)
    q = (db.query(Trend)
         .filter_by(project_id=project_id, organisation_id=ctx.organisation_id)
         .filter(Trend.deleted_at.is_(None)))
    if io_point_id:
        q = q.filter(Trend.io_point_id == io_point_id)
    if search:
        q = q.filter(Trend.name.ilike(f"%{search}%"))
    return paginate(q.order_by(Trend.created_at), page, page_size)


@router.get("/projects/{project_id}/trends/{trend_id}", response_model=TrendRead)
def get_trend(project_id: str, trend_id: str,
              ctx: TenantContext = _READ, db: Session = Depends(get_db)):
    scoped_project(db, ctx.organisation_id, project_id)
    return _scoped_trend(db, ctx.organisation_id, project_id, trend_id)


@router.patch("/projects/{project_id}/trends/{trend_id}", response_model=TrendRead)
def update_trend(project_id: str, trend_id: str, payload: TrendUpdate,
                 ctx: TenantContext = _WRITE, db: Session = Depends(get_db)):
    scoped_project(db, ctx.organisation_id, project_id)
    trend = _scoped_trend(db, ctx.organisation_id, project_id, trend_id)
    fields = payload.model_dump(exclude_unset=True)
    if "io_point_id" in fields and fields["io_point_id"]:
        point = (
            db.query(IoPoint)
            .filter_by(id=fields["io_point_id"], organisation_id=ctx.organisation_id,
                       project_id=project_id)
            .filter(IoPoint.deleted_at.is_(None))
            .first()
        )
        if point is None:
            raise ApiError(400, "validation_error",
                           f"io_point_id {fields['io_point_id']} was not found in this project")
    changed = []
    for field, value in fields.items():
        setattr(trend, field, value)
        changed.append(field)
    write_audit(db, action="update", resource_type="trend",
                organisation_id=ctx.organisation_id, user_id=ctx.user.id,
                resource_id=trend.id, details={"fields": changed})
    db.commit()
    db.refresh(trend)
    return trend


@router.delete("/projects/{project_id}/trends/{trend_id}", status_code=204)
def delete_trend(project_id: str, trend_id: str,
                 ctx: TenantContext = _DELETE, db: Session = Depends(get_db)):
    scoped_project(db, ctx.organisation_id, project_id)
    trend = _scoped_trend(db, ctx.organisation_id, project_id, trend_id)
    trend.deleted_at = utcnow()
    write_audit(db, action="delete", resource_type="trend",
                organisation_id=ctx.organisation_id, user_id=ctx.user.id,
                resource_id=trend.id, details={"soft_delete": True})
    db.commit()
    return None


# --------------------------------------------------------------------- series
@router.get("/projects/{project_id}/trends/{trend_id}/series")
def list_series(project_id: str, trend_id: str,
                ctx: TenantContext = _READ, db: Session = Depends(get_db),
                cursor: str | None = None, limit: int = Query(default=50, ge=1, le=100),
                from_: datetime | None = Query(default=None, alias="from"),
                to: datetime | None = Query(default=None)):
    scoped_project(db, ctx.organisation_id, project_id)
    trend = _scoped_trend(db, ctx.organisation_id, project_id, trend_id)
    q = db.query(TrendSeries).filter_by(trend_id=trend.id)
    if from_ is not None:
        q = q.filter(TrendSeries.sampled_at >= from_)
    if to is not None:
        q = q.filter(TrendSeries.sampled_at <= to)
    if cursor:
        q = q.filter(TrendSeries.sampled_at > _decode_cursor(cursor))
    rows = q.order_by(TrendSeries.sampled_at.asc()).limit(limit + 1).all()
    page_rows = rows[:limit]
    next_cursor = _encode_cursor(page_rows[-1].sampled_at) if len(rows) > limit else None
    return {"items": [TrendSeriesItem.model_validate(r).model_dump() for r in page_rows],
            "next_cursor": next_cursor, "limit": limit}


@router.post("/projects/{project_id}/trends/{trend_id}/series",
             response_model=TrendSeriesIngestResponse, status_code=201)
async def ingest_series(project_id: str, trend_id: str, request: Request,
                        ctx: TenantContext = _WRITE, db: Session = Depends(get_db)):
    scoped_project(db, ctx.organisation_id, project_id)
    trend = _scoped_trend(db, ctx.organisation_id, project_id, trend_id)
    content_type = (request.headers.get("content-type") or "").lower()
    if "multipart/form-data" in content_type:
        form = await request.form()
        upload = form.get("file")
        if upload is None or not hasattr(upload, "read"):
            raise ApiError(400, "validation_error", "multipart upload needs a 'file' part")
        rows, skipped_rows = _parse_csv_samples(await upload.read())
        # CSV rows are 1-based file lines (header is row 1); blank rows
        # are reported as skipped, not as errors.
        created, updated, errors = _ingest_samples(db, trend, rows, row_offset=1)
        skipped = len(skipped_rows)
    else:
        try:
            body = await request.json()
        except Exception:
            raise ApiError(400, "validation_error", "body must be JSON {samples: [...]}") from None
        if not isinstance(body, dict) or not isinstance(body.get("samples"), list):
            raise ApiError(400, "validation_error", "body must be JSON {samples: [...]}")
        created, updated, errors = _ingest_samples(db, trend, body["samples"])
        skipped = 0
    write_audit(db, action="create", resource_type="trend_series",
                organisation_id=ctx.organisation_id, user_id=ctx.user.id,
                resource_id=trend.id,
                details={"event": "ingest", "created": created, "updated": updated,
                         "errors": len(errors), "project_id": project_id})
    db.commit()
    return TrendSeriesIngestResponse(created=created, updated=updated,
                                     skipped=skipped, errors=errors)


# ------------------------------------------------------------------- analysis
@router.post("/projects/{project_id}/trends/{trend_id}/analyse", response_model=TrendAnalysis)
def analyse_trend(project_id: str, trend_id: str,
                  ctx: TenantContext = _WRITE, db: Session = Depends(get_db)):
    scoped_project(db, ctx.organisation_id, project_id)
    trend = _scoped_trend(db, ctx.organisation_id, project_id, trend_id)
    rows = (
        db.query(TrendSeries)
        .filter_by(trend_id=trend.id)
        .order_by(TrendSeries.sampled_at.asc())
        .all()
    )
    values = [float(r.value) for r in rows if r.value is not None]
    bad_quality = sum(1 for r in rows if r.quality == "bad")
    if values:
        mean = statistics.fmean(values)
        stddev = statistics.pstdev(values) if len(values) > 1 else 0.0
    else:
        mean = stddev = None
    # Gap detection: expected interval from the trend, else the median
    # observed interval; a gap is > 2x expected, capped at the first 50.
    gaps: list[dict] = []
    if len(rows) >= 2:
        intervals = [(rows[i + 1].sampled_at - rows[i].sampled_at).total_seconds()
                     for i in range(len(rows) - 1)]
        expected = float(trend.interval_seconds) if trend.interval_seconds else statistics.median(intervals)
        if expected and expected > 0:
            for i, gap_seconds in enumerate(intervals):
                if gap_seconds > 2 * expected:
                    gaps.append({"from": rows[i].sampled_at.isoformat(),
                                 "to": rows[i + 1].sampled_at.isoformat(),
                                 "gap_seconds": gap_seconds})
                    if len(gaps) >= 50:
                        break
    anomalies: list[dict] = []
    if mean is not None and stddev is not None and stddev > 0:
        lo, hi = mean - 3 * stddev, mean + 3 * stddev
        for r in rows:
            if r.value is not None and (float(r.value) < lo or float(r.value) > hi):
                anomalies.append({"sampled_at": r.sampled_at.isoformat(),
                                  "value": float(r.value),
                                  "reason": f"value outside mean ± 3×stddev "
                                            f"({lo:.2f} to {hi:.2f})"})
    analysis = TrendAnalysis(
        count=len(rows),
        min=min(values) if values else None,
        max=max(values) if values else None,
        mean=mean,
        stddev=stddev,
        bad_quality_count=bad_quality,
        gaps=gaps,
        anomalies=anomalies,
    )
    trend.analysis_result = analysis.model_dump(mode="json")
    write_audit(db, action="update", resource_type="trend",
                organisation_id=ctx.organisation_id, user_id=ctx.user.id,
                resource_id=trend.id,
                details={"event": "analyse", "count": len(rows)})
    db.commit()
    db.refresh(trend)
    return analysis
