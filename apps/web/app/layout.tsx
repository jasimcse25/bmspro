import type { Metadata } from "next";
import type { ReactNode } from "react";
import { Providers } from "@/components/providers";
import { Sidebar, TopNav } from "@/components/sidebar";
import "./globals.css";

export const metadata: Metadata = {
  description:
    "BMS Engineering Pro AI — engineering workspace for HVAC, BACnet and Modbus building controls projects.",
  title: "BMS Engineering Pro AI",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html className="dark" lang="en">
      <body>
        <Providers>
          <div className="flex min-h-screen">
            <Sidebar />
            <div className="flex min-w-0 flex-1 flex-col">
              <TopNav />
              <main className="flex-1 p-6">{children}</main>
              <footer className="border-t border-slate-800 px-6 py-4 text-xs text-slate-500">
                BMS Engineering Pro AI — Phase 0 frontend foundation. Demo UI: authentication is not
                implemented yet and data pages show labelled demo data.
              </footer>
            </div>
          </div>
        </Providers>
      </body>
    </html>
  );
}
