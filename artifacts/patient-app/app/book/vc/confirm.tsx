import { View, Text, Pressable, StyleSheet, ScrollView, TextInput, ActivityIndicator } from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useState } from "react";

import { useColors } from "@/hooks/useColors";
import { usePatientAuth } from "@/contexts/PatientAuthContext";
import { bookVcAppointment, createPatientPaymentIntent } from "@/lib/api";
import * as WebBrowser from "expo-web-browser";

function formatTime(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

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
  } = useLocalSearchParams<{
    doctorId: string;
    doctorName: string;
    slotId: string;
    slotDate: string;
    startAt: string;
    endAt: string;
    feeAmount: string;
    currency: string;
  }>();

  const [reasonText, setReasonText] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);
  const [paymentStatus, setPaymentStatus] = useState<string | null>(null);

  const fee = Number(feeAmount) || 0;
  const needsPayment = fee > 0;

  async function handleBook() {
    setError(null);
    setLoading(true);
    try {
      // Step 1: Book the VC slot
      const appointment = await bookVcAppointment(auth.token!, {
        slotId: Number(slotId),
        reasonText: reasonText || undefined,
      });

      // Step 2: If payment is pending, initiate payment
      if (appointment.paymentStatus === "pending" && needsPayment) {
        const intent = await createPatientPaymentIntent(auth.token!, {
          amount: Math.round(fee * 100), // convert to paise
          currency: currency || "INR",
          description: `Video Consultation with ${doctorName || "Doctor"}`,
        });

        if (intent.checkoutUrl) {
          setPaymentStatus("opening_browser");
          const result = await WebBrowser.openBrowserAsync(intent.checkoutUrl);
          // C4 fix: handle browser result
          if (result.type === "cancel") {
            setPaymentStatus("cancelled");
            setError("Payment was cancelled. Your appointment is booked but payment is pending.");
          } else if (result.type === "dismiss") {
            setPaymentStatus("dismissed");
            setError("Payment window was closed. Your appointment is booked but payment is pending.");
          } else {
            setPaymentStatus("completed");
          }
        }
      }

      setSuccess(true);
    } catch (e: any) {
      setError(e?.message || "Booking failed");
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
          Your video consultation with {doctorName} on {slotDate} at {formatTime(startAt || "")} is confirmed.
        </Text>
        {paymentStatus === "cancelled" || paymentStatus === "dismissed" ? (
          <Text style={[styles.warning, { color: colors.destructive }]}>
            Payment was not completed. Please complete payment before your consultation.
          </Text>
        ) : null}
        <Pressable
          onPress={() => router.replace("/")}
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
      <Text style={[styles.heading, { color: colors.foreground }]}>Confirm Video Consultation</Text>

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

      {error && <Text style={[styles.error, { color: colors.destructive }]}>{error}</Text>}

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
            {needsPayment ? "Book & Pay" : "Book Free Consultation"}
          </Text>
        )}
      </Pressable>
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
  successTitle: { fontSize: 24, fontWeight: "700" },
  successSubtitle: { fontSize: 16, textAlign: "center" },
});
