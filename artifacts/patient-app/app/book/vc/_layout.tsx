import { Stack } from "expo-router";

export default function VcBookingLayout() {
  return (
    <Stack screenOptions={{ headerBackTitle: "Back" }}>
      <Stack.Screen name="index" options={{ title: "Video Consultation" }} />
    </Stack>
  );
}
