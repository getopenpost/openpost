import { Stack } from "expo-router";
import { useState, useSyncExternalStore } from "react";
import { ScrollView, View } from "react-native";
import { BodyText, Screen, SectionHeader } from "@/components/ui";
import { RadioRow, RowGroup } from "@/components/pressable-row";
import { errorHaptic } from "@/lib/haptics";
import { nativeTelemetry } from "@/lib/telemetry";
import { getServer, subscribeServer } from "@/lib/server";
import { useNativeTheme } from "@/theme";

export default function PrivacyScreen() {
  const server = useSyncExternalStore(subscribeServer, getServer);
  const { colors, spacing } = useNativeTheme().manifest;
  const choice = useSyncExternalStore(nativeTelemetry.subscribe, nativeTelemetry.getChoice);
  const available = useSyncExternalStore(nativeTelemetry.subscribe, nativeTelemetry.isAvailable);
  const [pending, setPending] = useState<"allow" | "off" | null>(null);
  const [error, setError] = useState<string | null>(null);
  async function choose(next: "allow" | "off") {
    if (pending) return;
    setPending(next);
    setError(null);
    try {
      await nativeTelemetry.choose(next, server?.baseUrl ?? null);
    } catch {
      setError("Could not update analytics. Try again.");
      void errorHaptic();
    } finally {
      setPending(null);
    }
  }
  return (
    <Screen safeTop={false}>
      <Stack.Screen
        options={{
          title: "Privacy",
          headerShown: true,
        }}
      />
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={{
          paddingHorizontal: spacing.large,
          paddingTop: spacing.small,
          paddingBottom: spacing.extraLarge,
        }}
      >
        <View style={{ gap: spacing.medium }}>
          <SectionHeader label="App analytics" />
          <BodyText>
            Share screen visits, selected actions and technical errors with the analytics service
            for this server. Post text, media and session recordings stay out of analytics.
          </BodyText>
          <BodyText>
            This choice applies to this server on this device. Analytics stays off until you allow
            it.
          </BodyText>
          {!available ? (
            <BodyText>This server is not currently providing app analytics.</BodyText>
          ) : null}
          <RowGroup accessibilityLabel="App analytics" accessibilityRole="radiogroup">
            <RadioRow
              title="Decline"
              selected={!pending && choice === "off"}
              busy={pending === "off"}
              onPress={() => void choose("off")}
            />
            <RadioRow
              title="Allow analytics"
              selected={!pending && choice === "allow"}
              busy={pending === "allow"}
              disabled={!available}
              onPress={() => void choose("allow")}
            />
          </RowGroup>
          {error ? (
            <BodyText accessibilityRole="alert" style={{ color: colors.error }}>
              {error}
            </BodyText>
          ) : null}
        </View>
      </ScrollView>
    </Screen>
  );
}
