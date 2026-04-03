import { useState } from "react";
import { useListOpdQueue, useGetQueueStats } from "@workspace/api-client-react";
import { format } from "date-fns";
import { UserPlus, Activity, Clock, Users, PlayCircle, CheckCircle2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

export default function OpdQueue() {
  const { data: queueEntries, isLoading: queueLoading } = useListOpdQueue();
  const { data: stats, isLoading: statsLoading } = useGetQueueStats();

  const getPriorityBadge = (priority: string) => {
    switch(priority) {
      case 'emergency': return <Badge className="bg-destructive hover:bg-destructive/90">Emergency</Badge>;
      case 'urgent': return <Badge className="bg-warning text-warning-foreground hover:bg-warning/90">Urgent</Badge>;
      default: return <Badge variant="secondary">Normal</Badge>;
    }
  };

  const getStatusBadge = (status: string) => {
    switch(status) {
      case 'in_consultation': return <Badge className="bg-primary hover:bg-primary/90">In Consultation</Badge>;
      case 'completed': return <Badge className="bg-success hover:bg-success/90">Completed</Badge>;
      case 'cancelled': return <Badge variant="destructive">Cancelled</Badge>;
      default: return <Badge variant="outline">Waiting</Badge>;
    }
  };

  return (
    <div className="flex h-[calc(100vh-4rem)] overflow-hidden">
      {/* Left Panel: Queue Management */}
      <div className="w-[400px] border-r bg-muted/20 flex flex-col">
        <div className="p-4 border-b bg-card">
          <div className="flex items-center justify-between mb-4">
            <h2 className="text-xl font-bold tracking-tight">OPD Queue</h2>
            <Button size="sm">
              <UserPlus className="h-4 w-4 mr-2" /> Add
            </Button>
          </div>
          
          <div className="grid grid-cols-2 gap-2 text-sm">
            <div className="bg-background p-2 rounded-md border flex flex-col items-center justify-center text-center">
              <span className="text-muted-foreground text-xs mb-1">Waiting</span>
              <span className="text-xl font-bold text-foreground">{stats?.totalWaiting || 0}</span>
            </div>
            <div className="bg-background p-2 rounded-md border flex flex-col items-center justify-center text-center">
              <span className="text-muted-foreground text-xs mb-1">Avg. Wait</span>
              <span className="text-xl font-bold text-primary">{stats?.averageWaitTime || 0}m</span>
            </div>
          </div>
        </div>

        <Tabs defaultValue="waiting" className="flex-1 flex flex-col">
          <div className="px-4 pt-4">
            <TabsList className="grid w-full grid-cols-2">
              <TabsTrigger value="waiting">Waiting</TabsTrigger>
              <TabsTrigger value="active">Active & Done</TabsTrigger>
            </TabsList>
          </div>
          
          <TabsContent value="waiting" className="flex-1 mt-0">
            <ScrollArea className="h-[calc(100vh-14rem)]">
              <div className="p-4 space-y-3">
                {queueLoading ? (
                  Array.from({ length: 5 }).map((_, i) => (
                    <Card key={i} className="rounded-lg">
                      <CardContent className="p-4 space-y-2">
                        <Skeleton className="h-4 w-full" />
                        <Skeleton className="h-4 w-2/3" />
                      </CardContent>
                    </Card>
                  ))
                ) : queueEntries?.filter(q => q.status === 'waiting').length === 0 ? (
                  <div className="text-center p-8 text-muted-foreground">
                    <Users className="mx-auto h-8 w-8 mb-2 opacity-50" />
                    <p>Queue is empty</p>
                  </div>
                ) : (
                  queueEntries?.filter(q => q.status === 'waiting').map((entry) => (
                    <Card key={entry.id} className="cursor-pointer hover:bg-muted/50 transition-colors">
                      <CardContent className="p-3">
                        <div className="flex justify-between items-start mb-2">
                          <div className="flex items-center">
                            <span className="text-lg font-bold text-primary mr-2">#{entry.tokenNumber}</span>
                            <span className="font-medium text-sm">{entry.patientName}</span>
                          </div>
                          {getPriorityBadge(entry.priority)}
                        </div>
                        <div className="flex justify-between items-end text-xs text-muted-foreground">
                          <div className="flex items-center">
                            <Clock className="mr-1 h-3 w-3" />
                            {format(new Date(entry.checkInTime), "h:mm a")}
                          </div>
                          <div className="font-medium">
                            Dr. {entry.doctorName}
                          </div>
                        </div>
                      </CardContent>
                    </Card>
                  ))
                )}
              </div>
            </ScrollArea>
          </TabsContent>
          <TabsContent value="active" className="flex-1 mt-0">
            <ScrollArea className="h-[calc(100vh-14rem)]">
               <div className="p-4 space-y-3">
                 {queueEntries?.filter(q => q.status !== 'waiting').map((entry) => (
                    <Card key={entry.id} className={entry.status === 'in_consultation' ? "border-primary shadow-sm" : ""}>
                      <CardContent className="p-3">
                        <div className="flex justify-between items-start mb-2">
                          <div className="flex items-center">
                            <span className="text-lg font-bold mr-2">#{entry.tokenNumber}</span>
                            <span className="font-medium text-sm">{entry.patientName}</span>
                          </div>
                          {getStatusBadge(entry.status)}
                        </div>
                      </CardContent>
                    </Card>
                 ))}
               </div>
            </ScrollArea>
          </TabsContent>
        </Tabs>
      </div>

      {/* Right Panel: Workspace */}
      <div className="flex-1 flex flex-col bg-background p-8">
        <div className="flex-1 flex flex-col items-center justify-center text-center max-w-md mx-auto">
          <div className="w-24 h-24 rounded-full bg-primary/10 flex items-center justify-center mb-6">
            <Activity className="h-10 w-10 text-primary" />
          </div>
          <h2 className="text-2xl font-bold mb-2">Consultation Workspace</h2>
          <p className="text-muted-foreground mb-8">
            Select a patient from the queue to start the consultation. You can record vitals, write prescriptions, and order lab tests here.
          </p>
          <Button size="lg" className="w-full max-w-sm">
            <PlayCircle className="mr-2 h-5 w-5" /> Start Next Consultation
          </Button>
        </div>
      </div>
    </div>
  );
}
