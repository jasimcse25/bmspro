"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils";

const NAV = [
  { href: "/dashboard", label: "Dashboard" },
  { href: "/projects", label: "Projects" },
  { href: "/io-list", label: "IO List" },
  { href: "/documents", label: "Documents" },
  { href: "/ai", label: "AI Gateway" },
  { href: "/settings", label: "Settings" },
];

export function Sidebar() {
  const pathname = usePathname();
  return (
    <aside className="flex w-60 shrink-0 flex-col border-r border-slate-800 bg-slate-950">
      <Link className="border-b border-slate-800 px-5 py-4" href="/">
        <span className="block text-base font-bold tracking-tight text-slate-100">
          BMS Engineering <span className="text-sky-400">Pro AI</span>
        </span>
        <span className="mt-1 block text-xs text-slate-500">Phase 0 · Frontend foundation</span>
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
      <div className="mt-auto p-4 text-xs leading-relaxed text-slate-500">
        <p className="font-semibold text-slate-400">Demo organisation</p>
        <p>Demo Estates Ltd — SaaS</p>
        <p className="mt-2">No real authentication yet. See /login.</p>
      </div>
    </aside>
  );
}

export function TopNav() {
  return (
    <header className="flex h-14 items-center justify-between border-b border-slate-800 bg-slate-950 px-6">
      <span className="text-sm font-medium text-slate-300">Building Management Systems · Engineering workspace</span>
      <Link className="rounded-md border border-slate-700 px-3 py-1.5 text-sm text-slate-200 hover:bg-slate-800" href="/login">
        Sign in (demo UI)
      </Link>
    </header>
  );
}
