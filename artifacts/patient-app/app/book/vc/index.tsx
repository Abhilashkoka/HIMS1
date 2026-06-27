import { View, Text, Pressable, StyleSheet, ScrollView, ActivityIndicator } from "react-native";
import { useRouter } from "expo-router";
import { useQuery } from "@tanstack/react-query";

import { useColors } from "@/hooks/useColors";
import { usePatientAuth } from "@/contexts/PatientAuthContext";
import { fetchDoctors } from "@/lib/api";

export default function VcDoctorScreen() {
  const colors = useColors();
  const router = useRouter();
  const { auth } = usePatientAuth();
  const orgId = auth.orgId ?? 1;

  const { data, isLoading } = useQuery({
    queryKey: ["vc-doctors", orgId],
    queryFn: () => fetchDoctors(orgId),
  });

  return (
    <ScrollView style={[styles.container, { backgroundColor: colors.background }]}>
      <Text style={[styles.heading, { color: colors.foreground }]}>
        Select Doctor
      </Text>
      <Text style={[styles.subtitle, { color: colors.mutedForeground }]}>
        Choose a doctor for your video consultation
      </Text>

      {isLoading && <ActivityIndicator color={colors.primary} style={styles.loader} />}

      {data?.rows.map((doctor: any) => (
        <Pressable
          key={doctor.id}
          onPress={() =>
            router.push({
              pathname: "/book/vc/slots",
              params: {
                doctorId: String(doctor.id),
                doctorName: `${doctor.firstName || ""} ${doctor.lastName || ""}`.trim() || "Doctor",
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
          <Text style={[styles.name, { color: colors.foreground }]}>
            {doctor.firstName || ""} {doctor.lastName || ""}
          </Text>
          {doctor.specialization && (
            <Text style={[styles.meta, { color: colors.mutedForeground }]}>
              {doctor.specialization}
            </Text>
          )}
          {doctor.departmentName && (
            <Text style={[styles.meta, { color: colors.mutedForeground }]}>
              {doctor.departmentName}
            </Text>
          )}
        </Pressable>
      ))}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, padding: 20 },
  heading: { fontSize: 24, fontWeight: "700", marginBottom: 4 },
  subtitle: { fontSize: 14, marginBottom: 20 },
  loader: { marginTop: 40 },
  card: {
    padding: 16,
    borderRadius: 12,
    borderWidth: 1,
    marginBottom: 12,
  },
  name: { fontSize: 17, fontWeight: "600" },
  meta: { fontSize: 14, marginTop: 2 },
});
