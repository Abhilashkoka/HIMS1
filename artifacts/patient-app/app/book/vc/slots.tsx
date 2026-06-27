import { View, Text, Pressable, StyleSheet, ScrollView, ActivityIndicator } from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

import { useColors } from "@/hooks/useColors";
import { usePatientAuth } from "@/contexts/PatientAuthContext";
import { fetchVcSlots } from "@/lib/api";

function getToday(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function addDays(dateStr: string, days: number): string {
  const d = new Date(dateStr + "T00:00:00");
  d.setDate(d.getDate() + days);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function formatTime(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

export default function VcSlotsScreen() {
  const colors = useColors();
  const router = useRouter();
  const { doctorId, doctorName } = useLocalSearchParams<{
    doctorId: string;
    doctorName: string;
  }>();
  const { auth } = usePatientAuth();
  const [selectedDate, setSelectedDate] = useState(getToday());

  const { data, isLoading } = useQuery({
    queryKey: ["vc-slots", doctorId, selectedDate],
    queryFn: () => fetchVcSlots(auth.token!, Number(doctorId), selectedDate),
    enabled: !!auth.token,
  });

  const dates = Array.from({ length: 7 }, (_, i) => addDays(getToday(), i));

  return (
    <ScrollView style={[styles.container, { backgroundColor: colors.background }]}>
      <Text style={[styles.heading, { color: colors.foreground }]}>
        {doctorName || "Video Consultation"}
      </Text>

      {/* Date picker */}
      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.dateStrip}>
        {dates.map((d) => {
          const active = d === selectedDate;
          const dayLabel = new Date(d + "T00:00:00").toLocaleDateString(undefined, { weekday: "short" });
          return (
            <Pressable
              key={d}
              onPress={() => setSelectedDate(d)}
              style={[
                styles.dateChip,
                {
                  backgroundColor: active ? colors.primary : colors.card,
                  borderColor: colors.border,
                },
              ]}
            >
              <Text style={{ color: active ? colors.primaryForeground : colors.foreground, fontWeight: "700" }}>
                {dayLabel}
              </Text>
              <Text style={{ color: active ? colors.primaryForeground : colors.mutedForeground, fontSize: 12 }}>
                {d.slice(5)}
              </Text>
            </Pressable>
          );
        })}
      </ScrollView>

      {isLoading && <ActivityIndicator color={colors.primary} style={styles.loader} />}

      {data?.slots.length === 0 && !isLoading && (
        <Text style={[styles.empty, { color: colors.mutedForeground }]}>
          No slots available for this date.
        </Text>
      )}

      {data?.slots.map((slot: any) => (
        <Pressable
          key={slot.id}
          onPress={() =>
            router.push({
              pathname: "/book/vc/confirm",
              params: {
                doctorId,
                doctorName,
                slotId: String(slot.id),
                slotDate: slot.slotDate,
                startAt: slot.startAt,
                endAt: slot.endAt,
                feeAmount: slot.feeAmount ?? "0",
                currency: slot.currency,
              },
            })
          }
          style={({ pressed }) => [
            styles.card,
            {
              backgroundColor: colors.card,
              borderColor: colors.border,
              opacity: pressed ? 0.9 : 1,
            },
          ]}
        >
          <Text style={[styles.time, { color: colors.foreground }]}>
            {formatTime(slot.startAt)} — {formatTime(slot.endAt)}
          </Text>
          <Text style={[styles.fee, { color: colors.primary }]}>
            {slot.feeAmount ? `₹${Number(slot.feeAmount).toFixed(2)}` : "Free"}
          </Text>
          <Text style={[styles.duration, { color: colors.mutedForeground }]}>
            {slot.durationMins} min
          </Text>
        </Pressable>
      ))}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, padding: 20 },
  heading: { fontSize: 22, fontWeight: "700", marginBottom: 16 },
  dateStrip: { flexDirection: "row", marginBottom: 16 },
  dateChip: {
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 10,
    borderWidth: 1,
    marginRight: 8,
    alignItems: "center",
    minWidth: 64,
  },
  loader: { marginTop: 40 },
  empty: { textAlign: "center", marginTop: 40, fontSize: 14 },
  card: {
    padding: 16,
    borderRadius: 12,
    borderWidth: 1,
    marginBottom: 12,
  },
  time: { fontSize: 17, fontWeight: "600" },
  fee: { fontSize: 16, fontWeight: "700", marginTop: 4 },
  duration: { fontSize: 13, marginTop: 2 },
});
