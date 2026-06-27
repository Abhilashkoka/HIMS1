import { usePatientAuth } from "@/contexts/PatientAuthContext";

const BASE_URL =
  process.env.EXPO_PUBLIC_API_URL ??
  (typeof window !== "undefined"
    ? `${window.location.protocol}//${window.location.host}`
    : "http://localhost:80");

export function buildApiUrl(path: string): string {
  const base = BASE_URL.endsWith("/") ? BASE_URL.slice(0, -1) : BASE_URL;
  const p = path.startsWith("/") ? path : `/${path}`;
  return `${base}/api${p}`;
}

export async function apiFetch(
  path: string,
  opts: RequestInit = {},
  token?: string | null,
): Promise<Response> {
  const url = buildApiUrl(path);
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    ...(opts.headers as Record<string, string>),
  };
  if (token) headers["Authorization"] = `Bearer ${token}`;

  const res = await fetch(url, { ...opts, headers });
  return res;
}

export async function apiFetchJSON<T = any>(
  path: string,
  opts: RequestInit = {},
  token?: string | null,
): Promise<T> {
  const res = await apiFetch(path, opts, token);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new ApiError(res.status, data?.code || "UNKNOWN", data?.error || `HTTP ${res.status}`);
  }
  return data;
}

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
  ) {
    super(message);
  }
}

// ───────────────────────────────────────────────────────────────────────────
// Auth endpoints
// ───────────────────────────────────────────────────────────────────────────

export async function sendOtp(phone: string, orgId: number) {
  return apiFetchJSON("/public/vc/portal/login/send", {
    method: "POST",
    body: JSON.stringify({ phone, orgId, channel: "sms" }),
  });
}

export async function verifyOtp(
  phone: string,
  orgId: number,
  code: string,
): Promise<{ ok: boolean; token: string; expiresAt: string; patientId: number; orgId?: number; branchId?: number }> {
  return apiFetchJSON("/public/vc/portal/login/verify", {
    method: "POST",
    body: JSON.stringify({ phone, orgId, code }),
  });
}

// ───────────────────────────────────────────────────────────────────────────
// Patient data endpoints
// ───────────────────────────────────────────────────────────────────────────

export interface Department {
  id: number;
  name: string;
  description: string | null;
}

export interface Doctor {
  id: number;
  firstName: string | null;
  lastName: string | null;
  specialization: string | null;
  departmentId: number | null;
  departmentName: string | null;
  phone: string | null;
  email: string | null;
  isAvailable: boolean | null;
}

export interface Slot {
  start: string;
  end: string;
  maxPatients: number;
  booked: number;
  available: number;
  isBlocked: boolean;
}

export interface UpcomingAppointments {
  opd: Array<any>;
  vc: Array<any>;
}

export interface VcSlot {
  id: number;
  slotDate: string;
  startAt: string;
  endAt: string;
  durationMins: number;
  feeAmount: string | null;
  currency: string;
  doctorId: number;
}

export async function fetchDepartments(orgId: number) {
  return apiFetchJSON<{ rows: Department[] }>(`/patient/departments?orgId=${orgId}`);
}

export async function fetchDoctors(orgId: number, departmentId?: number) {
  const qs = departmentId ? `&departmentId=${departmentId}` : "";
  return apiFetchJSON<{ rows: Doctor[] }>(`/patient/doctors?orgId=${orgId}${qs}`);
}

export async function fetchSlots(orgId: number, doctorId: number, date: string) {
  return apiFetchJSON<{ slots: Slot[] }>(
    `/patient/slots?orgId=${orgId}&doctorId=${doctorId}&date=${date}`,
  );
}

export async function fetchUpcomingAppointments(token: string) {
  return apiFetchJSON<UpcomingAppointments>("/patient/appointments/upcoming", {}, token);
}

export async function bookOpdAppointment(
  token: string,
  body: {
    doctorId: number;
    departmentId?: number;
    appointmentDate: string;
    slotStart: string;
    notes?: string;
    priority?: string;
  },
) {
  return apiFetchJSON("/patient/appointments/opd", {
    method: "POST",
    body: JSON.stringify(body),
  }, token);
}

// ───────────────────────────────────────────────────────────────────────────
// Payment + VC
// ───────────────────────────────────────────────────────────────────────────

export async function createPatientPaymentIntent(
  token: string,
  body: { amount: number; currency?: string; description?: string; preferredGateway?: string },
) {
  return apiFetchJSON<{
    intentId: number;
    gateway: string;
    gatewayOrderId: string | null;
    publicKeyId: string | null;
    checkoutUrl: string | null;
    amount: number;
    currency: string;
    status: string;
  }>("/patient/payment-intents", { method: "POST", body: JSON.stringify(body) }, token);
}

export async function fetchVcPlans(token: string) {
  return apiFetchJSON<{ rows: any[] }>("/vc/plans", {}, token);
}

export async function subscribeVc(
  token: string,
  body: { planId: number; autoRenew?: boolean; successUrl?: string; failureUrl?: string },
) {
  return apiFetchJSON<any>("/vc/subscriptions/subscribe", { method: "POST", body: JSON.stringify(body) }, token);
}

export async function fetchMyVcSubscription(token: string) {
  return apiFetchJSON<any>("/vc/subscriptions/me", {}, token);
}

export async function fetchVcSlots(token: string, doctorId: number, date: string) {
  return apiFetchJSON<{ slots: VcSlot[] }>(`/patient/vc/slots?doctorId=${doctorId}&date=${date}`, {}, token);
}

export async function bookVcAppointment(
  token: string,
  body: { slotId: number; reasonText?: string },
) {
  return apiFetchJSON<{
    appointmentId: number;
    joinToken: string;
    joinTokenExpiresAt: string;
    scheduledAt: string;
    paymentStatus: string;
    feeChargedAmount: string | null;
    subscriptionCovered: boolean;
  }>("/patient/vc/appointments", { method: "POST", body: JSON.stringify(body) }, token);
}

export async function fetchPaymentIntentStatus(token: string, intentId: number) {
  return apiFetchJSON<{
    id: number;
    status: string;
    gateway: string;
    amount: number;
    currency: string;
    capturedAt: string | null;
  }>(`/patient/payment-intents/${intentId}`, {}, token);
}
