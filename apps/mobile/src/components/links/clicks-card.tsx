import type { TrackedLinkReport } from "@openpost/query-catalog";
import { useMemo } from "react";
import { StyleSheet, useWindowDimensions, View } from "react-native";

import { countLabel, metricNumber } from "@/components/analytics-results";
import { CHART_HEIGHT, dayLabel, TrendChart } from "@/components/analytics/trend-chart";
import { Figure, Trend } from "@/components/figure";
import { Segments } from "@/components/segments";
import { BodyText, Card } from "@/components/ui";
import { chartPoints, chartStep, standoutDay } from "@/lib/analytics-trend";
import { changeShare } from "@/lib/today-view";
import { appearanceLayoutPresentation, useNativeTheme } from "@/theme";

const PERIODS = [
  { value: "7", label: "7 days" },
  { value: "30", label: "30 days" },
  { value: "90", label: "90 days" },
  { value: "365", label: "Year" },
] as const;
export type Period = (typeof PERIODS)[number]["value"];

/** The clicks of one period: how many, whether that is more than before, and on which days. */
export function ClicksCard({
  onPeriod,
  period,
  report,
  stale,
}: {
  onPeriod: (period: Period) => void;
  period: Period;
  /** Without one the card holds its place. */
  report: TrackedLinkReport | undefined;
  /** The report is still the one of the period chosen before. */
  stale: boolean;
}) {
  const { colors, spacing } = useNativeTheme().manifest;
  const stacked = appearanceLayoutPresentation(useWindowDimensions().fontScale).stackContent;
  const days = useMemo(
    () =>
      (report?.daily ?? []).map(({ clicks, day }) => ({ date: day, items: null, value: clicks })),
    [report],
  );
  const step = chartStep(days.length);
  const points = useMemo(() => chartPoints(days, step), [days, step]);
  const best = useMemo(() => standoutDay(days), [days]);
  return (
    <Card style={{ padding: 15 }}>
      <View style={{ marginHorizontal: -5 }}>
        <Segments values={PERIODS} selected={period} onSelect={onPeriod} />
      </View>
      <View style={{ minHeight: CHART_HEIGHT + 96, opacity: stale ? 0.6 : 1 }}>
        {report ? (
          <>
            <View
              accessibilityLiveRegion="polite"
              style={{
                alignItems: stacked ? "flex-start" : "flex-end",
                flexDirection: stacked ? "column" : "row",
                gap: spacing.small,
                justifyContent: "space-between",
                marginBottom: 12,
                marginTop: 18,
              }}
            >
              <View style={{ flexShrink: 1 }}>
                <Figure
                  size="large"
                  value={metricNumber(report.clicks)}
                  unit={report.clicks === 1 ? "click" : "clicks"}
                  accessibilityLabel={countLabel(report.clicks, "click", metricNumber)}
                />
              </View>
              <View style={{ paddingBottom: stacked ? 0 : 9 }}>
                <Trend change={changeShare(report.clicks, report.previous_clicks)} />
              </View>
            </View>
            {report.clicks && points.length ? (
              <TrendChart
                before={[]}
                label={step === 7 ? "Clicks per week" : "Clicks per day"}
                points={points}
              />
            ) : (
              <BodyText>No clicks in this period.</BodyText>
            )}
          </>
        ) : null}
      </View>
      {report && (best || report.partial || step === 7) ? (
        <View
          style={{
            borderTopColor: colors.outline,
            borderTopWidth: StyleSheet.hairlineWidth,
            gap: 4,
            marginTop: 12,
            opacity: stale ? 0.6 : 1,
            paddingTop: 12,
          }}
        >
          {best ? (
            <BodyText style={{ color: colors.onSurface }}>
              {`${dayLabel(best.date)} was the best day, with ${metricNumber(best.value)}.`}
            </BodyText>
          ) : null}
          {step === 7 && report.clicks ? <BodyText>Each point is one week.</BodyText> : null}
          {report.partial ? (
            <BodyText>Some clicks in this period could not be counted.</BodyText>
          ) : null}
        </View>
      ) : null}
    </Card>
  );
}
