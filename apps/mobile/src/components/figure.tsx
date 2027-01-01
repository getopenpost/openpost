import { View } from "react-native";

import { NativeText } from "@/components/native-text";
import { ThemeIcon } from "@/components/theme-icon";
import { useNativeTheme } from "@/theme";

const FIGURE_SIZES = { small: 25, medium: 42, large: 54, huge: 180 } as const;

/** A number or a time as the largest thing on its card, in figures that do not shift width. */
export function Figure({
  accessibilityLabel,
  color,
  size = "medium",
  unit,
  value,
}: {
  accessibilityLabel?: string;
  color?: string;
  size?: keyof typeof FIGURE_SIZES;
  /** Small words after the number, such as "of 6 sent". */
  unit?: string;
  value: string;
}) {
  const { colors, typography } = useNativeTheme().manifest;
  const { displayLarge } = typography;
  const fontSize = FIGURE_SIZES[size];
  const ratio = fontSize / displayLarge.fontSize;
  return (
    <NativeText
      accessibilityLabel={accessibilityLabel}
      adjustsFontSizeToFit
      // Already several times the size of the words around it.
      maxFontSizeMultiplier={size === "small" ? 1.6 : 1.25}
      minimumFontScale={0.5}
      numberOfLines={1}
      style={[
        displayLarge,
        {
          color: color ?? colors.onSurface,
          fontSize,
          fontVariant: ["tabular-nums"],
          letterSpacing: displayLarge.letterSpacing * ratio,
          lineHeight: Math.ceil(fontSize * 1.12),
        },
      ]}
    >
      {value}
      {unit ? (
        <NativeText
          style={[typography.bodyLarge, { color: color ?? colors.onSurfaceVariant, fontSize: 16 }]}
        >
          {`  ${unit}`}
        </NativeText>
      ) : null}
    </NativeText>
  );
}

/** How a number moved against the period before. Says nothing when there is nothing to compare. */
export function Trend({ change }: { change: number | null | undefined }) {
  const { colors, typography } = useNativeTheme().manifest;
  if (change === null || change === undefined || !Number.isFinite(change)) return null;
  const percent = Math.round(Math.abs(change) * 100);
  const flat = percent === 0;
  const up = change > 0;
  const color = flat ? colors.onSurfaceVariant : up ? colors.status.published : colors.error;
  return (
    <View
      accessible
      accessibilityLabel={flat ? "No change" : `${up ? "Up" : "Down"} ${percent}%`}
      style={{ alignItems: "center", flexDirection: "row", gap: 4 }}
    >
      {flat ? null : <ThemeIcon role={up ? "trendUp" : "trendDown"} size={17} tintColor={color} />}
      <NativeText
        maxFontSizeMultiplier={1.5}
        style={[typography.labelLarge, { color, fontSize: 14, fontVariant: ["tabular-nums"] }]}
      >
        {percent}%
      </NativeText>
    </View>
  );
}
