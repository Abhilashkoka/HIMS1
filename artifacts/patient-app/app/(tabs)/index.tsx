import { View, Text, Pressable, StyleSheet, ScrollView, RefreshControl } from "react-native";
import { useCallback, useState } from "react";
import { useRouter } from "expo-router";
import { Feather } from "@expo/vector-icons";

import { useColors } from "@/hooks/useColors";
import { usePatientAuth } from "@/contexts/PatientAuthContext";
import { fetchUpcomingAppointments } from "@/lib/api";
import { useQuery } from "@tanstack/react-query";

export default function HomeScreen() {
  const colors = useColors();
  const router = useRouter();
  const { auth } = usePatientAuth();
  const [refreshing, setRefreshing] = useState(false);

  const { data, isLoading, refetch } = useQuery({
    queryKey: ["upcoming-appointments", auth.patientId],
    queryFn: () => fetchUpcomingAppointments(auth.token!),
    enabled: !!auth.token,
  });

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    await refetch();
    setRefreshing(false);
  }, [refetch]);

  const appointments = [...(data?.opd ?? []), ...(data?.vc ?? [])].sort((a, b) => {
    const da = new Date(a.appointmentDate + "T" + (a.slotStart ?? "00:00")).getTime();
    const db = new Date(b.appointmentDate + "T" + (b.slotStart ?? "00:00")).getTime();
    return da - db;
  });

  return (
    <ScrollView
      style={[styles.container, { backgroundColor: colors.background }]}
      contentContainerStyle={styles.content}
      refreshControl={
        <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.primary} />
      }
    >
      <Text style={[styles.greeting, { color: colors.foreground }]}>
        Upcoming Appointments
      </Text>

      {isLoading && (
        <Text style={[styles.empty, { color: colors.mutedForeground }]}>Loading...</Text>
      )}

      {!isLoading && appointments.length === 0 && (
        <View style={styles.emptyContainer}>
          <Text style={[styles.empty, { color: colors.mutedForeground }]}>
            No upcoming appointments
          </Text>
          <Pressable
            onPress={() => router.push("/book/opd/department")}
            style={({ pressed }) => [
              styles.cta,
              {
                backgroundColor: colors.primary,
                opacity: pressed ? 0.9 : 1,
              },
            ]}
          >
            <Text style={[styles.ctaText, { color: colors.primaryForeground }]}>
              Book an Appointment
            </Text>
          </Pressable>
        </View>
      )}

      {appointments.map((apt) => (
        <View
          key={`${apt.type}-${apt.id}`}
          style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}
        >
          <View style={styles.cardHeader}>
            <View
              style={[
                styles.badge,
                {
                  backgroundColor:
                    apt.type === "vc" ? "rgba(47,149,220,0.15)" : "rgba(16,185,129,0.15)",
                },
              ]}
            >
              <Text
                style={[
                  styles.badgeText,
                  { color: apt.type === "vc" ? colors.primary : "#059669" },
                ]}
              >
                {apt.type === "vc" ? "Video" : "OPD"}
              </Text>
            </View>
            <Text style={[styles.status, { color: colors.mutedForeground }]}>
              {apt.status}
            </Text>
          </View>

          <Text style={[styles.doctor, { color: colors.foreground }]}>
            {apt.doctorName ?? "Doctor"}
            {apt.doctorSpecialization ? ` • ${apt.doctorSpecialization}` : ""}
          </Text>

          <View style={styles.metaRow}>
            <Feather name="calendar" size={14} color={colors.mutedForeground} />
            <Text style={[styles.meta, { color: colors.mutedForeground }]}>
              {apt.appointmentDate} {apt.slotStart ? `• ${apt.slotStart}` : ""}
            </Text>
          </View>

          {apt.tokenNumber && (
            <View style={styles.metaRow}>
              <Feather name="hash" size={14} color={colors.mutedForeground} />
              <Text style={[styles.meta, { color: colors.mutedForeground }]}>
                Token #{apt.tokenNumber}
              </Text>
            </View>
          )}
        </View>
      ))}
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
  greeting: {
    fontSize: 24,
    fontWeight: "700",
    marginBottom: 4,
  },
  emptyContainer: {
    alignItems: "center",
    gap: 16,
    paddingVertical: 40,
  },
  empty: {
    fontSize: 16,
    textAlign: "center",
  },
  cta: {
    paddingVertical: 14,
    paddingHorizontal: 24,
    borderRadius: 8,
  },
  ctaText: {
    fontSize: 16,
    fontWeight: "600",
  },
  card: {
    padding: 16,
    borderRadius: 12,
    borderWidth: 1,
    gap: 8,
  },
  cardHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
  },
  badge: {
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 4,
  },
  badgeText: {
    fontSize: 12,
    fontWeight: "600",
    textTransform: "uppercase",
  },
  status: {
    fontSize: 12,
    textTransform: "capitalize",
  },
  doctor: {
    fontSize: 16,
    fontWeight: "600",
  },
  metaRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  meta: {
    fontSize: 13,
  },
});
