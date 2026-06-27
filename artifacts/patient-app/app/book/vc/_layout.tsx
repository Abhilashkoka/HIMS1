import { Stack } from "expo-router";

export default function VcBookingLayout() {
  return (
    <Stack screenOptions={{ headerBackTitle: "Back" }}>
      <Stack.Screen name="index" options={{ title: "Select Doctor" }} />
      <Stack.Screen name="slots" options={{ title: "Select Slot" }} />
      <Stack.Screen name="confirm" options={{ title: "Confirm Booking" }} />
    </Stack>
  );
}
