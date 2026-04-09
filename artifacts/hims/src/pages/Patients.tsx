import { useState } from "react";
import { Link } from "wouter";
import { useListPatients, useCreatePatient, getListPatientsQueryKey } from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { format } from "date-fns";
import { Search, Plus, MoreHorizontal, Activity, FileText } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/hooks/use-toast";

const initialNewPatient = {
  firstName: "",
  lastName: "",
  dateOfBirth: "",
  gender: "male" as "male" | "female" | "other",
  phone: "",
  aadhaarNumber: "",
  abhaId: "",
};

export default function Patients() {
  const [searchTerm, setSearchTerm] = useState("");
  const { data: patients, isLoading } = useListPatients({ search: searchTerm });
  const createPatient = useCreatePatient();
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [dialogOpen, setDialogOpen] = useState(false);
  const [newPatient, setNewPatient] = useState({ ...initialNewPatient });
  const [errors, setErrors] = useState<Record<string, string>>({});

  const handleSubmit = () => {
    const errs: Record<string, string> = {};
    if (!newPatient.firstName.trim()) errs.firstName = "Required";
    if (!newPatient.lastName.trim()) errs.lastName = "Required";
    if (!newPatient.dateOfBirth) errs.dateOfBirth = "Required";
    if (!newPatient.phone.trim()) errs.phone = "Required";
    if (Object.keys(errs).length > 0) {
      setErrors(errs);
      return;
    }
    setErrors({});

    createPatient.mutate(
      {
        data: {
          firstName: newPatient.firstName.trim(),
          lastName: newPatient.lastName.trim(),
          dateOfBirth: newPatient.dateOfBirth,
          gender: newPatient.gender,
          phone: newPatient.phone.trim(),
          email: null,
          address: null,
          bloodGroup: null,
          allergies: null,
          medicalHistory: null,
          emergencyContact: null,
          emergencyPhone: null,
          aadhaarNumber: newPatient.aadhaarNumber.trim() || null,
          abhaId: newPatient.abhaId.trim() || null,
          insuranceProvider: null,
          insuranceId: null,
        },
      },
      {
        onSuccess: (patient) => {
          queryClient.invalidateQueries({ queryKey: getListPatientsQueryKey() });
          setDialogOpen(false);
          setNewPatient({ ...initialNewPatient });
          toast({ title: "Patient registered", description: `${patient.firstName} ${patient.lastName} has been added.` });
        },
        onError: (error) => {
          toast({ title: "Failed to register patient", description: String(error), variant: "destructive" });
        },
      }
    );
  };

  return (
    <div className="flex-1 space-y-4 p-8">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-3xl font-bold tracking-tight">Patients</h2>
          <p className="text-muted-foreground">
            Manage patient records and medical history.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button onClick={() => setDialogOpen(true)}>
            <Plus className="mr-2 h-4 w-4" /> Add Patient
          </Button>
        </div>
      </div>

      <div className="flex items-center space-x-2">
        <div className="relative flex-1 max-w-sm">
          <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
          <Input
            placeholder="Search patients..."
            className="pl-8"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
          />
        </div>
      </div>

      <div className="rounded-md border bg-card">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>MRN</TableHead>
              <TableHead>Patient Name</TableHead>
              <TableHead>DOB / Gender</TableHead>
              <TableHead>Contact</TableHead>
              <TableHead>Status</TableHead>
              <TableHead className="text-right">Actions</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {isLoading ? (
              Array.from({ length: 5 }).map((_, i) => (
                <TableRow key={i}>
                  <TableCell><Skeleton className="h-4 w-20" /></TableCell>
                  <TableCell><Skeleton className="h-4 w-32" /></TableCell>
                  <TableCell><Skeleton className="h-4 w-24" /></TableCell>
                  <TableCell><Skeleton className="h-4 w-24" /></TableCell>
                  <TableCell><Skeleton className="h-4 w-16" /></TableCell>
                  <TableCell className="text-right"><Skeleton className="h-8 w-8 ml-auto" /></TableCell>
                </TableRow>
              ))
            ) : patients?.length === 0 ? (
              <TableRow>
                <TableCell colSpan={6} className="h-24 text-center">
                  No patients found.
                </TableCell>
              </TableRow>
            ) : (
              patients?.map((patient) => (
                <TableRow key={patient.id}>
                  <TableCell className="font-medium">{patient.mrn}</TableCell>
                  <TableCell>
                    <Link href={`/patients/${patient.id}`} className="font-semibold text-primary hover:underline">
                      {patient.firstName} {patient.lastName}
                    </Link>
                  </TableCell>
                  <TableCell>
                    <div>{format(new Date(patient.dateOfBirth), "MMM d, yyyy")}</div>
                    <div className="text-xs text-muted-foreground capitalize">{patient.gender}</div>
                  </TableCell>
                  <TableCell>
                    <div>{patient.phone}</div>
                  </TableCell>
                  <TableCell>
                    <Badge variant={patient.status === 'active' ? 'default' : 'secondary'}
                           className={patient.status === 'active' ? 'bg-success hover:bg-success/90' : ''}>
                      {patient.status}
                    </Badge>
                  </TableCell>
                  <TableCell className="text-right">
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button variant="ghost" className="h-8 w-8 p-0">
                          <span className="sr-only">Open menu</span>
                          <MoreHorizontal className="h-4 w-4" />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        <DropdownMenuLabel>Actions</DropdownMenuLabel>
                        <DropdownMenuItem asChild>
                          <Link href={`/patients/${patient.id}`}>View Details</Link>
                        </DropdownMenuItem>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem>
                          <Activity className="mr-2 h-4 w-4" /> Record Vitals
                        </DropdownMenuItem>
                        <DropdownMenuItem>
                          <FileText className="mr-2 h-4 w-4" /> Add Prescription
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </div>

      <Dialog open={dialogOpen} onOpenChange={(open) => { setDialogOpen(open); if (!open) { setNewPatient({ ...initialNewPatient }); setErrors({}); } }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Add Patient</DialogTitle>
            <DialogDescription>Register a new patient in the system.</DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <Label className="text-xs">First Name <span className="text-destructive">*</span></Label>
                <Input
                  data-testid="input-patient-first-name"
                  className={errors.firstName ? "border-destructive" : ""}
                  value={newPatient.firstName}
                  onChange={(e) => { setNewPatient((p) => ({ ...p, firstName: e.target.value })); setErrors((p) => ({ ...p, firstName: "" })); }}
                  placeholder="First name"
                />
                {errors.firstName && <p className="text-xs text-destructive">{errors.firstName}</p>}
              </div>
              <div className="space-y-1">
                <Label className="text-xs">Last Name <span className="text-destructive">*</span></Label>
                <Input
                  data-testid="input-patient-last-name"
                  className={errors.lastName ? "border-destructive" : ""}
                  value={newPatient.lastName}
                  onChange={(e) => { setNewPatient((p) => ({ ...p, lastName: e.target.value })); setErrors((p) => ({ ...p, lastName: "" })); }}
                  placeholder="Last name"
                />
                {errors.lastName && <p className="text-xs text-destructive">{errors.lastName}</p>}
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <Label className="text-xs">Date of Birth <span className="text-destructive">*</span></Label>
                <Input
                  type="date"
                  data-testid="input-patient-dob"
                  className={errors.dateOfBirth ? "border-destructive" : ""}
                  value={newPatient.dateOfBirth}
                  onChange={(e) => { setNewPatient((p) => ({ ...p, dateOfBirth: e.target.value })); setErrors((p) => ({ ...p, dateOfBirth: "" })); }}
                />
                {errors.dateOfBirth && <p className="text-xs text-destructive">{errors.dateOfBirth}</p>}
              </div>
              <div className="space-y-1">
                <Label className="text-xs">Gender</Label>
                <Select value={newPatient.gender} onValueChange={(v) => setNewPatient((p) => ({ ...p, gender: v as "male" | "female" | "other" }))}>
                  <SelectTrigger data-testid="select-patient-gender"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="male">Male</SelectItem>
                    <SelectItem value="female">Female</SelectItem>
                    <SelectItem value="other">Other</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div className="space-y-1">
              <Label className="text-xs">Phone <span className="text-destructive">*</span></Label>
              <Input
                data-testid="input-patient-phone"
                className={errors.phone ? "border-destructive" : ""}
                value={newPatient.phone}
                onChange={(e) => { setNewPatient((p) => ({ ...p, phone: e.target.value })); setErrors((p) => ({ ...p, phone: "" })); }}
                placeholder="+91-XXXXXXXXXX"
              />
              {errors.phone && <p className="text-xs text-destructive">{errors.phone}</p>}
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <Label className="text-xs">Aadhaar Number</Label>
                <Input
                  data-testid="input-patient-aadhaar"
                  value={newPatient.aadhaarNumber}
                  onChange={(e) => setNewPatient((p) => ({ ...p, aadhaarNumber: e.target.value.replace(/\D/g, "").slice(0, 12) }))}
                  placeholder="12-digit Aadhaar"
                  maxLength={12}
                />
              </div>
              <div className="space-y-1">
                <Label className="text-xs">ABHA ID</Label>
                <Input
                  data-testid="input-patient-abha"
                  value={newPatient.abhaId}
                  onChange={(e) => setNewPatient((p) => ({ ...p, abhaId: e.target.value }))}
                  placeholder="ABHA Health ID"
                />
              </div>
            </div>
            <Button
              className="w-full"
              onClick={handleSubmit}
              disabled={createPatient.isPending}
              data-testid="button-submit-patient"
            >
              {createPatient.isPending ? "Registering..." : "Register Patient"}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
