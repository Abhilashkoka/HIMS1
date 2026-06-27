import { Stack } from "expo-router";

export default function BookLayout() {
  return (
    <Stack screenOptions={{ headerBackTitle: "Back" }}>
      <Stack.Screen name="opd" options={{ headerShown: false }} />
      <Stack.Screen name="vc" options={{ headerShown: false }} />
    </Stack>
  );
}
