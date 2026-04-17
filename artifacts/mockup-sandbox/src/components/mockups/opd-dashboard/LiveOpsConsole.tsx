import React, { useState, useEffect } from 'react';
import { Activity, Clock, Users, IndianRupee, FileText, AlertTriangle, CheckCircle2, ChevronRight, Stethoscope, ChevronUp, ChevronDown } from 'lucide-react';
import { Card, CardContent } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { ScrollArea } from '@/components/ui/scroll-area';

// Mock Data Generation
const PATIENT_NAMES = ['Aarav Patel', 'Priya Sharma', 'Rajesh Kumar', 'Neha Gupta', 'Vikram Singh', 'Ananya Desai', 'Rohan Verma', 'Kavya Joshi', 'Arjun Reddy', 'Meera Iyer', 'Sanjay Mishra', 'Pooja Nair'];
const DOCTORS = [
  { id: 'D1', name: 'Dr. Mehta', dept: 'Cardiology', room: '101', status: 'on-time', avgConsult: 12, queueLen: 4 },
  { id: 'D2', name: 'Dr. Iyer', dept: 'General Medicine', room: '102', status: '15-min-behind', avgConsult: 8, queueLen: 8 },
  { id: 'D3', name: 'Dr. Khan', dept: 'Pediatrics', room: '103', status: '45-min-behind', avgConsult: 15, queueLen: 6 },
  { id: 'D4', name: 'Dr. Banerjee', dept: 'Orthopedics', room: '104', status: 'on-time', avgConsult: 20, queueLen: 2 },
  { id: 'D5', name: 'Dr. Sharma', dept: 'Gynaecology', room: '105', status: 'on-break', avgConsult: 18, queueLen: 3 },
  { id: 'D6', name: 'Dr. Reddy', dept: 'ENT', room: '106', status: '15-min-behind', avgConsult: 10, queueLen: 5 },
];

const COMPLAINTS = ['Fever & Cough', 'Chest Pain', 'Routine Checkup', 'Knee Pain', 'Skin Rash', 'Headache', 'Vaccination', 'Follow up'];

const STATUSES = ['Registered', 'In Triage', 'With Doctor', 'Awaiting Investigation', 'Awaiting Pharmacy', 'Awaiting Billing', 'Discharged'];

const generateQueue = (count: number) => {
  return Array.from({ length: count }).map((_, i) => ({
    id: `T-${String(Math.floor(Math.random() * 100) + 1).padStart(3, '0')}`,
    name: PATIENT_NAMES[Math.floor(Math.random() * PATIENT_NAMES.length)],
    ageSex: `${Math.floor(Math.random() * 60) + 1} / ${Math.random() > 0.5 ? 'M' : 'F'}`,
    doctor: DOCTORS[Math.floor(Math.random() * DOCTORS.length)].name,
    complaint: COMPLAINTS[Math.floor(Math.random() * COMPLAINTS.length)],
    status: STATUSES[Math.floor(Math.random() * STATUSES.length)],
    waitTime: Math.floor(Math.random() * 120),
    pulse: Math.random() > 0.8 // Randomly pulse some rows
  }));
};

const EVENTS = [
  "T-041 checked in for Dr. Mehta",
  "Dr. Iyer marked T-038 done",
  "Lab result uploaded for T-029",
  "Pharmacy ready for T-031",
  "Emergency: T-045 moved to priority",
  "Dr. Khan is now 45 mins behind",
  "T-022 payment received ₹1,200",
  "T-015 discharged"
];

export function LiveOpsConsole() {
  const [time, setTime] = useState(new Date());
  const [queue, setQueue] = useState(generateQueue(15));
  const [tickerOffset, setTickerOffset] = useState(0);

  useEffect(() => {
    const timer = setInterval(() => setTime(new Date()), 1000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    const interval = setInterval(() => {
      setQueue(prev => {
        const newQueue = [...prev];
        // Randomly update wait times or pulse
        const idx = Math.floor(Math.random() * newQueue.length);
        newQueue[idx] = { ...newQueue[idx], waitTime: newQueue[idx].waitTime + 1, pulse: true };
        setTimeout(() => {
          setQueue(q => {
            const resetQueue = [...q];
            if (resetQueue[idx]) resetQueue[idx].pulse = false;
            return resetQueue;
          });
        }, 2000);
        return newQueue;
      });
    }, 3000);
    return () => clearInterval(interval);
  }, []);

  const formatIST = (date: Date) => {
    return date.toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour12: false });
  };

  const getStatusColor = (status: string) => {
    switch (status) {
      case 'With Doctor': return 'text-teal-400 bg-teal-400/10 border-teal-400/20';
      case 'In Triage': return 'text-amber-400 bg-amber-400/10 border-amber-400/20';
      case 'Awaiting Investigation': return 'text-purple-400 bg-purple-400/10 border-purple-400/20';
      case 'Registered': return 'text-slate-400 bg-slate-400/10 border-slate-400/20';
      case 'Awaiting Pharmacy': return 'text-blue-400 bg-blue-400/10 border-blue-400/20';
      case 'Awaiting Billing': return 'text-rose-400 bg-rose-400/10 border-rose-400/20';
      case 'Discharged': return 'text-emerald-400 bg-emerald-400/10 border-emerald-400/20';
      default: return 'text-slate-400 bg-slate-400/10 border-slate-400/20';
    }
  };

  const getDocStatusColor = (status: string) => {
    switch (status) {
      case 'on-time': return 'text-teal-400';
      case '15-min-behind': return 'text-amber-400';
      case '45-min-behind': return 'text-rose-400';
      case 'on-break': return 'text-slate-400';
      default: return 'text-slate-400';
    }
  };

  return (
    <div className="min-h-screen bg-[#0f172a] text-slate-300 font-mono flex flex-col p-4 gap-4 selection:bg-teal-500/30">
      
      {/* Top Header - Global Stats */}
      <header className="grid grid-cols-12 gap-4 items-center border-b border-slate-800 pb-4">
        <div className="col-span-3 flex flex-col">
          <div className="text-xs text-slate-500 uppercase tracking-widest mb-1 flex items-center gap-2">
            <div className="w-2 h-2 rounded-full bg-teal-500 animate-pulse"></div>
            HIMS LIVE OPS
          </div>
          <div className="text-4xl font-bold tracking-tight text-slate-100 flex items-baseline gap-2">
            {formatIST(time)} <span className="text-base text-slate-500 font-normal">IST</span>
          </div>
        </div>

        <div className="col-span-9 grid grid-cols-6 gap-4">
          <Metric title="TOTAL VISITS" value="142" delta="+12" icon={Users} />
          <Metric title="REVENUE" value="₹3.84L" delta="+₹42K" icon={IndianRupee} />
          <Metric title="WAIT TIME (AVG)" value="28m" delta="-4m" icon={Clock} positive />
          <Metric title="PENDING Rx" value="11" delta="+3" icon={FileText} warning />
          <Metric title="PENDING INVOICES" value="24" delta="-2" icon={Activity} />
          <div className="flex flex-col justify-center border-l border-slate-800 pl-4">
             <div className="text-[10px] text-slate-500 uppercase tracking-wider mb-1">Wait Time Dist</div>
             <div className="flex h-3 w-full bg-slate-800 rounded-sm overflow-hidden">
                <div className="bg-teal-500/80 h-full" style={{width: '64%'}} title="0-15m"></div>
                <div className="bg-amber-500/80 h-full" style={{width: '22%'}} title="15-30m"></div>
                <div className="bg-orange-500/80 h-full" style={{width: '11%'}} title="30-60m"></div>
                <div className="bg-rose-500/80 h-full" style={{width: '3%'}} title="60m+"></div>
             </div>
             <div className="flex justify-between text-[9px] text-slate-600 mt-1">
                <span>&lt;15m</span>
                <span>60m+</span>
             </div>
          </div>
        </div>
      </header>

      {/* Main Grid */}
      <div className="flex-1 grid grid-cols-12 gap-6 overflow-hidden min-h-[500px]">
        
        {/* Left: Queue Board */}
        <div className="col-span-8 flex flex-col border border-slate-800 rounded-lg bg-slate-900/50 overflow-hidden shadow-xl shadow-black/50 relative">
          <div className="p-3 border-b border-slate-800 bg-slate-900/80 flex justify-between items-center z-10">
             <h2 className="text-sm font-semibold tracking-widest text-slate-400 uppercase flex items-center gap-2">
                Active Queue <Badge variant="outline" className="bg-slate-800 border-slate-700 text-teal-400 ml-2">30 LIVE</Badge>
             </h2>
             <div className="flex gap-2">
               <input type="text" placeholder="FILTER TOKEN..." className="bg-slate-950 border border-slate-800 rounded px-3 py-1 text-xs outline-none focus:border-teal-500/50 w-32 placeholder:text-slate-700" />
             </div>
          </div>
          <div className="grid grid-cols-12 gap-2 px-4 py-2 text-[10px] uppercase tracking-wider text-slate-500 border-b border-slate-800/50 bg-slate-900/40">
             <div className="col-span-1">Token</div>
             <div className="col-span-2">Patient</div>
             <div className="col-span-1">Age/Sx</div>
             <div className="col-span-2">Doctor</div>
             <div className="col-span-2">Complaint</div>
             <div className="col-span-3">Status</div>
             <div className="col-span-1 text-right">Wait</div>
          </div>
          <ScrollArea className="flex-1">
            <div className="flex flex-col">
              {queue.map((q, i) => (
                <div key={i} className={`grid grid-cols-12 gap-2 px-4 py-3 text-xs border-b border-slate-800/30 items-center hover:bg-slate-800/50 transition-colors ${q.pulse ? 'bg-teal-900/20' : ''}`}>
                   <div className="col-span-1 font-bold text-slate-300">{q.id}</div>
                   <div className="col-span-2 truncate pr-2 text-slate-400">{q.name}</div>
                   <div className="col-span-1 text-slate-600">{q.ageSex}</div>
                   <div className="col-span-2 truncate pr-2 text-teal-100">{q.doctor}</div>
                   <div className="col-span-2 truncate pr-2 text-slate-500">{q.complaint}</div>
                   <div className="col-span-3">
                     <span className={`px-2 py-1 border rounded-sm text-[10px] font-medium tracking-wide uppercase ${getStatusColor(q.status)}`}>
                        {q.status}
                     </span>
                   </div>
                   <div className="col-span-1 text-right font-mono text-sm">
                      <span className={q.waitTime > 45 ? 'text-rose-400' : q.waitTime > 30 ? 'text-amber-400' : 'text-slate-400'}>
                         {q.waitTime}m
                      </span>
                   </div>
                </div>
              ))}
            </div>
          </ScrollArea>
        </div>

        {/* Right: Doctor Utilization */}
        <div className="col-span-4 flex flex-col border border-slate-800 rounded-lg bg-slate-900/50 overflow-hidden shadow-xl shadow-black/50">
           <div className="p-3 border-b border-slate-800 bg-slate-900/80">
             <h2 className="text-sm font-semibold tracking-widest text-slate-400 uppercase">Provider Utilization</h2>
          </div>
          <ScrollArea className="flex-1 p-3">
            <div className="flex flex-col gap-3">
              {DOCTORS.map((doc, i) => (
                <div key={i} className="flex flex-col p-3 rounded bg-slate-950 border border-slate-800/80 group hover:border-slate-700 transition-colors">
                   <div className="flex justify-between items-start mb-2">
                     <div>
                       <div className="font-bold text-slate-200 text-sm flex items-center gap-2">
                          {doc.name} 
                          <span className={`text-[10px] uppercase tracking-wide px-1.5 rounded-sm bg-slate-900 border border-slate-800 ${getDocStatusColor(doc.status)}`}>
                            {doc.status.replace(/-/g, ' ')}
                          </span>
                       </div>
                       <div className="text-[10px] text-slate-500 mt-0.5">{doc.dept} • Rm {doc.room}</div>
                     </div>
                     <div className="text-right">
                       <div className="text-xs font-mono text-teal-400">{doc.queueLen} waiting</div>
                       <div className="text-[10px] text-slate-600 mt-0.5">~{doc.avgConsult}m/pt</div>
                     </div>
                   </div>
                   
                   {doc.queueLen > 0 && (
                     <div className="mt-2 pt-2 border-t border-slate-800 flex gap-1 flex-wrap">
                        {Array.from({ length: Math.min(doc.queueLen, 10) }).map((_, j) => (
                          <div key={j} className="w-1.5 h-4 bg-slate-700 rounded-sm"></div>
                        ))}
                        {doc.queueLen > 10 && <span className="text-[10px] text-slate-600 ml-1">+{doc.queueLen - 10}</span>}
                     </div>
                   )}
                </div>
              ))}
            </div>
          </ScrollArea>
        </div>

      </div>

      {/* Bottom Ticker */}
      <div className="mt-auto border border-slate-800 bg-slate-950 rounded-sm flex items-center overflow-hidden h-8">
         <div className="bg-teal-500/20 text-teal-400 px-3 py-1 text-[10px] font-bold tracking-widest uppercase border-r border-slate-800 h-full flex items-center shrink-0">
           LIVE EVENTS
         </div>
         <div className="flex-1 overflow-hidden relative h-full flex items-center px-4">
            <div className="flex gap-8 whitespace-nowrap text-xs text-slate-400 animate-[marquee_20s_linear_infinite]">
               {EVENTS.map((ev, i) => (
                 <span key={i} className="flex items-center gap-2">
                   <span className="w-1 h-1 rounded-full bg-slate-600"></span>
                   {ev}
                 </span>
               ))}
               {EVENTS.map((ev, i) => (
                 <span key={`dup-${i}`} className="flex items-center gap-2">
                   <span className="w-1 h-1 rounded-full bg-slate-600"></span>
                   {ev}
                 </span>
               ))}
            </div>
         </div>
      </div>

    </div>
  );
}

function Metric({ title, value, delta, icon: Icon, positive, warning }: { title: string, value: string, delta: string, icon: any, positive?: boolean, warning?: boolean }) {
  const isUp = delta.startsWith('+');
  let deltaColor = 'text-slate-500';
  if (positive) deltaColor = isUp ? 'text-rose-500' : 'text-teal-500';
  else if (warning) deltaColor = isUp ? 'text-amber-500' : 'text-teal-500';
  else deltaColor = isUp ? 'text-teal-500' : 'text-rose-500';

  return (
    <div className="flex flex-col gap-1 border-l border-slate-800 pl-4">
      <div className="text-[10px] text-slate-500 uppercase tracking-wider flex items-center justify-between">
        {title}
        <Icon className="w-3 h-3 opacity-30" />
      </div>
      <div className="flex items-baseline gap-2">
        <span className="text-2xl font-semibold text-slate-200 tracking-tight">{value}</span>
        <span className={`text-[10px] font-mono ${deltaColor}`}>{delta}</span>
      </div>
    </div>
  );
}
