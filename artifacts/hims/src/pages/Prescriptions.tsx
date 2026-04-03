import { useListPrescriptions } from "@workspace/api-client-react";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Separator } from "@/components/ui/separator";
import { Pill } from "lucide-react";

export default function Prescriptions() {
  const { data: prescriptions, isLoading } = useListPrescriptions();

  return (
    <div className="p-8 space-y-6" data-testid="prescriptions-page">
      <div>
        <h1 className="text-2xl font-bold tracking-tight" data-testid="text-prescriptions-title">Prescriptions</h1>
        <p className="text-muted-foreground">Digital prescription management.</p>
      </div>

      {isLoading ? (
        <div className="space-y-3">
          {[1, 2, 3].map((i) => <div key={i} className="h-32 bg-muted animate-pulse rounded-lg" />)}
        </div>
      ) : !prescriptions || prescriptions.length === 0 ? (
        <Card>
          <CardContent className="flex flex-col items-center justify-center py-16">
            <Pill className="h-12 w-12 text-muted-foreground mb-4" />
            <p className="text-muted-foreground">No prescriptions yet.</p>
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-4">
          {prescriptions.map((rx) => (
            <Card key={rx.id} data-testid={`prescription-card-${rx.id}`}>
              <CardContent className="py-4">
                <div className="flex justify-between items-start mb-3">
                  <div>
                    <p className="font-medium">Rx #{rx.id} - {rx.patientName}</p>
                    <p className="text-sm text-muted-foreground">
                      Prescribed by {rx.doctorName} on {new Date(rx.createdAt).toLocaleDateString()}
                    </p>
                  </div>
                  {rx.diagnosis && <Badge variant="outline">{rx.diagnosis}</Badge>}
                </div>
                <Separator className="mb-3" />
                <div className="grid gap-2">
                  {rx.medications.map((med, i) => (
                    <div key={i} className="flex items-center justify-between text-sm p-2 bg-muted/50 rounded">
                      <div className="flex items-center gap-2">
                        <Pill className="h-3.5 w-3.5 text-primary" />
                        <span className="font-medium">{med.name}</span>
                        <span className="text-muted-foreground">{med.dosage}</span>
                      </div>
                      <span className="text-muted-foreground">{med.frequency} | {med.duration} | {med.route}</span>
                    </div>
                  ))}
                </div>
                {rx.instructions && (
                  <p className="text-sm text-muted-foreground mt-3 italic">Instructions: {rx.instructions}</p>
                )}
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
