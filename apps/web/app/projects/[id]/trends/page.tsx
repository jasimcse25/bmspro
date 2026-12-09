"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { use, useRef, useState } from "react";
import { PaginationControls } from "@/components/pagination-controls";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  ApiError,
  analyseTrend,
  createTrend,
  deleteTrend,
  getIoPointsForProject,
  getProject,
  getTrend,
  ingestTrendSamplesCsv,
  ingestTrendSamplesJson,
  listTrendSeries,
  listTrends,
  updateTrend,
  type Trend,
  type TrendInput,
  type TrendSample,
} from "@/lib/api";
import { useRequireAuth } from "@/lib/auth";
import {
  downloadTextFile,
  formatAnomalyFlag,
  formatTrendGap,
  parseTrendSamplesJson,
  parseTrendSeriesCsv,
  trendSeriesCsvTemplate,
} from "@/lib/phase5";

const CAN_WRITE = ["owner", "admin", "engineer"];
const CAN_DELETE = ["owner", "admin"];

function errorText(cause: unknown): string {
  return cause instanceof ApiError ? cause.friendlyMessage() : "Request failed.";
}

function ingestCount(result: { count?: number | null; created?: number | null; ingested?: number | null }): number | null {
  if (typeof result.created === "number") return result.created;
  if (typeof result.ingested === "number") return result.ingested;
  if (typeof result.count === "number") return result.count;
  return null;
}

/**
 * Minimal inline SVG line chart for a trend series (plain SVG, no new
 * chart dependency). Points are the numeric samples in time order;
 * the chart is a visualisation of the stored series only.
 */
function SeriesChart({ samples }: { samples: TrendSample[] }) {
  const points = samples.filter((s) => typeof s.value === "number") as { sampled_at: string; value: number }[];
  if (points.length < 2) return null;
  const values = points.map((p) => p.value);
  const min = Math.min(...values);
  const max = Math.max(...values);
  const width = 600;
  const height = 160;
  const pad = 8;
  const span = max - min || 1;
  const coords = points.map((p, i) => {
    const x = pad + (i * (width - 2 * pad)) / (points.length - 1);
    const y = height - pad - ((p.value - min) / span) * (height - 2 * pad);
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });
  return (
    <div className="mt-2 overflow-x-auto">
      <svg
        aria-label={`Trend chart: ${points.length} samples, min ${min}, max ${max}`}
        className="block"
        height={height}
        role="img"
        viewBox={`0 0 ${width} ${height}`}
        width={width}
      >
        <rect fill="none" height={height} stroke="#334155" width={width} x={0} y={0} />
        <polyline fill="none" points={coords.join(" ")} stroke="#38bdf8" strokeWidth={2} />
        {coords.map((c, i) => {
          const [cx, cy] = c.split(",").map(Number);
          return <circle cx={cx} cy={cy} fill="#38bdf8" key={i} r={2.5} />;
        })}
      </svg>
      <p className="mt-1 text-xs text-slate-500">
        {points.length} numeric samples · min {min} · max {max}
      </p>
    </div>
  );
}

/**
 * Trends (API_SPECIFICATION §25, DATABASE_SCHEMA §10.3–10.4). Trend
 * definitions, series ingest (bulk JSON / CSV), cursor-paginated
 * series listing, and analysis (min/max/mean, gaps, anomaly flags).
 */
export default function TrendsPage({ params }: { params: Promise<{ id: string }> }) {
  const { id: projectId } = use(params);
  const auth = useRequireAuth();
  const queryClient = useQueryClient();
  const orgId = auth.activeOrganisation?.id;
  const canWrite = auth.activeRole !== null && CAN_WRITE.includes(auth.activeRole);
  const canDelete = auth.activeRole !== null && CAN_DELETE.includes(auth.activeRole);

  const projectQuery = useQuery({
    enabled: auth.isAuthenticated && Boolean(orgId),
    queryFn: () => getProject(projectId, orgId),
    queryKey: ["project", projectId, orgId],
  });
  const ioQuery = useQuery({
    enabled: auth.isAuthenticated,
    queryFn: () => getIoPointsForProject(projectId, orgId, 1, 100),
    queryKey: ["io-points", projectId, orgId, 1, 100],
  });

  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [search, setSearch] = useState("");
  const listQuery = useQuery({
    enabled: auth.isAuthenticated && Boolean(orgId),
    queryFn: () => listTrends(projectId, orgId, page, pageSize, { search: search.trim() || undefined }),
    queryKey: ["trends", projectId, orgId, page, pageSize, search],
  });
  const trends = listQuery.data?.items ?? [];

  // ---- create / edit form ----
  const [editingId, setEditingId] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [ioPointId, setIoPointId] = useState("");
  const [intervalSeconds, setIntervalSeconds] = useState("");
  const [unit, setUnit] = useState("");
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  // ---- detail + series ----
  const [detailId, setDetailId] = useState<string | null>(null);
  const detailQuery = useQuery({
    enabled: auth.isAuthenticated && Boolean(detailId),
    queryFn: () => getTrend(projectId, detailId as string, orgId),
    queryKey: ["trend", projectId, detailId, orgId],
  });
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [series, setSeries] = useState<TrendSample[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [seriesError, setSeriesError] = useState<string | null>(null);
  const [seriesBusy, setSeriesBusy] = useState(false);
  const [seriesLoaded, setSeriesLoaded] = useState(false);

  // ---- ingest ----
  const csvInputRef = useRef<HTMLInputElement>(null);
  const [samplesJson, setSamplesJson] = useState("");
  const [ingestMessage, setIngestMessage] = useState<string | null>(null);
  const [ingestError, setIngestError] = useState<string | null>(null);
  const [ingestBusy, setIngestBusy] = useState(false);

  // ---- analysis ----
  const [analysisBusy, setAnalysisBusy] = useState(false);
  const [analysisError, setAnalysisError] = useState<string | null>(null);
  // Latest analysis from the most recent "Run analysis" call (the
  // endpoint returns the analysis itself); falls back to the trend's
  // stored analysis_result.
  const [liveAnalysis, setLiveAnalysis] = useState<{
    anomalies?: unknown[];
    bad_quality_count?: number | null;
    count?: number | null;
    gaps?: unknown[];
    max?: number | null;
    mean?: number | null;
    min?: number | null;
    stddev?: number | null;
  } | null>(null);

  function resetForm() {
    setEditingId(null);
    setName("");
    setIoPointId("");
    setIntervalSeconds("");
    setUnit("");
    setFormError(null);
  }

  function startEdit(t: Trend) {
    setEditingId(t.id);
    setName(t.name);
    setIoPointId(t.io_point_id ?? "");
    setIntervalSeconds(t.interval_seconds != null ? String(t.interval_seconds) : "");
    setUnit(t.unit ?? "");
    setFormError(null);
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setFormError(null);
    if (!name.trim()) {
      setFormError("Name is required.");
      return;
    }
    let interval: number | undefined;
    if (intervalSeconds.trim()) {
      const n = Number(intervalSeconds);
      if (!Number.isInteger(n) || n <= 0) {
        setFormError("Interval must be a positive number of seconds.");
        return;
      }
      interval = n;
    }
    const input: TrendInput = {
      interval_seconds: interval,
      io_point_id: ioPointId || undefined,
      name: name.trim(),
      unit: unit.trim() || undefined,
    };
    setBusy(true);
    try {
      if (editingId) await updateTrend(projectId, editingId, input, orgId);
      else await createTrend(projectId, input, orgId);
      resetForm();
      await queryClient.invalidateQueries({ queryKey: ["trends", projectId] });
    } catch (cause) {
      setFormError(errorText(cause));
    } finally {
      setBusy(false);
    }
  }

  async function onDelete(t: Trend) {
    setActionError(null);
    try {
      await deleteTrend(projectId, t.id, orgId);
      setConfirmDeleteId(null);
      if (detailId === t.id) {
        setDetailId(null);
        setSeries([]);
        setNextCursor(null);
        setSeriesLoaded(false);
      }
      await queryClient.invalidateQueries({ queryKey: ["trends", projectId] });
    } catch (cause) {
      setActionError(errorText(cause));
    }
  }

  function openDetail(t: Trend) {
    if (detailId === t.id) {
      setDetailId(null);
      setSeries([]);
      setNextCursor(null);
      setSeriesLoaded(false);
      return;
    }
    setDetailId(t.id);
    setSeries([]);
    setNextCursor(null);
    setSeriesLoaded(false);
    setSeriesError(null);
    setIngestMessage(null);
    setIngestError(null);
    setAnalysisError(null);
    setLiveAnalysis(null);
    void loadSeries(t.id, null, true);
  }

  async function loadSeries(trendId: string, cursor: string | null, reset: boolean) {
    setSeriesBusy(true);
    setSeriesError(null);
    try {
      const pageData = await listTrendSeries(projectId, trendId, orgId, {
        cursor: cursor ?? undefined,
        from: from.trim() || undefined,
        limit: 50,
        to: to.trim() || undefined,
      });
      setSeries((prev) => (reset ? pageData.items : [...prev, ...pageData.items]));
      setNextCursor(pageData.next_cursor ?? null);
      setSeriesLoaded(true);
    } catch (cause) {
      setSeriesError(errorText(cause));
    } finally {
      setSeriesBusy(false);
    }
  }

  async function onIngestJson() {
    if (!detailId) return;
    setIngestError(null);
    setIngestMessage(null);
    const parsed = parseTrendSamplesJson(samplesJson);
    if (!parsed.ok || !parsed.samples) {
      setIngestError(parsed.error ?? "Invalid samples JSON.");
      return;
    }
    setIngestBusy(true);
    try {
      const result = await ingestTrendSamplesJson(projectId, detailId, parsed.samples, orgId);
      const n = ingestCount(result);
      setIngestMessage(n !== null ? `Ingested ${n} sample${n === 1 ? "" : "s"}.` : "Samples ingested.");
      setSamplesJson("");
      await refreshSeries();
    } catch (cause) {
      setIngestError(errorText(cause));
    } finally {
      setIngestBusy(false);
    }
  }

  async function onIngestCsv(file: File) {
    if (!detailId) return;
    setIngestError(null);
    setIngestMessage(null);
    setIngestBusy(true);
    try {
      const text = await file.text();
      const { errors } = parseTrendSeriesCsv(text);
      if (errors.length > 0) {
        setIngestError(
          `CSV has ${errors.length} invalid row${errors.length === 1 ? "" : "s"}: ` +
            errors.map((e) => `row ${e.row}: ${e.errors.join("; ")}`).join(" | "),
        );
        return;
      }
      const result = await ingestTrendSamplesCsv(projectId, detailId, file, orgId);
      const n = ingestCount(result);
      setIngestMessage(n !== null ? `Ingested ${n} sample${n === 1 ? "" : "s"}.` : "Samples ingested.");
      await refreshSeries();
    } catch (cause) {
      setIngestError(errorText(cause));
    } finally {
      setIngestBusy(false);
      if (csvInputRef.current) csvInputRef.current.value = "";
    }
  }

  async function refreshSeries() {
    if (!detailId) return;
    setSeries([]);
    setNextCursor(null);
    await loadSeries(detailId, null, true);
    await queryClient.invalidateQueries({ queryKey: ["trend", projectId, detailId] });
  }

  async function onAnalyse() {
    if (!detailId) return;
    setAnalysisError(null);
    setAnalysisBusy(true);
    try {
      const result = await analyseTrend(projectId, detailId, orgId);
      setLiveAnalysis(result);
      await queryClient.invalidateQueries({ queryKey: ["trend", projectId, detailId] });
    } catch (cause) {
      setAnalysisError(errorText(cause));
    } finally {
      setAnalysisBusy(false);
    }
  }

  if (auth.isLoading || !auth.isAuthenticated) {
    return <p className="text-sm text-slate-400">Checking sign-in…</p>;
  }

  if (projectQuery.isError) {
    return (
      <div>
        <h1 className="text-2xl font-bold text-slate-50">Project not found</h1>
        <p className="mt-2 text-sm text-slate-400">
          No project with id <code className="font-mono">{projectId}</code> exists in this organisation.
        </p>
        <Link className="mt-4 inline-block text-sky-400 hover:underline" href="/projects">← Back to projects</Link>
      </div>
    );
  }

  const project = projectQuery.data;
  if (!project) return null;
  const ioLabel = (ioId: string | null | undefined) => {
    if (!ioId) return "—";
    const p = (ioQuery.data?.items ?? []).find((x) => x.id === ioId);
    return p ? `${p.name}${p.tag ? ` (${p.tag})` : ""}` : ioId;
  };
  const detail = detailQuery.data;
  const analysis = liveAnalysis ?? detail?.analysis_result ?? null;

  return (
    <div>
      <Link className="text-sm text-sky-400 hover:underline" href={`/projects/${projectId}`}>← {project.name}</Link>
      <h1 className="mt-3 text-2xl font-bold text-slate-50">Trends</h1>
      <p className="mt-1 text-sm text-slate-400">
        Trend definitions for {project.name}: sampled series, ingest and analysis.
      </p>

      <Card className="mt-6">
        <CardHeader>
          <CardTitle>Trend definitions ({listQuery.data?.total_items ?? "…"})</CardTitle>
          <CardDescription>What is trended, over what interval.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <Input
            aria-label="Search trends"
            className="w-56"
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
            placeholder="Search name…"
            value={search}
          />
          {listQuery.isError && (
            <p className="text-sm text-amber-300" role="alert">
              Could not load trends: {errorText(listQuery.error)}
            </p>
          )}
          {actionError && <p className="text-sm text-red-300" role="alert">{actionError}</p>}
          {listQuery.isSuccess && trends.length === 0 && (
            <p className="text-sm text-slate-400">No trends yet in this project.</p>
          )}
          {trends.map((t) => (
            <div className="rounded-md border border-slate-800 px-3 py-2 text-sm" key={t.id}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span>
                  <span className="font-medium text-slate-100">{t.name}</span>
                  <span className="block text-xs text-slate-500">
                    IO point: {ioLabel(t.io_point_id)}
                    {t.interval_seconds != null ? ` · every ${t.interval_seconds}s` : ""}
                    {t.unit ? ` · unit ${t.unit}` : ""}
                  </span>
                </span>
                {t.analysis_result && <Badge variant="secondary">analysed</Badge>}
              </div>
              <div className="mt-2 flex flex-wrap gap-2">
                <Button onClick={() => openDetail(t)} size="sm" type="button" variant="outline">
                  {detailId === t.id ? "Hide detail" : "Detail & series"}
                </Button>
                {canWrite && (
                  <Button onClick={() => startEdit(t)} size="sm" type="button" variant="outline">Edit</Button>
                )}
                {canDelete &&
                  (confirmDeleteId === t.id ? (
                    <Button onClick={() => void onDelete(t)} size="sm" type="button" variant="destructive">Confirm delete</Button>
                  ) : (
                    <Button onClick={() => setConfirmDeleteId(t.id)} size="sm" type="button" variant="destructive">Delete</Button>
                  ))}
              </div>
            </div>
          ))}
          {listQuery.isSuccess && listQuery.data && (
            <PaginationControls
              onPageChange={setPage}
              onPageSizeChange={(size) => {
                setPageSize(size);
                setPage(1);
              }}
              page={listQuery.data.page}
              pageSize={listQuery.data.page_size}
              totalItems={listQuery.data.total_items}
              totalPages={listQuery.data.total_pages}
            />
          )}

          {detailId && (
            <div className="rounded-md border border-slate-700 px-3 py-3 text-sm" role="region" aria-label="Trend detail">
              {detailQuery.isError && (
                <p className="text-sm text-amber-300" role="alert">
                  Could not load trend detail: {errorText(detailQuery.error)}
                </p>
              )}
              {detail && (
                <>
                  <p className="font-medium text-slate-100">
                    {detail.name}
                    {detail.unit ? ` (${detail.unit})` : ""}
                  </p>
                  <p className="mt-1 text-xs text-slate-400">IO point: {ioLabel(detail.io_point_id)}</p>

                  {/* Analysis */}
                  <div className="mt-3 border-t border-slate-800 pt-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="font-medium text-slate-200">Analysis</p>
                      {canWrite && (
                        <Button disabled={analysisBusy} onClick={() => void onAnalyse()} size="sm" type="button" variant="outline">
                          {analysisBusy ? "Analysing…" : "Run analysis"}
                        </Button>
                      )}
                    </div>
                    {analysisError && <p className="mt-1 text-sm text-red-300" role="alert">{analysisError}</p>}
                    {analysis ? (
                      <div className="mt-2 text-slate-300" role="status">
                        <p>
                          Count: {analysis.count ?? "—"} · Min: {analysis.min ?? "—"} · Max: {analysis.max ?? "—"} · Mean:{" "}
                          {analysis.mean ?? "—"}
                          {analysis.stddev != null ? ` · Stddev: ${analysis.stddev}` : ""}
                          {analysis.bad_quality_count != null && analysis.bad_quality_count > 0
                            ? ` · Bad quality: ${analysis.bad_quality_count}`
                            : ""}
                        </p>
                        {analysis.gaps && analysis.gaps.length > 0 && (
                          <div className="mt-1">
                            <p className="text-amber-300">Gaps ({analysis.gaps.length}):</p>
                            <ul className="list-disc pl-5 text-xs">
                              {analysis.gaps.map((g, i) => (
                                <li key={i}>{formatTrendGap(g)}</li>
                              ))}
                            </ul>
                          </div>
                        )}
                        {analysis.gaps && analysis.gaps.length === 0 && (
                          <p className="mt-1 text-xs text-slate-400">No gaps detected.</p>
                        )}
                        {analysis.anomalies && analysis.anomalies.length > 0 && (
                          <div className="mt-1">
                            <p className="text-amber-300">Anomaly flags ({analysis.anomalies.length}):</p>
                            <ul className="list-disc pl-5 text-xs">
                              {analysis.anomalies.map((a, i) => (
                                <li key={i}>{formatAnomalyFlag(a)}</li>
                              ))}
                            </ul>
                          </div>
                        )}
                        {analysis.anomalies && analysis.anomalies.length === 0 && (
                          <p className="mt-1 text-xs text-slate-400">No anomaly flags.</p>
                        )}
                      </div>
                    ) : (
                      <p className="mt-2 text-xs text-slate-400">No analysis yet — run analysis to compute min / max / mean, gaps and anomaly flags.</p>
                    )}
                  </div>

                  {/* Series */}
                  <div className="mt-3 border-t border-slate-800 pt-3">
                    <p className="font-medium text-slate-200">Series</p>
                    <div className="mt-2 flex flex-wrap gap-2">
                      <label className="text-xs text-slate-400" htmlFor="trend-from">
                        From
                        <Input
                          className="mt-1 w-48"
                          id="trend-from"
                          onChange={(e) => setFrom(e.target.value)}
                          placeholder="2026-12-09T09:00:00Z"
                          type="text"
                          value={from}
                        />
                      </label>
                      <label className="text-xs text-slate-400" htmlFor="trend-to">
                        To
                        <Input
                          className="mt-1 w-48"
                          id="trend-to"
                          onChange={(e) => setTo(e.target.value)}
                          placeholder="2026-12-09T10:00:00Z"
                          type="text"
                          value={to}
                        />
                      </label>
                      <Button
                        className="self-end"
                        disabled={seriesBusy}
                        onClick={() => void loadSeries(detail.id, null, true)}
                        size="sm"
                        type="button"
                        variant="outline"
                      >
                        Apply filter
                      </Button>
                    </div>
                    {seriesError && <p className="mt-2 text-sm text-amber-300" role="alert">{seriesError}</p>}
                    {seriesBusy && series.length === 0 && <p className="mt-2 text-sm text-slate-400">Loading series…</p>}
                    {seriesLoaded && series.length === 0 && (
                      <p className="mt-2 text-sm text-slate-400">No samples in this range yet — ingest some below.</p>
                    )}
                    {series.length > 0 && (
                      <>
                        <SeriesChart samples={series} />
                        <table className="mt-2 w-full border-collapse text-xs">
                          <thead>
                            <tr className="text-left text-slate-400">
                              <th className="border border-slate-800 px-2 py-1">Sampled at</th>
                              <th className="border border-slate-800 px-2 py-1">Value</th>
                              <th className="border border-slate-800 px-2 py-1">Quality</th>
                            </tr>
                          </thead>
                          <tbody>
                            {series.map((s, i) => (
                              <tr key={`${s.sampled_at}-${i}`}>
                                <td className="border border-slate-800 px-2 py-1">{s.sampled_at}</td>
                                <td className="border border-slate-800 px-2 py-1">{s.value ?? "—"}</td>
                                <td className="border border-slate-800 px-2 py-1">{s.quality ?? "—"}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                        <p className="mt-1 text-xs text-slate-400">{series.length} sample(s) loaded.</p>
                      </>
                    )}
                    {nextCursor && (
                      <Button
                        className="mt-2"
                        disabled={seriesBusy}
                        onClick={() => void loadSeries(detail.id, nextCursor, false)}
                        size="sm"
                        type="button"
                        variant="outline"
                      >
                        {seriesBusy ? "Loading…" : "Load more"}
                      </Button>
                    )}
                  </div>

                  {/* Ingest */}
                  {canWrite && (
                    <div className="mt-3 space-y-3 border-t border-slate-800 pt-3">
                      <p className="font-medium text-slate-200">Ingest samples</p>
                      <div className="space-y-2">
                        <label className="text-sm font-medium" htmlFor="trend-samples-json">
                          Bulk JSON — paste a samples array, e.g. [{`{"sampled_at": "2026-12-09T09:00:00Z", "value": 21.5}`}]
                        </label>
                        <textarea
                          className="w-full rounded-md border border-slate-700 bg-slate-900 px-3 py-2 font-mono text-sm text-slate-100"
                          id="trend-samples-json"
                          onChange={(e) => setSamplesJson(e.target.value)}
                          placeholder='[{"sampled_at": "2026-12-09T09:00:00Z", "value": 21.5, "quality": "good"}]'
                          rows={4}
                          value={samplesJson}
                        />
                        <Button disabled={ingestBusy} onClick={() => void onIngestJson()} size="sm" type="button" variant="outline">
                          {ingestBusy ? "Ingesting…" : "Ingest JSON samples"}
                        </Button>
                      </div>
                      <div className="space-y-2 border-t border-slate-800 pt-3">
                        <div className="flex flex-wrap items-center gap-2">
                          <label className="text-sm font-medium" htmlFor="trend-csv-file">Upload a CSV file (sampled_at,value,quality)</label>
                          <Button
                            onClick={() => downloadTextFile(`${detail.name}-series-template.csv`, trendSeriesCsvTemplate())}
                            size="sm"
                            type="button"
                            variant="outline"
                          >
                            Download CSV template
                          </Button>
                        </div>
                        <input
                          accept=".csv"
                          className="block text-sm text-slate-300"
                          id="trend-csv-file"
                          onChange={(e) => {
                            const f = e.target.files?.[0];
                            if (f) void onIngestCsv(f);
                          }}
                          ref={csvInputRef}
                          type="file"
                        />
                      </div>
                      {ingestBusy && <p className="text-sm text-slate-400">Ingesting…</p>}
                      {ingestMessage && <p className="text-sm text-slate-300" role="status">{ingestMessage}</p>}
                      {ingestError && <p className="text-sm text-red-300" role="alert">{ingestError}</p>}
                    </div>
                  )}
                </>
              )}
            </div>
          )}

          {canWrite && (
            <form className="space-y-4 border-t border-slate-800 pt-4" onSubmit={onSubmit}>
              <p className="font-medium text-slate-200">{editingId ? "Edit trend" : "Add a trend"}</p>
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-2">
                  <label className="text-sm font-medium" htmlFor="trend-name">Name *</label>
                  <Input id="trend-name" onChange={(e) => setName(e.target.value)} value={name} />
                </div>
                <div className="space-y-2">
                  <label className="text-sm font-medium" htmlFor="trend-io-point">IO point (optional)</label>
                  <select
                    className="w-full rounded-md border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100"
                    id="trend-io-point"
                    onChange={(e) => setIoPointId(e.target.value)}
                    value={ioPointId}
                  >
                    <option value="">— none —</option>
                    {(ioQuery.data?.items ?? []).map((p) => (
                      <option key={p.id} value={p.id}>{p.name}{p.tag ? ` (${p.tag})` : ""}</option>
                    ))}
                  </select>
                </div>
                <div className="space-y-2">
                  <label className="text-sm font-medium" htmlFor="trend-interval">Interval (seconds, optional)</label>
                  <Input id="trend-interval" inputMode="numeric" onChange={(e) => setIntervalSeconds(e.target.value)} placeholder="e.g. 300" value={intervalSeconds} />
                </div>
                <div className="space-y-2">
                  <label className="text-sm font-medium" htmlFor="trend-unit">Unit (optional)</label>
                  <Input id="trend-unit" onChange={(e) => setUnit(e.target.value)} placeholder="e.g. °C" value={unit} />
                </div>
              </div>
              {formError && <p className="text-sm text-red-300" role="alert">{formError}</p>}
              <div className="flex gap-2">
                <Button disabled={busy} type="submit">{busy ? "Saving…" : editingId ? "Save changes" : "Add trend"}</Button>
                {editingId && (
                  <Button onClick={resetForm} type="button" variant="ghost">Cancel edit</Button>
                )}
              </div>
            </form>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
