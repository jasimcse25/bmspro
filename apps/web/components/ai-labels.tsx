"use client";

import { Badge } from "@/components/ui/badge";
import { AI_DISCLAIMER, AI_UNVERIFIED_LABEL, LOCAL_EXTRACTION_LABEL } from "@/lib/ai";

/**
 * Shared AI labelling (Phase 3, AI_PROVIDER_ARCHITECTURE.md §14):
 * every AI output is labelled unverified wherever it appears, and local
 * extraction is labelled as local extraction — never as AI output.
 */

/** "AI-extracted" / "AI-generated" badge plus the unverified label. */
export function AiGeneratedBadge({ local }: { local?: boolean }) {
  if (local) {
    return <Badge variant="secondary">{LOCAL_EXTRACTION_LABEL}</Badge>;
  }
  return <Badge variant="warning">AI-generated · unverified</Badge>;
}

/** Plain-language unverified notice shown next to AI output. */
export function UnverifiedNotice({ local }: { local?: boolean }) {
  if (local) {
    return (
      <p className="text-sm text-slate-400" role="note">
        {LOCAL_EXTRACTION_LABEL} — produced on this server without an AI provider.
        It still needs a human to check it before use.
      </p>
    );
  }
  return (
    <p className="text-sm text-amber-200" role="note">
      {AI_UNVERIFIED_LABEL}. {AI_DISCLAIMER}
    </p>
  );
}

/** The fixed disclaimer, shown under every AI result. */
export function AiDisclaimer() {
  return (
    <p className="text-xs text-slate-500" role="note">
      {AI_DISCLAIMER}
    </p>
  );
}

/** Visible DRAFT watermark/label for unapproved sequences. */
export function DraftBanner({ aiGenerated }: { aiGenerated?: boolean }) {
  return (
    <div
      className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm text-amber-200"
      role="note"
    >
      <strong>DRAFT — unverified.</strong>{" "}
      {aiGenerated
        ? "This sequence was drafted by AI and has not been reviewed or approved. It must not be used as engineering instruction and must never be deployed to live equipment."
        : "This sequence is a draft and has not been approved."}{" "}
      Approval is a human action that records the approver.
    </div>
  );
}
