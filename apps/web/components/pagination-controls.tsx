"use client";

import { Button } from "@/components/ui/button";

/**
 * Pagination controls for the Phase 2 list envelope
 * (`{items, page, page_size, total_items, total_pages}`).
 *
 * Prev/Next buttons plus a page-size selector (10/20/50/100 — the
 * backend rejects page_size > 100 with a 400, so it is never offered).
 * The parent owns `page`/`pageSize` state and re-fetches on change.
 */
export function PaginationControls({
  page,
  pageSize,
  totalItems,
  totalPages,
  onPageChange,
  onPageSizeChange,
}: {
  page: number;
  pageSize: number;
  totalItems: number;
  totalPages: number;
  onPageChange: (page: number) => void;
  onPageSizeChange: (pageSize: number) => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-3">
      <Button
        disabled={page <= 1}
        onClick={() => onPageChange(page - 1)}
        size="sm"
        type="button"
        variant="outline"
      >
        ← Previous
      </Button>
      <span className="text-sm text-slate-400">
        Page {page} of {Math.max(totalPages, 1)} · {totalItems} item{totalItems === 1 ? "" : "s"}
      </span>
      <Button
        disabled={page >= totalPages || totalPages === 0}
        onClick={() => onPageChange(page + 1)}
        size="sm"
        type="button"
        variant="outline"
      >
        Next →
      </Button>
      <label className="ml-auto flex items-center gap-2 text-sm text-slate-400">
        Per page
        <select
          aria-label="Items per page"
          className="rounded-md border border-slate-700 bg-slate-900 px-2 py-1 text-sm text-slate-100"
          onChange={(e) => onPageSizeChange(Number(e.target.value))}
          value={pageSize}
        >
          {[10, 20, 50, 100].map((n) => (
            <option key={n} value={n}>
              {n}
            </option>
          ))}
        </select>
      </label>
    </div>
  );
}
