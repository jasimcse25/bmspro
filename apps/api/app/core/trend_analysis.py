"""Trend analysis computation (Phase 5 logic, extracted in Phase 6 so
the Celery task and the API endpoint share exactly one implementation).

Computes min / max / mean / stddev / count + gap detection + anomaly
flags over stored samples and returns a `TrendAnalysis` (schemas).
Gaps are intervals between consecutive samples longer than 2x
`interval_seconds` (or, when no interval is configured, 2x the median
observed interval), capped at the first 50. An anomaly is a non-NULL
sample whose value lies outside mean ± 3x standard deviation; rows
with `quality='bad'` are counted separately and are NOT treated as
anomalies by themselves.
"""
import statistics

from app.schemas.graphics import TrendAnalysis


def compute_trend_analysis(rows, interval_seconds: int | None) -> TrendAnalysis:
    """`rows` are TrendSeries rows ordered by sampled_at ascending."""
    values = [float(r.value) for r in rows if r.value is not None]
    bad_quality = sum(1 for r in rows if getattr(r, "quality", None) == "bad")
    if values:
        mean = statistics.fmean(values)
        stddev = statistics.pstdev(values) if len(values) > 1 else 0.0
    else:
        mean = stddev = None
    gaps: list[dict] = []
    if len(rows) >= 2:
        intervals = [(rows[i + 1].sampled_at - rows[i].sampled_at).total_seconds()
                     for i in range(len(rows) - 1)]
        expected = float(interval_seconds) if interval_seconds else statistics.median(intervals)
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
    return TrendAnalysis(
        count=len(rows),
        min=min(values) if values else None,
        max=max(values) if values else None,
        mean=mean,
        stddev=stddev,
        bad_quality_count=bad_quality,
        gaps=gaps,
        anomalies=anomalies,
    )
