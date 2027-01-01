import { View } from "react-native";

import { RoleIcon, type IconRole } from "@/components/role-icon";
import { useNativeTheme, withAlpha } from "@/theme";

/** One subject keeps one tone everywhere, so a colour means the same thing on every screen. */
export type Tone = "accent" | "blue" | "green" | "violet" | "amber" | "danger" | "neutral";

/** A theme's own colour for a tone. Chart colours are checked to stay apart in every theme. */
export function useTone(tone: Tone): string {
  const { colors, decoration } = useNativeTheme().manifest;
  const [, blue, green, violet, amber] = decoration.celebration;
  const tones: Record<Tone, string | undefined> = {
    accent: colors.primary,
    amber,
    blue,
    danger: colors.error,
    green,
    neutral: colors.onSurfaceVariant,
    violet,
  };
  return tones[tone] ?? colors.primary;
}

export function IconTile({
  icon,
  size = 34,
  tone = "neutral",
}: {
  icon: IconRole;
  size?: number;
  tone?: Tone;
}) {
  const { shape } = useNativeTheme().manifest;
  const color = useTone(tone);
  return (
    <View
      accessible={false}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{
        alignItems: "center",
        backgroundColor: withAlpha(color, 0.18),
        borderRadius: Math.min(shape.small, size / 2),
        height: size,
        justifyContent: "center",
        width: size,
      }}
    >
      <RoleIcon role={icon} size={Math.round(size * 0.54)} tintColor={color} />
    </View>
  );
}
