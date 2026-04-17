import React, { useState } from "react";
import { 
  AlertCircle, 
  CheckCircle2, 
  Clock, 
  Activity, 
  User, 
  MessageSquare, 
  FileText, 
  Stethoscope, 
  Pill, 
  IndianRupee, 
  Check, 
  X, 
  Phone, 
  ArrowRight,
  TrendingUp,
  Inbox,
  Archive,
  Menu,
  Bell,
  Search
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Separator } from "@/components/ui/separator";

// -- Mock Data --
type Urgency = "critical" | "high" | "normal" | "low";
type ActionType = "reassign" | "notify" | "billing" | "pharmacy" | "lab" | "doctor" | "discharge";

interface TriageItem {
  id: string;
  urgency: Urgency;
  type: ActionType;
  title: string;
  description: string;
  timeAgo: string;
  token?: string;
  patient?: string;
  doctor?: string;
  actions: { label: string; primary?: boolean }[];
  status: "open" | "resolved" | "snoozed";
}

const mockInbox: TriageItem[] = [
  {
    id: "1",
    urgency: "critical",
    type: "doctor",
    title: "Doctor Running Behind",
    description: "Dr. Iyer (General Medicine) is 45 mins behind schedule. 8 patients waiting.",
    timeAgo: "10m ago",
    doctor: "Dr. Iyer",
    actions: [{ label: "Pause Queue", primary: true }, { label: "Notify Patients" }],
    status: "open"
  },
  {
    id: "2",
    urgency: "critical",
    type: "reassign",
    title: "Severe Wait Time",
    description: "Patient T-029 has waited 52 mins for Dr. Mehta (Cardiology).",
    timeAgo: "5m ago",
    token: "T-029",
    patient: "Rajesh Kumar",
    doctor: "Dr. Mehta",
    actions: [{ label: "Reassign Doctor", primary: true }, { label: "Apologize & Hold" }],
    status: "open"
  },
  {
    id: "3",
    urgency: "high",
    type: "billing",
    title: "Pending Unbilled Visits",
    description: "₹38,400 across 4 discharged patients pending final settlement.",
    timeAgo: "1h ago",
    actions: [{ label: "Review Bills", primary: true }, { label: "Send Reminders" }],
    status: "open"
  },
  {
    id: "4",
    urgency: "high",
    type: "pharmacy",
    title: "Prescription Backlog",
    description: "7 prescriptions ready for dispatch at Pharmacy Counter 2. Line is building.",
    timeAgo: "12m ago",
    actions: [{ label: "Assign Runner", primary: true }, { label: "Open Counter 3" }],
    status: "open"
  },
  {
    id: "5",
    urgency: "normal",
    type: "lab",
    title: "Critical Lab Result",
    description: "Lipid Profile results available for Patient T-031. Immediate review required.",
    timeAgo: "2m ago",
    token: "T-031",
    patient: "Sunita Sharma",
    actions: [{ label: "Route to Doctor", primary: true }, { label: "Print" }],
    status: "open"
  },
  {
    id: "6",
    urgency: "normal",
    type: "discharge",
    title: "Ready for Discharge",
    description: "Patient T-045 consultation complete. Needs follow-up booking in 2 weeks.",
    timeAgo: "4m ago",
    token: "T-045",
    patient: "Amit Patel",
    actions: [{ label: "Book Follow-up", primary: true }, { label: "Discharge Only" }],
    status: "open"
  },
  {
    id: "7",
    urgency: "low",
    type: "notify",
    title: "Routine Sanitization",
    description: "Room 104 (Orthopedics) requires routine cleaning between shifts.",
    timeAgo: "15m ago",
    actions: [{ label: "Dispatch Housekeeping", primary: true }, { label: "Snooze" }],
    status: "open"
  }
];

const mockStats = {
  visits: 142,
  revenue: "3,84,500",
  avgWaitTime: 28,
  pendingInvoices: 24,
  pendingPrescriptions: 11
};

export function TriageActionCenter() {
  const [inbox, setInbox] = useState<TriageItem[]>(mockInbox);
  const [activeTab, setActiveTab] = useState<"open" | "resolved">("open");

  const resolveItem = (id: string) => {
    setInbox(prev => prev.map(item => item.id === id ? { ...item, status: "resolved" } : item));
  };

  const getUrgencyColor = (urgency: Urgency) => {
    switch (urgency) {
      case "critical": return "bg-destructive/10 text-destructive border-destructive/20";
      case "high": return "bg-warning/10 text-warning border-warning/20";
      case "normal": return "bg-primary/10 text-primary border-primary/20";
      case "low": return "bg-muted text-muted-foreground border-transparent";
    }
  };

  const getTypeIcon = (type: ActionType) => {
    switch (type) {
      case "doctor": return <Stethoscope className="w-4 h-4" />;
      case "reassign": return <User className="w-4 h-4" />;
      case "billing": return <IndianRupee className="w-4 h-4" />;
      case "pharmacy": return <Pill className="w-4 h-4" />;
      case "lab": return <Activity className="w-4 h-4" />;
      case "discharge": return <CheckCircle2 className="w-4 h-4" />;
      case "notify": return <Bell className="w-4 h-4" />;
      default: return <AlertCircle className="w-4 h-4" />;
    }
  };

  const openItems = inbox.filter(i => i.status === "open");
  const resolvedItems = inbox.filter(i => i.status === "resolved");
  const displayedItems = activeTab === "open" ? openItems : resolvedItems;

  return (
    <div className="flex h-screen bg-background text-foreground overflow-hidden font-sans">
      
      {/* Left Sidebar - Navigation & Context */}
      <div className="w-64 bg-card border-r border-border flex flex-col flex-shrink-0">
        <div className="h-14 border-b border-border flex items-center px-4">
          <div className="flex items-center gap-2 font-semibold text-lg tracking-tight text-primary">
            <Activity className="w-5 h-5" />
            HIMS Triage
          </div>
        </div>

        <div className="p-3">
          <div className="space-y-1">
            <button 
              onClick={() => setActiveTab("open")}
              className={`w-full flex items-center justify-between px-3 py-2 rounded-md text-sm font-medium transition-colors ${activeTab === "open" ? "bg-primary/10 text-primary" : "text-muted-foreground hover:bg-muted/50 hover:text-foreground"}`}
            >
              <div className="flex items-center gap-2">
                <Inbox className="w-4 h-4" />
                Action Inbox
              </div>
              {openItems.length > 0 && (
                <span className="bg-primary text-primary-foreground text-xs px-2 py-0.5 rounded-full">{openItems.length}</span>
              )}
            </button>
            <button 
              onClick={() => setActiveTab("resolved")}
              className={`w-full flex items-center justify-between px-3 py-2 rounded-md text-sm font-medium transition-colors ${activeTab === "resolved" ? "bg-primary/10 text-primary" : "text-muted-foreground hover:bg-muted/50 hover:text-foreground"}`}
            >
              <div className="flex items-center gap-2">
                <Archive className="w-4 h-4" />
                Resolved
              </div>
            </button>
          </div>
        </div>

        <Separator />

        <div className="p-4 flex-1 overflow-y-auto">
          <h3 className="text-xs font-semibold text-muted-foreground tracking-wider uppercase mb-4">Live Context</h3>
          
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-2">
              <div className="bg-muted/30 p-3 rounded-lg border border-border/50">
                <div className="text-xs text-muted-foreground mb-1">Today's Visits</div>
                <div className="text-xl font-semibold">{mockStats.visits}</div>
              </div>
              <div className="bg-muted/30 p-3 rounded-lg border border-border/50">
                <div className="text-xs text-muted-foreground mb-1">Avg Wait</div>
                <div className="text-xl font-semibold">{mockStats.avgWaitTime}m</div>
              </div>
            </div>

            <div className="bg-muted/30 p-3 rounded-lg border border-border/50 space-y-3">
              <div className="flex justify-between items-center text-sm">
                <span className="text-muted-foreground">Pending Bills</span>
                <span className="font-semibold text-warning">{mockStats.pendingInvoices}</span>
              </div>
              <div className="flex justify-between items-center text-sm">
                <span className="text-muted-foreground">Rx Queue</span>
                <span className="font-semibold text-primary">{mockStats.pendingPrescriptions}</span>
              </div>
              <div className="flex justify-between items-center text-sm">
                <span className="text-muted-foreground">Revenue</span>
                <span className="font-semibold">₹{mockStats.revenue}</span>
              </div>
            </div>

            <div>
              <h4 className="text-xs font-medium text-muted-foreground mb-2 mt-2">Wait Time Distribution</h4>
              <div className="flex h-2 w-full rounded-full overflow-hidden">
                <div className="bg-success w-[64%]" title="0-15 min: 64%" />
                <div className="bg-warning w-[22%]" title="15-30 min: 22%" />
                <div className="bg-destructive/60 w-[11%]" title="30-60 min: 11%" />
                <div className="bg-destructive w-[3%]" title="60+ min: 3%" />
              </div>
              <div className="flex justify-between text-[10px] text-muted-foreground mt-1">
                <span><span className="inline-block w-2 h-2 rounded-full bg-success mr-1"></span>&lt;15m</span>
                <span><span className="inline-block w-2 h-2 rounded-full bg-warning mr-1"></span>15-30m</span>
                <span><span className="inline-block w-2 h-2 rounded-full bg-destructive mr-1"></span>&gt;30m</span>
              </div>
            </div>
          </div>
        </div>

        <div className="p-4 border-t border-border mt-auto">
          <div className="flex items-center gap-3">
            <Avatar className="w-8 h-8 rounded bg-primary/10 border border-primary/20 text-primary">
              <AvatarFallback className="rounded bg-transparent font-medium">SA</AvatarFallback>
            </Avatar>
            <div className="flex flex-col">
              <span className="text-sm font-medium leading-none">System Admin</span>
              <span className="text-xs text-muted-foreground mt-0.5">OPD Lead</span>
            </div>
          </div>
        </div>
      </div>

      {/* Main Content - Action Inbox */}
      <div className="flex-1 flex flex-col bg-background relative z-0">
        
        {/* Top Header */}
        <header className="h-14 border-b border-border flex items-center justify-between px-6 bg-card/50 backdrop-blur-sm sticky top-0 z-10">
          <h1 className="text-lg font-semibold tracking-tight">
            {activeTab === "open" ? "Action Inbox" : "Resolved Items"}
          </h1>
          <div className="flex items-center gap-3">
            <div className="relative">
              <Search className="w-4 h-4 absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
              <input 
                type="text" 
                placeholder="Search token, patient..." 
                className="h-8 w-64 bg-muted/50 border border-border rounded-md pl-9 pr-3 text-sm focus:outline-none focus:ring-1 focus:ring-primary focus:border-primary transition-all placeholder:text-muted-foreground"
              />
            </div>
            <Button variant="outline" size="icon" className="h-8 w-8 rounded-md bg-transparent">
              <Clock className="w-4 h-4" />
            </Button>
          </div>
        </header>

        {/* List Content */}
        <ScrollArea className="flex-1 px-6 py-6">
          <div className="max-w-4xl mx-auto space-y-3">
            
            {displayedItems.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-20 text-muted-foreground">
                <CheckCircle2 className="w-12 h-12 mb-4 text-muted" />
                <h3 className="text-lg font-medium text-foreground">All caught up</h3>
                <p className="text-sm">No actionable items in this queue.</p>
              </div>
            ) : (
              displayedItems.map((item) => (
                <div 
                  key={item.id} 
                  className={`group relative bg-card border rounded-lg p-4 transition-all duration-200 hover:shadow-md hover:border-primary/30 flex items-start gap-4 ${item.status === 'resolved' ? 'opacity-60 grayscale-[0.5]' : ''}`}
                >
                  {/* Status Indicator */}
                  <div className="mt-1">
                    <div className={`w-8 h-8 rounded-full flex items-center justify-center border ${getUrgencyColor(item.urgency)}`}>
                      {getTypeIcon(item.type)}
                    </div>
                  </div>

                  {/* Content */}
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center justify-between mb-1">
                      <div className="flex items-center gap-2">
                        <h3 className="text-base font-semibold leading-tight">{item.title}</h3>
                        {item.token && (
                          <Badge variant="secondary" className="font-mono text-[10px] px-1.5 py-0 rounded-sm">
                            {item.token}
                          </Badge>
                        )}
                        {item.urgency === 'critical' && (
                          <Badge variant="outline" className="text-[10px] uppercase tracking-wider text-destructive border-destructive/30 px-1.5 py-0 h-4 bg-destructive/5 rounded-sm">
                            Urgent
                          </Badge>
                        )}
                      </div>
                      <span className="text-xs text-muted-foreground flex items-center gap-1 whitespace-nowrap">
                        <Clock className="w-3 h-3" />
                        {item.timeAgo}
                      </span>
                    </div>
                    
                    <p className="text-sm text-muted-foreground leading-relaxed pr-12">
                      {item.description}
                    </p>

                    {/* Metadata tags */}
                    {(item.patient || item.doctor) && (
                      <div className="flex flex-wrap gap-3 mt-3">
                        {item.patient && (
                          <div className="flex items-center gap-1.5 text-xs text-secondary-foreground font-medium">
                            <User className="w-3 h-3 text-muted-foreground" />
                            {item.patient}
                          </div>
                        )}
                        {item.doctor && (
                          <div className="flex items-center gap-1.5 text-xs text-secondary-foreground font-medium">
                            <Stethoscope className="w-3 h-3 text-muted-foreground" />
                            {item.doctor}
                          </div>
                        )}
                      </div>
                    )}

                    {/* Actions */}
                    {item.status === "open" && (
                      <div className="mt-4 flex flex-wrap items-center gap-2 opacity-0 group-hover:opacity-100 transition-opacity focus-within:opacity-100">
                        {item.actions.map((action, idx) => (
                          <Button 
                            key={idx} 
                            variant={action.primary ? "default" : "outline"} 
                            size="sm"
                            className={`h-8 text-xs ${action.primary ? 'font-medium' : ''}`}
                            onClick={() => resolveItem(item.id)}
                          >
                            {action.label}
                          </Button>
                        ))}
                        <div className="flex-1" />
                        <Button 
                          variant="ghost" 
                          size="sm" 
                          className="h-8 text-xs text-muted-foreground hover:text-foreground"
                          onClick={() => resolveItem(item.id)}
                        >
                          <Check className="w-3.5 h-3.5 mr-1" />
                          Mark Done
                        </Button>
                      </div>
                    )}
                  </div>

                  {/* Urgency Stripe */}
                  {item.urgency === "critical" && item.status === "open" && (
                    <div className="absolute left-0 top-0 bottom-0 w-1 bg-destructive rounded-l-lg" />
                  )}
                  {item.urgency === "high" && item.status === "open" && (
                    <div className="absolute left-0 top-0 bottom-0 w-1 bg-warning rounded-l-lg" />
                  )}
                </div>
              ))
            )}
          </div>
        </ScrollArea>

      </div>
    </div>
  );
}
