import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Link } from "wouter";
import { Video, Calendar, Users, AlertCircle, Settings as SettingsIcon } from "lucide-react";

/**
 * Placeholder Virtual Consultation dashboard.
 *
 * This page exists in the VC Foundation task (#955) so the sidebar entry
 * + routing + module-gate plumbing can be exercised end-to-end. The real
 * KPI tiles, today's-consults list, and live-room launcher land in the
 * subsequent VC tasks (#956 onward); the placeholder stays only until
 * those replace it.
 */
export default function VcDashboard() {
  return (
    <div className="p-6 space-y-6" data-testid="vc-dashboard">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold flex items-center gap-2">
            <Video className="h-7 w-7 text-sky-600" />
            Virtual Consultation
          </h1>
          <p className="text-sm text-muted-foreground mt-1">
            Telemedicine workspace — booking, live rooms, AI assist, subscriptions, corporate plans.
          </p>
        </div>
        <div className="flex gap-2">
          <Badge variant="outline" className="text-amber-700 border-amber-300 bg-amber-50">
            Foundation Phase
          </Badge>
          <Link href="/vc/settings">
            <Button variant="outline" size="sm" data-testid="btn-vc-settings">
              <SettingsIcon className="h-4 w-4 mr-1" />
              VC Settings
            </Button>
          </Link>
        </div>
      </div>

      <Card className="border-amber-300 bg-amber-50/40">
        <CardHeader>
          <CardTitle className="text-base flex items-center gap-2">
            <AlertCircle className="h-4 w-4 text-amber-600" />
            Coming soon
          </CardTitle>
          <CardDescription>
            The Virtual Consultation addon is being rolled out in phases. The schema, AI toggle settings, and access control are now live; the operational screens (slots, sessions, prescriptions, subscriptions, corporate, reports) ship in the upcoming releases.
          </CardDescription>
        </CardHeader>
      </Card>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm text-muted-foreground flex items-center gap-2">
              <Calendar className="h-4 w-4" /> Today's Consultations
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="text-3xl font-bold" data-testid="kpi-today">—</div>
            <p className="text-xs text-muted-foreground mt-1">Live data wires up in Task #956</p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm text-muted-foreground flex items-center gap-2">
              <Users className="h-4 w-4" /> Waiting Room
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="text-3xl font-bold" data-testid="kpi-waiting">—</div>
            <p className="text-xs text-muted-foreground mt-1">Realtime queue lands with WebRTC rollout</p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm text-muted-foreground flex items-center gap-2">
              <Video className="h-4 w-4" /> Active Subscriptions
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="text-3xl font-bold" data-testid="kpi-subs">—</div>
            <p className="text-xs text-muted-foreground mt-1">Subscription engine ships in a later task</p>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
