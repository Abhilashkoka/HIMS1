import { useListOpdVisits } from "@workspace/api-client-react";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { FileText } from "lucide-react";

export default function VisitHistory() {
  const { data: visits, isLoading } = useListOpdVisits();

  return (
    <div className="p-8 space-y-6" data-testid="visit-history-page">
      <div>
        <h1 className="text-2xl font-bold tracking-tight" data-testid="text-visits-title">Visit History</h1>
        <p className="text-muted-foreground">All OPD visit records.</p>
      </div>

      {isLoading ? (
        <div className="space-y-3">
          {[1, 2, 3].map((i) => <div key={i} className="h-20 bg-muted animate-pulse rounded-lg" />)}
        </div>
      ) : !visits || visits.length === 0 ? (
        <Card>
          <CardContent className="flex flex-col items-center justify-center py-16">
            <FileText className="h-12 w-12 text-muted-foreground mb-4" />
            <p className="text-muted-foreground">No visits recorded.</p>
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-3">
          {visits.map((visit) => (
            <Card key={visit.id} data-testid={`visit-card-${visit.id}`}>
              <CardContent className="flex items-center justify-between py-4">
                <div>
                  <p className="font-medium">{visit.patientName}</p>
                  <p className="text-sm text-muted-foreground">
                    {visit.doctorName} | {new Date(visit.visitDate).toLocaleDateString()}
                  </p>
                  {visit.chiefComplaint && (
                    <p className="text-sm text-muted-foreground mt-1">Complaint: {visit.chiefComplaint}</p>
                  )}
                  {visit.diagnosis && (
                    <p className="text-sm mt-1">Diagnosis: {visit.diagnosis}</p>
                  )}
                </div>
                <Badge variant={visit.status === "completed" ? "default" : "secondary"}>
                  {visit.status.replace("_", " ")}
                </Badge>
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
