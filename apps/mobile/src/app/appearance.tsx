import { Redirect, Stack } from "expo-router";
import { useState, useSyncExternalStore } from "react";
import { ScrollView, useWindowDimensions, View } from "react-native";

import { SchemePreview } from "@/components/menu/scheme-preview";
import { NativeText } from "@/components/native-text";
import { PressableSurface } from "@/components/pressable-row";
import { ThemeIcon } from "@/components/theme-icon";
import { BodyText, Screen } from "@/components/ui";
import {
  getToken,
  getWorkspaceId,
  subscribeToken,
  subscribeWorkspaceId,
} from "@/lib/api/token-store";
import { errorHaptic } from "@/lib/haptics";
import { getServer, subscribeServer } from "@/lib/server";
import {
  appearanceLayoutPresentation,
  getThemePreference,
  saveThemePreference,
  subscribeThemePreference,
  type NativeThemePreference,
  type NativeThemeScheme,
  useNativeTheme,
} from "@/theme";

const APPEARANCE_OPTIONS: readonly {
  value: NativeThemePreference;
  label: string;
  hint?: string;
  schemes: readonly NativeThemeScheme[];
}[] = [
  { value: "system", label: "System", hint: "Same as this device", schemes: ["light", "dark"] },
  { value: "light", label: "Light", schemes: ["light"] },
  { value: "dark", label: "Dark", schemes: ["dark"] },
];

export default function AppearanceScreen() {
  const preference = useSyncExternalStore(subscribeThemePreference, getThemePreference);
  const server = useSyncExternalStore(subscribeServer, getServer);
  const token = useSyncExternalStore(subscribeToken, getToken);
  const workspaceId = useSyncExternalStore(subscribeWorkspaceId, getWorkspaceId);
  const [pending, setPending] = useState<NativeThemePreference | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { colors, shape, spacing, typography } = useNativeTheme().manifest;
  const stacked = appearanceLayoutPresentation(useWindowDimensions().fontScale).stackContent;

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
          gap: spacing.large,
          paddingHorizontal: spacing.large,
          paddingTop: spacing.small,
          paddingBottom: spacing.extraLarge,
        }}
      >
        <View
          accessibilityLabel="Appearance"
          accessibilityRole="radiogroup"
          style={{ flexDirection: stacked ? "column" : "row", gap: 10 }}
        >
          {APPEARANCE_OPTIONS.map(({ hint, label, schemes, value }) => {
            const selected = (pending ?? preference) === value;
            return (
              <PressableSurface
                key={value}
                accessibilityHint={hint}
                accessibilityLabel={label}
                accessibilityRole="radio"
                accessibilityState={{ busy: pending === value, checked: preference === value }}
                containerStyle={stacked ? undefined : { flex: 1 }}
                haptic={selected ? "none" : "selection"}
                onPress={() => void chooseAppearance(value)}
                style={{ gap: 10, paddingBottom: 10 }}
              >
                <View
                  style={{
                    borderColor: selected ? colors.primary : colors.outline,
                    borderRadius: shape.medium,
                    borderWidth: 2,
                    overflow: "hidden",
                  }}
                >
                  <SchemePreview schemes={schemes} />
                </View>
                <View
                  style={{
                    alignItems: "center",
                    flexDirection: "row",
                    gap: 6,
                    justifyContent: "center",
                  }}
                >
                  <NativeText
                    style={[
                      typography.labelLarge,
                      { color: selected ? colors.onSurface : colors.onSurfaceVariant },
                    ]}
                  >
                    {label}
                  </NativeText>
                  {selected ? (
                    <ThemeIcon role="check" size={17} tintColor={colors.primary} />
                  ) : null}
                </View>
              </PressableSurface>
            );
          })}
        </View>
        {error ? (
          <BodyText accessibilityRole="alert" style={{ color: colors.error }}>
            {error}
          </BodyText>
        ) : null}
      </ScrollView>
    </Screen>
  );
}
