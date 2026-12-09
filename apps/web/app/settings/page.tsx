"use client";

import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { API_BASE_URL } from "@/lib/api";
import { demoOrganisations } from "@/lib/demo-data";

export default function SettingsPage() {
  const [name, setName] = useState(demoOrganisations[0]?.name ?? "");
  const [saved, setSaved] = useState(false);

  return (
    <div>
      <h1 className="text-2xl font-bold text-slate-50">Settings</h1>
      <p className="mt-1 text-sm text-slate-400">Organisation settings. Changes here are UI-only in this build and are not saved to the API.</p>

      <div className="mt-6 grid max-w-2xl gap-4">
        <Card>
          <CardHeader>
            <CardTitle>Organisation</CardTitle>
            <CardDescription>Demo organisation — edits are not persisted.</CardDescription>
          </CardHeader>
          <CardContent>
            <form
              className="space-y-4"
              onSubmit={(e) => {
                e.preventDefault();
                setSaved(true);
              }}
            >
              <div className="space-y-2">
                <label className="text-sm font-medium" htmlFor="org-name">Organisation name</label>
                <Input id="org-name" onChange={(e) => setName(e.target.value)} value={name} />
              </div>
              <div className="space-y-2">
                <label className="text-sm font-medium" htmlFor="org-plan">Plan</label>
                <Input disabled id="org-plan" value={demoOrganisations[0]?.plan ?? ""} />
              </div>
              <Button type="submit">Save (demo — not persisted)</Button>
              {saved && <p className="text-sm text-slate-400" role="status">Demo only: nothing was saved to the server.</p>}
            </form>
          </CardContent>
        </Card>

        <Card>
          <CardHeader><CardTitle>API connection</CardTitle><CardDescription>Where this frontend expects the backend.</CardDescription></CardHeader>
          <CardContent className="space-y-2 text-sm">
            <p>Base URL: <code className="font-mono text-slate-200">{API_BASE_URL}</code></p>
            <p className="text-slate-400">Set <code className="font-mono">NEXT_PUBLIC_API_URL</code> in <code className="font-mono">.env.local</code> to point at a different API. See README.md.</p>
            <Badge variant="outline">X-Organisation-Id header: demo-org-1</Badge>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
