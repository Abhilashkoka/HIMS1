import { View, Text, Pressable, StyleSheet, ScrollView, ActivityIndicator, Linking } from "react-native";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

import { useColors } from "@/hooks/useColors";
import { usePatientAuth } from "@/contexts/PatientAuthContext";
import { fetchVcPlans, subscribeVc, fetchMyVcSubscription, createPatientPaymentIntent } from "@/lib/api";
import * as WebBrowser from "expo-web-browser";

export default function VcBookingScreen() {
  const colors = useColors();
  const { auth } = usePatientAuth();
  const [subscribing, setSubscribing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const plansQuery = useQuery({
    queryKey: ["vc-plans"],
    queryFn: () => fetchVcPlans(auth.token!),
    enabled: !!auth.token,
  });

  const mySubQuery = useQuery({
    queryKey: ["vc-my-sub"],
    queryFn: () => fetchMyVcSubscription(auth.token!),
    enabled: !!auth.token,
  });

  async function handleSubscribe(planId: number, feePaise: number) {
    setError(null);
    setSubscribing(true);
    try {
      // For paid plans, create a payment intent first
      if (feePaise > 0) {
        const intent = await createPatientPaymentIntent(auth.token!, {
          amount: feePaise,
          description: "Video Consultation Subscription",
        });
        if (intent.checkoutUrl) {
          await WebBrowser.openBrowserAsync(intent.checkoutUrl);
          return;
        }
      }

      // Free plan or no checkout URL — direct subscribe
      await subscribeVc(auth.token!, {
        planId,
      });
      mySubQuery.refetch();
    } catch (e: any) {
      setError(e?.message || "Subscription failed");
    } finally {
      setSubscribing(false);
    }
  }

  const hasActiveSub = mySubQuery.data?.subscription;

  return (
    <ScrollView
      style={[styles.container, { backgroundColor: colors.background }]}
      contentContainerStyle={styles.content}
    >
      <Text style={[styles.heading, { color: colors.foreground }]}>
        Video Consultation
      </Text>

      {hasActiveSub && (
        <View style={[styles.banner, { backgroundColor: "rgba(16,185,129,0.1)" }]}>
          <Text style={{ color: "#059669", fontWeight: "600" }}>
            You have an active subscription
          </Text>
        </View>
      )}

      {plansQuery.isLoading && <ActivityIndicator color={colors.primary} />}

      {plansQuery.data?.rows.map((plan: any) => (
        <View
          key={plan.id}
          style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}
        >
          <Text style={[styles.planName, { color: colors.foreground }]}>{plan.name}</Text>
          <Text style={[styles.planPrice, { color: colors.primary }]}>
            {plan.feeAmount ? `₹${(plan.feeAmount / 100).toFixed(2)}` : "Free"}
            {plan.billingCycle ? ` / ${plan.billingCycle}` : ""}
          </Text>
          {plan.description && (
            <Text style={[styles.planDesc, { color: colors.mutedForeground }]}>
              {plan.description}
            </Text>
          )}
          <Pressable
            onPress={() => handleSubscribe(plan.id, plan.feeAmount || 0)}
            disabled={subscribing || hasActiveSub}
            style={({ pressed }) => [
              styles.subscribeButton,
              {
                backgroundColor: colors.primary,
                opacity: pressed || subscribing || hasActiveSub ? 0.7 : 1,
              },
            ]}
          >
            <Text style={[styles.buttonText, { color: colors.primaryForeground }]}>
              {hasActiveSub ? "Already Subscribed" : subscribing ? "Processing..." : "Subscribe"}
            </Text>
          </Pressable>
        </View>
      ))}

      {error && <Text style={[styles.error, { color: colors.destructive }]}>{error}</Text>}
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
    marginBottom: 4,
  },
  banner: {
    padding: 12,
    borderRadius: 8,
    alignItems: "center",
  },
  card: {
    padding: 16,
    borderRadius: 12,
    borderWidth: 1,
    gap: 8,
  },
  planName: {
    fontSize: 18,
    fontWeight: "600",
  },
  planPrice: {
    fontSize: 20,
    fontWeight: "700",
  },
  planDesc: {
    fontSize: 14,
  },
  subscribeButton: {
    paddingVertical: 12,
    borderRadius: 8,
    alignItems: "center",
    marginTop: 4,
  },
  buttonText: {
    fontSize: 16,
    fontWeight: "600",
  },
  error: {
    fontSize: 14,
    textAlign: "center",
  },
});
