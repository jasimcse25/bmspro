"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useState } from "react";
import { useAuth } from "@/lib/auth";
import { cn } from "@/lib/utils";

const NAV = [
  { href: "/dashboard", label: "Dashboard" },
  { href: "/projects", label: "Projects" },
  { href: "/io-list", label: "IO List" },
  { href: "/documents", label: "Documents" },
  { href: "/ai", label: "AI Gateway" },
  { href: "/billing", label: "Billing" },
  { href: "/deployment", label: "Deployment" },
  { href: "/edge-connectors", label: "Edge Connectors" },
  { href: "/admin/security", label: "Security (Admin)" },
  { href: "/settings", label: "Settings" },
];

export function Sidebar() {
  const pathname = usePathname();
  const auth = useAuth();
  const [switchError, setSwitchError] = useState<string | null>(null);
  const [switching, setSwitching] = useState(false);

  async function onSwitch(orgId: string) {
    if (!orgId || orgId === auth.activeOrganisation?.id) return;
    setSwitching(true);
    setSwitchError(null);
    try {
      await auth.switchOrganisation(orgId);
    } catch (cause) {
      setSwitchError(cause instanceof Error ? cause.message : "Could not switch organisation.");
    } finally {
      setSwitching(false);
    }
  }

  return (
    <aside className="flex w-60 shrink-0 flex-col border-r border-slate-800 bg-slate-950">
      <Link className="border-b border-slate-800 px-5 py-4" href="/">
        <span className="block text-base font-bold tracking-tight text-slate-100">
          BMS Engineering <span className="text-sky-400">Pro AI</span>
        </span>
        <span className="mt-1 block text-xs text-slate-500">Phase 6 · Subscriptions, deployment, edge foundations &amp; security</span>
      </Link>
      <nav className="flex flex-col gap-1 p-3" aria-label="Main navigation">
        {NAV.map((item) => {
          const active = pathname === item.href || (item.href !== "/dashboard" && pathname.startsWith(item.href));
          return (
            <Link
              aria-current={active ? "page" : undefined}
              className={cn(
                "rounded-md px-3 py-2 text-sm font-medium transition-colors",
                active ? "bg-sky-500/15 text-sky-300" : "text-slate-400 hover:bg-slate-800 hover:text-slate-100",
              )}
              href={item.href}
              key={item.href}
            >
              {item.label}
            </Link>
          );
        })}
      </nav>
      <div className="mt-auto space-y-2 p-4 text-xs leading-relaxed text-slate-500">
        {auth.isAuthenticated && auth.activeOrganisation ? (
          <>
            <label className="block font-semibold text-slate-400" htmlFor="org-switcher">
              Organisation
            </label>
            <select
              className="w-full rounded-md border border-slate-700 bg-slate-900 px-2 py-1.5 text-sm text-slate-100"
              disabled={switching || auth.organisations.length < 2}
              id="org-switcher"
              onChange={(e) => void onSwitch(e.target.value)}
              value={auth.activeOrganisation.id}
            >
              {auth.organisations.map((org) => (
                <option key={org.id} value={org.id}>
                  {org.name}
                </option>
              ))}
            </select>
            <p>
              {auth.user?.email}
              {auth.activeRole ? ` · ${auth.activeRole}` : ""}
            </p>
            {switchError && (
              <p className="text-amber-300" role="alert">
                {switchError}
              </p>
            )}
          </>
        ) : (
          <>
            <p className="font-semibold text-slate-400">Not signed in</p>
            <p>
              Sign in to see your organisations and projects.{" "}
              <Link className="text-sky-400 hover:underline" href="/login">
                Sign in →
              </Link>
            </p>
          </>
        )}
      </div>
    </aside>
  );
}

export function TopNav() {
  const auth = useAuth();
  const router = useRouter();
  const [signingOut, setSigningOut] = useState(false);

  async function onSignOut() {
    setSigningOut(true);
    await auth.logout();
    router.replace("/login");
  }

  return (
    <header className="flex h-14 items-center justify-between border-b border-slate-800 bg-slate-950 px-6">
      <span className="text-sm font-medium text-slate-300">Building Management Systems · Engineering workspace</span>
      {auth.isAuthenticated ? (
        <span className="flex items-center gap-3 text-sm text-slate-200">
          <span>{auth.user?.full_name ?? auth.user?.email}</span>
          <button
            className="rounded-md border border-slate-700 px-3 py-1.5 text-sm text-slate-200 hover:bg-slate-800 disabled:opacity-50"
            disabled={signingOut}
            onClick={() => void onSignOut()}
            type="button"
          >
            {signingOut ? "Signing out…" : "Sign out"}
          </button>
        </span>
      ) : (
        <Link className="rounded-md border border-slate-700 px-3 py-1.5 text-sm text-slate-200 hover:bg-slate-800" href="/login">
          Sign in
        </Link>
      )}
    </header>
  );
}
