import type { AnalyticsOverview } from "@openpost/query-catalog";
import { useMemo } from "react";
import { StyleSheet, useWindowDimensions, View } from "react-native";

import { metricNumber } from "@/components/analytics-results";
import { Figure, Trend } from "@/components/figure";
import { NativeText } from "@/components/native-text";
import { Segments } from "@/components/segments";
import { BodyText, Card } from "@/components/ui";
import { analyticsPickerDate } from "@/lib/analytics-date-range";
import {
  chartPoints,
  chartStep,
  shiftDay,
  standoutDay,
  type TrendMetric,
} from "@/lib/analytics-trend";
import { platformLabel } from "@/lib/format";
import { changeShare } from "@/lib/today-view";
import { appearanceLayoutPresentation, useNativeTheme } from "@/theme";

import { CHART_HEIGHT, dayLabel, TrendChart } from "./trend-chart";

const METRICS: readonly { value: TrendMetric; label: string }[] = [
  { value: "visibility", label: "Visibility" },
  { value: "engagement", label: "Engagement" },
  { value: "followers", label: "Followers" },
];

const signed = (value: number) => `${value > 0 ? "+" : ""}${metricNumber(value)}`;

/** One measure at a time: its total, how it moved, and what stood out. */
export function TrendCard({
  before,
  labels,
  metric,
  onMetric,
  overview,
}: {
  /** The same number of days just before, when they were read. */
  before: { overview: AnalyticsOverview; days: number } | undefined;
  labels: { now: string; before: string };
  metric: TrendMetric;
  onMetric: (metric: TrendMetric) => void;
  overview: AnalyticsOverview;
}) {
  const { colors, spacing, typography } = useNativeTheme().manifest;
  const { fontScale, width } = useWindowDimensions();
  const stacked = appearanceLayoutPresentation(fontScale).stackContent;
  const days = useMemo(() => overview.trends[metric] ?? [], [metric, overview]);
  const earlier = before?.overview.trends[metric];
  const total = overview.period_totals?.[metric];
  const followers = overview.summary.followers;
  const measured = days.length > 0;
  const chart = useMemo(() => {
    const from = days[0]?.date;
    const to = days.at(-1)?.date;
    if (!from || !to) return { points: [], previous: [], step: 1 };
    const span = (Date.parse(to) - Date.parse(from)) / 86_400_000 + 1;
    const step = chartStep(span);
    // The day under each point is the one a whole period earlier, so weekdays stay together.
    const shift = -(before?.days ?? 0);
    return {
      points: chartPoints(days, step),
      previous: earlier?.length
        ? chartPoints(earlier, step, shiftDay(from, shift), shiftDay(to, shift))
        : [],
      step,
    };
  }, [before?.days, days, earlier]);
  const label = METRICS.find(({ value }) => value === metric)?.label ?? "";
  const standout = useMemo(() => standoutDay(days), [days]);
  const value = total?.value ?? 0;
  return (
    <Card style={{ padding: 15 }}>
      <View style={{ marginHorizontal: -5 }}>
        <Segments
          // Three equal parts would cut "Engagement" on the narrowest phones.
          variant={width < 360 ? "underline" : "pill"}
          values={METRICS}
          selected={metric}
          onSelect={onMetric}
        />
      </View>
      <View
        accessibilityLiveRegion="polite"
        style={{
          alignItems: stacked ? "flex-start" : "flex-end",
          flexDirection: stacked ? "column" : "row",
          gap: spacing.small,
          justifyContent: "space-between",
          marginTop: 18,
        }}
      >
        <View style={{ flexShrink: 1 }}>
          <Figure
            size="large"
            value={!measured ? "–" : metric === "followers" ? signed(value) : metricNumber(value)}
            unit={
              metric === "followers" && followers.measured
                ? `${metricNumber(followers.value)} in all`
                : undefined
            }
            accessibilityLabel={measured ? undefined : `${label} not measured`}
          />
        </View>
        {/* A follower change can be small or negative, so a share of it would mislead. */}
        {measured && metric !== "followers" ? (
          <View style={{ paddingBottom: stacked ? 0 : 9 }}>
            <Trend change={changeShare(value, total?.previous)} />
          </View>
        ) : null}
      </View>
      <View style={{ minHeight: CHART_HEIGHT + 38 }}>
        {measured ? (
          <>
            <View
              style={{
                columnGap: 18,
                flexDirection: "row",
                flexWrap: "wrap",
                marginBottom: 8,
                marginTop: 10,
              }}
            >
              <Legend color={colors.primary} label={labels.now} />
              {chart.previous.length > 1 ? (
                <Legend dashed color={colors.onSurfaceVariant} label={labels.before} />
              ) : null}
              {chart.step > 1 ? (
                <BodyText style={{ marginStart: "auto" }}>
                  {chart.step === 7 ? "Per week" : "Per 4 weeks"}
                </BodyText>
              ) : null}
            </View>
            <TrendChart
              label={`${label}${chart.step === 7 ? " per week" : chart.step > 1 ? " per 4 weeks" : " per day"}`}
              points={chart.points}
              before={chart.previous}
            />
          </>
        ) : (
          <BodyText style={{ marginTop: 10 }}>
            {metric === "followers"
              ? "No follower changes were measured in this period."
              : `No ${metric} was measured in this period.`}
          </BodyText>
        )}
      </View>
      {standout ? (
        <NativeText
          style={[
            typography.bodyMedium,
            standoutStyle,
            { borderTopColor: colors.outline, color: colors.onSurface },
          ]}
        >
          {standoutWords(
            standout,
            days.map(({ date }) => date),
          )}
        </NativeText>
      ) : null}
    </Card>
  );
}

function standoutWords(
  { date, platform, value }: NonNullable<ReturnType<typeof standoutDay>>,
  dates: readonly string[],
): string {
  const weekday = (value: string) =>
    analyticsPickerDate(value).toLocaleDateString("en", { timeZone: "UTC", weekday: "long" });
  const named =
    dates.length <= 8 && dates.filter((value) => weekday(value) === weekday(date)).length === 1;
  const day = named ? weekday(date) : dayLabel(date);
  return platform
    ? `${day} was your best day, with ${metricNumber(value)}. ${platformLabel(platform)} brought most of it.`
    : `${day} was your best day, with ${metricNumber(value)}.`;
}

function Legend({
  color,
  dashed = false,
  label,
}: {
  color: string;
  dashed?: boolean;
  label: string;
}) {
  return (
    <View style={{ alignItems: "center", flexDirection: "row", gap: 7 }}>
      {dashed ? (
        <View style={{ flexDirection: "row", gap: 3 }}>
          {[0, 1, 2].map((dash) => (
            <View key={dash} style={{ backgroundColor: color, height: 2, width: 3 }} />
          ))}
        </View>
      ) : (
        <View style={{ backgroundColor: color, height: 3, width: 15 }} />
      )}
      <BodyText>{label}</BodyText>
    </View>
  );
}

const standoutStyle = {
  borderTopWidth: StyleSheet.hairlineWidth,
  fontSize: 15,
  lineHeight: 21,
  marginTop: 12,
  paddingTop: 12,
};
