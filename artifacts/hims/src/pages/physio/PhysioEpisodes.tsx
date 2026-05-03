import { useEffect, useState } from "react";
import { Link } from "wouter";
import { Activity, RefreshCw } from "lucide-react";
import {
  physioApi,
  type PhysioEpisode,
  type EpisodeStatus,
  type EpisodeType,
} from "@/lib/physio-api";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/hooks/use-toast";
import { PhysioSubNav } from "./components/PhysioSubNav";

const STATUS_BADGE: Record<EpisodeStatus, string> = {
  active: "bg-emerald-100 text-emerald-800",
  on_hold: "bg-amber-100 text-amber-800",
  discharged: "bg-zinc-100 text-zinc-700",
  transferred: "bg-blue-100 text-blue-800",
};

export default function PhysioEpisodes() {
  const { toast } = useToast();
  const [rows, setRows] = useState<PhysioEpisode[]>([]);
  const [loading, setLoading] = useState(true);
  const [statusFilter, setStatusFilter] = useState<"all" | EpisodeStatus>("all");
  const [typeFilter, setTypeFilter] = useState<"all" | EpisodeType>("all");

  const reload = async () => {
    setLoading(true);
    try {
      const params: Record<string, string> = {};
      if (statusFilter !== "all") params.status = statusFilter;
      if (typeFilter !== "all") params.episodeType = typeFilter;
      const r = await physioApi.listEpisodes(params);
      setRows(r.episodes);
    } catch (e) {
      toast({ title: "Could not load episodes", description: (e as Error).message, variant: "destructive" });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [statusFilter, typeFilter]);

  return (
    <div className="p-6 max-w-7xl mx-auto" data-testid="page-physio-episodes">
      <PhysioSubNav />
      <div className="flex items-center justify-between mb-4">
        <div className="flex items-center gap-3">
          <Activity className="h-6 w-6 text-emerald-600" />
          <h1 className="text-2xl font-semibold">Care Episodes</h1>
        </div>
        <Button variant="outline" size="sm" onClick={() => void reload()} data-testid="button-physio-episodes-reload">
          <RefreshCw className="h-4 w-4 mr-1" /> Refresh
        </Button>
      </div>

      <div className="flex items-center gap-3 mb-4">
        <Select value={statusFilter} onValueChange={(v) => setStatusFilter(v as any)}>
          <SelectTrigger className="w-44" data-testid="select-physio-episode-status">
            <SelectValue placeholder="Status" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All statuses</SelectItem>
            <SelectItem value="active">Active</SelectItem>
            <SelectItem value="on_hold">On hold</SelectItem>
            <SelectItem value="discharged">Discharged</SelectItem>
            <SelectItem value="transferred">Transferred</SelectItem>
          </SelectContent>
        </Select>
        <Select value={typeFilter} onValueChange={(v) => setTypeFilter(v as any)}>
          <SelectTrigger className="w-44" data-testid="select-physio-episode-type">
            <SelectValue placeholder="Type" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All types</SelectItem>
            <SelectItem value="outpatient">Outpatient</SelectItem>
            <SelectItem value="inpatient">Inpatient</SelectItem>
            <SelectItem value="tele">Tele</SelectItem>
            <SelectItem value="home">Home</SelectItem>
          </SelectContent>
        </Select>
      </div>

      {loading ? (
        <div className="text-sm text-muted-foreground">Loading…</div>
      ) : rows.length === 0 ? (
        <div
          className="rounded-md border border-dashed p-8 text-center text-sm text-muted-foreground"
          data-testid="empty-physio-episodes"
        >
          No care episodes yet. Create one from a referral.
        </div>
      ) : (
        <div className="overflow-x-auto rounded-md border bg-card">
          <table className="w-full text-sm" data-testid="table-physio-episodes">
            <thead className="bg-muted/40 text-left text-xs uppercase tracking-wide">
              <tr>
                <th className="px-3 py-2">Number</th>
                <th className="px-3 py-2">Patient</th>
                <th className="px-3 py-2">Type</th>
                <th className="px-3 py-2">Diagnosis</th>
                <th className="px-3 py-2">Sessions</th>
                <th className="px-3 py-2">Status</th>
                <th className="px-3 py-2">Started</th>
                <th className="px-3 py-2 text-right">Actions</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((e) => {
                const planned = e.totalSessionsPlanned ?? 0;
                const done = e.sessionsCompleted ?? 0;
                return (
                  <tr key={e.id} className="border-t" data-testid={`row-physio-episode-${e.id}`}>
                    <td className="px-3 py-2 font-mono text-xs">{e.episodeNumber}</td>
                    <td className="px-3 py-2">#{e.patientId}</td>
                    <td className="px-3 py-2 capitalize">{e.episodeType}</td>
                    <td className="px-3 py-2 max-w-[28ch] truncate" title={e.diagnosis ?? ""}>{e.diagnosis ?? "—"}</td>
                    <td className="px-3 py-2">
                      {done}{planned ? ` / ${planned}` : ""}
                    </td>
                    <td className="px-3 py-2">
                      <span className={`px-2 py-0.5 rounded text-xs ${STATUS_BADGE[e.episodeStatus]}`}>
                        {e.episodeStatus.replace("_", " ")}
                      </span>
                    </td>
                    <td className="px-3 py-2 text-xs text-muted-foreground">
                      {e.startDate ?? new Date(e.createdAt).toLocaleDateString()}
                    </td>
                    <td className="px-3 py-2 text-right">
                      <Link href={`/physio/episodes/${e.id}`}>
                        <Button size="sm" variant="ghost" data-testid={`button-physio-episode-open-${e.id}`}>
                          Open
                        </Button>
                      </Link>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
