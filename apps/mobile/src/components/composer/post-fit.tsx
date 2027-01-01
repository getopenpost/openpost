import { View } from "react-native";

import { NativeText } from "@/components/native-text";
import { PlatformIcon } from "@/components/platform-icon";
import { PressableSurface } from "@/components/pressable-row";
import type { TextRoom } from "@/lib/composer/composer-state";
import { platformLabel } from "@/lib/format";
import { useNativeTheme } from "@/theme";

export type PostProblem = {
  accountId: string;
  platform: string;
  text: string;
  /** The account itself has to be connected again, which happens on the web. */
  reconnect: boolean;
};

/** Where space runs out first, and the first thing in the way. The chips mark the others. */
export function PostFit({
  more,
  onProblem,
  problem,
  rooms,
}: {
  /** Problems on other accounts, besides the one shown. */
  more: number;
  onProblem: (problem: PostProblem) => void;
  problem?: PostProblem;
  rooms: readonly TextRoom[];
}) {
  const { colors, spacing, typography } = useNativeTheme().manifest;
  if (!rooms.length && !problem) return null;
  const text = [typography.bodyMedium, { fontVariant: ["tabular-nums" as const] }];
  return (
    <View style={{ gap: spacing.extraSmall }}>
      {rooms.length ? (
        <View style={{ columnGap: 16, flexDirection: "row", flexWrap: "wrap", rowGap: 4 }}>
          {rooms.map(({ accountId, left, platform }) => (
            <View
              key={accountId}
              accessible
              accessibilityLabel={`${platformLabel(platform)}, ${Math.abs(left)} characters ${left < 0 ? "over" : "left"}`}
              style={{ alignItems: "center", flexDirection: "row", gap: 6 }}
            >
              <PlatformIcon platform={platform} size={15} color={colors.onSurfaceVariant} />
              <NativeText
                style={[...text, { color: left < 0 ? colors.error : colors.onSurfaceVariant }]}
              >
                <NativeText
                  style={[
                    typography.labelLarge,
                    { color: left < 0 ? colors.error : colors.onSurface },
                  ]}
                >
                  {Math.abs(left).toLocaleString("en")}
                </NativeText>
                {left < 0 ? " over" : " left"}
              </NativeText>
            </View>
          ))}
        </View>
      ) : null}
      {problem ? (
        <PressableSurface
          accessibilityLabel={`${platformLabel(problem.platform)}: ${problem.text}`}
          accessibilityLiveRegion="polite"
          onPress={() => onProblem(problem)}
          style={{ alignItems: "center", flexDirection: "row", gap: 8, minHeight: 44 }}
        >
          <PlatformIcon platform={problem.platform} size={15} color={colors.error} />
          <NativeText
            numberOfLines={3}
            style={[typography.labelLarge, { color: colors.error, flex: 1 }]}
          >
            {problem.text}
            {more > 0 ? (
              <NativeText style={[typography.bodyMedium, { color: colors.onSurfaceVariant }]}>
                {`  and ${more} more`}
              </NativeText>
            ) : null}
          </NativeText>
        </PressableSurface>
      ) : null}
    </View>
  );
}
