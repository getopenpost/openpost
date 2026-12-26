/**
 * Dithered charts and surfaces, ported from dithercn (MIT) onto the
 * `@openpost/dither/engine`. See packages/dither/NOTICE.md.
 */
import AreaChart from "./area-chart.svelte";
import BarChart from "./bar-chart.svelte";
import DitherFade from "./dither-fade.svelte";
import DitherShader from "./dither-shader.svelte";
import DitherWave from "./dither-wave.svelte";
import DonutChart from "./donut-chart.svelte";
import FillPattern from "./fill-pattern.svelte";
import Heatmap from "./heatmap.svelte";
import LineChart from "./line-chart.svelte";
import RadarChart from "./radar-chart.svelte";
import Sparkline from "./sparkline.svelte";
import StatCard from "./stat-card.svelte";

export {
  AreaChart,
  BarChart,
  DitherFade,
  DitherShader,
  DitherWave,
  DonutChart,
  FillPattern,
  Heatmap,
  LineChart,
  RadarChart,
  Sparkline,
  StatCard,
};
export type { DitherColor, DitherColorName, FillVariant } from "@openpost/dither/engine";
export { themeFill } from "./dither-context.svelte.js";
export type { DonutSlice } from "./donut-chart.svelte";
export type { HeatmapDatum } from "./heatmap.svelte";
export type { LineSeries } from "./line-chart.svelte";
export type { RadarSeries } from "./radar-chart.svelte";
export type { StatDirection } from "./stat-card.svelte";
export type { Accessor, ChartContext, ChartSeries, ValueFormat } from "./cartesian.js";
