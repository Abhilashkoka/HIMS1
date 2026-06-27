import { View, Text, Pressable, StyleSheet, ScrollView, ActivityIndicator } from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

import { useColors } from "@/hooks/useColors";
import { usePatientAuth } from "@/contexts/PatientAuthContext";
import { fetchSlots } from "@/lib/api";

function getToday(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function addDays(dateStr: string, days: number): string {
  const d = new Date(dateStr + "T00:00:00");
  d.setDate(d.getDate() + days);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export default function SlotsScreen() {
  const colors = useColors();
  const router = useRouter();
  const { doctorId, doctorName, departmentId } = useLocalSearchParams<{
    doctorId: string;
    doctorName: string;
    departmentId: string;
  }>();
  const { auth } = usePatientAuth();
  const [selectedDate, setSelectedDate] = useState(getToday());

  if (!auth.orgId) {
    return (
      <View style={[styles.center, { backgroundColor: colors.background }]}>
        <Text style={[styles.errorTitle, { color: colors.destructive }]}>Organization not set</Text>
        <Text style={[styles.errorSubtitle, { color: colors.mutedForeground }]}>
          Please log out and sign in again.
        </Text>
      </View>
    );
  }

  const { data, isLoading } = useQuery({
    queryKey: ["slots", auth.orgId, doctorId, selectedDate],
    queryFn: () => fetchSlots(auth.orgId!, Number(doctorId), selectedDate),
  });

  const dates = Array.from({ length: 7 }, (_, i) => addDays(getToday(), i));

  return (
    <ScrollView
      style={[styles.container, { backgroundColor: colors.background }]}
      contentContainerStyle={styles.content}
    >
      <Text style={[styles.heading, { color: colors.foreground }]}>
        {doctorName}
      </Text>

      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.dateRow}>
        {dates.map((d) => (
          <Pressable
            key={d}
            onPress={() => setSelectedDate(d)}
            style={[
              styles.dateChip,
              {
                backgroundColor: d === selectedDate ? colors.primary : colors.card,
                borderColor: colors.border,
              },
            ]}
          >
            <Text
              style={[
                styles.dateChipText,
                { color: d === selectedDate ? colors.primaryForeground : colors.foreground },
              ]}
            >
              {d.slice(5)}
            </Text>
          </Pressable>
        ))}
      </ScrollView>

      {isLoading && <ActivityIndicator color={colors.primary} style={{ marginTop: 20 }} />}

      {data?.slots.map((slot) => (
        <Pressable
          key={slot.start}
          onPress={() =>
            router.push({
              pathname: "/book/opd/confirm",
              params: {
                doctorId,
                doctorName,
                departmentId,
                date: selectedDate,
                slotStart: slot.start,
                slotEnd: slot.end,
              },
            })
          }
          style={({ pressed }) => [
            styles.card,
            {
              backgroundColor: colors.card,
              opacity: pressed ? 0.9 : 1,
            },
          ]}
        >
          <Text style={[styles.cardTitle, { color: colors.foreground }]}>
            {slot.start} — {slot.end}
          </Text>
          <Text style={[styles.cardSubtitle, { color: colors.mutedForeground }]}>
            {slot.available} of {slot.maxPatients} available
          </Text>
        </Pressable>
      ))}

      {!isLoading && (data?.slots.length ?? 0) === 0 && (
        <Text style={[styles.empty, { color: colors.mutedForeground }]}>
          No slots available on {selectedDate}
        </Text>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  content: {
    padding: 20,
    gap: 12,
  },
  heading: {
    fontSize: 20,
    fontWeight: "700",
    marginBottom: 8,
  },
  dateRow: {
    flexDirection: "row",
    marginBottom: 8,
  },
  dateChip: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 8,
    marginRight: 8,
    borderWidth: 1,
  },
  dateChipText: {
    fontSize: 14,
    fontWeight: "600",
  },
  center: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
    padding: 24,
    gap: 8,
  },
  errorTitle: {
    fontSize: 18,
    fontWeight: "700",
  },
  errorSubtitle: {
    fontSize: 14,
    textAlign: "center",
  },
  card: {
    padding: 16,
    borderRadius: 12,
    gap: 4,
  },
  cardTitle: {
    fontSize: 16,
    fontWeight: "600",
  },
  cardSubtitle: {
    fontSize: 14,
  },
  empty: {
    fontSize: 16,
    textAlign: "center",
    marginTop: 20,
  },
});
