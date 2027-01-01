import { View } from "react-native";

import { PlatformIcon } from "@/components/platform-icon";
import { platformKey, platformLabel } from "@/lib/format";
import { useNativeTheme } from "@/theme";

/** The networks a post goes to, as their own marks in one quiet row. */
export function NetworkMarks({
  color,
  platforms,
  size = 16,
}: {
  color?: string;
  /** Repeats are drawn once. */
  platforms: readonly string[];
  size?: number;
}) {
  const { colors } = useNativeTheme().manifest;
  const shown = [...new Set(platforms.filter(Boolean).map(platformKey))];
  if (!shown.length) return null;
  return (
    <View
      accessible
      accessibilityLabel={shown.map(platformLabel).join(", ")}
      style={{ alignItems: "center", flexDirection: "row", flexWrap: "wrap", gap: 10 }}
    >
      {shown.map((platform) => (
        <PlatformIcon
          key={platform}
          platform={platform}
          size={size}
          color={color ?? colors.onSurfaceVariant}
        />
      ))}
    </View>
  );
}
