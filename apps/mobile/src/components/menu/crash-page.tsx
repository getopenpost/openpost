import type { ErrorBoundaryProps } from "expo-router";
import { useState } from "react";
import {
  Appearance,
  Pressable,
  ScrollView,
  Text,
  View,
  type ColorSchemeName,
  type TextStyle,
} from "react-native";

import { getThemePreference, type NativeThemeManifest } from "@/theme";

import { manifestFor } from "./scheme-manifest";

interface Look {
  background: string;
  action: string;
  onAction: string;
  text: string;
  quiet: string;
  radius: number;
  titleFont: TextStyle;
  labelFont: TextStyle;
}

const PLAIN = {
  dark: { background: "#000000", action: "#ffffff", onAction: "#000000", text: "#ffffff" },
  light: { background: "#ffffff", action: "#000000", onAction: "#ffffff", text: "#000000" },
} as const;

function plainLook(scheme: "light" | "dark"): Look {
  return {
    ...PLAIN[scheme],
    labelFont: { fontWeight: "600" },
    quiet: "#808080",
    radius: 12,
    titleFont: { fontWeight: "700" },
  };
}

function themeLook({ actions, colors, shape, typography }: NativeThemeManifest): Look {
  const font = ({ fontFamily, fontWeight }: TextStyle): TextStyle => ({ fontFamily, fontWeight });
  return {
    action: actions.focal.container,
    background: colors.background,
    labelFont: font(typography.labelLarge),
    onAction: actions.focal.content,
    quiet: colors.onSurfaceVariant,
    radius: shape.medium,
    text: colors.onSurface,
    titleFont: font(typography.headlineLarge),
  };
}

/**
 * The providers are gone when this shows, and any of them may be what broke. So the theme is read
 * from what was kept, only once, and plain colours stand in when even that fails.
 */
function readLook(): Look {
  let scheme: ColorSchemeName | null | undefined = "light";
  try {
    scheme = Appearance.getColorScheme();
    const preference = getThemePreference();
    if (preference !== "system") scheme = preference;
    return themeLook(manifestFor(scheme === "dark" ? "dark" : "light"));
  } catch {
    return plainLook(scheme === "dark" ? "dark" : "light");
  }
}

/** Shown when a screen could not be drawn. Made of React Native's own parts only. */
export function CrashPage({ error, retry }: ErrorBoundaryProps) {
  const [look] = useState(readLook);
  return (
    <ScrollView
      style={{ backgroundColor: look.background, flex: 1 }}
      contentContainerStyle={{
        flexGrow: 1,
        gap: 12,
        justifyContent: "center",
        paddingHorizontal: 24,
        paddingVertical: 72,
      }}
    >
      <Text
        accessibilityRole="header"
        style={[look.titleFont, { color: look.text, fontSize: 30, marginBottom: 20 }]}
      >
        This screen stopped working.
      </Text>
      <Pressable
        accessibilityRole="button"
        onPress={() => void retry()}
        style={({ pressed }) => ({
          alignItems: "center",
          backgroundColor: look.action,
          borderRadius: look.radius,
          justifyContent: "center",
          minHeight: 48,
          opacity: pressed ? 0.7 : 1,
          padding: 12,
        })}
      >
        <Text style={[look.labelFont, { color: look.onAction, fontSize: 16 }]}>Try again</Text>
      </Pressable>
      {__DEV__ ? (
        <View style={{ marginTop: 24 }}>
          <Text selectable style={{ color: look.quiet, fontSize: 12 }}>
            {String(error?.stack ?? error).slice(0, 400)}
          </Text>
        </View>
      ) : null}
    </ScrollView>
  );
}
