import { View, Text, Pressable, StyleSheet, ScrollView, TextInput, ActivityIndicator } from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useState, useRef, useCallback } from "react";

import { useColors } from "@/hooks/useColors";
import { usePatientAuth } from "@/contexts/PatientAuthContext";
import { bookVcAppointment, createPatientPaymentIntent, fetchPaymentIntentStatus } from "@/lib/api";
import * as WebBrowser from "expo-web-browser";

function formatTime(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

const POLL_INTERVAL = 3000; // ms
const MAX_POLL_ATTEMPTS = 20;

export default function VcConfirmScreen() {
  const colors = useColors();
  const router = useRouter();
  const { auth } = usePatientAuth();
  const {
    doctorId,
    doctorName,
    slotId,
    slotDate,
    startAt,
    endAt,
    feeAmount,
    currency,
    isImmediate,
  } = useLocalSearchParams<{
    doctorId: string;
    doctorName: string;
    slotId: string;
    slotDate: string;
    startAt: string;
    endAt: string;
    feeAmount: string;
    currency: string;
    isImmediate?: string;
  }>();

  const [reasonText, setReasonText] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);
  const [paymentStatus, setPaymentStatus] = useState<string | null>(null);
  const [bookingFailed, setBookingFailed] = useState(false);
  const pollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const fee = Number(feeAmount) || 0;
  const needsPayment = fee > 0;
  const immediate = isImmediate === "true";

  const clearPollTimer = useCallback(() => {
    if (pollTimerRef.current) {
      clearTimeout(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }, []);

  async function pollPaymentStatus(intentId: number, attempt: number) {
    if (attempt >= MAX_POLL_ATTEMPTS) {
      setPaymentStatus("timeout");
      setError("Payment verification timed out. If you completed payment, check back shortly.");
      setBookingFailed(true);
      return;
    }
    try {
      const status = await fetchPaymentIntentStatus(auth.token!, intentId);
      if (status.status === "captured" || status.status === "succeeded") {
        setPaymentStatus("paid");
        // Now book the appointment since payment succeeded
        await actuallyBook();
        return;
      }
      if (status.status === "failed" || status.status === "cancelled") {
        setPaymentStatus("failed");
        setError("Payment failed. Please try again.");
        setBookingFailed(true);
        return;
      }
      // Still pending — poll again
      pollTimerRef.current = setTimeout(() => pollPaymentStatus(intentId, attempt + 1), POLL_INTERVAL);
    } catch (e: any) {
      // Network error during poll — keep trying
      pollTimerRef.current = setTimeout(() => pollPaymentStatus(intentId, attempt + 1), POLL_INTERVAL);
    }
  }

  async function actuallyBook() {
    try {
      await bookVcAppointment(auth.token!, {
        slotId: Number(slotId),
        reasonText: reasonText || undefined,
      });
      setSuccess(true);
    } catch (e: any) {
      setError(e?.message || "Booking failed after payment. Contact support.");
      setBookingFailed(true);
    }
  }

  async function handleBook() {
    setError(null);
    setBookingFailed(false);
    setLoading(true);
    clearPollTimer();
    try {
      if (needsPayment) {
        // Payment-first flow: create intent, open browser, poll for completion, then book
        const intent = await createPatientPaymentIntent(auth.token!, {
          amount: Math.round(fee * 100), // paise
          currency: currency || "INR",
          description: `Video Consultation with ${doctorName || "Doctor"}`,
        });

        if (!intent.checkoutUrl) {
          setError("Payment checkout unavailable. Please try again.");
          setBookingFailed(true);
          return;
        }

        setPaymentStatus("opening_browser");
        const browserResult = await WebBrowser.openBrowserAsync(intent.checkoutUrl);

        if (browserResult.type === "cancel") {
          setPaymentStatus("cancelled");
          setError("Payment was cancelled. Booking not confirmed.");
          setBookingFailed(true);
          return;
        }
        if (browserResult.type === "dismiss") {
          setPaymentStatus("dismissed");
          setError("Payment window closed. Booking not confirmed.");
          setBookingFailed(true);
          return;
        }

        // Browser closed normally — start polling payment status
        setPaymentStatus("verifying");
        await pollPaymentStatus(intent.intentId, 0);
        // pollPaymentStatus handles setting success or error internally
        return;
      }

      // Free or immediate — book directly
      await actuallyBook();
    } catch (e: any) {
      setError(e?.message || "Booking failed");
      setBookingFailed(true);
    } finally {
      setLoading(false);
    }
  }

  if (success) {
    return (
      <View style={[styles.center, { backgroundColor: colors.background }]}>
        <Text style={[styles.successTitle, { color: colors.foreground }]}>
          Appointment Booked!
        </Text>
        <Text style={[styles.successSubtitle, { color: colors.mutedForeground }]}>
          Your {immediate ? "immediate" : ""} video consultation with {doctorName} on {slotDate} at {formatTime(startAt || "")} is confirmed.
        </Text>
        <Pressable
          onPress={() => { clearPollTimer(); router.replace("/"); }}
          style={({ pressed }) => [
            styles.button,
            { backgroundColor: colors.primary, opacity: pressed ? 0.9 : 1 },
          ]}
        >
          <Text style={[styles.buttonText, { color: colors.primaryForeground }]}>
            Go to Home
          </Text>
        </Pressable>
      </View>
    );
  }

  return (
    <ScrollView
      style={[styles.container, { backgroundColor: colors.background }]}
      contentContainerStyle={styles.content}
    >
      <Text style={[styles.heading, { color: colors.foreground }]}>
        {immediate ? "Confirm Immediate Consultation" : "Confirm Video Consultation"}
      </Text>

      <View style={[styles.summary, { backgroundColor: colors.card }]}>
        <SummaryRow label="Doctor" value={doctorName || "-"} colors={colors} />
        <SummaryRow label="Date" value={slotDate || "-"} colors={colors} />
        <SummaryRow label="Time" value={`${formatTime(startAt || "")} — ${formatTime(endAt || "")}`} colors={colors} />
        <SummaryRow label="Fee" value={needsPayment ? `₹${fee.toFixed(2)}` : "Free"} colors={colors} />
      </View>

      <Text style={[styles.label, { color: colors.foreground }]}>Reason / Symptoms (optional)</Text>
      <TextInput
        style={[styles.input, { borderColor: colors.border, color: colors.foreground }]}
        placeholder="Brief reason for consultation..."
        placeholderTextColor={colors.mutedForeground}
        multiline
        numberOfLines={3}
        value={reasonText}
        onChangeText={setReasonText}
        maxLength={500}
      />

      {paymentStatus && paymentStatus !== "cancelled" && paymentStatus !== "dismissed" && paymentStatus !== "failed" && (
        <Text style={[styles.status, { color: colors.mutedForeground }]}>
          {paymentStatus === "opening_browser" && "Opening payment gateway..."}
          {paymentStatus === "verifying" && "Verifying payment status..."}
          {paymentStatus === "paid" && "Payment confirmed. Booking appointment..."}
        </Text>
      )}

      {error && <Text style={[styles.error, { color: colors.destructive }]}>{error}</Text>}

      {bookingFailed ? (
        <Pressable
          onPress={handleBook}
          disabled={loading}
          style={({ pressed }) => [
            styles.button,
            { backgroundColor: colors.primary, opacity: pressed || loading ? 0.8 : 1 },
          ]}
        >
          {loading ? (
            <ActivityIndicator color={colors.primaryForeground} />
          ) : (
            <Text style={[styles.buttonText, { color: colors.primaryForeground }]}>
              {needsPayment ? "Retry Payment & Book" : "Retry Booking"}
            </Text>
          )}
        </Pressable>
      ) : (
        <Pressable
          onPress={handleBook}
          disabled={loading}
          style={({ pressed }) => [
            styles.button,
            { backgroundColor: colors.primary, opacity: pressed || loading ? 0.8 : 1 },
          ]}
        >
          {loading ? (
            <ActivityIndicator color={colors.primaryForeground} />
          ) : (
            <Text style={[styles.buttonText, { color: colors.primaryForeground }]}>
              {needsPayment ? "Pay & Book" : immediate ? "Book Immediate" : "Book Free Consultation"}
            </Text>
          )}
        </Pressable>
      )}
    </ScrollView>
  );
}

function SummaryRow({ label, value, colors }: { label: string; value: string; colors: any }) {
  return (
    <View style={styles.summaryRow}>
      <Text style={[styles.summaryLabel, { color: colors.mutedForeground }]}>{label}</Text>
      <Text style={[styles.summaryValue, { color: colors.foreground }]}>{value}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  content: { padding: 20, gap: 14 },
  center: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
    padding: 24,
    gap: 16,
  },
  heading: { fontSize: 20, fontWeight: "700", marginBottom: 4 },
  summary: { padding: 16, borderRadius: 12, gap: 10 },
  summaryRow: { flexDirection: "row", justifyContent: "space-between" },
  summaryLabel: { fontSize: 14 },
  summaryValue: { fontSize: 14, fontWeight: "600" },
  label: { fontSize: 14, fontWeight: "600", marginTop: 4 },
  input: {
    borderWidth: 1,
    borderRadius: 8,
    padding: 12,
    fontSize: 15,
    minHeight: 80,
    textAlignVertical: "top",
  },
  button: {
    paddingVertical: 16,
    borderRadius: 8,
    alignItems: "center",
    marginTop: 8,
  },
  buttonText: { fontSize: 16, fontWeight: "600" },
  error: { fontSize: 14, textAlign: "center" },
  warning: { fontSize: 14, textAlign: "center", fontWeight: "600" },
  status: { fontSize: 14, textAlign: "center" },
  successTitle: { fontSize: 24, fontWeight: "700" },
  successSubtitle: { fontSize: 16, textAlign: "center" },
});
