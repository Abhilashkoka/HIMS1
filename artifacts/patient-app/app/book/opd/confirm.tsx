import { View, Text, Pressable, StyleSheet, ScrollView, TextInput, ActivityIndicator } from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useState } from "react";

import { useColors } from "@/hooks/useColors";
import { usePatientAuth } from "@/contexts/PatientAuthContext";
import { bookOpdAppointment } from "@/lib/api";

export default function ConfirmScreen() {
  const colors = useColors();
  const router = useRouter();
  const { auth } = usePatientAuth();
  const { doctorId, doctorName, departmentId, date, slotStart, slotEnd } =
    useLocalSearchParams<{
      doctorId: string;
      doctorName: string;
      departmentId: string;
      date: string;
      slotStart: string;
      slotEnd: string;
    }>();

  const [notes, setNotes] = useState("");
  const [priority, setPriority] = useState<"normal" | "urgent" | "emergency">("normal");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);

  async function handleBook() {
    setError(null);
    setLoading(true);
    try {
      await bookOpdAppointment(auth.token!, {
        doctorId: Number(doctorId),
        departmentId: departmentId ? Number(departmentId) : undefined,
        appointmentDate: date,
        slotStart,
        notes,
        priority,
      });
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
          Your OPD appointment with {doctorName} on {date} at {slotStart} is confirmed.
        </Text>
        <Pressable
          onPress={() => router.replace("/")}
          style={({ pressed }) => [
            styles.button,
            {
              backgroundColor: colors.primary,
              opacity: pressed ? 0.9 : 1,
            },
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
      <Text style={[styles.heading, { color: colors.foreground }]}>Confirm Booking</Text>

      <View style={[styles.summary, { backgroundColor: colors.card }]}>
        <SummaryRow label="Doctor" value={doctorName} colors={colors} />
        <SummaryRow label="Date" value={date} colors={colors} />
        <SummaryRow label="Time" value={`${slotStart} — ${slotEnd}`} colors={colors} />
      </View>

      <Text style={[styles.label, { color: colors.foreground }]}>Priority</Text>
      <View style={styles.priorityRow}>
        {(["normal", "urgent", "emergency"] as const).map((p) => (
          <Pressable
            key={p}
            onPress={() => setPriority(p)}
            style={[
              styles.priorityChip,
              {
                backgroundColor: priority === p ? colors.primary : colors.card,
                borderColor: colors.border,
              },
            ]}
          >
            <Text
              style={{
                color: priority === p ? colors.primaryForeground : colors.foreground,
                fontWeight: "600",
                fontSize: 14,
              }}
            >
              {p.charAt(0).toUpperCase() + p.slice(1)}
            </Text>
          </Pressable>
        ))}
      </View>

      <Text style={[styles.label, { color: colors.foreground }]}>Notes (optional)</Text>
      <TextInput
        style={[styles.input, { borderColor: colors.border, color: colors.foreground }]}
        placeholder="Any symptoms or concerns..."
        placeholderTextColor={colors.mutedForeground}
        multiline
        numberOfLines={3}
        value={notes}
        onChangeText={setNotes}
        maxLength={500}
      />

      {error && (
        <Text style={[styles.error, { color: colors.destructive }]}>{error}</Text>
      )}

      <Pressable
        onPress={handleBook}
        disabled={loading}
        style={({ pressed }) => [
          styles.button,
          {
            backgroundColor: colors.primary,
            opacity: pressed || loading ? 0.8 : 1,
          },
        ]}
      >
        {loading ? (
          <ActivityIndicator color={colors.primaryForeground} />
        ) : (
          <Text style={[styles.buttonText, { color: colors.primaryForeground }]}>
            Confirm Booking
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
  container: {
    flex: 1,
  },
  content: {
    padding: 20,
    gap: 14,
  },
  center: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
    padding: 24,
    gap: 16,
  },
  heading: {
    fontSize: 20,
    fontWeight: "700",
    marginBottom: 4,
  },
  summary: {
    padding: 16,
    borderRadius: 12,
    gap: 10,
  },
  summaryRow: {
    flexDirection: "row",
    justifyContent: "space-between",
  },
  summaryLabel: {
    fontSize: 14,
  },
  summaryValue: {
    fontSize: 14,
    fontWeight: "600",
  },
  label: {
    fontSize: 14,
    fontWeight: "600",
    marginTop: 4,
  },
  priorityRow: {
    flexDirection: "row",
    gap: 8,
  },
  priorityChip: {
    flex: 1,
    paddingVertical: 10,
    borderRadius: 8,
    alignItems: "center",
    borderWidth: 1,
  },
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
  buttonText: {
    fontSize: 16,
    fontWeight: "600",
  },
  error: {
    fontSize: 14,
    textAlign: "center",
  },
  successTitle: {
    fontSize: 24,
    fontWeight: "700",
  },
  successSubtitle: {
    fontSize: 16,
    textAlign: "center",
  },
});
