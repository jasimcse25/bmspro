import Link from "next/link";
import { DemoBanner } from "@/components/demo-banner";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { demoIoPoints, demoProjects } from "@/lib/demo-data";

export default function IoListPage() {
  const projectName = (id: string) => demoProjects.find((p) => p.id === id)?.name ?? id;
  return (
    <div>
      <h1 className="text-2xl font-bold text-slate-50">IO List</h1>
      <p className="mt-1 text-sm text-slate-400">All AI, DI, AO and DO points across demo projects — BACnet and Modbus.</p>
      <div className="mt-6"><DemoBanner context="All IO points on this page are demo data" /></div>
      <Card>
        <CardHeader><CardTitle>All points ({demoIoPoints.length})</CardTitle><CardDescription>Grouped view; per-project tables live on each project page.</CardDescription></CardHeader>
        <CardContent>
          <Table>
            <TableHeader><TableRow><TableHead>Point</TableHead><TableHead>Type</TableHead><TableHead>Protocol</TableHead><TableHead>Address</TableHead><TableHead>Unit</TableHead><TableHead>Project</TableHead></TableRow></TableHeader>
            <TableBody>
              {demoIoPoints.map((p) => (
                <TableRow key={p.id}>
                  <TableCell className="font-medium">{p.name}</TableCell>
                  <TableCell><Badge variant="secondary">{p.pointType}</Badge></TableCell>
                  <TableCell>{p.protocol}</TableCell>
                  <TableCell className="font-mono text-xs">{p.address}</TableCell>
                  <TableCell>{p.unit ?? "—"}</TableCell>
                  <TableCell><Link className="text-sky-400 hover:underline" href={`/projects/${p.projectId}`}>{projectName(p.projectId)}</Link></TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  );
}
