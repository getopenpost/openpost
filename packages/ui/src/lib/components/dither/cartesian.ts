/**
 * Pure helpers behind the cartesian charts (area, line, bar): accessors,
 * scales, curves and plot layout. Ported from dithercn's `cartesian-chart`
 * (MIT); the Svelte frame lives in `cartesian-chart.svelte`.
 */
import { SERIES_COLORS } from "@openpost/dither/engine";
import type { DitherColor } from "@openpost/dither/engine";
import type { UiMessages } from "../../messages.js";

/** The keys of `T` whose values are assignable to `V`. */
export type KeyOfType<T, V> = {
  [K in keyof T]-?: T[K] extends V ? K : never;
}[keyof T];

/** Where a chart reads a field: a key of the datum, or a function. */
export type Accessor<T, V> = KeyOfType<T, V> | ((datum: T) => V);

export const readLabel = <T>(datum: T, accessor: Accessor<T, string | number>): string =>
  String(typeof accessor === "function" ? accessor(datum) : datum[accessor]);

/** A value, as a number. Anything that is not a finite number reads as 0. */
export const readValue = <T>(datum: T, accessor: Accessor<T, number>) => {
  const raw = typeof accessor === "function" ? accessor(datum) : datum[accessor];
  return typeof raw === "number" && Number.isFinite(raw) ? raw : 0;
};

/** `Intl.NumberFormat` options or a function. */
export type ValueFormat = Intl.NumberFormatOptions | ((value: number) => string);

const COMPACT: Intl.NumberFormatOptions = { maximumFractionDigits: 1, notation: "compact" };

/** A formatter for a `ValueFormat`. Default compact, as in 1.2K. */
export const toFormatter = (
  format: ValueFormat = COMPACT,
  locale?: string,
): ((value: number) => string) => {
  if (typeof format === "function") return format;
  const formatter = new Intl.NumberFormat(locale, format);
  return (value) => formatter.format(value);
};

/** One value read from every datum, drawn as one line, area or bar set. */
export interface ChartSeries<T> {
  label: string;
  value: Accessor<T, number>;
  color?: DitherColor;
}

export type NonEmpty<T> = readonly [T, ...T[]];

/** The colour series `index` draws in: its own, then the chart's `colors`, then the palette. */
export const seriesColor = (
  color: DitherColor | undefined,
  index: number,
  colors: readonly DitherColor[] = [],
): DitherColor => color ?? colors[index] ?? SERIES_COLORS[index % SERIES_COLORS.length] ?? "ink";

/** Snap a length to whole device pixels so dither cells stay sharp. */
export const snapToDevice = (px: number, dpr: number) => Math.max(1, Math.round(px * dpr)) / dpr;

/** Round a dither level to whole cells of a 4×4 tile so it renders exactly. */
export const quantizeLevel = (level: number) =>
  Math.round(Math.min(1, Math.max(0, level)) * 16) / 16;

/** Where each stacked value starts and ends. Losses stack down from zero, away from the gains. */
export const stackSpans = (values: readonly number[]) => {
  let up = 0;
  let down = 0;
  return values.map((value) => {
    const from = value < 0 ? down : up;
    if (value < 0) down += value;
    else up += value;
    return { from, to: from + value };
  });
};

const NICE_STEPS = [1, 2, 2.5, 5, 10];

export interface Scale {
  min: number;
  max: number;
  ticks: readonly number[];
}

/** A y domain with round ticks that covers every value; with `zero` it includes zero. */
export const niceScale = (
  values: readonly number[],
  { zero = true, count = 4 }: { zero?: boolean; count?: number } = {},
): Scale => {
  let low = Infinity;
  let high = -Infinity;
  for (const value of values) {
    if (!Number.isFinite(value)) continue;
    low = Math.min(low, value);
    high = Math.max(high, value);
  }
  if (low === Infinity) {
    low = 0;
    high = 1;
  }
  if (zero) {
    low = Math.min(0, low);
    high = Math.max(0, high);
  }
  const span = high - low || Math.abs(high) || 1;
  const raw = span / count;
  const magnitude = 10 ** Math.floor(Math.log10(raw));
  const step = (NICE_STEPS.find((candidate) => candidate * magnitude >= raw) ?? 10) * magnitude;
  const min = Math.floor(low / step) * step;
  const max = Math.ceil(high / step) * step;
  // Rounding an extreme bound can overflow, or a step can be too small to advance.
  if (!Number.isFinite(max - min) || min + step === min || max + step === max) {
    return { min: low, max: high, ticks: low === high ? [low] : [low, high] };
  }
  const ticks: number[] = [];
  const intervals = Math.round((max - min) / step);
  for (let index = 0; index <= intervals; index++) {
    const tick = Number((min + index * step).toPrecision(12));
    if (Number.isFinite(tick) && tick !== ticks.at(-1)) ticks.push(tick);
  }
  return { max, min, ticks };
};

/** A y domain for stacked gains and losses. A loss far smaller than the gains takes only its own room. */
export const stackScale = (gains: readonly number[], losses: readonly number[]): Scale => {
  const scale = niceScale(gains);
  const low = losses.reduce((min, value) => Math.min(min, value), 0);
  const step = (scale.ticks[1] ?? scale.max) - (scale.ticks[0] ?? 0);
  return -low < step / 2 ? { ...scale, min: low } : niceScale([...gains, ...losses]);
};

export interface Point {
  x: number;
  y: number;
}

export const linearPath = (points: readonly Point[]) =>
  points.map(({ x, y }, index) => `${index === 0 ? "M" : "L"}${x} ${y}`).join("");

/** A smooth curve that never overshoots its points (monotone cubic, Fritsch–Carlson). */
export const monotonePath = (points: readonly Point[]) => {
  const count = points.length;
  if (count < 3) return linearPath(points);
  const slopes: number[] = [];
  for (let index = 0; index < count - 1; index += 1) {
    const a = points[index];
    const b = points[index + 1];
    slopes.push(a && b ? (b.y - a.y) / (b.x - a.x || 1) : 0);
  }
  const tangents = points.map((_, index) => {
    const before = slopes[index - 1];
    const after = slopes[index];
    if (before === undefined) return after ?? 0;
    if (after === undefined) return before;
    return before * after <= 0 ? 0 : (before + after) / 2;
  });
  for (let index = 0; index < count - 1; index += 1) {
    const slope = slopes[index] ?? 0;
    if (slope === 0) {
      tangents[index] = 0;
      tangents[index + 1] = 0;
    } else {
      const a = (tangents[index] ?? 0) / slope;
      const b = (tangents[index + 1] ?? 0) / slope;
      const length = a * a + b * b;
      if (length > 9) {
        const scale = 3 / Math.sqrt(length);
        tangents[index] = scale * a * slope;
        tangents[index + 1] = scale * b * slope;
      }
    }
  }
  let path = "";
  for (let index = 0; index < count; index += 1) {
    const point = points[index];
    const previous = points[index - 1];
    if (point === undefined) break;
    if (previous === undefined) {
      path += `M${point.x} ${point.y}`;
    } else {
      const third = (point.x - previous.x) / 3;
      const start = tangents[index - 1] ?? 0;
      const end = tangents[index] ?? 0;
      path += `C${previous.x + third} ${previous.y + start * third} ${point.x - third} ${point.y - end * third} ${point.x} ${point.y}`;
    }
  }
  return path;
};

export interface Plot {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

/** What every chart's marks are drawn from. */
export interface ChartContext {
  uid: string;
  width: number;
  height: number;
  cell: number;
  plot: Plot;
  xAt: (index: number) => number;
  band: number;
  yAt: (value: number) => number;
  /** Entrance progress, 0 → 1. */
  reveal: number;
  animate: boolean;
  focus: number | null;
  scrubbing: boolean;
  colorOf: (index: number) => DitherColor;
  opacityOf: (index: number) => number;
}

export interface ScrubPoint {
  seriesIndex: number;
  y: number;
}

export interface ReadoutRow {
  label: string;
  color: DitherColor;
  value: string;
}

/** What a readout says beyond each series' plain value. */
export interface ReadoutDetail {
  /** Replaces each series' formatted value, in series order. */
  values?: readonly string[];
  /** A last row for the series together. */
  total?: { label: string; value: string };
}

/** Halve both ends before subtracting if the full range overflows. */
export function fraction(value: number, low: number, high: number): number {
  const span = high - low;
  return Number.isFinite(span)
    ? (value - low) / (span || 1)
    : (value / 2 - low / 2) / (high / 2 - low / 2);
}

const AXIS_FONT_WIDTH = 6.1;
export const DIMMED = 0.18;

export const layoutPlot = ({
  axes,
  count,
  formatTick,
  height,
  layout,
  measureLabel,
  scale,
  width,
}: {
  axes: boolean;
  count: number;
  formatTick: (value: number) => string;
  height: number;
  layout: "point" | "band";
  measureLabel: (label: string) => number;
  scale: Scale;
  width: number;
}) => {
  const tickLabels = scale.ticks.map((tick) => formatTick(tick));
  const labelWidth = Math.max(0, ...tickLabels.map(measureLabel));
  const plot: Plot = {
    bottom: height - (axes ? 22 : 1),
    left: axes ? Math.ceil(labelWidth) + 12 : 0,
    right: width - (axes && layout === "point" ? 6 : 0),
    top: axes ? 8 : 4,
  };
  const plotWidth = Math.max(1, plot.right - plot.left);
  const slots = layout === "band" ? count : count - 1;
  const band = plotWidth / Math.max(1, slots);
  const xAt = (index: number) =>
    layout === "band"
      ? plot.left + band * (index + 0.5)
      : plot.left + (count === 1 ? plotWidth / 2 : band * index);
  const yAt = (value: number) =>
    plot.bottom - fraction(value, scale.min, scale.max) * (plot.bottom - plot.top);
  return { band, plot, plotWidth, tickLabels, xAt, yAt };
};

/** The first band label may lean this far into the value axis gutter. The last has no gutter to use. */
const GUTTER_OVERHANG = 8;
export const labelAnchor = (
  layout: "point" | "band",
  index: number,
  count: number,
  band: number,
  width: number,
) => {
  const room = band + (index === 0 ? GUTTER_OVERHANG * 2 : 0);
  if ((layout === "band" && width <= room) || count === 1) return "middle";
  if (index === 0) return "start";
  return index === count - 1 ? "end" : "middle";
};

/** The rendered estimate of an x label before it can be measured. */
export const estimateLabelWidth = (label: string) => label.length * AXIS_FONT_WIDTH;

const LABEL_GAP = 8;
const LABEL_SPACING = 72;

/**
 * Which x labels to draw: an even rhythm spaced for the widest label, keeping
 * the first and the last, and dropping any label whose box would touch its
 * neighbour's. The SVG axes use the same physical coordinates in both directions.
 */
export const xLabelIndices = ({
  count,
  layout,
  plotWidth,
  widthOf,
  xAt,
}: {
  count: number;
  layout: "point" | "band";
  plotWidth: number;
  widthOf: (index: number) => number;
  xAt: (index: number) => number;
}) => {
  const shown = new Set<number>();
  if (count === 0) return shown;
  const widths = Array.from({ length: count }, (_, index) => widthOf(index));
  const spacing = Math.max(
    LABEL_SPACING,
    widths.reduce((max, width) => Math.max(max, width), 0) + LABEL_GAP,
  );
  const every = Math.ceil(count / Math.max(1, Math.floor(plotWidth / spacing)));
  const box = (index: number) => {
    const x = xAt(index);
    const width = widths[index] ?? 0;
    const anchor = labelAnchor(layout, index, count, plotWidth / count, width);
    if (anchor === "start") return { left: x, right: x + width };
    if (anchor === "end") return { left: x - width, right: x };
    return { left: x - width / 2, right: x + width / 2 };
  };
  const last = count - 1;
  const lastBox = box(last);
  let previous = box(0);
  shown.add(0);
  for (let index = every; index < last; index += every) {
    const current = box(index);
    if (current.left - previous.right < LABEL_GAP) continue;
    if (lastBox.left - current.right < LABEL_GAP) break;
    shown.add(index);
    previous = current;
  }
  // When even the first and last would touch, the latest point keeps its label.
  if (last > 0 && lastBox.left - box(0).right < LABEL_GAP) shown.delete(0);
  shown.add(last);
  return shown;
};

/** "Area chart of Revenue and Costs, Jan to Dec.", in the words of the host's UI messages. */
export const chartSummary = <T>({
  kind,
  messages,
  series,
  data,
  x,
}: {
  kind: string;
  messages: Pick<UiMessages, "chart_series_list" | "chart_summary" | "chart_summary_range">;
  series: readonly { label: string }[];
  data: readonly T[];
  x: Accessor<T, string | number>;
}) => {
  const [first] = data;
  const last = data.at(-1);
  const names = messages.chart_series_list(series.map((entry) => entry.label));
  return first === undefined || last === undefined
    ? messages.chart_summary({ kind, series: names })
    : messages.chart_summary_range({
        first: readLabel(first, x),
        kind,
        last: readLabel(last, x),
        series: names,
      });
};
