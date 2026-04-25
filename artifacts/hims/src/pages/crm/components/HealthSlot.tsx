// Reserved Account 360 customer-health slot. Per Task #555 spec this is a
// strict placeholder — the sibling UI task owns the real visualisation. We
// only render an empty layout shell so the surrounding grid keeps its shape.
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { HeartPulse } from "lucide-react";

export function HealthSlot(_props: { accountId: number }) {
  return (
    <Card data-testid="account-health-slot">
      <CardHeader className="pb-3">
        <CardTitle className="flex items-center gap-2 text-base">
          <HeartPulse className="h-4 w-4 text-rose-500" />
          Customer health
        </CardTitle>
      </CardHeader>
      <CardContent>
        <p className="text-xs text-muted-foreground" data-testid="health-slot-empty">
          No data yet.
        </p>
      </CardContent>
    </Card>
  );
}
