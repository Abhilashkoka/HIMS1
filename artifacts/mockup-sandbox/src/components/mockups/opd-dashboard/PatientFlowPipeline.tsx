import React, { useMemo, useState, useEffect } from "react";
import {
  Activity,
  AlertCircle,
  ArrowRight,
  Clock,
  FlaskConical,
  Pill,
  Receipt,
  Stethoscope,
  UserCheck,
  Users,
  ChevronRight,
  TrendingDown,
  TrendingUp,
  ActivitySquare
} from "lucide-react";
import { cn } from "@/lib/utils";

// --- Mock Data ---
const PIPELINE_STAGES = [
  { id: "registration", name: "Registration", icon: Users, avgTime: "8m", capacity: 50 },
  { id: "triage", name: "Triage", icon: Activity, avgTime: "12m", capacity: 30 },
  { id: "doctor", name: "With Doctor", icon: Stethoscope, avgTime: "25m", capacity: 40 },
  { id: "investigation", name: "Investigations", icon: FlaskConical, avgTime: "45m", capacity: 60 },
  { id: "pharmacy", name: "Pharmacy", icon: Pill, avgTime: "15m", capacity: 40 },
  { id: "billing", name: "Billing", icon: Receipt, avgTime: "10m", capacity: 50 },
  { id: "discharge", name: "Discharge", icon: UserCheck, avgTime: "5m", capacity: 100 },
];

const MOCK_PATIENTS = [
  { id: "T-042", name: "Rahul S.", stage: "registration", waitTime: 12 },
  { id: "T-043", name: "Priya M.", stage: "registration", waitTime: 4 },
  { id: "T-044", name: "Amit K.", stage: "registration", waitTime: 2 },
  { id: "T-045", name: "Sneha P.", stage: "registration", waitTime: 1 },
  { id: "T-038", name: "Vikram R.", stage: "triage", waitTime: 18 },
  { id: "T-039", name: "Anjali D.", stage: "triage", waitTime: 15 },
  { id: "T-040", name: "Karan B.", stage: "triage", waitTime: 8 },
  { id: "T-041", name: "Riya S.", stage: "triage", waitTime: 5 },
  { id: "T-025", name: "Sanjay V.", stage: "doctor", waitTime: 35 },
  { id: "T-026", name: "Neha C.", stage: "doctor", waitTime: 30 },
  { id: "T-027", name: "Rohan M.", stage: "doctor", waitTime: 25 },
  { id: "T-028", name: "Meera T.", stage: "doctor", waitTime: 20 },
  { id: "T-029", name: "Aditya N.", stage: "doctor", waitTime: 15 },
  { id: "T-030", name: "Kavita G.", stage: "doctor", waitTime: 10 },
  { id: "T-031", name: "Vivek J.", stage: "doctor", waitTime: 5 },
  { id: "T-032", name: "Pooja K.", stage: "doctor", waitTime: 2 },
  { id: "T-015", name: "Rajesh S.", stage: "investigation", waitTime: 55 },
  { id: "T-016", name: "Sunita L.", stage: "investigation", waitTime: 50 },
  { id: "T-017", name: "Anil P.", stage: "investigation", waitTime: 45 },
  { id: "T-018", name: "Divya R.", stage: "investigation", waitTime: 40 },
  { id: "T-019", name: "Manoj H.", stage: "investigation", waitTime: 35 },
  { id: "T-020", name: "Seema B.", stage: "investigation", waitTime: 30 },
  { id: "T-021", name: "Arun D.", stage: "investigation", waitTime: 25 },
  { id: "T-022", name: "Geeta N.", stage: "investigation", waitTime: 20 },
  { id: "T-023", name: "Kunal F.", stage: "investigation", waitTime: 15 },
  { id: "T-024", name: "Aarti Y.", stage: "investigation", waitTime: 10 },
  { id: "T-005", name: "Ashok W.", stage: "pharmacy", waitTime: 22 },
  { id: "T-006", name: "Rekha U.", stage: "pharmacy", waitTime: 18 },
  { id: "T-007", name: "Suresh O.", stage: "pharmacy", waitTime: 14 },
  { id: "T-008", name: "Maya E.", stage: "pharmacy", waitTime: 10 },
  { id: "T-009", name: "Dinesh Q.", stage: "pharmacy", waitTime: 6 },
  { id: "T-010", name: "Swati Z.", stage: "pharmacy", waitTime: 2 },
  { id: "T-001", name: "Gopal X.", stage: "billing", waitTime: 15 },
  { id: "T-002", name: "Bhavna I.", stage: "billing", waitTime: 10 },
  { id: "T-003", name: "Tarun A.", stage: "billing", waitTime: 5 },
  { id: "T-004", name: "Lata C.", stage: "billing", waitTime: 1 },
];

const MOCK_EVENTS = [
  { id: 1, time: "10:42", msg: "T-041 checked in for Dr. Mehta" },
  { id: 2, time: "10:38", msg: "Dr. Iyer marked T-038 done" },
  { id: 3, time: "10:35", msg: "Lab result uploaded for T-029" },
  { id: 4, time: "10:31", msg: "Pharmacy ready for T-031" },
  { id: 5, time: "10:28", msg: "T-042 registered at front desk" },
];

const MOCK_DOCTORS = [
  { name: "Dr. Mehta", dept: "Cardiology", status: "running on time", patients: 4, next: "T-041" },
  { name: "Dr. Iyer", dept: "Orthopedics", status: "15 min behind", patients: 8, next: "T-035" },
  { name: "Dr. Khan", dept: "General", status: "45 min behind", patients: 12, next: "T-028" },
  { name: "Dr. Banerjee", dept: "Pediatrics", status: "running on time", patients: 2, next: "T-043" },
  { name: "Dr. Sharma", dept: "ENT", status: "on break", patients: 0, next: "None" },
];

function getHeatColor(count: number, capacity: number) {
  const ratio = count / (capacity * 0.5); // lower threshold for visual effect
  if (ratio > 0.8) return "text-amber-500 bg-amber-500/10 border-amber-500/30";
  if (ratio > 0.5) return "text-orange-400 bg-orange-500/10 border-orange-500/30";
  return "text-teal-400 bg-teal-500/10 border-teal-500/30";
}

function getHeatGradient(count: number, capacity: number) {
  const ratio = count / (capacity * 0.5);
  if (ratio > 0.8) return "from-amber-500 to-red-500";
  if (ratio > 0.5) return "from-orange-400 to-amber-500";
  return "from-teal-400 to-emerald-400";
}

// --- Components ---

function MetricAnnotation({ label, value, trend, suffix = "" }: { label: string, value: string, trend?: 'up' | 'down' | 'neutral', suffix?: string }) {
  return (
    <div className="flex flex-col">
      <span className="text-[10px] uppercase tracking-widest text-zinc-500 font-mono">{label}</span>
      <div className="flex items-baseline gap-1.5">
        <span className="text-xl font-light text-zinc-100 tracking-tight">{value}</span>
        {suffix && <span className="text-xs text-zinc-500">{suffix}</span>}
        {trend === 'up' && <TrendingUp className="w-3 h-3 text-red-400 ml-1" />}
        {trend === 'down' && <TrendingDown className="w-3 h-3 text-teal-400 ml-1" />}
      </div>
    </div>
  );
}

function PatientDot({ patient, index }: { patient: any, index: number }) {
  return (
    <div
      className="group relative w-3 h-3 rounded-full bg-zinc-400 hover:bg-zinc-100 hover:scale-150 transition-all duration-300 cursor-pointer shadow-[0_0_8px_rgba(255,255,255,0.1)] hover:shadow-[0_0_12px_rgba(255,255,255,0.4)] z-10"
      style={{
        animationDelay: `${index * 50}ms`,
        animation: 'pulse-subtle 3s infinite alternate'
      }}
    >
      <div className="absolute opacity-0 group-hover:opacity-100 bottom-full left-1/2 -translate-x-1/2 mb-2 bg-zinc-800 border border-zinc-700 text-zinc-200 text-xs px-2 py-1 rounded whitespace-nowrap z-50 pointer-events-none transition-opacity duration-200 flex flex-col items-center">
        <span className="font-mono text-zinc-400 mb-0.5">{patient.id}</span>
        <span>{patient.name}</span>
        <span className="text-[10px] text-zinc-500 mt-0.5">{patient.waitTime}m waiting</span>
      </div>
    </div>
  );
}

export function PatientFlowPipeline() {
  const [time, setTime] = useState("10:45 AM");

  useEffect(() => {
    const timer = setInterval(() => {
      const now = new Date();
      setTime(now.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' }));
    }, 60000);
    return () => clearInterval(timer);
  }, []);

  const countsByStage = useMemo(() => {
    const counts: Record<string, number> = {};
    PIPELINE_STAGES.forEach(s => counts[s.id] = 0);
    MOCK_PATIENTS.forEach(p => {
      if (counts[p.stage] !== undefined) counts[p.stage]++;
    });
    return counts;
  }, []);

  return (
    <div className="min-h-screen bg-[#0f0f11] text-zinc-300 font-sans selection:bg-teal-500/30 overflow-hidden flex flex-col">
      {/* Header / Global KPIs */}
      <header className="flex-none px-8 py-6 border-b border-zinc-800/50 bg-[#0f0f11]/80 backdrop-blur-md sticky top-0 z-40">
        <div className="flex items-end justify-between">
          <div>
            <h1 className="text-2xl font-light tracking-tight text-white flex items-center gap-3">
              OPD Pipeline <span className="text-zinc-600 font-mono text-sm tracking-widest uppercase">Live View</span>
            </h1>
            <div className="text-zinc-500 text-sm mt-1 font-mono tracking-wide flex items-center gap-4">
              <span>HIMS // 200-BED // MAIN CLINIC</span>
              <span className="text-teal-400/80 flex items-center gap-1.5">
                <span className="w-1.5 h-1.5 rounded-full bg-teal-400 animate-pulse"></span>
                SYNCED {time} IST
              </span>
            </div>
          </div>

          <div className="flex gap-10">
            <MetricAnnotation label="Today's Visits" value="142" suffix="/ 300 cap" />
            <MetricAnnotation label="Avg Wait" value="28" suffix="min" trend="up" />
            <MetricAnnotation label="Pending Rx" value="11" />
            <MetricAnnotation label="Revenue" value="₹3.84L" trend="up" />
          </div>
        </div>
      </header>

      <main className="flex-1 flex flex-col relative">
        {/* Decorative background grid */}
        <div className="absolute inset-0 pointer-events-none opacity-[0.03]"
             style={{ backgroundImage: 'linear-gradient(rgba(255,255,255,1) 1px, transparent 1px), linear-gradient(90deg, rgba(255,255,255,1) 1px, transparent 1px)', backgroundSize: '40px 40px' }}>
        </div>

        {/* Pipeline Diagram */}
        <div className="flex-1 px-8 py-12 flex items-center relative z-10 overflow-x-auto overflow-y-hidden">
          <div className="flex items-stretch min-w-max h-full w-full py-10">
            {PIPELINE_STAGES.map((stage, i) => {
              const Icon = stage.icon;
              const count = countsByStage[stage.id] || 0;
              const heatClass = getHeatColor(count, stage.capacity);
              const gradientClass = getHeatGradient(count, stage.capacity);
              const isJammed = count > stage.capacity * 0.4;
              const patientsInStage = MOCK_PATIENTS.filter(p => p.stage === stage.id);

              return (
                <React.Fragment key={stage.id}>
                  {/* Stage Node */}
                  <div className="flex flex-col relative min-w-[220px] max-w-[280px] flex-1">
                    
                    {/* Upper Annotation */}
                    <div className="absolute bottom-[calc(100%+24px)] left-0 w-full flex flex-col items-center">
                       {isJammed && (
                         <div className="mb-3 px-2 py-0.5 rounded bg-amber-500/20 border border-amber-500/40 text-amber-400 text-[10px] font-mono uppercase tracking-wider animate-pulse flex items-center gap-1.5">
                           <AlertCircle className="w-3 h-3" />
                           Bottleneck
                         </div>
                       )}
                       <div className="text-center space-y-1">
                         <div className="text-[10px] uppercase tracking-widest text-zinc-500 font-mono">Current Wait</div>
                         <div className="text-xl font-light text-zinc-200">{stage.avgTime}</div>
                       </div>
                    </div>

                    {/* Node Core */}
                    <div className={cn(
                      "relative flex flex-col h-64 border bg-zinc-900/40 backdrop-blur-sm rounded-xl overflow-hidden transition-all duration-500",
                      heatClass
                    )}>
                      {/* Capacity Bar Background */}
                      <div className="absolute bottom-0 left-0 w-full bg-zinc-800/50" style={{ height: '4px' }}>
                        <div 
                          className={cn("h-full transition-all duration-1000 bg-gradient-to-r", gradientClass)} 
                          style={{ width: `${Math.min(100, (count / stage.capacity) * 100)}%` }}
                        />
                      </div>

                      <div className="p-5 flex flex-col h-full z-10">
                        <div className="flex items-start justify-between mb-4">
                          <Icon className={cn("w-5 h-5", isJammed ? "text-amber-400" : "text-zinc-400")} />
                          <div className="flex flex-col items-end">
                            <span className="text-3xl font-light tracking-tighter">{count}</span>
                            <span className="text-[10px] uppercase tracking-widest text-zinc-500 font-mono">Waiting</span>
                          </div>
                        </div>

                        <h3 className="font-medium text-zinc-100 tracking-wide mb-auto">{stage.name}</h3>

                        {/* Patient Particles */}
                        <div className="mt-4 flex flex-wrap gap-2 content-end min-h-[60px]">
                          {patientsInStage.slice(0, 24).map((p, idx) => (
                            <PatientDot key={p.id} patient={p} index={idx} />
                          ))}
                          {patientsInStage.length > 24 && (
                            <div className="text-xs text-zinc-500 font-mono self-end ml-1 mb-1">
                              +{patientsInStage.length - 24}
                            </div>
                          )}
                        </div>
                      </div>
                    </div>
                  </div>

                  {/* Connector */}
                  {i < PIPELINE_STAGES.length - 1 && (
                    <div className="flex items-center justify-center w-16 relative">
                      <div className="w-full h-0.5 bg-zinc-800 relative overflow-hidden">
                        <div className="absolute inset-0 bg-zinc-500 w-1/3 animate-[flow_2s_linear_infinite]" />
                      </div>
                      <ChevronRight className="w-4 h-4 text-zinc-700 absolute right-0 translate-x-1/2 bg-[#0f0f11]" />
                    </div>
                  )}
                </React.Fragment>
              );
            })}
          </div>
        </div>

        {/* Lower Dashboard Panels */}
        <div className="flex-none h-[280px] border-t border-zinc-800/50 bg-zinc-950/50 flex">
          
          {/* Doctor Utilization */}
          <div className="flex-1 border-r border-zinc-800/50 p-6 flex flex-col">
            <div className="flex items-center justify-between mb-6">
              <h3 className="text-xs uppercase tracking-widest text-zinc-500 font-mono flex items-center gap-2">
                <ActivitySquare className="w-3.5 h-3.5" />
                Doctor Utilization
              </h3>
              <span className="text-[10px] text-zinc-600 font-mono">Top 5 by load</span>
            </div>
            
            <div className="space-y-4 flex-1 overflow-y-auto pr-4 custom-scrollbar">
              {MOCK_DOCTORS.map((doc, i) => (
                <div key={i} className="flex items-center gap-4 group">
                  <div className="w-24 shrink-0">
                    <div className="text-sm text-zinc-200 truncate">{doc.name}</div>
                    <div className="text-[10px] text-zinc-500 font-mono truncate">{doc.dept}</div>
                  </div>
                  
                  <div className="flex-1 relative h-1.5 bg-zinc-800 rounded-full overflow-hidden">
                    <div 
                      className={cn(
                        "absolute top-0 left-0 h-full rounded-full transition-all",
                        doc.status.includes('behind') ? (doc.status.includes('45') ? 'bg-amber-500' : 'bg-orange-400') : 
                        doc.status === 'on break' ? 'bg-zinc-600' : 'bg-teal-500'
                      )}
                      style={{ width: `${Math.max(5, Math.min(100, doc.patients * 10))}%` }}
                    />
                  </div>
                  
                  <div className="w-28 shrink-0 flex flex-col items-end">
                    <span className={cn(
                      "text-[10px] uppercase font-mono tracking-wider",
                      doc.status.includes('behind') ? 'text-amber-400' : 
                      doc.status === 'on break' ? 'text-zinc-500' : 'text-teal-400'
                    )}>
                      {doc.status}
                    </span>
                    <span className="text-xs text-zinc-400">
                      {doc.patients > 0 ? `${doc.patients} waiting` : 'Clear'}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Event Stream */}
          <div className="w-[400px] p-6 flex flex-col">
            <div className="flex items-center justify-between mb-6">
              <h3 className="text-xs uppercase tracking-widest text-zinc-500 font-mono flex items-center gap-2">
                <Clock className="w-3.5 h-3.5" />
                Live Events
              </h3>
            </div>
            
            <div className="space-y-4 flex-1 overflow-y-auto pr-2 custom-scrollbar relative">
              <div className="absolute left-[5px] top-2 bottom-2 w-px bg-zinc-800/50" />
              {MOCK_EVENTS.map((event, i) => (
                <div key={event.id} className="flex gap-4 relative">
                  <div className="w-2.5 h-2.5 rounded-full bg-zinc-800 border border-zinc-700 mt-1 relative z-10" />
                  <div className="flex-1 flex flex-col pt-0.5">
                    <span className="text-[10px] text-zinc-500 font-mono mb-0.5">{event.time}</span>
                    <span className={cn(
                      "text-sm",
                      i === 0 ? "text-zinc-200" : "text-zinc-400"
                    )}>{event.msg}</span>
                  </div>
                </div>
              ))}
            </div>
          </div>

        </div>
      </main>

      <style dangerouslySetInnerHTML={{__html: `
        @keyframes flow {
          0% { transform: translateX(-100%); }
          100% { transform: translateX(300%); }
        }
        @keyframes pulse-subtle {
          0% { opacity: 0.7; transform: scale(0.95); }
          100% { opacity: 1; transform: scale(1.05); }
        }
        .custom-scrollbar::-webkit-scrollbar {
          width: 4px;
        }
        .custom-scrollbar::-webkit-scrollbar-track {
          background: transparent;
        }
        .custom-scrollbar::-webkit-scrollbar-thumb {
          background: #27272a;
          border-radius: 4px;
        }
        .custom-scrollbar::-webkit-scrollbar-thumb:hover {
          background: #3f3f46;
        }
      `}} />
    </div>
  );
}
