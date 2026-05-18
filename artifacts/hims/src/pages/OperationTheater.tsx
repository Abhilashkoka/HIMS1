import { authFetch } from "@/lib/authFetch";
import { useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useSearch } from "wouter";
import { format } from "date-fns";
import {
  useListOtRooms,
  useListOtBookings,
  useCreateOtBooking,
  useUpdateOtBooking,
  useCreateOtRoom,
  useUpdateOtRoom,
  useListPatients,
  useListDoctors,
  getListOtRoomsQueryKey,
  getListOtBookingsQueryKey,
} from "@workspace/api-client-react";
import type {
  OtRoom,
  OtBooking,
  OtRoomStatus,
  UpdateOtBookingBodyStatus,
} from "@workspace/api-client-react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/contexts/AuthContext";
import {
  Scissors,
  Plus,
  Clock,
  CheckCircle2,
  XCircle,
  AlertCircle,
  ChevronLeft,
  DollarSign,
  ShieldCheck,
  Building2,
  Pencil,
} from "lucide-react";

const API = "/api";
function getToken() { return localStorage.getItem("hims_access_token") || ""; }
function otHeaders() { return { Authorization: `Bearer ${getToken()}`, "Content-Type": "application/json" }; }
async function otApiFetch(url: string, opts?: RequestInit) {
  const r = await authFetch(`${API}${url}`, { ...opts, headers: { ...otHeaders(), ...(opts?.headers || {}) } });
  if (r.status === 401) { localStorage.removeItem("hims_access_token"); localStorage.removeItem("hims_refresh_token"); localStorage.removeItem("hims_user"); window.location.href = "/"; throw new Error("Session expired"); }
  if (!r.ok) { const e = await r.json().catch(() => ({})); throw new Error(e.error || "Request failed"); }
  return r.json();
}
function formatCurrency(v: any) { return new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 }).format(Number(v || 0)); }
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Skeleton } from "@/components/ui/skeleton";

const OPERATION_CATEGORIES = [
  "General Surgery",
  "Orthopedic",
  "Ophthalmology",
  "ENT",
  "Gynecology",
  "Urology",
  "Cardiothoracic",
  "Neurosurgery",
  "Plastic Surgery",
  "Emergency",
  "Other",
];

const ANESTHESIA_TYPES = [
  "General",
  "Spinal",
  "Epidural",
  "Local",
  "Regional Block",
  "Topical",
  "Sedation",
  "None",
];

function getStatusBadge(status: string) {
  switch (status) {
    case "available":
      return <Badge className="bg-green-100 text-green-800 border-green-200">Available</Badge>;
    case "blocked":
      return <Badge className="bg-red-100 text-red-800 border-red-200">Blocked</Badge>;
    case "maintenance":
      return <Badge className="bg-yellow-100 text-yellow-800 border-yellow-200">Maintenance</Badge>;
    default:
      return <Badge variant="secondary">{status}</Badge>;
  }
}

function getBookingStatusBadge(status: string) {
  switch (status) {
    case "scheduled":
      return <Badge className="bg-blue-100 text-blue-800 border-blue-200"><Clock className="h-3 w-3 mr-1" />Scheduled</Badge>;
    case "in_progress":
      return <Badge className="bg-orange-100 text-orange-800 border-orange-200"><AlertCircle className="h-3 w-3 mr-1" />In Progress</Badge>;
    case "completed":
      return <Badge className="bg-green-100 text-green-800 border-green-200"><CheckCircle2 className="h-3 w-3 mr-1" />Completed</Badge>;
    case "cancelled":
      return <Badge className="bg-gray-100 text-gray-800 border-gray-200"><XCircle className="h-3 w-3 mr-1" />Cancelled</Badge>;
    default:
      return <Badge variant="secondary">{status}</Badge>;
  }
}

const initialBookingForm = {
  otRoomId: 0,
  patientId: 0,
  doctorId: 0,
  caseId: null as number | null,
  operationCategory: "",
  operationName: "",
  operationType: "",
  description: "",
  operationDate: "",
  startTime: "",
  endTime: "",
  assistantConsultant1: "",
  assistantConsultant2: "",
  anesthetist: "",
  anesthesiaType: "",
  otTechnician: "",
  otAssistant: "",
  remark: "",
};

const initialOperationForm = {
  result: "",
  serialNo: "",
  manufacturer: "",
  iolName: "",
  iolModel: "",
  batchNo: "",
  iolType: "",
  axialLength: "",
  aConstant: "",
  iolPower: "",
  optinDioptor: "",
  acPc: "",
  mfgDate: "",
  expiryDate: "",
  supplier: "",
  purchasePrice: "",
  mrp: "",
  invoiceNo: "",
  startTime: "",
  endTime: "",
  remark: "",
};

export default function OperationTheater() {
  const search = useSearch();
  const [location, navigate] = useLocation();
  const clearHighlightForRoom = (roomId: number) => {
    const params = new URLSearchParams(window.location.search);
    const raw = params.get("highlight");
    if (!raw) return;
    const remaining = raw
      .split(",")
      .map((s) => s.trim())
      .filter((s) => s && s !== String(roomId));
    if (remaining.length > 0) {
      params.set("highlight", remaining.join(","));
    } else {
      params.delete("highlight");
    }
    const qs = params.toString();
    navigate(qs ? `${location}?${qs}` : location, { replace: true });
  };
  const highlightedRoomIds = useMemo(() => {
    const params = new URLSearchParams(search);
    const raw = params.get("highlight");
    if (!raw) return new Set<number>();
    return new Set(
      raw
        .split(",")
        .map(s => Number(s.trim()))
        .filter(n => Number.isFinite(n) && n > 0),
    );
  }, [search]);
  const [activeTab, setActiveTab] = useState("rooms");
  const roomCardRefs = useRef<Map<number, HTMLDivElement>>(new Map());
  const didScrollToHighlight = useRef(false);
  const [showBookingDialog, setShowBookingDialog] = useState(false);
  const [selectedRoom, setSelectedRoom] = useState<number | null>(null);
  const [selectedBooking, setSelectedBooking] = useState<OtBooking | null>(null);
  const [showOperationForm, setShowOperationForm] = useState(false);
  const [bookingForm, setBookingForm] = useState(initialBookingForm);
  const [operationForm, setOperationForm] = useState(initialOperationForm);
  const [patientSearch, setPatientSearch] = useState("");
  const [showRoomDialog, setShowRoomDialog] = useState(false);
  const [editingRoom, setEditingRoom] = useState<OtRoom | null>(null);
  const [roomForm, setRoomForm] = useState<{ name: string; roomNumber: string; status: OtRoomStatus; equipment: string; notes: string; branchId: string }>({ name: "", roomNumber: "", status: "available", equipment: "", notes: "", branchId: "" });

  const queryClient = useQueryClient();
  const { toast } = useToast();
  const { user, allowedBranches, hasRole } = useAuth();
  const isOrgAdmin = user?.role === "org_admin" || user?.role === "super_admin";
  const canManageRooms = hasRole("org_admin", "branch_admin");

  const { data: rooms, isLoading: roomsLoading } = useListOtRooms();

  useEffect(() => {
    if (highlightedRoomIds.size === 0) {
      didScrollToHighlight.current = false;
      return;
    }
    if (activeTab !== "rooms") setActiveTab("rooms");
    if (didScrollToHighlight.current) return;
    if (roomsLoading || !rooms) return;
    const firstId = (rooms.find(r => highlightedRoomIds.has(r.id)) || {}).id as
      | number
      | undefined;
    if (firstId == null) return;
    const node = roomCardRefs.current.get(firstId);
    if (!node) return;
    didScrollToHighlight.current = true;
    requestAnimationFrame(() => {
      node.scrollIntoView({ behavior: "smooth", block: "center" });
    });
  }, [highlightedRoomIds, rooms, roomsLoading, activeTab]);

  const { data: bookings, isLoading: bookingsLoading } = useListOtBookings();
  const { data: patients } = useListPatients({ search: patientSearch });
  const { data: doctors } = useListDoctors();

  type BranchOption = { id: number; name: string };
  const { data: branches = [] } = useQuery<BranchOption[]>({
    queryKey: ["ot-branches-list"],
    enabled: canManageRooms && showRoomDialog,
    queryFn: async () => {
      const r = await authFetch(`${API}/admin/branches`, { headers: otHeaders() });
      if (!r.ok) return [];
      return r.json();
    },
  });

  const branchLabel = (room: { branchId?: number | null; branchName?: string | null } | null | undefined) => {
    if (!room || room.branchId == null) return "All branches";
    return room.branchName || `Branch #${room.branchId}`;
  };

  const createBooking = useCreateOtBooking();
  const updateBooking = useUpdateOtBooking();
  const createRoom = useCreateOtRoom();
  const updateRoom = useUpdateOtRoom();

  const branchNameById = new Map<number, string>(
    (allowedBranches || []).map((b) => [b.id, b.name]),
  );
  const unassignedRooms = (rooms || []).filter((r) => r.branchId == null);
  const [showAssignBranchDialog, setShowAssignBranchDialog] = useState(false);
  const [branchAssignments, setBranchAssignments] = useState<Record<number, number | "">>({});

  const handleAssignBranch = (roomId: number, branchId: number) => {
    updateRoom.mutate(
      { id: roomId, data: { branchId } },
      {
        onSuccess: () => {
          queryClient.invalidateQueries({ queryKey: getListOtRoomsQueryKey() });
          setBranchAssignments((prev) => {
            const next = { ...prev };
            delete next[roomId];
            return next;
          });
          clearHighlightForRoom(roomId);
          toast({ title: "Branch assigned", description: "OT room is now scoped to the selected branch." });
        },
        onError: (error: any) => {
          const msg = error?.response?.data?.error || error?.message || "Failed to assign branch";
          toast({ title: "Assign failed", description: msg, variant: "destructive" });
        },
      },
    );
  };

  const openCreateRoom = () => {
    setEditingRoom(null);
    setRoomForm({ name: "", roomNumber: "", status: "available", equipment: "", notes: "", branchId: "" });
    setShowRoomDialog(true);
  };

  const openEditRoom = (room: OtRoom) => {
    setEditingRoom(room);
    setRoomForm({
      name: room.name || "",
      roomNumber: room.roomNumber || "",
      status: room.status || "available",
      equipment: room.equipment || "",
      notes: room.notes || "",
      branchId: room.branchId != null ? String(room.branchId) : "",
    });
    setShowRoomDialog(true);
  };

  const handleSaveRoom = () => {
    if (!roomForm.name.trim() || !roomForm.roomNumber.trim()) {
      toast({ title: "Missing fields", description: "Room name and number are required.", variant: "destructive" });
      return;
    }
    const data = {
      name: roomForm.name.trim(),
      roomNumber: roomForm.roomNumber.trim(),
      status: roomForm.status,
      equipment: roomForm.equipment.trim() || null,
      notes: roomForm.notes.trim() || null,
      branchId: roomForm.branchId ? Number(roomForm.branchId) : null,
    };
    const editingRoomId = editingRoom?.id;
    const onDone = () => {
      queryClient.invalidateQueries({ queryKey: getListOtRoomsQueryKey() });
      if (editingRoomId != null && data.branchId != null) {
        clearHighlightForRoom(editingRoomId);
      }
      setShowRoomDialog(false);
      setEditingRoom(null);
      toast({ title: editingRoom ? "OT room updated" : "OT room created" });
    };
    const onErr = (error: unknown) => {
      const err = error as { response?: { data?: { error?: string } }; message?: string };
      const msg = err?.response?.data?.error || err?.message || "Failed to save room";
      toast({ title: "Save failed", description: msg, variant: "destructive" });
    };
    if (editingRoom) {
      updateRoom.mutate({ id: editingRoom.id, data }, { onSuccess: onDone, onError: onErr });
    } else {
      createRoom.mutate({ data }, { onSuccess: onDone, onError: onErr });
    }
  };

  const handleRoomSelect = (roomId: number) => {
    const room = rooms?.find((r) => r.id === roomId);
    if (room?.status === "available") {
      setSelectedRoom(roomId);
      setBookingForm({ ...initialBookingForm, otRoomId: roomId });
      setShowBookingDialog(true);
    } else if (room?.status === "blocked") {
      const booking = bookings?.find(
        (b) => b.otRoomId === roomId && (b.status === "scheduled" || b.status === "in_progress")
      );
      if (booking) {
        setSelectedBooking(booking);
        setActiveTab("detail");
      }
    }
  };

  const handleCreateBooking = () => {
    const missing: string[] = [];
    if (!bookingForm.otRoomId) missing.push("OT Room");
    if (!bookingForm.patientId) missing.push("Patient");
    if (!bookingForm.doctorId) missing.push("Consultant Doctor");
    if (!bookingForm.operationCategory) missing.push("Operation Category");
    if (!bookingForm.description) missing.push("Description");
    if (!bookingForm.operationDate) missing.push("Operation Date");
    if (missing.length > 0) {
      toast({ title: "Missing fields", description: `Please fill: ${missing.join(", ")}`, variant: "destructive" });
      return;
    }

    createBooking.mutate(
      {
        data: {
          otRoomId: bookingForm.otRoomId,
          patientId: bookingForm.patientId,
          doctorId: bookingForm.doctorId,
          caseId: bookingForm.caseId,
          operationCategory: bookingForm.operationCategory,
          operationName: bookingForm.operationName || null,
          operationType: bookingForm.operationType || null,
          description: bookingForm.description,
          operationDate: new Date(bookingForm.operationDate).toISOString(),
          startTime: bookingForm.startTime || null,
          endTime: bookingForm.endTime || null,
          assistantConsultant1: bookingForm.assistantConsultant1 || null,
          assistantConsultant2: bookingForm.assistantConsultant2 || null,
          anesthetist: bookingForm.anesthetist || null,
          anesthesiaType: bookingForm.anesthesiaType || null,
          otTechnician: bookingForm.otTechnician || null,
          otAssistant: bookingForm.otAssistant || null,
          remark: bookingForm.remark || null,
        },
      },
      {
        onSuccess: (data) => {
          queryClient.invalidateQueries({ queryKey: getListOtRoomsQueryKey() });
          queryClient.invalidateQueries({ queryKey: getListOtBookingsQueryKey() });
          setShowBookingDialog(false);
          setBookingForm(initialBookingForm);
          setSelectedBooking(data);
          setActiveTab("detail");
          toast({ title: "OT booked", description: "Operation theater has been booked successfully." });
        },
        onError: (error: any) => {
          const msg = error?.response?.data?.error || error?.message || "Failed to create booking";
          toast({ title: "Booking failed", description: msg, variant: "destructive" });
        },
      }
    );
  };

  const handleUpdateStatus = (bookingId: number, status: string) => {
    updateBooking.mutate(
      { id: bookingId, data: { status: status as UpdateOtBookingBodyStatus } },
      {
        onSuccess: (data) => {
          queryClient.invalidateQueries({ queryKey: getListOtRoomsQueryKey() });
          queryClient.invalidateQueries({ queryKey: getListOtBookingsQueryKey() });
          if (status === "completed" || status === "cancelled") {
            setSelectedBooking(null);
            setActiveTab("bookings");
          } else {
            setSelectedBooking({ ...selectedBooking, ...data, status: status as UpdateOtBookingBodyStatus });
          }
          toast({ title: "Status updated", description: `Booking status changed to ${status.replace(/_/g, " ")}.` });
        },
      }
    );
  };

  const handleSaveOperationData = () => {
    if (!selectedBooking) return;

    updateBooking.mutate(
      {
        id: selectedBooking.id,
        data: {
          result: operationForm.result || null,
          serialNo: operationForm.serialNo || null,
          manufacturer: operationForm.manufacturer || null,
          iolName: operationForm.iolName || null,
          iolModel: operationForm.iolModel || null,
          batchNo: operationForm.batchNo || null,
          iolType: operationForm.iolType || null,
          axialLength: operationForm.axialLength || null,
          aConstant: operationForm.aConstant || null,
          iolPower: operationForm.iolPower || null,
          optinDioptor: operationForm.optinDioptor || null,
          acPc: operationForm.acPc || null,
          mfgDate: operationForm.mfgDate || null,
          expiryDate: operationForm.expiryDate || null,
          supplier: operationForm.supplier || null,
          purchasePrice: operationForm.purchasePrice || null,
          mrp: operationForm.mrp || null,
          invoiceNo: operationForm.invoiceNo || null,
          startTime: operationForm.startTime || null,
          endTime: operationForm.endTime || null,
          remark: operationForm.remark || null,
        },
      },
      {
        onSuccess: (data) => {
          queryClient.invalidateQueries({ queryKey: getListOtBookingsQueryKey() });
          setSelectedBooking({ ...selectedBooking, ...data });
          setShowOperationForm(false);
          toast({ title: "Operation data saved", description: "Operation details have been recorded." });
        },
      }
    );
  };

  if (activeTab === "detail" && selectedBooking) {
    return (
      <div className="p-8 space-y-6">
        <div className="flex items-center gap-4">
          <Button variant="ghost" size="sm" onClick={() => { setSelectedBooking(null); setActiveTab("bookings"); }}>
            <ChevronLeft className="h-4 w-4 mr-1" /> Back
          </Button>
          <div className="flex-1">
            <h1 className="text-2xl font-bold">OT Booking Details</h1>
            <p className="text-muted-foreground text-sm">
              {selectedBooking.otRoomName} ({selectedBooking.otRoomNumber})
              {" — "}
              {branchLabel(rooms?.find((r) => r.id === selectedBooking.otRoomId))}
              {selectedBooking.caseNumber ? ` | Case: ${selectedBooking.caseNumber}` : ""}
            </p>
          </div>
          {getBookingStatusBadge(selectedBooking.status)}
        </div>

        <div className="grid grid-cols-2 gap-6">
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-base">Patient & Doctor</CardTitle>
            </CardHeader>
            <CardContent className="space-y-2 text-sm">
              <InfoRow label="Patient" value={selectedBooking.patientName} />
              <InfoRow label="MRN" value={selectedBooking.patientMrn} />
              <InfoRow label="Consultant Doctor" value={`Dr. ${selectedBooking.doctorName}`} />
              <InfoRow label="Assistant 1" value={selectedBooking.assistantConsultant1 || "--"} />
              <InfoRow label="Assistant 2" value={selectedBooking.assistantConsultant2 || "--"} />
              <InfoRow label="Anesthetist" value={selectedBooking.anesthetist || "--"} />
              <InfoRow label="Anesthesia Type" value={selectedBooking.anesthesiaType || "--"} />
              <InfoRow label="OT Technician" value={selectedBooking.otTechnician || "--"} />
              <InfoRow label="OT Assistant" value={selectedBooking.otAssistant || "--"} />
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-base">Operation Details</CardTitle>
            </CardHeader>
            <CardContent className="space-y-2 text-sm">
              <InfoRow label="Category" value={selectedBooking.operationCategory} />
              <InfoRow label="Operation Name" value={selectedBooking.operationName || "--"} />
              <InfoRow label="Type" value={selectedBooking.operationType || "--"} />
              <InfoRow label="Date" value={format(new Date(selectedBooking.operationDate), "MMM d, yyyy")} />
              <InfoRow label="Start Time" value={selectedBooking.startTime || "--"} />
              <InfoRow label="End Time" value={selectedBooking.endTime || "--"} />
              <InfoRow label="Description" value={selectedBooking.description} />
              <InfoRow label="Remark" value={selectedBooking.remark || "--"} />
              <InfoRow label="Result" value={selectedBooking.result || "--"} />
            </CardContent>
          </Card>
        </div>

        {(selectedBooking.serialNo || selectedBooking.iolName || selectedBooking.manufacturer) && (
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-base">IOL / Equipment Details</CardTitle>
            </CardHeader>
            <CardContent>
              <div className="grid grid-cols-4 gap-4 text-sm">
                <InfoRow label="Serial No." value={selectedBooking.serialNo || "--"} />
                <InfoRow label="Manufacturer" value={selectedBooking.manufacturer || "--"} />
                <InfoRow label="IOL Name" value={selectedBooking.iolName || "--"} />
                <InfoRow label="IOL Model" value={selectedBooking.iolModel || "--"} />
                <InfoRow label="Batch No." value={selectedBooking.batchNo || "--"} />
                <InfoRow label="IOL Type" value={selectedBooking.iolType || "--"} />
                <InfoRow label="Axial Length" value={selectedBooking.axialLength || "--"} />
                <InfoRow label="A Constant" value={selectedBooking.aConstant || "--"} />
                <InfoRow label="IOL Power" value={selectedBooking.iolPower || "--"} />
                <InfoRow label="Optin Dioptor" value={selectedBooking.optinDioptor || "--"} />
                <InfoRow label="AC/PC" value={selectedBooking.acPc || "--"} />
                <InfoRow label="MFG Date" value={selectedBooking.mfgDate || "--"} />
                <InfoRow label="Expiry Date" value={selectedBooking.expiryDate || "--"} />
                <InfoRow label="Supplier" value={selectedBooking.supplier || "--"} />
                <InfoRow label="Purchase Price" value={selectedBooking.purchasePrice || "--"} />
                <InfoRow label="MRP" value={selectedBooking.mrp || "--"} />
                <InfoRow label="Invoice No." value={selectedBooking.invoiceNo || "--"} />
              </div>
            </CardContent>
          </Card>
        )}

        <div className="flex gap-2">
          {selectedBooking.status === "scheduled" && (
            <>
              <Button onClick={() => handleUpdateStatus(selectedBooking.id, "in_progress")}>
                Start Operation
              </Button>
              <Button variant="destructive" onClick={() => handleUpdateStatus(selectedBooking.id, "cancelled")}>
                Cancel Booking
              </Button>
            </>
          )}
          {selectedBooking.status === "in_progress" && (
            <>
              <Button
                onClick={() => {
                  setOperationForm({
                    ...initialOperationForm,
                    result: selectedBooking.result || "",
                    serialNo: selectedBooking.serialNo || "",
                    manufacturer: selectedBooking.manufacturer || "",
                    iolName: selectedBooking.iolName || "",
                    iolModel: selectedBooking.iolModel || "",
                    batchNo: selectedBooking.batchNo || "",
                    iolType: selectedBooking.iolType || "",
                    axialLength: selectedBooking.axialLength || "",
                    aConstant: selectedBooking.aConstant || "",
                    iolPower: selectedBooking.iolPower || "",
                    optinDioptor: selectedBooking.optinDioptor || "",
                    acPc: selectedBooking.acPc || "",
                    mfgDate: selectedBooking.mfgDate || "",
                    expiryDate: selectedBooking.expiryDate || "",
                    supplier: selectedBooking.supplier || "",
                    purchasePrice: selectedBooking.purchasePrice || "",
                    mrp: selectedBooking.mrp || "",
                    invoiceNo: selectedBooking.invoiceNo || "",
                    startTime: selectedBooking.startTime || "",
                    endTime: selectedBooking.endTime || "",
                    remark: selectedBooking.remark || "",
                  });
                  setShowOperationForm(true);
                }}
              >
                Enter Operation Data
              </Button>
              <Button className="bg-green-600 hover:bg-green-700" onClick={() => handleUpdateStatus(selectedBooking.id, "completed")}>
                <CheckCircle2 className="h-4 w-4 mr-1" /> Complete Operation
              </Button>
            </>
          )}
        </div>

        <Dialog open={showOperationForm} onOpenChange={setShowOperationForm}>
          <DialogContent className="max-w-5xl max-h-[90vh] overflow-y-auto" aria-describedby="op-data-dialog-desc">
            <DialogHeader>
              <DialogTitle>Operation Data Entry</DialogTitle>
              <p id="op-data-dialog-desc" className="text-sm text-muted-foreground">Record operation details, results, and equipment information.</p>
            </DialogHeader>
            <OperationDataForm form={operationForm} setForm={setOperationForm} onSave={handleSaveOperationData} isPending={updateBooking.isPending} />
          </DialogContent>
        </Dialog>
      </div>
    );
  }

  return (
    <div className="p-8 space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold">Operation Theater</h1>
          <p className="text-muted-foreground text-sm">Manage OT rooms and surgical bookings</p>
        </div>
      </div>

      <Tabs value={activeTab} onValueChange={setActiveTab}>
        <TabsList>
          <TabsTrigger value="rooms">OT Rooms</TabsTrigger>
          <TabsTrigger value="bookings">Bookings</TabsTrigger>
          <TabsTrigger value="advance-tracker">Advance Tracker</TabsTrigger>
        </TabsList>

        <TabsContent value="rooms" className="space-y-4">
          {canManageRooms && (
            <div className="flex justify-end">
              <Button size="sm" variant="outline" onClick={openCreateRoom} data-testid="ot-room-add">
                <Plus className="h-4 w-4 mr-1" /> Add OT Room
              </Button>
            </div>
          )}
          {isOrgAdmin && unassignedRooms.length > 0 && (
            <Card className="border-amber-300 bg-amber-50" data-testid="ot-unassigned-banner">
              <CardContent className="py-3 flex items-center justify-between gap-4">
                <div className="flex items-start gap-2">
                  <AlertCircle className="h-5 w-5 text-amber-600 mt-0.5 shrink-0" />
                  <div className="text-sm text-amber-900">
                    <span className="font-semibold">
                      {unassignedRooms.length} OT room{unassignedRooms.length === 1 ? "" : "s"} not assigned to a branch.
                    </span>{" "}
                    These rooms are visible to every branch and behave as org-wide. Assign each to a branch so it stays scoped correctly.
                  </div>
                </div>
                <Button
                  size="sm"
                  variant="outline"
                  className="border-amber-400 text-amber-900 hover:bg-amber-100"
                  onClick={() => setShowAssignBranchDialog(true)}
                  data-testid="ot-assign-branch-open"
                >
                  Assign branches
                </Button>
              </CardContent>
            </Card>
          )}
          <div className="grid grid-cols-3 gap-4">
            {roomsLoading ? (
              Array.from({ length: 5 }).map((_, i) => (
                <Skeleton key={i} className="h-40" />
              ))
            ) : (
              rooms?.map((room) => {
                const isHighlighted = highlightedRoomIds.has(room.id);
                return (
                <Card
                  key={room.id}
                  ref={(node) => {
                    if (node) roomCardRefs.current.set(room.id, node);
                    else roomCardRefs.current.delete(room.id);
                  }}
                  className={`cursor-pointer transition-all hover:shadow-md ${
                    room.status === "available"
                      ? "border-green-200 hover:border-green-400"
                      : room.status === "blocked"
                      ? "border-red-200 hover:border-red-400"
                      : "border-yellow-200"
                  } ${
                    isHighlighted
                      ? "ring-2 ring-amber-500 ring-offset-2 shadow-lg animate-pulse"
                      : ""
                  }`}
                  onClick={() => handleRoomSelect(room.id)}
                  data-testid={`ot-room-${room.id}`}
                  data-highlighted={isHighlighted ? "true" : undefined}
                >
                  <CardHeader className="pb-2">
                    <div className="flex items-center justify-between">
                      <CardTitle className="text-base">{room.roomNumber}</CardTitle>
                      {getStatusBadge(room.status)}
                    </div>
                  </CardHeader>
                  <CardContent>
                    <p className="font-medium text-sm">{room.name}</p>
                    <div className="flex items-center justify-between mt-2 gap-2">
                      {room.branchId == null ? (
                        <Badge
                          variant="outline"
                          className="border-amber-300 bg-amber-50 text-amber-800 font-normal text-xs flex items-center gap-1"
                          data-testid={`ot-room-${room.id}-no-branch`}
                        >
                          <Building2 className="h-3 w-3" />
                          No branch — org-wide
                        </Badge>
                      ) : (
                        <Badge
                          variant="outline"
                          className="text-xs flex items-center gap-1"
                          data-testid={`ot-room-${room.id}-branch`}
                        >
                          <Building2 className="h-3 w-3" />
                          {branchNameById.get(room.branchId) || branchLabel(room)}
                        </Badge>
                      )}
                      {canManageRooms && (
                        <Button
                          variant="ghost"
                          size="sm"
                          className="h-6 px-2 text-xs"
                          onClick={(e) => { e.stopPropagation(); openEditRoom(room); }}
                          data-testid={`ot-room-${room.id}-edit`}
                        >
                          <Pencil className="h-3 w-3 mr-1" /> Edit
                        </Button>
                      )}
                    </div>
                    {room.equipment && (
                      <p className="text-xs text-muted-foreground mt-2 line-clamp-2">{room.equipment}</p>
                    )}
                    {room.status === "blocked" && (
                      <p className="text-xs text-red-600 mt-2">Click to view booking</p>
                    )}
                    {room.status === "available" && (
                      <p className="text-xs text-green-600 mt-2">Click to book</p>
                    )}
                  </CardContent>
                </Card>
                );
              })
            )}
          </div>

        </TabsContent>

        <TabsContent value="bookings" className="space-y-4">
          <Card>
            <CardHeader className="pb-3">
              <div className="flex items-center justify-between">
                <CardTitle className="text-base">All OT Bookings</CardTitle>
                <Button size="sm" onClick={() => { setBookingForm(initialBookingForm); setShowBookingDialog(true); }}>
                  <Plus className="h-4 w-4 mr-1" /> New Booking
                </Button>
              </div>
            </CardHeader>
            <CardContent>
              {bookingsLoading ? (
                <Skeleton className="h-48" />
              ) : !bookings?.length ? (
                <div className="text-center py-12 text-muted-foreground">
                  <Scissors className="h-10 w-10 mx-auto mb-3 opacity-40" />
                  <p>No OT bookings yet</p>
                </div>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Date</TableHead>
                      <TableHead>OT Room</TableHead>
                      <TableHead>Patient</TableHead>
                      <TableHead>Doctor</TableHead>
                      <TableHead>Category</TableHead>
                      <TableHead>Time</TableHead>
                      <TableHead>Status</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {bookings.map((booking) => {
                      const bookingRoom = rooms?.find((r) => r.id === booking.otRoomId);
                      return (
                      <TableRow
                        key={booking.id}
                        className="cursor-pointer hover:bg-muted/50"
                        onClick={() => { setSelectedBooking(booking); setActiveTab("detail"); }}
                        data-testid={`ot-booking-${booking.id}`}
                      >
                        <TableCell>{format(new Date(booking.operationDate), "MMM d, yyyy")}</TableCell>
                        <TableCell>
                          <div>{booking.otRoomNumber}</div>
                          <div className="text-xs text-muted-foreground flex items-center gap-1">
                            <Building2 className="h-3 w-3" />
                            {branchLabel(bookingRoom)}
                          </div>
                        </TableCell>
                        <TableCell className="font-medium">{booking.patientName}</TableCell>
                        <TableCell>Dr. {booking.doctorName}</TableCell>
                        <TableCell>{booking.operationCategory}</TableCell>
                        <TableCell>{booking.startTime || "--"} - {booking.endTime || "--"}</TableCell>
                        <TableCell>{getBookingStatusBadge(booking.status)}</TableCell>
                      </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="advance-tracker" className="space-y-4">
          <OTAdvanceScheduleView />
        </TabsContent>
      </Tabs>

      <Dialog open={showBookingDialog} onOpenChange={setShowBookingDialog}>
        <DialogContent className="max-w-5xl max-h-[90vh] overflow-y-auto" aria-describedby="booking-dialog-desc">
          <DialogHeader>
            <DialogTitle>Book Operation Theater</DialogTitle>
            <p id="booking-dialog-desc" className="text-sm text-muted-foreground">Fill in the required fields to schedule an operation.</p>
          </DialogHeader>
          <BookingForm
            form={bookingForm}
            setForm={setBookingForm}
            rooms={rooms || []}
            patients={patients || []}
            doctors={doctors || []}
            patientSearch={patientSearch}
            setPatientSearch={setPatientSearch}
            onSubmit={handleCreateBooking}
            isPending={createBooking.isPending}
            allowedBranches={allowedBranches || []}
            userId={user?.id ?? null}
            roomsLoading={roomsLoading}
          />
        </DialogContent>
      </Dialog>

      {isOrgAdmin && (
        <Dialog open={showAssignBranchDialog} onOpenChange={setShowAssignBranchDialog}>
          <DialogContent className="max-w-2xl max-h-[80vh] overflow-y-auto" aria-describedby="assign-branch-desc">
            <DialogHeader>
              <DialogTitle>Assign branches to OT rooms</DialogTitle>
              <p id="assign-branch-desc" className="text-sm text-muted-foreground">
                These rooms could not be auto-assigned at startup (no bookings, or bookings spanning multiple branches). Pick the correct branch for each so it stops behaving as org-wide.
              </p>
            </DialogHeader>
            {unassignedRooms.length === 0 ? (
              <div className="text-center py-8 text-muted-foreground text-sm">
                <CheckCircle2 className="h-8 w-8 mx-auto mb-2 text-green-600" />
                All OT rooms are assigned to a branch.
              </div>
            ) : (allowedBranches?.length ?? 0) === 0 ? (
              <div className="text-center py-8 text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded-md">
                <AlertCircle className="h-6 w-6 mx-auto mb-2 text-amber-600" />
                Branch list is still loading. Refresh in a moment, or check that branches are configured under Administration.
              </div>
            ) : (
              <div className="space-y-3">
                {unassignedRooms.map((room) => {
                  const pending = branchAssignments[room.id] ?? "";
                  return (
                    <div
                      key={room.id}
                      className="flex items-center gap-3 border rounded-md p-3"
                      data-testid={`ot-assign-row-${room.id}`}
                    >
                      <div className="flex-1 min-w-0">
                        <p className="font-medium text-sm truncate">
                          {room.roomNumber} — {room.name}
                        </p>
                        {room.equipment && (
                          <p className="text-xs text-muted-foreground truncate">{room.equipment}</p>
                        )}
                      </div>
                      <Select
                        value={pending === "" ? undefined : String(pending)}
                        onValueChange={(v) =>
                          setBranchAssignments((prev) => ({ ...prev, [room.id]: Number(v) }))
                        }
                      >
                        <SelectTrigger className="w-48" data-testid={`ot-assign-select-${room.id}`}>
                          <SelectValue placeholder="Select branch" />
                        </SelectTrigger>
                        <SelectContent>
                          {(allowedBranches || []).map((b) => (
                            <SelectItem key={b.id} value={String(b.id)}>
                              {b.name}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      <Button
                        size="sm"
                        disabled={pending === "" || updateRoom.isPending}
                        onClick={() => pending !== "" && handleAssignBranch(room.id, Number(pending))}
                        data-testid={`ot-assign-save-${room.id}`}
                      >
                        Save
                      </Button>
                    </div>
                  );
                })}
              </div>
            )}
          </DialogContent>
        </Dialog>
      )}

      <Dialog open={showRoomDialog && canManageRooms} onOpenChange={setShowRoomDialog}>
        <DialogContent className="max-w-lg" aria-describedby="room-dialog-desc">
          <DialogHeader>
            <DialogTitle>{editingRoom ? "Edit OT Room" : "Add OT Room"}</DialogTitle>
            <p id="room-dialog-desc" className="text-sm text-muted-foreground">Configure the operating theater and assign it to a branch.</p>
          </DialogHeader>
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label>Room Number *</Label>
                <Input value={roomForm.roomNumber} onChange={(e) => setRoomForm({ ...roomForm, roomNumber: e.target.value })} placeholder="OT-1" data-testid="ot-room-form-number" />
              </div>
              <div className="space-y-2">
                <Label>Room Name *</Label>
                <Input value={roomForm.name} onChange={(e) => setRoomForm({ ...roomForm, name: e.target.value })} placeholder="Main OT" data-testid="ot-room-form-name" />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label>Branch</Label>
                <Select
                  value={roomForm.branchId === "" ? "__none__" : roomForm.branchId}
                  onValueChange={(v) => setRoomForm({ ...roomForm, branchId: v === "__none__" ? "" : v })}
                >
                  <SelectTrigger data-testid="ot-room-form-branch"><SelectValue placeholder="Select branch" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__none__">All branches (org-wide)</SelectItem>
                    {branches.map((b: any) => (
                      <SelectItem key={b.id} value={String(b.id)}>{b.name}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-2">
                <Label>Status</Label>
                <Select value={roomForm.status} onValueChange={(v) => setRoomForm({ ...roomForm, status: v as OtRoomStatus })}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="available">Available</SelectItem>
                    <SelectItem value="blocked">Blocked</SelectItem>
                    <SelectItem value="maintenance">Maintenance</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div className="space-y-2">
              <Label>Equipment</Label>
              <Textarea value={roomForm.equipment} onChange={(e) => setRoomForm({ ...roomForm, equipment: e.target.value })} rows={2} />
            </div>
            <div className="space-y-2">
              <Label>Notes</Label>
              <Textarea value={roomForm.notes} onChange={(e) => setRoomForm({ ...roomForm, notes: e.target.value })} rows={2} />
            </div>
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => setShowRoomDialog(false)}>Cancel</Button>
              <Button
                onClick={handleSaveRoom}
                disabled={createRoom.isPending || updateRoom.isPending}
                data-testid="ot-room-form-save"
              >
                {createRoom.isPending || updateRoom.isPending ? "Saving..." : editingRoom ? "Update Room" : "Create Room"}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function InfoRow({ label, value }: { label: string; value: string | null | undefined }) {
  return (
    <div>
      <span className="text-muted-foreground">{label}: </span>
      <span className="font-medium">{value || "--"}</span>
    </div>
  );
}

function BookingForm({
  form,
  setForm,
  rooms,
  patients,
  doctors,
  patientSearch,
  setPatientSearch,
  onSubmit,
  isPending,
  allowedBranches,
  userId,
  roomsLoading,
}: {
  form: typeof initialBookingForm;
  setForm: (f: typeof initialBookingForm) => void;
  rooms: OtRoom[];
  patients: any[];
  doctors: any[];
  patientSearch: string;
  setPatientSearch: (s: string) => void;
  onSubmit: () => void;
  isPending: boolean;
  allowedBranches: { id: number; name: string }[];
  userId: number | null;
  roomsLoading: boolean;
}) {
  const { toast } = useToast();
  const branchPrefKey = userId != null ? `hims:ot-booking:lastBranch:${userId}` : null;
  const branchKey = (room: OtRoom) => (room.branchId == null ? "none" : String(room.branchId));
  const branchLabel = (room: OtRoom) => {
    if (room.branchId == null) return "All branches";
    return room.branchName || `Branch #${room.branchId}`;
  };

  const availableRooms = useMemo(
    () => rooms.filter((r) => r.status === "available"),
    [rooms],
  );

  const branchOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const r of availableRooms) {
      const key = branchKey(r);
      if (!map.has(key)) map.set(key, branchLabel(r));
    }
    return Array.from(map.entries()).map(([id, name]) => ({ id, name }));
  }, [availableRooms]);

  const [branchFilter, setBranchFilter] = useState<string>(() => {
    if (!branchPrefKey) return "all";
    try {
      return localStorage.getItem(branchPrefKey) || "all";
    } catch {
      return "all";
    }
  });
  const [didDefault, setDidDefault] = useState(false);

  // Rehydrate from storage and reset defaulting when the active user changes,
  // so a remembered preference never bleeds across accounts on a shared device.
  useEffect(() => {
    let next = "all";
    if (branchPrefKey) {
      try {
        next = localStorage.getItem(branchPrefKey) || "all";
      } catch {
        next = "all";
      }
    }
    setBranchFilter(next);
    setDidDefault(false);
  }, [branchPrefKey]);

  useEffect(() => {
    if (didDefault) return;
    // Wait until the rooms query has resolved before validating the remembered
    // branch — otherwise we'd discard a valid preference while data is loading.
    if (roomsLoading) return;
    if (branchFilter !== "all" && !branchOptions.some((b) => b.id === branchFilter)) {
      setBranchFilter("all");
      setDidDefault(true);
      return;
    }
    if (branchFilter === "all" && allowedBranches.length === 1) {
      const id = String(allowedBranches[0].id);
      if (branchOptions.some((b) => b.id === id)) {
        setBranchFilter(id);
      }
    }
    setDidDefault(true);
  }, [allowedBranches, branchOptions, didDefault, branchFilter, roomsLoading]);

  useEffect(() => {
    if (!branchPrefKey) return;
    if (!didDefault) return;
    try {
      if (branchFilter === "all") {
        localStorage.removeItem(branchPrefKey);
      } else {
        localStorage.setItem(branchPrefKey, branchFilter);
      }
    } catch {
      // ignore storage errors (private mode, quota, etc.)
    }
  }, [branchFilter, branchPrefKey, didDefault]);

  const filteredRooms = useMemo(() => {
    if (branchFilter === "all") return availableRooms;
    return availableRooms.filter((r) => branchKey(r) === branchFilter);
  }, [availableRooms, branchFilter]);

  useEffect(() => {
    if (!form.otRoomId) return;
    if (!filteredRooms.some((r) => r.id === form.otRoomId)) {
      setForm({ ...form, otRoomId: 0 });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [branchFilter, filteredRooms, form.otRoomId]);

  const groupedRooms = useMemo(() => {
    const groups = new Map<string, { label: string; rooms: OtRoom[] }>();
    for (const r of filteredRooms) {
      const key = branchKey(r);
      if (!groups.has(key)) groups.set(key, { label: branchLabel(r), rooms: [] });
      groups.get(key)!.rooms.push(r);
    }
    return Array.from(groups.entries()).map(([id, v]) => ({ id, ...v }));
  }, [filteredRooms]);

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-3 gap-4">
        <div className="space-y-2">
          <Label>Operation Category *</Label>
          <Select value={form.operationCategory} onValueChange={(v) => setForm({ ...form, operationCategory: v })}>
            <SelectTrigger><SelectValue placeholder="Select" /></SelectTrigger>
            <SelectContent>
              {OPERATION_CATEGORIES.map((cat) => (
                <SelectItem key={cat} value={cat}>{cat}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-2">
          <Label>Operation Name</Label>
          <Input value={form.operationName} onChange={(e) => setForm({ ...form, operationName: e.target.value })} placeholder="Operation name" />
        </div>
        <div className="space-y-2">
          <Label>Operation Type</Label>
          <Input value={form.operationType} onChange={(e) => setForm({ ...form, operationType: e.target.value })} placeholder="e.g., Elective, Emergency" />
        </div>
      </div>

      <div className="space-y-2">
        <Label>Description *</Label>
        <Textarea value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} placeholder="Operation description" rows={3} />
      </div>

      <div className="grid grid-cols-3 gap-4">
        <div className="space-y-2">
          <div className="flex items-center justify-between min-h-[20px]">
            <Label>Branch</Label>
            {branchFilter !== "all" && (
              <button
                type="button"
                data-testid="ot-booking-branch-reset"
                onClick={() => {
                  if (branchPrefKey) {
                    try { localStorage.removeItem(branchPrefKey); } catch {}
                  }
                  setBranchFilter("all");
                  setDidDefault(true);
                  toast({
                    title: "Branch preference cleared",
                    description: "The booking form will no longer remember a default branch.",
                  });
                }}
                className="text-xs text-muted-foreground hover:text-foreground underline-offset-2 hover:underline"
              >
                Reset to default
              </button>
            )}
          </div>
          <Select value={branchFilter} onValueChange={setBranchFilter}>
            <SelectTrigger data-testid="ot-booking-branch-filter"><SelectValue placeholder="All branches" /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All branches</SelectItem>
              {branchOptions.map((b) => (
                <SelectItem key={b.id} value={b.id}>{b.name}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-2">
          <Label>OT Room *</Label>
          <Select value={form.otRoomId ? String(form.otRoomId) : ""} onValueChange={(v) => setForm({ ...form, otRoomId: Number(v) })}>
            <SelectTrigger data-testid="ot-booking-room-select"><SelectValue placeholder="Select OT Room" /></SelectTrigger>
            <SelectContent>
              {groupedRooms.length === 0 && (
                <div className="px-2 py-1.5 text-sm text-muted-foreground">No available rooms</div>
              )}
              {groupedRooms.map((group) => (
                <SelectGroup key={group.id}>
                  <SelectLabel>{group.label}</SelectLabel>
                  {group.rooms.map((room) => (
                    <SelectItem key={room.id} value={String(room.id)}>
                      {room.roomNumber} - {room.name}
                    </SelectItem>
                  ))}
                </SelectGroup>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-2">
          <Label>Operation Date *</Label>
          <Input type="datetime-local" value={form.operationDate} onChange={(e) => setForm({ ...form, operationDate: e.target.value })} />
        </div>
      </div>

      <div className="grid grid-cols-2 gap-4">
        <div className="space-y-2">
          <Label>Patient *</Label>
          {form.patientId ? (
            <div className="flex items-center gap-2">
              <span className="text-sm font-medium flex-1 border rounded-md px-3 py-2">
                {patients.find((p: any) => p.id === form.patientId)
                  ? `${(patients.find((p: any) => p.id === form.patientId) as any).firstName} ${(patients.find((p: any) => p.id === form.patientId) as any).lastName}`
                  : `Patient #${form.patientId}`}
              </span>
              <Button variant="ghost" size="sm" onClick={() => setForm({ ...form, patientId: 0 })}>Change</Button>
            </div>
          ) : (
            <>
              <Input placeholder="Type to search patients..." value={patientSearch} onChange={(e) => setPatientSearch(e.target.value)} data-testid="patient-search-input" />
              {patientSearch.length > 0 && patients.length > 0 && (
                <div className="border rounded-md max-h-40 overflow-y-auto">
                  {patients.map((p: any) => (
                    <button
                      key={p.id}
                      className="w-full text-left px-3 py-2 text-sm hover:bg-muted transition-colors"
                      onClick={() => { setForm({ ...form, patientId: p.id }); setPatientSearch(""); }}
                      data-testid={`patient-option-${p.id}`}
                    >
                      {p.firstName} {p.lastName} ({p.mrn})
                    </button>
                  ))}
                </div>
              )}
            </>
          )}
        </div>
        <div className="space-y-2">
          <Label>Consultant Doctor *</Label>
          <Select value={form.doctorId ? String(form.doctorId) : ""} onValueChange={(v) => setForm({ ...form, doctorId: Number(v) })}>
            <SelectTrigger><SelectValue placeholder="Select Doctor" /></SelectTrigger>
            <SelectContent>
              {doctors.map((d: any) => (
                <SelectItem key={d.id} value={String(d.id)}>Dr. {d.firstName} {d.lastName}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-4">
        <div className="space-y-2">
          <Label>Assistant Consultant 1</Label>
          <Input value={form.assistantConsultant1} onChange={(e) => setForm({ ...form, assistantConsultant1: e.target.value })} />
        </div>
        <div className="space-y-2">
          <Label>Assistant Consultant 2</Label>
          <Input value={form.assistantConsultant2} onChange={(e) => setForm({ ...form, assistantConsultant2: e.target.value })} />
        </div>
      </div>

      <div className="grid grid-cols-2 gap-4">
        <div className="space-y-2">
          <Label>Anesthetist</Label>
          <Input value={form.anesthetist} onChange={(e) => setForm({ ...form, anesthetist: e.target.value })} />
        </div>
        <div className="space-y-2">
          <Label>Anesthesia Type</Label>
          <Select value={form.anesthesiaType} onValueChange={(v) => setForm({ ...form, anesthesiaType: v })}>
            <SelectTrigger><SelectValue placeholder="Select" /></SelectTrigger>
            <SelectContent>
              {ANESTHESIA_TYPES.map((type) => (
                <SelectItem key={type} value={type}>{type}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-4">
        <div className="space-y-2">
          <Label>OT Technician</Label>
          <Input value={form.otTechnician} onChange={(e) => setForm({ ...form, otTechnician: e.target.value })} />
        </div>
        <div className="space-y-2">
          <Label>OT Assistant</Label>
          <Input value={form.otAssistant} onChange={(e) => setForm({ ...form, otAssistant: e.target.value })} />
        </div>
      </div>

      <div className="grid grid-cols-2 gap-4">
        <div className="space-y-2">
          <Label>Start Time</Label>
          <Input type="time" value={form.startTime} onChange={(e) => setForm({ ...form, startTime: e.target.value })} />
        </div>
        <div className="space-y-2">
          <Label>End Time</Label>
          <Input type="time" value={form.endTime} onChange={(e) => setForm({ ...form, endTime: e.target.value })} />
        </div>
      </div>

      <div className="space-y-2">
        <Label>Remark</Label>
        <Textarea value={form.remark} onChange={(e) => setForm({ ...form, remark: e.target.value })} rows={2} />
      </div>

      <div className="flex justify-end">
        <Button onClick={onSubmit} disabled={isPending}>
          {isPending ? "Booking..." : "Book OT"}
        </Button>
      </div>
    </div>
  );
}

function OperationDataForm({
  form,
  setForm,
  onSave,
  isPending,
}: {
  form: typeof initialOperationForm;
  setForm: (f: typeof initialOperationForm) => void;
  onSave: () => void;
  isPending: boolean;
}) {
  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 gap-4">
        <div className="space-y-2">
          <Label>Result</Label>
          <Textarea value={form.result} onChange={(e) => setForm({ ...form, result: e.target.value })} rows={3} />
        </div>
        <div className="space-y-2">
          <Label>Remark</Label>
          <Textarea value={form.remark} onChange={(e) => setForm({ ...form, remark: e.target.value })} rows={3} />
        </div>
      </div>

      <div className="grid grid-cols-2 gap-4">
        <div className="space-y-2">
          <Label>Start Time</Label>
          <Input type="time" value={form.startTime} onChange={(e) => setForm({ ...form, startTime: e.target.value })} />
        </div>
        <div className="space-y-2">
          <Label>End Time</Label>
          <Input type="time" value={form.endTime} onChange={(e) => setForm({ ...form, endTime: e.target.value })} />
        </div>
      </div>

      <div className="border-t pt-4">
        <h3 className="font-semibold mb-3">Equipment / IOL Details</h3>
        <div className="grid grid-cols-2 gap-4">
          <div className="space-y-2">
            <Label>Serial No.</Label>
            <Input value={form.serialNo} onChange={(e) => setForm({ ...form, serialNo: e.target.value })} />
          </div>
          <div className="space-y-2">
            <Label>Manufacturer</Label>
            <Input value={form.manufacturer} onChange={(e) => setForm({ ...form, manufacturer: e.target.value })} />
          </div>
        </div>

        <div className="grid grid-cols-3 gap-4 mt-4">
          <div className="space-y-2">
            <Label>IOL Name</Label>
            <Input value={form.iolName} onChange={(e) => setForm({ ...form, iolName: e.target.value })} />
          </div>
          <div className="space-y-2">
            <Label>IOL Model</Label>
            <Input value={form.iolModel} onChange={(e) => setForm({ ...form, iolModel: e.target.value })} />
          </div>
          <div className="space-y-2">
            <Label>IOL Type</Label>
            <Input value={form.iolType} onChange={(e) => setForm({ ...form, iolType: e.target.value })} />
          </div>
        </div>

        <div className="grid grid-cols-2 gap-4 mt-4">
          <div className="space-y-2">
            <Label>Batch No.</Label>
            <Input value={form.batchNo} onChange={(e) => setForm({ ...form, batchNo: e.target.value })} />
          </div>
          <div className="space-y-2">
            <Label>Axial Length</Label>
            <Input value={form.axialLength} onChange={(e) => setForm({ ...form, axialLength: e.target.value })} />
          </div>
        </div>

        <div className="grid grid-cols-2 gap-4 mt-4">
          <div className="space-y-2">
            <Label>A Constant</Label>
            <Input value={form.aConstant} onChange={(e) => setForm({ ...form, aConstant: e.target.value })} />
          </div>
          <div className="space-y-2">
            <Label>IOL Power</Label>
            <Input value={form.iolPower} onChange={(e) => setForm({ ...form, iolPower: e.target.value })} />
          </div>
        </div>

        <div className="grid grid-cols-2 gap-4 mt-4">
          <div className="space-y-2">
            <Label>Optin Dioptor</Label>
            <Input value={form.optinDioptor} onChange={(e) => setForm({ ...form, optinDioptor: e.target.value })} />
          </div>
          <div className="space-y-2">
            <Label>AC/PC</Label>
            <Input value={form.acPc} onChange={(e) => setForm({ ...form, acPc: e.target.value })} />
          </div>
        </div>

        <div className="grid grid-cols-2 gap-4 mt-4">
          <div className="space-y-2">
            <Label>MFG Date</Label>
            <Input value={form.mfgDate} onChange={(e) => setForm({ ...form, mfgDate: e.target.value })} />
          </div>
          <div className="space-y-2">
            <Label>Expiry Date</Label>
            <Input value={form.expiryDate} onChange={(e) => setForm({ ...form, expiryDate: e.target.value })} />
          </div>
        </div>

        <div className="grid grid-cols-2 gap-4 mt-4">
          <div className="space-y-2">
            <Label>Supplier</Label>
            <Input value={form.supplier} onChange={(e) => setForm({ ...form, supplier: e.target.value })} />
          </div>
          <div className="space-y-2">
            <Label>Purchase Price</Label>
            <Input value={form.purchasePrice} onChange={(e) => setForm({ ...form, purchasePrice: e.target.value })} />
          </div>
        </div>

        <div className="grid grid-cols-2 gap-4 mt-4">
          <div className="space-y-2">
            <Label>MRP</Label>
            <Input value={form.mrp} onChange={(e) => setForm({ ...form, mrp: e.target.value })} />
          </div>
          <div className="space-y-2">
            <Label>Invoice No.</Label>
            <Input value={form.invoiceNo} onChange={(e) => setForm({ ...form, invoiceNo: e.target.value })} />
          </div>
        </div>
      </div>

      <div className="flex justify-end">
        <Button onClick={onSave} disabled={isPending}>
          {isPending ? "Saving..." : "Save Operation Data"}
        </Button>
      </div>
    </div>
  );
}


function OTAdvanceScheduleView() {
  // NOTE: query keys MUST match those used in artifacts/hims/src/pages/Billing.tsx
  // (OTAdvanceTracker) so a payment collected in the Billing module immediately
  // refreshes the schedule view here. Previously this view used distinct keys
  // (ot-schedule-*) and never invalidated when Billing paid an advance.
  const { data: pendingAdvances = [] } = useQuery({
    queryKey: ["ot-pending-advances"],
    queryFn: () => otApiFetch("/billing/ot/pending-advances"),
    refetchInterval: 15000,
  });

  const { data: overdueAdvances = [] } = useQuery({
    queryKey: ["ot-overdue-advances"],
    queryFn: () => otApiFetch("/billing/ot/overdue-advances"),
    refetchInterval: 30000,
  });

  const { data: allRequests = [] } = useQuery({
    queryKey: ["ot-all-requests"],
    queryFn: () => otApiFetch("/billing/ot/all-requests"),
  });

  function formatDeadline(d: string | null) {
    if (!d) return null;
    const deadline = new Date(d);
    const diff = deadline.getTime() - Date.now();
    if (diff < 0) return "OVERDUE";
    const hrs = Math.floor(diff / 3600000);
    const mins = Math.floor((diff % 3600000) / 60000);
    if (hrs > 24) return `${Math.floor(hrs / 24)}d ${hrs % 24}h`;
    return `${hrs}h ${mins}m`;
  }

  function slotStatusBadge(status: string) {
    switch (status) {
      case "pending_payment": return <Badge className="bg-amber-100 text-amber-800 border-amber-200"><Clock className="h-3 w-3 mr-1" />Tentative</Badge>;
      case "advance_paid": return <Badge className="bg-blue-100 text-blue-800 border-blue-200"><DollarSign className="h-3 w-3 mr-1" />Partial Advance</Badge>;
      case "slot_blocked": return <Badge className="bg-green-100 text-green-800 border-green-200"><ShieldCheck className="h-3 w-3 mr-1" />Confirmed</Badge>;
      case "completed": return <Badge className="bg-gray-100 text-gray-800 border-gray-200"><CheckCircle2 className="h-3 w-3 mr-1" />Completed</Badge>;
      case "cancelled": return <Badge className="bg-red-100 text-red-800 border-red-200"><XCircle className="h-3 w-3 mr-1" />Cancelled</Badge>;
      default: return <Badge variant="secondary">{status}</Badge>;
    }
  }

  const confirmedSlots = allRequests.filter((a: any) => a.ot_slot_status === "slot_blocked");
  const tentativeSlots = allRequests.filter((a: any) => a.ot_slot_status === "pending_payment" || a.ot_slot_status === "advance_paid");

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-4 gap-4">
        <Card>
          <CardContent className="pt-4 pb-3 flex items-center gap-3">
            <div className="h-10 w-10 rounded-lg bg-green-50 flex items-center justify-center">
              <ShieldCheck className="h-5 w-5 text-green-600" />
            </div>
            <div>
              <p className="text-2xl font-bold">{confirmedSlots.length}</p>
              <p className="text-xs text-muted-foreground">Confirmed Slots</p>
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="pt-4 pb-3 flex items-center gap-3">
            <div className="h-10 w-10 rounded-lg bg-amber-50 flex items-center justify-center">
              <Clock className="h-5 w-5 text-amber-600" />
            </div>
            <div>
              <p className="text-2xl font-bold">{tentativeSlots.length}</p>
              <p className="text-xs text-muted-foreground">Tentative (Pending Payment)</p>
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="pt-4 pb-3 flex items-center gap-3">
            <div className="h-10 w-10 rounded-lg bg-red-50 flex items-center justify-center">
              <AlertCircle className="h-5 w-5 text-red-600" />
            </div>
            <div>
              <p className="text-2xl font-bold">{overdueAdvances.length}</p>
              <p className="text-xs text-muted-foreground">Overdue Advances</p>
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="pt-4 pb-3 flex items-center gap-3">
            <div className="h-10 w-10 rounded-lg bg-indigo-50 flex items-center justify-center">
              <DollarSign className="h-5 w-5 text-indigo-600" />
            </div>
            <div>
              <p className="text-2xl font-bold">
                {formatCurrency(pendingAdvances.reduce((sum: number, a: any) => sum + Number(a.advance_required) - Number(a.advance_received), 0))}
              </p>
              <p className="text-xs text-muted-foreground">Pending Collection</p>
            </div>
          </CardContent>
        </Card>
      </div>

      {overdueAdvances.length > 0 && (
        <Card className="border-red-200 bg-red-50">
          <CardContent className="p-4">
            <div className="flex items-center gap-2 mb-2">
              <AlertCircle className="h-4 w-4 text-red-600" />
              <span className="font-semibold text-red-700">{overdueAdvances.length} Overdue -- Slots may be released</span>
            </div>
            <div className="flex flex-wrap gap-2">
              {overdueAdvances.map((a: any) => (
                <Badge key={a.id} variant="destructive" className="text-xs">
                  {a.patient_name} - {a.procedure_name}
                </Badge>
              ))}
            </div>
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-lg">OT Schedule -- Advance Status</CardTitle>
        </CardHeader>
        <CardContent>
          {allRequests.length === 0 ? (
            <div className="text-center py-8 text-muted-foreground text-sm">No OT advance requests. Schedule a surgery to see advance requirements here.</div>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Patient</TableHead>
                  <TableHead>Procedure</TableHead>
                  <TableHead>Surgeon</TableHead>
                  <TableHead>OT / Date</TableHead>
                  <TableHead className="text-right">Advance Req.</TableHead>
                  <TableHead className="text-right">Received</TableHead>
                  <TableHead>Slot Status</TableHead>
                  <TableHead>Deadline</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {allRequests.map((adv: any) => {
                  const deadlineText = formatDeadline(adv.payment_deadline);
                  const isOverdue = deadlineText === "OVERDUE";
                  const isPending = adv.ot_slot_status === "pending_payment" || adv.ot_slot_status === "advance_paid";
                  return (
                    <TableRow key={adv.id} className={isOverdue && isPending ? "bg-red-50" : adv.ot_slot_status === "slot_blocked" ? "bg-green-50/30" : ""}>
                      <TableCell>
                        <div className="font-medium text-sm">{adv.patient_name}</div>
                        <div className="text-xs text-muted-foreground">{adv.mrn}</div>
                      </TableCell>
                      <TableCell className="text-sm">{adv.procedure_name}</TableCell>
                      <TableCell className="text-sm">{adv.surgeon_name || "--"}</TableCell>
                      <TableCell>
                        <div className="text-sm">{adv.ot_room_name || "--"}</div>
                        <div className="text-xs text-muted-foreground">
                          {adv.scheduled_date ? new Date(adv.scheduled_date).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" }) : "--"} {adv.scheduled_time || ""}
                        </div>
                      </TableCell>
                      <TableCell className="text-right font-medium">{formatCurrency(adv.advance_required)}</TableCell>
                      <TableCell className="text-right">
                        {Number(adv.advance_received) > 0 ? (
                          <span className="text-green-700 font-medium">{formatCurrency(adv.advance_received)}</span>
                        ) : <span className="text-muted-foreground">--</span>}
                      </TableCell>
                      <TableCell>{slotStatusBadge(adv.ot_slot_status)}</TableCell>
                      <TableCell>
                        {isPending && deadlineText && (
                          <span className={`text-xs font-medium ${isOverdue ? "text-red-600" : "text-amber-600"}`}>{deadlineText}</span>
                        )}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
