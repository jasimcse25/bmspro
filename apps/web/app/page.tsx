import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

const FEATURES = [
  { desc: "Design, document and commission HVAC control systems with structured IO lists and sequences.", title: "HVAC engineering" },
  { desc: "BACnet device and point modelling, with discovery-ready point addressing.", title: "BACnet" },
  { desc: "Modbus registers, coils and energy meters modelled alongside BACnet points.", title: "Modbus" },
  { desc: "Factory and site acceptance test checklists tied to the same IO list.", title: "FAT / SAT" },
  { desc: "System description and sequence-of-operation documents generated from project data.", title: "SDS / SOO" },
  { desc: "AI assistance via a gateway — providers are not configured in this build.", title: "AI gateway" },
];

const STACK = ["Next.js 15", "React 19", "TypeScript (strict)", "Tailwind CSS 3.4", "TanStack Query 5", "TanStack Table 8", "Zod 3"];

export default function HomePage() {
  return (
    <div className="mx-auto max-w-5xl space-y-12 py-8">
      <section className="space-y-4">
        <Badge variant="warning">Phase 0 — Frontend foundation</Badge>
        <h1 className="text-4xl font-bold leading-tight tracking-tight text-slate-50 sm:text-5xl">
          Engineering workspace for building management systems.
        </h1>
        <p className="max-w-2xl text-lg text-slate-400">
          BMS Engineering Pro AI helps controls engineers design HVAC systems, manage BACnet and
          Modbus IO lists, run FAT and SAT, and produce SDS and SOO documents — with AI assistance
          through a governed gateway.
        </p>
        <div className="flex flex-wrap gap-3">
          <Button href="/dashboard" size="lg">Open dashboard (demo)</Button>
          <Button href="/projects" size="lg" variant="outline">Browse demo projects</Button>
        </div>
        <p className="text-sm text-slate-500">
          Demo UI — authentication is not implemented yet, and dashboard data is clearly labelled
          demo data.
        </p>
      </section>

      <section className="grid gap-4 md:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>SaaS edition</CardTitle>
            <CardDescription>Hosted multi-tenant workspace for engineering teams.</CardDescription>
          </CardHeader>
          <CardContent className="text-sm text-slate-400">
            Organisations, projects and IO points scoped per tenant, with the AI gateway managed
            centrally. Sign up, invite your team, start a project.
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Enterprise Private Cloud</CardTitle>
            <CardDescription>Dedicated deployment inside your own cloud or on-premises.</CardDescription>
          </CardHeader>
          <CardContent className="text-sm text-slate-400">
            Same modular monolith, deployed privately — your data, your network, your AI provider
            keys. Suitable for hospitals, campuses and critical facilities.
          </CardContent>
        </Card>
      </section>

      <section>
        <h2 className="mb-4 text-2xl font-semibold text-slate-50">What it covers</h2>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {FEATURES.map((f) => (
            <Card key={f.title}>
              <CardHeader>
                <CardTitle className="text-base">{f.title}</CardTitle>
                <CardDescription>{f.desc}</CardDescription>
              </CardHeader>
            </Card>
          ))}
        </div>
      </section>

      <section>
        <h2 className="mb-4 text-2xl font-semibold text-slate-50">Stack</h2>
        <div className="flex flex-wrap gap-2">
          {STACK.map((s) => (
            <Badge key={s} variant="secondary">{s}</Badge>
          ))}
        </div>
        <p className="mt-4 text-sm text-slate-500">
          Backend API (built in parallel): <code className="font-mono text-slate-300">GET /health</code>,{" "}
          <code className="font-mono text-slate-300">GET /api/v1/health</code>,{" "}
          <code className="font-mono text-slate-300">GET /api/v1/organisations</code>, projects and IO
          points scoped by the <code className="font-mono text-slate-300">X-Organisation-Id</code>{" "}
          header, and <code className="font-mono text-slate-300">GET /api/v1/ai/health</code>.
        </p>
      </section>
    </div>
  );
}
