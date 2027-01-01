import { useMemo, useState } from "react";
import { useWindowDimensions, View } from "react-native";
import { SvgXml } from "react-native-svg";

import { metricNumber } from "@/components/analytics-results";
import { ditherPattern, useDithered } from "@/components/dither-fill";
import { NativeText } from "@/components/native-text";
import { analyticsPickerDate } from "@/lib/analytics-date-range";
import { chartScale, labelIndexes, type ChartPoint } from "@/lib/analytics-trend";
import { useNativeTheme } from "@/theme";

const PLOT_HEIGHT = 134;
const TOP = 8;
const AXIS_WIDTH = 42;
const DATE_ROW = 20;
const MAX_LABEL_SCALE = 1.3;
/** With the dates under it, so a page can hold its place before there is anything to draw. */
export const CHART_HEIGHT = TOP + PLOT_HEIGHT + DATE_ROW + 4;

const dated = new Intl.DateTimeFormat("en", { day: "numeric", month: "short", timeZone: "UTC" });
const weekday = new Intl.DateTimeFormat("en", { timeZone: "UTC", weekday: "short" });
const monthYear = new Intl.DateTimeFormat("en", {
  month: "short",
  timeZone: "UTC",
  year: "2-digit",
});

export const dayLabel = (date: string) => dated.format(analyticsPickerDate(date));

/** This period as a line over dots, with the period before as a dashed line behind it. */
export function TrendChart({
  before,
  label,
  points,
}: {
  /** In the same order as `points`. Empty when it was not measured. */
  before: readonly ChartPoint[];
  label: string;
  points: readonly ChartPoint[];
}) {
  const { colors, typography } = useNativeTheme().manifest;
  const dithered = useDithered();
  const fontScale = Math.min(useWindowDimensions().fontScale, MAX_LABEL_SCALE);
  const [width, setWidth] = useState(0);
  const plot = Math.max(0, width - AXIS_WIDTH * fontScale);
  const scale = useMemo(
    () => chartScale([...points, ...before].map(({ value }) => value)),
    [before, points],
  );
  const x = (index: number, count: number) =>
    count < 2 ? plot / 2 : 6 + (index * (plot - 12)) / (count - 1);
  const y = (value: number) =>
    TOP + ((scale.max - value) / (scale.max - scale.min || 1)) * PLOT_HEIGHT;
  const xml = useMemo(() => {
    if (!plot || !points.length) return "";
    const at = (index: number, count: number) =>
      count < 2 ? plot / 2 : 6 + (index * (plot - 12)) / (count - 1);
    const level = (value: number) =>
      TOP + ((scale.max - value) / (scale.max - scale.min || 1)) * PLOT_HEIGHT;
    const line = (series: readonly ChartPoint[]) =>
      series
        .map(
          ({ value }, index) =>
            `${index ? "L" : "M"}${at(index, series.length).toFixed(1)} ${level(value).toFixed(1)}`,
        )
        .join("");
    const base = level(0).toFixed(1);
    const current = line(points);
    const area = `${current}L${at(points.length - 1, points.length).toFixed(1)} ${base}L${at(0, points.length).toFixed(1)} ${base}Z`;
    const grid = [
      scale.max,
      scale.min < 0 && scale.max > 0 ? 0 : (scale.max + scale.min) / 2,
      scale.min,
    ]
      .map(
        (value) =>
          `<path d="M0 ${level(value)}H${plot}" stroke="${colors.outline}" stroke-width="1"/>`,
      )
      .join("");
    const last = points[points.length - 1];
    const fill = dithered
      ? `<path d="${area}" fill="${colors.primary}" opacity="0.14"/><path d="${area}" fill="url(#area)" opacity="0.75"/>`
      : `<path d="${area}" fill="${colors.primary}" opacity="0.16"/>`;
    const pattern = dithered
      ? `<defs>${ditherPattern({ color: colors.primary, direction: "up", id: "area", length: TOP + PLOT_HEIGHT })}</defs>`
      : "";
    const earlier =
      before.length > 1
        ? `<path d="${line(before)}" fill="none" stroke="${colors.onSurfaceVariant}" stroke-width="2" stroke-dasharray="3 5" stroke-linecap="round" stroke-linejoin="round" opacity="0.8"/>`
        : "";
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${plot}" height="${TOP + PLOT_HEIGHT + 4}">${pattern}${grid}${fill}${earlier}<path d="${current}" fill="none" stroke="${colors.primary}" stroke-width="${points.length > 40 ? 2 : 3}" stroke-linecap="round" stroke-linejoin="round"/><circle cx="${at(points.length - 1, points.length)}" cy="${level(last.value)}" r="5" fill="${colors.primary}" stroke="${colors.surface}" stroke-width="2"/></svg>`;
  }, [before, colors, dithered, plot, points, scale]);

  const caption = [
    typography.labelMedium,
    { color: colors.onSurfaceVariant, fontSize: 12, fontVariant: ["tabular-nums" as const] },
  ];
  const short = points.length <= 8;
  const long = points.length > 1 && spanDays(points) > 300;
  const format = (date: string) =>
    (short ? weekday : long ? monthYear : dated).format(analyticsPickerDate(date));
  const labelWidth = (short ? 32 : 52) * fontScale;
  const labels = labelIndexes(
    points.length,
    Math.min(short ? 8 : 5, Math.floor(plot / labelWidth)),
  );
  return (
    <View
      accessible
      accessibilityRole="image"
      accessibilityLabel={chartWords(label, points, before)}
      onLayout={({ nativeEvent }) => setWidth(nativeEvent.layout.width)}
      style={{ direction: "ltr", height: CHART_HEIGHT }}
    >
      {xml ? <SvgXml xml={xml} width={plot} height={TOP + PLOT_HEIGHT + 4} /> : null}
      {width
        ? [
            scale.max,
            scale.min < 0 && scale.max > 0 ? 0 : (scale.max + scale.min) / 2,
            scale.min,
          ].map((value) => (
            <NativeText
              key={value}
              maxFontSizeMultiplier={MAX_LABEL_SCALE}
              numberOfLines={1}
              style={[
                caption,
                { position: "absolute", right: 0, textAlign: "right", top: y(value) - 9 },
              ]}
            >
              {metricNumber(value)}
            </NativeText>
          ))
        : null}
      {width
        ? labels.map((index) => (
            <NativeText
              key={index}
              maxFontSizeMultiplier={MAX_LABEL_SCALE}
              numberOfLines={1}
              style={[
                caption,
                {
                  left: Math.min(
                    Math.max(0, x(index, points.length) - labelWidth / 2),
                    plot - labelWidth + 6,
                  ),
                  position: "absolute",
                  textAlign:
                    index === 0 ? "left" : index === points.length - 1 ? "right" : "center",
                  top: TOP + PLOT_HEIGHT + 6,
                  width: labelWidth,
                },
              ]}
            >
              {format(points[index].date)}
            </NativeText>
          ))
        : null}
    </View>
  );
}

const spanDays = (points: readonly ChartPoint[]) =>
  (Date.parse(points[points.length - 1].date) - Date.parse(points[0].date)) / 86_400_000;

/** Every point of a short period, and the shape of a long one. */
function chartWords(
  label: string,
  points: readonly ChartPoint[],
  before: readonly ChartPoint[],
): string {
  if (!points.length) return label;
  const first = points[0];
  const last = points[points.length - 1];
  const total = (series: readonly ChartPoint[]) =>
    metricNumber(series.reduce((sum, { value }) => sum + value, 0));
  const shape =
    points.length <= 8
      ? points.map(({ date, value }) => `${dayLabel(date)}: ${metricNumber(value)}`).join(", ")
      : (() => {
          const top = points.reduce((best, point) => (point.value > best.value ? point : best));
          const low = points.reduce((best, point) => (point.value < best.value ? point : best));
          return `highest ${metricNumber(top.value)} on ${dayLabel(top.date)}, lowest ${metricNumber(low.value)} on ${dayLabel(low.date)}`;
        })();
  return [
    `${label} from ${dayLabel(first.date)} to ${dayLabel(last.date)}`,
    shape,
    before.length > 1 ? `${total(before)} in the period before` : "",
  ]
    .filter(Boolean)
    .join(". ");
}
