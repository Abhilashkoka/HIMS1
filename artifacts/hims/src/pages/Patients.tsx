import { useState, useEffect } from "react";
import { Link } from "wouter";
import { useListPatients, useCreatePatient, getListPatientsQueryKey, useRequestAbhaAadhaarOtp, useVerifyAbhaAadhaarOtp, useCreateAbhaHealthId } from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { format } from "date-fns";
import { Search, Plus, MoreHorizontal, Activity, FileText, Sparkles, Upload } from "lucide-react";
import { validateAadhaar, validateAbhaId } from "@workspace/shared";
import { PatientBulkImportDialog } from "@/components/PatientBulkImportDialog";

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

// Task #1065: client-side floor for the optional "Original registration
// date" backfill. Mirrors the server default (PATIENT_REGISTERED_AT_MIN_YEAR)
// so a fat-fingered century is caught inline before the request is sent.
const MIN_REGISTRATION_YEAR = 1900;

const initialNewPatient = {
  firstName: "",
  lastName: "",
  dateOfBirth: "",
  gender: "male" as "male" | "female" | "other",
  phone: "",
  aadhaarNumber: "",
  abhaId: "",
  // Task #913: optional original registration date, used when staff
  // are entering a patient migrated from another system. Empty string
  // means "use today" — the server omits the field and lets the DB
  // default (NOW()) apply.
  registeredAt: "",
};

function AbhaGenerationModal({
  open,
  onOpenChange,
  aadhaar,
  onAbhaGenerated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  aadhaar: string;
  onAbhaGenerated: (abhaId: string) => void;
}) {
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [aadhaarInput, setAadhaarInput] = useState(aadhaar);
  const [otp, setOtp] = useState("");
  const [txnId, setTxnId] = useState("");
  const [generatedAbha, setGeneratedAbha] = useState("");
  const [error, setError] = useState("");

  const requestOtp = useRequestAbhaAadhaarOtp();
  const verifyOtp = useVerifyAbhaAadhaarOtp();
  const createHealthId = useCreateAbhaHealthId();

  useEffect(() => {
    if (open) {
      setAadhaarInput(aadhaar);
      setStep(1);
      setOtp("");
      setTxnId("");
      setGeneratedAbha("");
      setError("");
    }
  }, [open, aadhaar]);

  const resetState = () => {
    setStep(1);
    setOtp("");
    setTxnId("");
    setGeneratedAbha("");
    setError("");
  };

  const handleRequestOtp = () => {
    setError("");
    const validation = validateAadhaar(aadhaarInput);
    if (!validation.valid) {
      setError(validation.error || "Invalid Aadhaar number");
      return;
    }
    if (aadhaarInput.length !== 12) {
      setError("Please enter your 12-digit Aadhaar number");
      return;
    }
    requestOtp.mutate(
      { data: { aadhaar: aadhaarInput } },
      {
        onSuccess: (data) => {
          setTxnId(data.txnId);
          setStep(2);
        },
        onError: (err: any) => {
          setError(err?.response?.data?.error || err?.message || "Failed to send OTP");
        },
      }
    );
  };

  const handleVerifyOtp = () => {
    setError("");
    if (!/^\d{6}$/.test(otp)) {
      setError("Please enter a valid 6-digit OTP");
      return;
    }
    verifyOtp.mutate(
      { data: { txnId, otp } },
      {
        onSuccess: () => {
          createHealthId.mutate(
            { data: { txnId } },
            {
              onSuccess: (data) => {
                setGeneratedAbha(data.healthIdNumber);
                setStep(3);
              },
              onError: (err: any) => {
                setError(err?.response?.data?.error || err?.message || "Failed to create ABHA ID");
              },
            }
          );
        },
        onError: (err: any) => {
          setError(err?.response?.data?.error || err?.message || "OTP verification failed");
        },
      }
    );
  };

  const handleUseAbha = () => {
    onAbhaGenerated(generatedAbha);
    onOpenChange(false);
    resetState();
  };

  return (
    <Dialog open={open} onOpenChange={(isOpen) => { if (isOpen) { setAadhaarInput(aadhaar); } onOpenChange(isOpen); if (!isOpen) resetState(); }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Generate ABHA ID</DialogTitle>
          <DialogDescription>
            {step === 1 && "Enter your Aadhaar number to receive an OTP"}
            {step === 2 && "Enter the OTP sent to your Aadhaar-linked mobile"}
            {step === 3 && "Your ABHA ID has been generated successfully"}
          </DialogDescription>
        </DialogHeader>

        <div className="flex items-center gap-2 mb-4">
          {[1, 2, 3].map((s) => (
            <div key={s} className="flex items-center gap-1">
              <div className={`w-8 h-8 rounded-full flex items-center justify-center text-sm font-medium ${
                step >= s ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground"
              }`}>
                {s}
              </div>
              {s < 3 && <div className={`w-8 h-0.5 ${step > s ? "bg-primary" : "bg-muted"}`} />}
            </div>
          ))}
        </div>

        {error && (
          <div className="rounded-md bg-destructive/10 p-3 text-sm text-destructive">
            {error}
          </div>
        )}

        {step === 1 && (
          <div className="space-y-4">
            <div className="space-y-1">
              <Label className="text-xs">Aadhaar Number</Label>
              <Input
                data-testid="abha-aadhaar-input"
                value={aadhaarInput}
                onChange={(e) => setAadhaarInput(e.target.value.replace(/\D/g, "").slice(0, 12))}
                placeholder="Enter 12-digit Aadhaar number"
                maxLength={12}
              />
            </div>
            <Button
              className="w-full"
              onClick={handleRequestOtp}
              disabled={requestOtp.isPending || aadhaarInput.length !== 12}
              data-testid="abha-request-otp-btn"
            >
              {requestOtp.isPending ? "Sending OTP..." : "Request OTP"}
            </Button>
          </div>
        )}

        {step === 2 && (
          <div className="space-y-4">
            <div className="space-y-1">
              <Label className="text-xs">OTP</Label>
              <Input
                data-testid="abha-otp-input"
                value={otp}
                onChange={(e) => setOtp(e.target.value.replace(/\D/g, "").slice(0, 6))}
                placeholder="Enter 6-digit OTP"
                maxLength={6}
              />
              <p className="text-xs text-muted-foreground">
                OTP has been sent to your Aadhaar-linked mobile number
              </p>
            </div>
            <Button
              className="w-full"
              onClick={handleVerifyOtp}
              disabled={verifyOtp.isPending || createHealthId.isPending || otp.length !== 6}
              data-testid="abha-verify-otp-btn"
            >
              {verifyOtp.isPending || createHealthId.isPending ? "Verifying..." : "Verify & Generate ABHA"}
            </Button>
          </div>
        )}

        {step === 3 && (
          <div className="space-y-4">
            <div className="rounded-md bg-green-50 dark:bg-green-950 border border-green-200 dark:border-green-800 p-4 text-center">
              <div className="text-sm text-muted-foreground mb-1">Your ABHA ID</div>
              <div className="text-xl font-bold text-green-700 dark:text-green-300" data-testid="abha-generated-id">
                {generatedAbha}
              </div>
            </div>
            <Button
              className="w-full"
              onClick={handleUseAbha}
              data-testid="abha-use-btn"
            >
              Use This ABHA ID
            </Button>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

type PatientSort = "createdAt" | "registeredAt";

export default function Patients() {
  const [searchTerm, setSearchTerm] = useState("");
  const [sortBy, setSortBy] = useState<PatientSort>("createdAt");
  const { data: patients, isLoading } = useListPatients({ search: searchTerm });

  const sortedPatients = patients
    ? [...patients].sort((a, b) => {
        const aVal = sortBy === "registeredAt" ? a.registeredAt ?? a.createdAt : a.createdAt;
        const bVal = sortBy === "registeredAt" ? b.registeredAt ?? b.createdAt : b.createdAt;
        return new Date(bVal).getTime() - new Date(aVal).getTime();
      })
    : patients;
  const createPatient = useCreatePatient();
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [dialogOpen, setDialogOpen] = useState(false);
  const [bulkImportOpen, setBulkImportOpen] = useState(false);
  const [newPatient, setNewPatient] = useState({ ...initialNewPatient });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [abhaModalOpen, setAbhaModalOpen] = useState(false);

  const handleAadhaarChange = (value: string) => {
    const cleaned = value.replace(/\D/g, "").slice(0, 12);
    setNewPatient((p) => ({ ...p, aadhaarNumber: cleaned }));
    if (cleaned.length === 12) {
      const validation = validateAadhaar(cleaned);
      if (!validation.valid) {
        setErrors((p) => ({ ...p, aadhaarNumber: validation.error || "Invalid Aadhaar" }));
      } else {
        setErrors((p) => ({ ...p, aadhaarNumber: "" }));
      }
    } else if (cleaned.length > 0 && cleaned.length < 12) {
      setErrors((p) => ({ ...p, aadhaarNumber: "" }));
    } else {
      setErrors((p) => ({ ...p, aadhaarNumber: "" }));
    }
  };

  const handleAbhaChange = (value: string) => {
    setNewPatient((p) => ({ ...p, abhaId: value }));
    if (value.trim().length > 0) {
      const validation = validateAbhaId(value);
      if (!validation.valid) {
        setErrors((p) => ({ ...p, abhaId: validation.error || "Invalid ABHA ID" }));
      } else {
        setErrors((p) => ({ ...p, abhaId: "" }));
      }
    } else {
      setErrors((p) => ({ ...p, abhaId: "" }));
    }
  };

  const handleSubmit = () => {
    const errs: Record<string, string> = {};
    if (!newPatient.firstName.trim()) errs.firstName = "Required";
    if (!newPatient.lastName.trim()) errs.lastName = "Required";
    if (!newPatient.dateOfBirth) errs.dateOfBirth = "Required";
    if (!newPatient.phone.trim()) errs.phone = "Required";

    if (newPatient.aadhaarNumber.trim()) {
      const aadhaarValidation = validateAadhaar(newPatient.aadhaarNumber.trim());
      if (!aadhaarValidation.valid) {
        errs.aadhaarNumber = aadhaarValidation.error || "Invalid Aadhaar number";
      }
    }

    if (newPatient.abhaId.trim()) {
      const abhaValidation = validateAbhaId(newPatient.abhaId.trim());
      if (!abhaValidation.valid) {
        errs.abhaId = abhaValidation.error || "Invalid ABHA ID";
      }
    }

    // Task #1065: catch obviously-bad backdated typos (e.g. a year like
    // 1925 or 0202) before the submit hits the server, mirroring the
    // server-side floor so partner exports stay clean.
    if (newPatient.registeredAt.trim()) {
      const ra = new Date(`${newPatient.registeredAt}T00:00:00Z`);
      if (Number.isNaN(ra.getTime())) {
        errs.registeredAt = "Enter a valid date";
      } else if (ra.getTime() > Date.now()) {
        errs.registeredAt = "Cannot be in the future";
      } else if (ra.getUTCFullYear() < MIN_REGISTRATION_YEAR) {
        errs.registeredAt = `Cannot be before ${MIN_REGISTRATION_YEAR} — please check the year`;
      }
    }

    if (Object.keys(errs).length > 0) {
      setErrors(errs);
      return;
    }
    setErrors({});

    // Task #913: only forward `registeredAt` when staff have typed a
    // backfill date. The server treats an absent field as "use the DB
    // default (NOW())" so walk-in flows are unchanged.
    const registeredAtIso = newPatient.registeredAt
      ? new Date(`${newPatient.registeredAt}T00:00:00Z`).toISOString()
      : undefined;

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
          ...(registeredAtIso ? { registeredAt: registeredAtIso } : {}),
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
          <Button variant="outline" onClick={() => setBulkImportOpen(true)} data-testid="button-bulk-import">
            <Upload className="mr-2 h-4 w-4" /> Bulk import
          </Button>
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
        <div className="flex items-center gap-2">
          <Label className="text-xs text-muted-foreground whitespace-nowrap">Sort by</Label>
          <Select value={sortBy} onValueChange={(v) => setSortBy(v as PatientSort)}>
            <SelectTrigger className="w-[180px]" data-testid="select-patient-sort">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="createdAt">Recently added</SelectItem>
              <SelectItem value="registeredAt">Registration date</SelectItem>
            </SelectContent>
          </Select>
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
            ) : sortedPatients?.length === 0 ? (
              <TableRow>
                <TableCell colSpan={6} className="h-24 text-center">
                  No patients found.
                </TableCell>
              </TableRow>
            ) : (
              sortedPatients?.map((patient) => (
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
            <div className="space-y-1">
              <Label className="text-xs">Aadhaar Number</Label>
              <Input
                data-testid="input-patient-aadhaar"
                className={errors.aadhaarNumber ? "border-destructive" : ""}
                value={newPatient.aadhaarNumber}
                onChange={(e) => handleAadhaarChange(e.target.value)}
                placeholder="12-digit Aadhaar"
                maxLength={12}
              />
              {errors.aadhaarNumber && <p className="text-xs text-destructive">{errors.aadhaarNumber}</p>}
            </div>
            <div className="space-y-1">
              <Label className="text-xs">ABHA ID</Label>
              <div className="flex gap-2">
                <Input
                  data-testid="input-patient-abha"
                  className={`flex-1 ${errors.abhaId ? "border-destructive" : ""}`}
                  value={newPatient.abhaId}
                  onChange={(e) => handleAbhaChange(e.target.value)}
                  placeholder="ABHA Health ID"
                />
                {!newPatient.abhaId.trim() && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="shrink-0 whitespace-nowrap"
                    onClick={() => setAbhaModalOpen(true)}
                    data-testid="generate-abha-btn"
                  >
                    <Sparkles className="mr-1 h-3 w-3" />
                    Generate ABHA
                  </Button>
                )}
              </div>
              {errors.abhaId && <p className="text-xs text-destructive">{errors.abhaId}</p>}
            </div>
            <div className="space-y-1 border-t pt-3">
              <Label className="text-xs">Original registration date</Label>
              <Input
                data-testid="input-patient-registered-at"
                type="date"
                value={newPatient.registeredAt}
                onChange={(e) =>
                  setNewPatient((p) => ({ ...p, registeredAt: e.target.value }))
                }
                min={`${MIN_REGISTRATION_YEAR}-01-01`}
                max={new Date().toISOString().slice(0, 10)}
              />
              {errors.registeredAt && (
                <p className="text-xs text-destructive" data-testid="error-patient-registered-at">
                  {errors.registeredAt}
                </p>
              )}
              <p className="text-[11px] text-muted-foreground">
                Optional. Use only when entering a patient migrated from another
                system. Leave blank for new walk-ins (we'll stamp today's date).
              </p>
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

      <PatientBulkImportDialog open={bulkImportOpen} onOpenChange={setBulkImportOpen} />

      <AbhaGenerationModal
        open={abhaModalOpen}
        onOpenChange={setAbhaModalOpen}
        aadhaar={newPatient.aadhaarNumber}
        onAbhaGenerated={(abhaId) => {
          setNewPatient((p) => ({ ...p, abhaId }));
          setErrors((p) => ({ ...p, abhaId: "" }));
        }}
      />
    </div>
  );
}
