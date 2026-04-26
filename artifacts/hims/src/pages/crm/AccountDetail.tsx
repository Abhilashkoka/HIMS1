/**
 * /crm/accounts/:id — Account 360.  Overview + tabs for contacts,
 * deals, and an activity timeline.  Reserves a placeholder slot for
 * the customer-health card (filled by the sibling UI task).
 */
import { Link, useParams, useLocation } from "wouter";
import { ArrowLeft, Building2, Mail, Phone, Globe, MapPin } from "lucide-react";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Button } from "@/components/ui/button";
import {
  useAccount, useAccountActivities, useAccountContacts, useAccountDeals,
} from "@/lib/crm/hooks";
import {
  ErrorState, Loading, PageBody, PageHeader, StatusBadge,
  formatDate, formatDateTime, formatMoney,
} from "./components/shared";
import { CrmSubNav } from "./components/CrmSubNav";
import { HealthSlot, useAccountHealthSlot } from "./components/HealthSlot";

export default function CrmAccountDetail() {
  const params = useParams<{ id: string }>();
  const id = Number(params.id);
  const [, navigate] = useLocation();
  const account = useAccount(id);
  const contacts = useAccountContacts(id);
  const deals = useAccountDeals(id);
  const activities = useAccountActivities(id);
  // Drives both the slot itself and the surrounding grid: when the health
  // module is disabled / unauthorised the Overview card claims the row.
  const healthSlot = useAccountHealthSlot(id);
  const showHealth = healthSlot.visible || healthSlot.isLoading;

  if (account.isLoading) return <div className="p-6"><Loading /></div>;
  if (account.isError) return <div className="p-6"><ErrorState error={account.error} onRetry={() => account.refetch()} /></div>;
  if (!account.data) return null;
  const a = account.data;

  return (
    <div className="flex h-full flex-col">
      <PageHeader
        title={
          <span className="flex items-center gap-2">
            <Building2 className="h-5 w-5 text-muted-foreground" />
            {a.accountName}
            <StatusBadge value={a.status} />
          </span>
        }
        description={a.industry || a.accountType || ""}
        actions={
          <Button variant="outline" onClick={() => navigate("/crm/accounts")} data-testid="button-back">
            <ArrowLeft className="h-4 w-4 mr-1.5" /> Back to accounts
          </Button>
        }
      />
      <CrmSubNav />
      <PageBody>
        <div className={`grid grid-cols-1 gap-4 mb-4 ${showHealth ? "lg:grid-cols-3" : ""}`}>
          <Card className={showHealth ? "lg:col-span-2" : ""}>
            <CardHeader className="pb-2">
              <CardTitle className="text-base">Overview</CardTitle>
            </CardHeader>
            <CardContent className="grid grid-cols-2 gap-3 text-sm">
              <Field icon={<Phone className="h-3.5 w-3.5" />} label="Phone" value={a.phone} />
              <Field icon={<Mail className="h-3.5 w-3.5" />} label="Email" value={a.email} />
              <Field icon={<Globe className="h-3.5 w-3.5" />} label="Website" value={a.website} />
              <Field
                icon={<MapPin className="h-3.5 w-3.5" />}
                label="Location"
                value={[a.billingCity, a.billingState].filter(Boolean).join(", ") || null}
              />
              <Field label="Account #" value={a.accountNumber} />
              <Field label="Type" value={a.accountType} />
              <Field label="Industry" value={a.industry} />
              <Field label="Annual revenue" value={formatMoney(a.annualRevenue)} />
              <Field label="Owner" value={a.ownerName || (a.ownerId ? `User #${a.ownerId}` : null)} />
              <Field label="Created" value={formatDate(a.createdAt)} />
            </CardContent>
          </Card>
          {/* Customer-health slot — wired to the customer-success module via
              `useAccountHealthSlot` above.  Renders nothing (and the grid
              collapses to 1 column) when the org doesn't have the health
              module enabled or the user lacks permission. */}
          {showHealth && <HealthSlot accountId={id} />}
        </div>

        <Tabs defaultValue="overview" className="space-y-3">
          <TabsList>
            <TabsTrigger value="overview">Summary</TabsTrigger>
            <TabsTrigger value="contacts" data-testid="tab-contacts">
              Contacts {contacts.data?.rows.length ? `(${contacts.data.rows.length})` : ""}
            </TabsTrigger>
            <TabsTrigger value="deals" data-testid="tab-deals">
              Deals {deals.data?.rows.length ? `(${deals.data.rows.length})` : ""}
            </TabsTrigger>
            <TabsTrigger value="activities" data-testid="tab-activities">Activities</TabsTrigger>
          </TabsList>

          <TabsContent value="overview">
            <Card>
              <CardContent className="py-4 text-sm text-muted-foreground">
                Use the tabs above to drill into contacts, deals and activity history for this account.
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="contacts">
            <Card>
              {contacts.isLoading ? <Loading /> :
               contacts.isError ? <ErrorState error={contacts.error} onRetry={() => contacts.refetch()} /> :
               contacts.data?.rows.length === 0 ? (
                 <div className="p-6 text-center text-sm text-muted-foreground">No contacts on this account.</div>
               ) : (
                 <Table>
                   <TableHeader>
                     <TableRow>
                       <TableHead>Name</TableHead>
                       <TableHead>Designation</TableHead>
                       <TableHead>Phone</TableHead>
                       <TableHead>Email</TableHead>
                       <TableHead>Primary</TableHead>
                     </TableRow>
                   </TableHeader>
                   <TableBody>
                     {contacts.data?.rows.map(c => (
                       <TableRow key={c.id}>
                         <TableCell className="font-medium">
                           {c.fullName || `${c.firstName || ""} ${c.lastName || ""}`.trim() || `#${c.id}`}
                         </TableCell>
                         <TableCell className="text-sm text-muted-foreground">{c.designation || "—"}</TableCell>
                         <TableCell className="text-sm">{c.phone || c.mobile || "—"}</TableCell>
                         <TableCell className="text-sm">{c.email || "—"}</TableCell>
                         <TableCell>{c.isPrimary ? "Yes" : "—"}</TableCell>
                       </TableRow>
                     ))}
                   </TableBody>
                 </Table>
               )}
            </Card>
          </TabsContent>

          <TabsContent value="deals">
            <Card>
              {deals.isLoading ? <Loading /> :
               deals.isError ? <ErrorState error={deals.error} onRetry={() => deals.refetch()} /> :
               deals.data?.rows.length === 0 ? (
                 <div className="p-6 text-center text-sm text-muted-foreground">No deals for this account.</div>
               ) : (
                 <Table>
                   <TableHeader>
                     <TableRow>
                       <TableHead>Deal #</TableHead>
                       <TableHead>Name</TableHead>
                       <TableHead>Stage</TableHead>
                       <TableHead className="text-right">Value</TableHead>
                       <TableHead className="text-right">Weighted</TableHead>
                       <TableHead>Status</TableHead>
                       <TableHead>Close date</TableHead>
                     </TableRow>
                   </TableHeader>
                   <TableBody>
                     {deals.data?.rows.map(d => (
                       <TableRow key={d.id}>
                         <TableCell className="font-mono text-xs">{d.dealNumber || `#${d.id}`}</TableCell>
                         <TableCell>
                           <Link href={`/crm/deals?id=${d.id}`} className="text-primary hover:underline">
                             {d.dealName}
                           </Link>
                         </TableCell>
                         <TableCell>
                           <span className="inline-flex items-center gap-1.5">
                             {d.stageColor && (
                               <span className="h-2 w-2 rounded-full" style={{ background: d.stageColor }} />
                             )}
                             {d.stageName || `Stage ${d.stageId}`}
                           </span>
                         </TableCell>
                         <TableCell className="text-right">{formatMoney(d.estimatedValue)}</TableCell>
                         <TableCell className="text-right">{formatMoney(d.weightedValue)}</TableCell>
                         <TableCell><StatusBadge value={d.status} /></TableCell>
                         <TableCell className="text-sm">{formatDate(d.expectedCloseDate)}</TableCell>
                       </TableRow>
                     ))}
                   </TableBody>
                 </Table>
               )}
            </Card>
          </TabsContent>

          <TabsContent value="activities">
            <Card>
              <CardContent className="py-3">
                {activities.isLoading ? <Loading /> :
                 activities.isError ? <ErrorState error={activities.error} onRetry={() => activities.refetch()} /> :
                 activities.data?.rows.length === 0 ? (
                   <div className="text-center text-sm text-muted-foreground py-6">No activity yet.</div>
                 ) : (
                   <ol className="space-y-2">
                     {activities.data?.rows.map(act => (
                       <li key={act.id} className="rounded-md border border-border p-2.5">
                         <div className="flex items-start justify-between gap-2">
                           <div>
                             <p className="font-medium text-sm">
                               {act.subject || act.activityType || "Activity"}
                             </p>
                             {act.description && (
                               <p className="text-xs text-muted-foreground mt-0.5">{act.description}</p>
                             )}
                           </div>
                           <p className="text-xs text-muted-foreground whitespace-nowrap">
                             {formatDateTime(act.performedAt || act.createdAt)}
                           </p>
                         </div>
                         {act.performedByName && (
                           <p className="text-xs text-muted-foreground mt-1">by {act.performedByName}</p>
                         )}
                       </li>
                     ))}
                   </ol>
                 )}
              </CardContent>
            </Card>
          </TabsContent>
        </Tabs>
      </PageBody>
    </div>
  );
}

function Field({ label, value, icon }: { label: string; value: any; icon?: React.ReactNode }) {
  return (
    <div>
      <p className="text-xs uppercase tracking-wide text-muted-foreground flex items-center gap-1">
        {icon}
        {label}
      </p>
      <p className="text-sm mt-0.5">{value || "—"}</p>
    </div>
  );
}
