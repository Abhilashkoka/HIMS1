import { View, Text, Pressable, StyleSheet, ScrollView, ActivityIndicator } from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useQuery } from "@tanstack/react-query";

import { useColors } from "@/hooks/useColors";
import { usePatientAuth } from "@/contexts/PatientAuthContext";
import { fetchDoctors } from "@/lib/api";

export default function DoctorScreen() {
  const colors = useColors();
  const router = useRouter();
  const { departmentId, departmentName } = useLocalSearchParams<{ departmentId: string; departmentName: string }>();
  const { auth } = usePatientAuth();
  const orgId = auth.orgId ?? 1;

  const { data, isLoading } = useQuery({
    queryKey: ["doctors", orgId, departmentId],
    queryFn: () => fetchDoctors(orgId, Number(departmentId)),
  });

  return (
    <ScrollView
      style={[styles.container, { backgroundColor: colors.background }]}
      contentContainerStyle={styles.content}
    >
      <Text style={[styles.heading, { color: colors.foreground }]}>
        {departmentName ? `${departmentName} — ` : ""}Doctors
      </Text>

      {isLoading && <ActivityIndicator color={colors.primary} />}

      {data?.rows.map((doc) => (
        <Pressable
          key={doc.id}
          onPress={() =>
            router.push({
              pathname: "/book/opd/slots",
              params: {
                doctorId: doc.id,
                doctorName: `${doc.firstName ?? ""} ${doc.lastName ?? ""}`.trim(),
                departmentId,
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
            {doc.firstName} {doc.lastName}
          </Text>
          {doc.specialization && (
            <Text style={[styles.cardSubtitle, { color: colors.mutedForeground }]}>
              {doc.specialization}
            </Text>
          )}
        </Pressable>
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
  heading: {
    fontSize: 20,
    fontWeight: "700",
    marginBottom: 8,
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
});
