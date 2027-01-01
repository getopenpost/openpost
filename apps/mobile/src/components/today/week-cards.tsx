import type { Today } from "@openpost/query-catalog";
import { router } from "expo-router";
import type { ReactNode } from "react";
import { useWindowDimensions, View, type StyleProp, type ViewStyle } from "react-native";

import { metricNumber } from "@/components/analytics-results";
import { DitherFill } from "@/components/dither-fill";
import { Figure, Trend } from "@/components/figure";
import { IconTile, useTone } from "@/components/icon-tile";
import { NativeText } from "@/components/native-text";
import { PressableSurface } from "@/components/pressable-row";
import { ThemeIcon } from "@/components/theme-icon";
import { Card } from "@/components/ui";
import { changeShare, weekDots, type WeekDot } from "@/lib/today-view";
import { appearanceLayoutPresentation, cardPresentation, useNativeTheme } from "@/theme";

/** Both cards and their placeholders are this tall, so the page below never moves. */
export const WEEK_CARD_HEIGHT = 188;
const BARS_HEIGHT = 54;
const DOT = 18;
const PADDING = 15;
/** Below this width a card has no room for its icon beside the label and the change. */
const NARROW_SCREEN = 360;
const EQUAL: ViewStyle = { flex: 1, flexBasis: 0, minWidth: 0 };

export function WeekCards({ week, today }: { week: Today["week"]; today: Today }) {
  const stacked = appearanceLayoutPresentation(useWindowDimensions().fontScale).stackContent;
  const measured = week.reached;
  const box: ViewStyle = { minHeight: WEEK_CARD_HEIGHT, padding: PADDING };
  return (
    <View style={{ flexDirection: stacked ? "column" : "row", gap: 12 }}>
      {measured ? <SeenCard reached={measured} style={box} grow={!stacked} /> : null}
      <View style={stacked ? undefined : EQUAL}>
        <SentCard today={today} style={box} />
      </View>
    </View>
  );
}

function CardTop({
  children,
  label,
  trend,
}: {
  children: ReactNode;
  label: string;
  trend?: ReactNode;
}) {
  const { colors, typography } = useNativeTheme().manifest;
  const { fontScale, width } = useWindowDimensions();
  const narrow = width < NARROW_SCREEN || (fontScale > 1.1 && fontScale < 1.35);
  return (
    <View style={{ alignItems: "center", flexDirection: "row", gap: 10, minHeight: 34 }}>
      {narrow ? null : children}
      <NativeText
        numberOfLines={1}
        style={[
          typography.bodyMedium,
          { color: colors.onSurfaceVariant, flex: 1, fontSize: 15, minWidth: 0 },
        ]}
      >
        {label}
      </NativeText>
      {trend}
    </View>
  );
}

function SeenCard({
  grow,
  reached,
  style,
}: {
  grow: boolean;
  reached: NonNullable<Today["week"]["reached"]>;
  style: StyleProp<ViewStyle>;
}) {
  const { manifest } = useNativeTheme();
  const change = changeShare(reached.value, reached.previous);
  const percent = change === null ? 0 : Math.round(change * 100);
  return (
    <PressableSurface
      accessibilityLabel={[
        `Seen ${metricNumber(reached.value)} times in the last 7 days`,
        percent ? `${percent > 0 ? "up" : "down"} ${Math.abs(percent)}%` : "",
      ]
        .filter(Boolean)
        .join(", ")}
      accessibilityHint="Opens analytics"
      onPress={() => router.push("/analytics")}
      containerStyle={grow ? EQUAL : undefined}
      style={[cardPresentation(manifest), { justifyContent: "flex-start" }, style]}
    >
      <CardTop label="Seen" trend={<Trend change={change} />}>
        <IconTile icon="views" tone="blue" />
      </CardTop>
      <View style={{ marginTop: 12 }}>
        <Figure value={metricNumber(reached.value)} />
      </View>
      <MiniBars values={reached.daily ?? []} />
    </PressableSurface>
  );
}

function MiniBars({ values }: { values: readonly number[] }) {
  const color = useTone("blue");
  const most = Math.max(1, ...values);
  return (
    <View
      style={{
        alignItems: "flex-end",
        direction: "ltr",
        flexDirection: "row",
        gap: 5,
        height: BARS_HEIGHT,
        marginTop: "auto",
      }}
    >
      {values.map((value, index) => (
        <View
          key={index}
          style={{
            borderTopLeftRadius: 2,
            borderTopRightRadius: 2,
            flex: 1,
            height: Math.max(2, (Math.max(0, value) / most) * BARS_HEIGHT),
            overflow: "hidden",
          }}
        >
          <DitherFill base={0.4} color={color} direction="up" />
        </View>
      ))}
    </View>
  );
}

const DOT_WORDS: Record<WeekDot["state"], string> = {
  sent: "sent",
  today: "today",
  planned: "planned",
  empty: "nothing",
};

function SentCard({ style, today }: { style: StyleProp<ViewStyle>; today: Today }) {
  const { colors, typography } = useNativeTheme().manifest;
  const { dots, sent, total } = weekDots(today);
  return (
    <Card
      accessible
      accessibilityLabel={`This week, ${total > sent ? `${sent} of ${total} sent` : `${sent} sent`}. ${dots
        .map(({ date, state }) => `${weekday(date, "long")} ${DOT_WORDS[state]}`)
        .join(", ")}`}
      style={style}
    >
      <CardTop label="This week">
        <IconTile icon="send" tone="green" />
      </CardTop>
      <View style={{ marginTop: 12 }}>
        <Figure value={String(sent)} unit={total > sent ? `of ${total} sent` : "sent"} />
      </View>
      <View style={{ flexDirection: "row", justifyContent: "space-between", marginTop: "auto" }}>
        {dots.map(({ date, state }) => (
          <View key={date} style={{ alignItems: "center", gap: 5 }}>
            <Dot state={state} />
            <NativeText
              maxFontSizeMultiplier={1.2}
              style={[
                typography.labelMedium,
                {
                  color:
                    date === today.days?.[0]?.date ? colors.onSurface : colors.onSurfaceVariant,
                  fontSize: 12,
                },
              ]}
            >
              {weekday(date, "narrow")}
            </NativeText>
          </View>
        ))}
      </View>
    </Card>
  );
}

function Dot({ state }: { state: WeekDot["state"] }) {
  const { colors } = useNativeTheme().manifest;
  const ring =
    state === "today" ? colors.primary : state === "planned" ? colors.onSurfaceVariant : null;
  return (
    <View
      style={{
        alignItems: "center",
        backgroundColor:
          state === "sent"
            ? colors.status.published
            : ring
              ? "transparent"
              : colors.surfaceContainerHigh,
        borderColor: ring ?? "transparent",
        borderRadius: DOT / 2,
        borderWidth: ring ? 2 : 0,
        height: DOT,
        justifyContent: "center",
        width: DOT,
      }}
    >
      {state === "sent" ? <ThemeIcon role="check" size={12} tintColor={colors.surface} /> : null}
    </View>
  );
}

function weekday(date: string, style: "long" | "narrow"): string {
  return new Date(`${date}T12:00:00Z`).toLocaleDateString(undefined, {
    timeZone: "UTC",
    weekday: style,
  });
}
