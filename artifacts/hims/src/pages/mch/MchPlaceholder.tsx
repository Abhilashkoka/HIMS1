import { Construction } from "lucide-react";

/**
 * Generic placeholder for MCH screens that ship as foundation in
 * Phase 1 but don't yet have a fleshed-out UI. The data model and
 * APIs (couples, cycles, ANC visits, labor, embryology, partograph,
 * pediatric visits) are live; richer UIs ship in subsequent phases.
 */
export default function MchPlaceholder({ title, description }: { title: string; description?: string }) {
  return (
    <div className="p-6">
      <div className="rounded-lg border bg-white p-8 text-center">
        <Construction className="mx-auto mb-3 h-10 w-10 text-amber-500" />
        <h1 className="text-xl font-semibold">{title}</h1>
        <p className="mt-2 text-sm text-muted-foreground max-w-xl mx-auto">
          {description ?? "Schema, API, and RBAC for this screen are live. Detailed UI ships in the next MCH phase."}
        </p>
      </div>
    </div>
  );
}
