import { gradientSvg } from "@openpost/dither/paint";
import { useMemo, useState } from "react";
import { View } from "react-native";
import { SvgXml } from "react-native-svg";

import { NativeText as Text } from "@/components/native-text";
import { metricNumber } from "@/components/analytics-results";
import { trendBars } from "@/lib/analytics-chart";
import { analyticsPickerDate } from "@/lib/analytics-date-range";
import { useNativeTheme } from "@/theme";

const chartHeight = 144;
const barDate = new Intl.DateTimeFormat("en", {
  month: "short",
  day: "numeric",
  year: "numeric",
  timeZone: "UTC",
});

/** One dithered bar per day, with the range and dates written out. */
export function DailyBars({
  points,
  label,
}: {
  points: readonly { date: string; value: number }[];
  label: string;
}) {
  const { colors, typography, spacing, decoration } = useNativeTheme().manifest;
  const [chartWidth, setChartWidth] = useState(0);
  const values = useMemo(() => points.map((point) => point.value), [points]);
  const maximum = Math.max(0, ...values);
  const minimum = Math.min(0, ...values);
  const xml = useMemo(() => {
    if (!chartWidth || !values.length) return "";
    const chart = trendBars(values, chartWidth, chartHeight);
    const strip = gradientSvg({ length: chartHeight, kind: "button", ink: colors.onSurface });
    const chartColor = decoration.celebration[0];
    const bars = chart.bars
      .map(
        (bar) =>
          `<rect x="${bar.x}" y="${bar.y}" width="${bar.width}" height="${bar.height}" rx="1.5" fill="${chartColor}"/><rect x="${bar.x}" y="${bar.y}" width="${bar.width}" height="${bar.height}" rx="1.5" fill="url(#bars)" opacity="0.16"/>`,
      )
      .join("");
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${chartWidth}" height="${chartHeight}"><defs><pattern id="bars" width="8" height="${chartHeight}" patternUnits="userSpaceOnUse">${strip}</pattern></defs>${bars}<line x1="0" y1="${chart.baseline}" x2="${chartWidth}" y2="${chart.baseline}" stroke="${colors.outlineVariant}"/></svg>`;
  }, [chartWidth, colors.onSurface, colors.outlineVariant, decoration.celebration, values]);
  if (!points.length) return null;
  const caption = [typography.labelMedium, { color: colors.onSurfaceVariant }];
  return (
    <View
      onLayout={(event) => setChartWidth(event.nativeEvent.layout.width)}
      accessible
      accessibilityRole="image"
      accessibilityLabel={`${label} by day. ${points.map((point) => `${point.date}: ${point.value}`).join(". ")}`}
    >
      <Text style={caption}>{metricNumber(maximum)}</Text>
      {chartWidth ? (
        <SvgXml xml={xml} width="100%" height={chartHeight} />
      ) : (
        <View style={{ height: chartHeight }} />
      )}
      {minimum < 0 ? <Text style={caption}>{metricNumber(minimum)}</Text> : null}
      <View
        style={{
          flexDirection: "row",
          direction: "ltr",
          justifyContent: "space-between",
          flexWrap: "wrap",
          gap: spacing.small,
          paddingTop: spacing.small,
        }}
      >
        <Text style={caption}>{barDate.format(analyticsPickerDate(points[0].date))}</Text>
        {points.length > 1 ? (
          <Text style={caption}>
            {barDate.format(analyticsPickerDate(points[points.length - 1].date))}
          </Text>
        ) : null}
      </View>
    </View>
  );
}
