import { useState } from "react";
import { Link } from "wouter";
import { useListDoctors, useListDepartments } from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { authFetch } from "@/lib/authFetch";
import { format } from "date-fns";
import { Search, Plus, Phone, Mail, Award, Building2, BadgeCheck, CalendarDays, Trash2, AlertTriangle } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter,
} from "@/components/ui/dialog";

const API = import.meta.env.VITE_API_URL || "";
const token = () => localStorage.getItem("hims_access_token") || "";

type DoctorRow = NonNullable<ReturnType<typeof useListDoctors>["data"]>[number];

export default function Doctors() {
  const [searchTerm, setSearchTerm] = useState("");
  const [profileDoctor, setProfileDoctor] = useState<DoctorRow | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<DoctorRow | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<
    { message: string; references?: { type: string; count: number }[] } | null
  >(null);
  const [toast, setToast] = useState<string | null>(null);
  const { data: doctors, isLoading } = useListDoctors();
  const { data: departments } = useListDepartments();
  const queryClient = useQueryClient();

  const showToast = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast(null), 4000);
  };

  const handleDelete = async () => {
    if (!confirmDelete) return;
    setDeleting(true);
    setDeleteError(null);
    try {
      const r = await authFetch(`${API}/api/doctors/${confirmDelete.id}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token()}` },
      });
      if (r.ok) {
        showToast(`Dr. ${confirmDelete.firstName} ${confirmDelete.lastName} deleted`);
        setConfirmDelete(null);
        setProfileDoctor(null);
        await queryClient.invalidateQueries({ queryKey: ["doctors"] });
      } else {
        const data = await r.json().catch(() => ({}));
        setDeleteError({
          message: data.message || data.error || "Failed to delete doctor",
          references: data.references,
        });
      }
    } catch {
      setDeleteError({ message: "Network error. Please try again." });
    } finally {
      setDeleting(false);
    }
  };

  const filteredDoctors = doctors?.filter(doctor => 
    doctor.firstName.toLowerCase().includes(searchTerm.toLowerCase()) || 
    doctor.lastName.toLowerCase().includes(searchTerm.toLowerCase()) ||
    doctor.specialization.toLowerCase().includes(searchTerm.toLowerCase())
  );

  return (
    <div className="flex-1 space-y-6 p-8">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-3xl font-bold tracking-tight">Doctors Directory</h2>
          <p className="text-muted-foreground">
            Manage medical staff and departmental assignments.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button>
            <Plus className="mr-2 h-4 w-4" /> Add Doctor
          </Button>
        </div>
      </div>

      <div className="flex items-center space-x-2">
        <div className="relative flex-1 max-w-sm">
          <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
          <Input
            placeholder="Search doctors by name or specialty..."
            className="pl-8"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
          />
        </div>
      </div>

      <div className="grid gap-6 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
        {isLoading ? (
          Array.from({ length: 8 }).map((_, i) => (
            <Card key={i}>
              <CardHeader className="flex flex-row items-center gap-4 space-y-0">
                <Skeleton className="h-12 w-12 rounded-full" />
                <div className="space-y-2">
                  <Skeleton className="h-4 w-32" />
                  <Skeleton className="h-3 w-24" />
                </div>
              </CardHeader>
              <CardContent className="space-y-4">
                <Skeleton className="h-4 w-full" />
                <Skeleton className="h-4 w-full" />
              </CardContent>
            </Card>
          ))
        ) : filteredDoctors?.length === 0 ? (
          <div className="col-span-full text-center py-12 text-muted-foreground">
            No doctors found matching "{searchTerm}".
          </div>
        ) : (
          filteredDoctors?.map((doctor) => (
            <Card key={doctor.id} className="overflow-hidden hover:shadow-md transition-shadow">
              <CardHeader className="bg-muted/50 pb-4">
                <div className="flex items-start justify-between">
                  <div className="flex items-center gap-4">
                    <Avatar className="h-12 w-12 border-2 border-background">
                      <AvatarImage src={`https://api.dicebear.com/7.x/initials/svg?seed=${doctor.firstName} ${doctor.lastName}`} />
                      <AvatarFallback>{doctor.firstName[0]}{doctor.lastName[0]}</AvatarFallback>
                    </Avatar>
                    <div>
                      <CardTitle className="text-lg">Dr. {doctor.firstName} {doctor.lastName}</CardTitle>
                      <CardDescription className="font-medium text-primary">
                        {doctor.specialization}
                      </CardDescription>
                    </div>
                  </div>
                </div>
              </CardHeader>
              <CardContent className="pt-4 space-y-3">
                <div className="flex items-center text-sm text-muted-foreground">
                  <Building2 className="mr-2 h-4 w-4 text-muted-foreground" />
                  {doctor.departmentName || "Unassigned"}
                </div>
                <div className="flex items-center text-sm text-muted-foreground">
                  <Phone className="mr-2 h-4 w-4 text-muted-foreground" />
                  {doctor.phone}
                </div>
                <div className="flex items-center text-sm text-muted-foreground">
                  <Mail className="mr-2 h-4 w-4 text-muted-foreground" />
                  {doctor.email || "N/A"}
                </div>
                <div className="flex items-center justify-between pt-2">
                  <Badge variant={doctor.isAvailable ? "default" : "secondary"} className={doctor.isAvailable ? "bg-success hover:bg-success/90" : ""}>
                    {doctor.isAvailable ? "Available" : "Unavailable"}
                  </Badge>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setProfileDoctor(doctor)}
                    data-testid={`button-view-profile-${doctor.id}`}
                  >
                    View Profile
                  </Button>
                </div>
              </CardContent>
            </Card>
          ))
        )}
      </div>

      <Dialog open={!!profileDoctor} onOpenChange={(open) => !open && setProfileDoctor(null)}>
        <DialogContent className="max-w-lg">
          {profileDoctor && (
            <>
              <DialogHeader>
                <div className="flex items-center gap-4">
                  <Avatar className="h-16 w-16 border-2 border-background">
                    <AvatarImage src={`https://api.dicebear.com/7.x/initials/svg?seed=${profileDoctor.firstName} ${profileDoctor.lastName}`} />
                    <AvatarFallback>{profileDoctor.firstName[0]}{profileDoctor.lastName[0]}</AvatarFallback>
                  </Avatar>
                  <div className="text-left">
                    <DialogTitle className="text-xl">
                      Dr. {profileDoctor.firstName} {profileDoctor.lastName}
                    </DialogTitle>
                    <DialogDescription className="font-medium text-primary">
                      {profileDoctor.specialization}
                    </DialogDescription>
                  </div>
                </div>
              </DialogHeader>

              <div className="space-y-3 py-2">
                <div className="flex items-center gap-3 text-sm">
                  <Building2 className="h-4 w-4 text-muted-foreground" />
                  <span className="text-muted-foreground w-32">Department</span>
                  <span className="font-medium">{profileDoctor.departmentName || "Unassigned"}</span>
                </div>
                <div className="flex items-center gap-3 text-sm">
                  <Phone className="h-4 w-4 text-muted-foreground" />
                  <span className="text-muted-foreground w-32">Phone</span>
                  <span className="font-medium">{profileDoctor.phone || "—"}</span>
                </div>
                <div className="flex items-center gap-3 text-sm">
                  <Mail className="h-4 w-4 text-muted-foreground" />
                  <span className="text-muted-foreground w-32">Email</span>
                  <span className="font-medium">{profileDoctor.email || "—"}</span>
                </div>
                <div className="flex items-center gap-3 text-sm">
                  <BadgeCheck className="h-4 w-4 text-muted-foreground" />
                  <span className="text-muted-foreground w-32">License No.</span>
                  <span className="font-medium">{profileDoctor.licenseNumber || "—"}</span>
                </div>
                {profileDoctor.createdAt && (
                  <div className="flex items-center gap-3 text-sm">
                    <CalendarDays className="h-4 w-4 text-muted-foreground" />
                    <span className="text-muted-foreground w-32">Joined</span>
                    <span className="font-medium">
                      {format(new Date(profileDoctor.createdAt), "PP")}
                    </span>
                  </div>
                )}
                <div className="flex items-center gap-3 text-sm">
                  <Award className="h-4 w-4 text-muted-foreground" />
                  <span className="text-muted-foreground w-32">Status</span>
                  <Badge
                    variant={profileDoctor.isAvailable ? "default" : "secondary"}
                    className={profileDoctor.isAvailable ? "bg-success hover:bg-success/90" : ""}
                  >
                    {profileDoctor.isAvailable ? "Available" : "Unavailable"}
                  </Badge>
                </div>
              </div>

              <DialogFooter className="gap-2 sm:gap-2">
                <Button
                  variant="destructive"
                  onClick={() => { setDeleteError(null); setConfirmDelete(profileDoctor); }}
                  data-testid={`button-delete-doctor-${profileDoctor.id}`}
                >
                  <Trash2 className="mr-2 h-4 w-4" /> Delete
                </Button>
                <Button variant="outline" onClick={() => setProfileDoctor(null)} data-testid="button-close-profile">
                  Close
                </Button>
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>

      <Dialog open={!!confirmDelete} onOpenChange={(open) => { if (!open && !deleting) { setConfirmDelete(null); setDeleteError(null); } }}>
        <DialogContent className="max-w-md">
          {confirmDelete && (
            <>
              <DialogHeader>
                <div className="flex items-center gap-3">
                  <div className="rounded-full bg-destructive/10 p-2">
                    <AlertTriangle className="h-5 w-5 text-destructive" />
                  </div>
                  <div>
                    <DialogTitle>Delete doctor?</DialogTitle>
                    <DialogDescription>
                      Dr. {confirmDelete.firstName} {confirmDelete.lastName} — {confirmDelete.specialization}
                    </DialogDescription>
                  </div>
                </div>
              </DialogHeader>

              {!deleteError ? (
                <p className="text-sm text-muted-foreground py-2">
                  This permanently removes the doctor from the directory. This cannot be undone.
                  Doctors with linked records (appointments, visits, prescriptions, bills, etc.) cannot be deleted.
                </p>
              ) : (
                <div className="rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm">
                  <p className="font-medium text-destructive mb-2">{deleteError.message}</p>
                  {deleteError.references && deleteError.references.length > 0 && (
                    <ul className="list-disc list-inside text-destructive/90 space-y-0.5">
                      {deleteError.references.map((r) => (
                        <li key={r.type}>
                          {r.count} {r.type}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}

              <DialogFooter className="gap-2 sm:gap-2">
                <Button variant="outline" onClick={() => { setConfirmDelete(null); setDeleteError(null); }} disabled={deleting}>
                  Cancel
                </Button>
                {!deleteError && (
                  <Button variant="destructive" onClick={handleDelete} disabled={deleting} data-testid="button-confirm-delete">
                    {deleting ? "Deleting..." : "Delete Doctor"}
                  </Button>
                )}
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>

      {toast && (
        <div className="fixed bottom-6 right-6 z-50 rounded-md bg-foreground text-background px-4 py-2 text-sm shadow-lg">
          {toast}
        </div>
      )}
    </div>
  );
}
