import Link from "next/link";

export function DemoBanner({ context = "The data on this page is demo data" }: { context?: string }) {
  return (
    <div
      className="mb-6 flex flex-wrap items-center gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-4 py-2 text-sm text-amber-200"
      role="note"
    >
      <span className="rounded bg-amber-500 px-2 py-0.5 text-xs font-bold text-slate-950">DEMO DATA</span>
      <span>
        {context} — fictional, for UI preview only. It is not real building, customer or device data.
      </span>
      <Link className="ml-auto underline underline-offset-2" href="/settings">
        Connect the live API →
      </Link>
    </div>
  );
}
