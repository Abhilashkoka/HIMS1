import { View, Text, Pressable, StyleSheet, ScrollView } from "react-native";
import { useRouter } from "expo-router";

import { useColors } from "@/hooks/useColors";

export default function BookTab() {
  const colors = useColors();
  const router = useRouter();

  return (
    <ScrollView
      style={[styles.container, { backgroundColor: colors.background }]}
      contentContainerStyle={styles.content}
    >
      <Text style={[styles.heading, { color: colors.foreground }]}>Book an Appointment</Text>

      <Pressable
        onPress={() => router.push("/book/opd/department")}
        style={({ pressed }) => [
          styles.card,
          {
            backgroundColor: colors.card,
            opacity: pressed ? 0.9 : 1,
          },
        ]}
      >
        <Text style={[styles.cardTitle, { color: colors.foreground }]}>OPD Appointment</Text>
        <Text style={[styles.cardSubtitle, { color: colors.mutedForeground }]}>
          Visit the hospital for an in-person consultation
        </Text>
      </Pressable>

      <Pressable
        onPress={() => router.push("/book/vc")}
        style={({ pressed }) => [
          styles.card,
          {
            backgroundColor: colors.card,
            opacity: pressed ? 0.9 : 1,
          },
        ]}
      >
        <Text style={[styles.cardTitle, { color: colors.foreground }]}>Video Consultation</Text>
        <Text style={[styles.cardSubtitle, { color: colors.mutedForeground }]}>
          Consult with a doctor remotely via video call
        </Text>
      </Pressable>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  content: {
    padding: 20,
    gap: 16,
  },
  heading: {
    fontSize: 24,
    fontWeight: "700",
    marginBottom: 8,
  },
  card: {
    padding: 20,
    borderRadius: 12,
    gap: 4,
  },
  cardTitle: {
    fontSize: 18,
    fontWeight: "600",
  },
  cardSubtitle: {
    fontSize: 14,
  },
});
