import { useEffect, useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useToast } from "@/hooks/use-toast";
import { rbacFetch } from "./rbac-api";
import { RefreshCw } from "lucide-react";

interface Log {
  id: number;
  userId: number | null;
  userName: string | null;
  roleIds: number[] | null;
  moduleKey: string | null;
  screenKey: string | null;
  tabKey: string | null;
  actionKey: string | null;
  result: "allowed" | "denied";
  denyReason: string | null;
  ipAddress: string | null;
  apiEndpoint: string | null;
  httpMethod: string | null;
  checkedAt: string;
}

export default function RbacAudit() {
  const { toast } = useToast();
  const [logs, setLogs] = useState<Log[]>([]);
  const [loading, setLoading] = useState(true);

  const load = async () => {
    setLoading(true);
    try {
      const r = await rbacFetch<{ logs: Log[] }>("/admin/rbac/audit-logs?limit=300");
      setLogs(r.logs);
    } catch (e: any) { toast({ title: "Load failed", description: e.message, variant: "destructive" }); }
    finally { setLoading(false); }
  };
  useEffect(() => { load(); }, []);

  return (
    <div className="container mx-auto p-6 space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold">RBAC — Audit Log</h1>
          <p className="text-sm text-muted-foreground">Recent permission decisions and admin actions</p>
        </div>
        <Button onClick={load} variant="outline" data-testid="button-refresh-audit"><RefreshCw className="h-4 w-4 mr-2" />Refresh</Button>
      </div>

      <Card>
        <CardHeader><CardTitle>Last {logs.length} entries</CardTitle></CardHeader>
        <CardContent className="overflow-x-auto">
          {loading ? <div>Loading...</div> : logs.length === 0 ? (
            <div className="py-8 text-center text-muted-foreground">No audit entries yet. Sensitive actions and denied checks are recorded here.</div>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Time</TableHead>
                  <TableHead>User</TableHead>
                  <TableHead>Module</TableHead>
                  <TableHead>Screen / Tab</TableHead>
                  <TableHead>Action</TableHead>
                  <TableHead>Result</TableHead>
                  <TableHead>Endpoint</TableHead>
                  <TableHead>IP</TableHead>
                  <TableHead>Reason</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {logs.map(l => (
                  <TableRow key={l.id} data-testid={`row-audit-${l.id}`}>
                    <TableCell className="text-xs whitespace-nowrap">{new Date(l.checkedAt).toLocaleString()}</TableCell>
                    <TableCell className="text-xs">{l.userName || (l.userId ?? "—")}</TableCell>
                    <TableCell className="font-mono text-xs">{l.moduleKey || "—"}</TableCell>
                    <TableCell className="text-xs text-muted-foreground">{[l.screenKey, l.tabKey].filter(Boolean).join(" / ") || "—"}</TableCell>
                    <TableCell className="font-mono text-xs">{l.actionKey || "—"}</TableCell>
                    <TableCell>
                      {l.result === "allowed"
                        ? <Badge className="bg-green-600">ALLOW</Badge>
                        : <Badge variant="destructive">DENY</Badge>}
                    </TableCell>
                    <TableCell className="text-xs font-mono">{l.httpMethod ? `${l.httpMethod} ` : ""}{l.apiEndpoint || "—"}</TableCell>
                    <TableCell className="text-xs">{l.ipAddress || "—"}</TableCell>
                    <TableCell className="text-xs text-muted-foreground max-w-xs truncate">{l.denyReason || ""}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
