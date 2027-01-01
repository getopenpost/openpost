import { View } from "react-native";

import { countLabel, metricNumber } from "@/components/analytics-results";
import { DitherFill } from "@/components/dither-fill";
import { useTone } from "@/components/icon-tile";
import { NativeText } from "@/components/native-text";
import { BodyText, Card, SectionHeader } from "@/components/ui";
import { useNativeTheme } from "@/theme";

/** One share of the clicks, in the colour links have everywhere. */
export function ClickBar({ share }: { share: number }) {
  const color = useTone("green");
  if (share <= 0) return null;
  return (
    <View
      style={{
        borderBottomEndRadius: 2,
        borderTopEndRadius: 2,
        height: 10,
        overflow: "hidden",
        width: `${Math.max(1, Math.min(1, share) * 100)}%`,
      }}
    >
      <DitherFill base={0.4} color={color} direction="right" />
    </View>
  );
}

/** Where the clicks came from, one measure to a card. */
export function ClickBars({
  rows,
  title,
}: {
  rows: readonly { key: string; label: string; clicks: number }[];
  title: string;
}) {
  const { colors, typography } = useNativeTheme().manifest;
  const most = Math.max(1, ...rows.map(({ clicks }) => clicks));
  return (
    <View>
      <SectionHeader label={title} />
      <Card style={{ gap: 14, padding: 15 }}>
        {rows.map(({ clicks, key, label }) => (
          <View
            key={key}
            accessible
            accessibilityLabel={`${label}, ${countLabel(clicks, "click")}`}
            style={{ gap: 5 }}
          >
            <View style={{ flexDirection: "row", gap: 8, justifyContent: "space-between" }}>
              <NativeText
                numberOfLines={1}
                style={[
                  typography.labelLarge,
                  { color: colors.onSurface, flexShrink: 1, fontSize: 14 },
                ]}
              >
                {label}
              </NativeText>
              <BodyText style={{ fontVariant: ["tabular-nums"] }}>{metricNumber(clicks)}</BodyText>
            </View>
            <ClickBar share={clicks / most} />
          </View>
        ))}
      </Card>
    </View>
  );
}
