import { Redirect, Stack } from "expo-router";
import { useState, useSyncExternalStore } from "react";
import { ScrollView } from "react-native";

import { BodyText, Screen } from "@/components/ui";
import { RadioRow, RowGroup } from "@/components/pressable-row";
import {
  getToken,
  getWorkspaceId,
  subscribeToken,
  subscribeWorkspaceId,
} from "@/lib/api/token-store";
import { errorHaptic } from "@/lib/haptics";
import { getServer, subscribeServer } from "@/lib/server";
import {
  getThemePreference,
  saveThemePreference,
  subscribeThemePreference,
  type NativeThemePreference,
  useNativeTheme,
} from "@/theme";

const APPEARANCE_OPTIONS: readonly { value: NativeThemePreference; label: string }[] = [
  { value: "system", label: "Same as this device" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
];

export default function AppearanceScreen() {
  const preference = useSyncExternalStore(subscribeThemePreference, getThemePreference);
  const server = useSyncExternalStore(subscribeServer, getServer);
  const token = useSyncExternalStore(subscribeToken, getToken);
  const workspaceId = useSyncExternalStore(subscribeWorkspaceId, getWorkspaceId);
  const [pending, setPending] = useState<NativeThemePreference | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { colors, spacing } = useNativeTheme().manifest;

  async function chooseAppearance(value: NativeThemePreference) {
    if (value === preference || pending) return;
    setError(null);
    setPending(value);
    try {
      await saveThemePreference(value);
    } catch {
      setError("Could not save your appearance. Try again.");
      void errorHaptic();
    } finally {
      setPending(null);
    }
  }

  if (!server || !token || !workspaceId) return <Redirect href="/" />;

  return (
    <Screen safeTop={false}>
      <Stack.Screen options={{ title: "Appearance", headerShown: true }} />
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={{
          gap: spacing.small,
          paddingHorizontal: spacing.large,
          paddingTop: spacing.small,
          paddingBottom: spacing.extraLarge,
        }}
      >
        <RowGroup accessibilityLabel="Appearance" accessibilityRole="radiogroup">
          {APPEARANCE_OPTIONS.map((option) => (
            <RadioRow
              key={option.value}
              title={option.label}
              selected={preference === option.value}
              busy={pending === option.value}
              onPress={() => void chooseAppearance(option.value)}
            />
          ))}
        </RowGroup>
        {error ? (
          <BodyText accessibilityRole="alert" style={{ color: colors.error }}>
            {error}
          </BodyText>
        ) : null}
      </ScrollView>
    </Screen>
  );
}
