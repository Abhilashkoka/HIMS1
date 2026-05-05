import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { useToast } from "@/hooks/use-toast";
import { Plus, XCircle, CheckCircle, AlertTriangle, Shield } from "lucide-react";
import { apiFetch, apiPost, SEVERITY_COLORS, StatCard } from "./_shared";
export default function InteractionCheckerTab() {
  const [drugInputs, setDrugInputs] = useState(["__none__", "__none__"]);
  const [result, setResult] = useState<any>(null);
  const [checking, setChecking] = useState(false);
  const { toast } = useToast();

  const { data: drugs, isLoading: drugsLoading } = useQuery({ queryKey: ["pharm-drugs-list"], queryFn: () => apiFetch("/pharmacy/drugs") });
  const genericNames = [...new Set((drugs || []).map((d: any) => d.generic_name))].sort();

  const addDrug = () => setDrugInputs([...drugInputs, "__none__"]);
  const removeDrug = (idx: number) => { if (drugInputs.length > 2) setDrugInputs(drugInputs.filter((_, i) => i !== idx)); };
  const updateDrug = (idx: number, val: string) => { const n = [...drugInputs]; n[idx] = val; setDrugInputs(n); };

  const checkInteractions = async () => {
    const names = drugInputs.filter(n => n && n !== "__none__");
    if (names.length < 2) { toast({ title: "Enter at least 2 drugs", variant: "destructive" }); return; }
    setChecking(true);
    try {
      const res = await apiPost("/pharmacy/check-interactions", { drugNames: names });
      setResult(res);
    } catch (err: any) { toast({ title: err.message, variant: "destructive" }); }
    setChecking(false);
  };

  return (
    <div className="max-w-3xl space-y-6">
      <div>
        <h3 className="text-lg font-semibold mb-1">Drug Interaction Checker</h3>
        <p className="text-sm text-muted-foreground">Enter two or more drugs to check for known interactions and allergen cross-reactivity</p>
      </div>

      {drugsLoading && <p className="text-sm text-muted-foreground">Loading drug database...</p>}
      <div className="space-y-3">
        {drugInputs.map((drug, idx) => (
          <div key={idx} className="flex items-center gap-2">
            <span className="text-sm text-muted-foreground w-16">Drug {idx + 1}</span>
            <select
              value={drug}
              onChange={(e) => updateDrug(idx, e.target.value)}
              className="flex-1 h-10 rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              data-testid={`drug-select-${idx + 1}`}
            >
              <option value="__none__">-- Select drug (generic name) --</option>
              {genericNames.map((g) => <option key={g as string} value={g as string}>{g as string}</option>)}
            </select>
            {drugInputs.length > 2 && (
              <Button variant="ghost" size="sm" onClick={() => removeDrug(idx)}><XCircle className="h-4 w-4 text-red-400" /></Button>
            )}
          </div>
        ))}
        <div className="flex gap-2">
          <Button variant="outline" size="sm" onClick={addDrug}><Plus className="h-4 w-4 mr-1" />Add Drug</Button>
          <Button size="sm" onClick={checkInteractions} disabled={checking}>
            {checking ? "Checking..." : "Check Interactions"}
          </Button>
        </div>
      </div>

      {result && (
        <div className="space-y-4">
          <div className="flex gap-3">
            <StatCard label="Drugs Checked" value={result.drugCount} />
            <StatCard label="Pairs Checked" value={result.pairsChecked} />
            <StatCard label="Interactions Found" value={result.interactionsFound} accent={result.interactionsFound > 0 ? "text-red-600" : undefined} />
            <StatCard label="Allergy Warnings" value={result.allergyWarnings?.length || 0} accent={result.allergyWarnings?.length > 0 ? "text-amber-600" : undefined} />
          </div>

          {result.interactionsFound === 0 && result.allergyWarnings?.length === 0 ? (
            <div className="border rounded-lg p-6 text-center">
              <CheckCircle className="h-8 w-8 text-green-500 mx-auto mb-2" />
              <p className="font-medium">No interactions found</p>
              <p className="text-sm text-muted-foreground">The selected drugs have no known interactions in the database</p>
            </div>
          ) : (
            <>
              {result.interactions?.length > 0 && (
                <div>
                  <h4 className="font-semibold text-sm mb-2 flex items-center gap-1"><AlertTriangle className="h-4 w-4 text-red-500" />Drug Interactions</h4>
                  <div className="space-y-2">
                    {result.interactions.map((i: any, idx: number) => (
                      <div key={idx} className={`border-l-4 rounded-r-lg p-3 space-y-1 ${
                        i.severity === "contraindicated" || i.severity === "severe" ? "border-red-500 bg-red-50"
                        : i.severity === "moderate" ? "border-amber-500 bg-amber-50" : "border-blue-500 bg-blue-50"}`}>
                        <div className="flex items-center justify-between">
                          <span className="font-medium text-sm">{i.drug_a_generic} + {i.drug_b_generic}</span>
                          <span className={`text-xs px-2 py-0.5 rounded font-medium ${SEVERITY_COLORS[i.severity]}`}>{i.severity.toUpperCase()}</span>
                        </div>
                        {i.interaction_description && <p className="text-sm">{i.interaction_description}</p>}
                        {i.clinical_effect && <p className="text-xs"><span className="font-medium">Effect:</span> {i.clinical_effect}</p>}
                        {i.management_recommendation && <p className="text-xs"><span className="font-medium">Recommendation:</span> {i.management_recommendation}</p>}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {result.allergyWarnings?.length > 0 && (
                <div>
                  <h4 className="font-semibold text-sm mb-2 flex items-center gap-1"><Shield className="h-4 w-4 text-amber-500" />Allergy Warnings</h4>
                  <div className="space-y-2">
                    {result.allergyWarnings.map((a: any, idx: number) => (
                      <div key={idx} className="border-l-4 border-amber-500 bg-amber-50 rounded-r-lg p-3">
                        <div className="flex items-center justify-between">
                          <span className="font-medium text-sm">{a.drug_generic} -- {a.allergen_class}</span>
                          <span className={`text-xs px-2 py-0.5 rounded font-medium ${SEVERITY_COLORS[a.severity]}`}>{a.severity}</span>
                        </div>
                        <p className="text-xs text-muted-foreground">Reaction: {a.reaction_type}</p>
                        {a.cross_reactivity_drugs?.length > 0 && (
                          <p className="text-xs">Cross-reactive: {(typeof a.cross_reactivity_drugs === "string" ? JSON.parse(a.cross_reactivity_drugs) : a.cross_reactivity_drugs).join(", ")}</p>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
