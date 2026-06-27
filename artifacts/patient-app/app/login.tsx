import { useState } from "react";
import {
  View,
  Text,
  TextInput,
  Pressable,
  StyleSheet,
  KeyboardAvoidingView,
  Platform,
  ActivityIndicator,
} from "react-native";
import { useRouter } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { useColors } from "@/hooks/useColors";
import { usePatientAuth } from "@/contexts/PatientAuthContext";
import { sendOtp, verifyOtp } from "@/lib/api";

export default function LoginScreen() {
  const colors = useColors();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { login } = usePatientAuth();

  const [phone, setPhone] = useState("");
  const [orgId, setOrgId] = useState("1");
  const [code, setCode] = useState("");
  const [step, setStep] = useState<"phone" | "otp">("phone");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [devCode, setDevCode] = useState<string | undefined>();

  async function handleSendOtp() {
    setError(null);
    const trimmed = phone.trim();
    if (trimmed.length < 10) {
      setError("Please enter a valid phone number (at least 10 digits)");
      return;
    }
    setLoading(true);
    try {
      const res = await sendOtp(trimmed, Number(orgId) || NaN);
      if (res.devCode) setDevCode(res.devCode);
      setStep("otp");
    } catch (e: any) {
      setError(e?.message || "Failed to send OTP");
    } finally {
      setLoading(false);
    }
  }

  async function handleVerifyOtp() {
    setError(null);
    if (code.length !== 6) {
      setError("Enter the 6-digit code");
      return;
    }
    setLoading(true);
    try {
      const parsedOrgId = Number(orgId) || NaN;
      const res = await verifyOtp(phone.trim(), parsedOrgId, code);
      if (res.token && res.expiresAt) {
        await login(res.token, res.expiresAt, res.patientId, res.orgId ?? parsedOrgId);
        router.replace("/");
      } else {
        setError("Invalid verification response");
      }
    } catch (e: any) {
      setError(e?.message || "Invalid or expired OTP");
    } finally {
      setLoading(false);
    }
  }

  return (
    <KeyboardAvoidingView
      behavior={Platform.OS === "ios" ? "padding" : "height"}
      style={[styles.container, { backgroundColor: colors.background, paddingTop: insets.top + 40 }]}
    >
      <View style={styles.content}>
        <Text style={[styles.title, { color: colors.foreground }]}>
          {step === "phone" ? "Welcome to HIMS" : "Verify your phone"}
        </Text>
        <Text style={[styles.subtitle, { color: colors.mutedForeground }]}>
          {step === "phone"
            ? "Enter your phone number to get started"
            : `We sent a 6-digit code to ${phone}`}
        </Text>

        {step === "phone" && (
          <>
            <TextInput
              style={[styles.input, { borderColor: colors.border, color: colors.foreground }]}
              placeholder="Phone number"
              placeholderTextColor={colors.mutedForeground}
              keyboardType="phone-pad"
              autoComplete="tel"
              value={phone}
              onChangeText={setPhone}
              maxLength={15}
            />
            <TextInput
              style={[styles.input, { borderColor: colors.border, color: colors.foreground }]}
              placeholder="Organization ID"
              placeholderTextColor={colors.mutedForeground}
              keyboardType="number-pad"
              value={orgId}
              onChangeText={setOrgId}
            />
          </>
        )}

        {step === "otp" && (
          <TextInput
            style={[styles.input, { borderColor: colors.border, color: colors.foreground }]}
            placeholder="6-digit code"
            placeholderTextColor={colors.mutedForeground}
            keyboardType="number-pad"
            value={code}
            onChangeText={setCode}
            maxLength={6}
            autoFocus
          />
        )}

        {error && (
          <Text style={[styles.error, { color: colors.destructive }]}>{error}</Text>
        )}

        {__DEV__ && devCode && (
          <Text style={[styles.devCode, { color: colors.mutedForeground }]}>
            Dev code: {devCode}
          </Text>
        )}

        <Pressable
          onPress={step === "phone" ? handleSendOtp : handleVerifyOtp}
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
              {step === "phone" ? "Send OTP" : "Verify"}
            </Text>
          )}
        </Pressable>

        {step === "otp" && (
          <Pressable onPress={() => { setStep("phone"); setCode(""); setError(null); }}>
            <Text style={[styles.link, { color: colors.primary }]}>Change phone number</Text>
          </Pressable>
        )}
      </View>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    paddingHorizontal: 24,
  },
  content: {
    gap: 16,
  },
  title: {
    fontSize: 28,
    fontWeight: "700",
    marginBottom: 4,
  },
  subtitle: {
    fontSize: 16,
    marginBottom: 16,
  },
  input: {
    height: 52,
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 16,
    fontSize: 16,
  },
  button: {
    height: 52,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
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
  devCode: {
    fontSize: 12,
    textAlign: "center",
  },
  link: {
    fontSize: 14,
    textAlign: "center",
    marginTop: 8,
  },
});
