import { Stack } from "expo-router";

export default function OpdBookingLayout() {
  return (
    <Stack screenOptions={{ headerBackTitle: "Back" }}>
      <Stack.Screen name="department" options={{ title: "Select Department" }} />
      <Stack.Screen name="doctor" options={{ title: "Select Doctor" }} />
      <Stack.Screen name="slots" options={{ title: "Select Slot" }} />
      <Stack.Screen name="confirm" options={{ title: "Confirm Booking" }} />
    </Stack>
  );
}
