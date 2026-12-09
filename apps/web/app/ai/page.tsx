"use client";

import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { useRequireAuth } from "@/lib/auth";

const PROVIDERS = [
  { description: "No API key configured. No requests are sent.", name: "OpenAI" },
  { description: "No API key configured. No requests are sent.", name: "Anthropic" },
  { description: "No API key configured. No requests are sent.", name: "Gemini" },
  { description: "No local model configured. No requests are sent.", name: "Local" },
];

export default function AiPage() {
  const auth = useRequireAuth();
  if (auth.isLoading || !auth.isAuthenticated) {
    return <p className="text-sm text-slate-400">Checking sign-in…</p>;
  }
  return (
    <div>
      <h1 className="text-2xl font-bold text-slate-50">AI Gateway</h1>
      <p className="mt-1 text-sm text-slate-400">Governed access to AI providers for engineering assistance.</p>

      <div className="mt-6 rounded-md border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm text-amber-200" role="note">
        <strong>Disclaimer:</strong> AI output is unverified assistance. Always verify AI-generated
        sequences, point lists and calculations against the design, standards and site conditions
        before use. AI does not replace engineering judgement.
      </div>

      <div className="mt-6 grid gap-4 sm:grid-cols-2">
        {PROVIDERS.map((p) => (
          <Card key={p.name}>
            <CardHeader>
              <div className="flex items-start justify-between gap-2">
                <CardTitle>{p.name}</CardTitle>
                <Badge variant="warning">Not configured</Badge>
              </div>
              <CardDescription>{p.description}</CardDescription>
            </CardHeader>
            <CardContent className="text-sm text-slate-500">
              Provider keys are configured server-side only, never in this frontend. Until a provider
              is configured, this page makes no AI calls at all.
            </CardContent>
          </Card>
        ))}
      </div>

      <Card className="mt-6">
        <CardHeader><CardTitle>What the gateway will do (when configured)</CardTitle></CardHeader>
        <CardContent className="space-y-2 text-sm text-slate-400">
          <p>Draft sequences of operation from a project&apos;s IO list.</p>
          <p>Suggest point naming and addressing checks for BACnet / Modbus.</p>
          <p>Summarise FAT / SAT findings into handover notes.</p>
          <p className="text-slate-500">None of these run in this build — there is no configured provider and no fake AI output.</p>
        </CardContent>
      </Card>
    </div>
  );
}
