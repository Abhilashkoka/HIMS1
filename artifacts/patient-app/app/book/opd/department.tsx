import { View, Text, Pressable, StyleSheet, ScrollView, ActivityIndicator } from "react-native";
import { useRouter } from "expo-router";
import { useQuery } from "@tanstack/react-query";

import { useColors } from "@/hooks/useColors";
import { usePatientAuth } from "@/contexts/PatientAuthContext";
import { fetchDepartments } from "@/lib/api";

export default function DepartmentScreen() {
  const colors = useColors();
  const router = useRouter();
  const { auth } = usePatientAuth();
  const orgId = auth.orgId ?? 1;

  const { data, isLoading } = useQuery({
    queryKey: ["departments", orgId],
    queryFn: () => fetchDepartments(orgId),
  });

  return (
    <ScrollView
      style={[styles.container, { backgroundColor: colors.background }]}
      contentContainerStyle={styles.content}
    >
      <Text style={[styles.heading, { color: colors.foreground }]}>
        Choose a Department
      </Text>

      {isLoading && <ActivityIndicator color={colors.primary} />}

      {data?.rows.map((dept) => (
        <Pressable
          key={dept.id}
          onPress={() =>
            router.push({
              pathname: "/book/opd/doctor",
              params: { departmentId: dept.id, departmentName: dept.name },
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
          <Text style={[styles.cardTitle, { color: colors.foreground }]}>{dept.name}</Text>
          {dept.description && (
            <Text style={[styles.cardSubtitle, { color: colors.mutedForeground }]}>
              {dept.description}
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
