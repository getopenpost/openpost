import { describe, expect, test } from "vitest";
import {
  labelAnchor,
  layoutPlot,
  niceScale,
  stackScale,
  stackSpans,
  xLabelIndices,
} from "../src/lib/components/dither/cartesian.js";

test("the full value label fits inside the exported plot at the theme font size", () => {
  const { plot } = layoutPlot({
    axes: true,
    count: 14,
    formatTick: String,
    height: 200,
    layout: "band",
    scale: { min: 0, max: 150, ticks: [0, 50, 100, 150] },
    width: 552,
    measureLabel: (value) => value.length * 8,
  });
  // Labels sit ten pixels before the start of the grid.
  expect(plot.left - 10).toBeGreaterThanOrEqual(24);
});

// Daily labels as the app formats them ("Dec 13"), ending on Dec 13, 2026.
const dailyLabels = (days: number) =>
  Array.from({ length: days }, (_, index) =>
    new Date(Date.UTC(2026, 11, 13 - (days - 1 - index))).toLocaleDateString("en-US", {
      day: "numeric",
      month: "short",
      timeZone: "UTC",
    }),
  );

// About 7px a character: 13px sans labels, as the web app sets them.
const widthOf = (label: string) => label.length * 7;

/** Shown labels' extents, drawn as the chart draws a point layout: first starts, last ends, the rest centre. */
const extents = (labels: readonly string[], plotWidth: number, shown: ReadonlySet<number>) => {
  const band = plotWidth / Math.max(1, labels.length - 1);
  return [...shown]
    .sort((a, b) => a - b)
    .map((index) => {
      const x = band * index;
      const w = widthOf(labels[index] ?? "");
      if (index === 0) return [x, x + w] as const;
      if (index === labels.length - 1) return [x - w, x] as const;
      return [x - w / 2, x + w / 2] as const;
    });
};

const shownFor = (labels: readonly string[], plotWidth: number) =>
  xLabelIndices({
    count: labels.length,
    layout: "point",
    plotWidth,
    widthOf: (index) => widthOf(labels[index] ?? ""),
    xAt: (index) => (plotWidth / Math.max(1, labels.length - 1)) * index,
  });

describe("xLabelIndices", () => {
  // 952 is the plot behind the reported Dec 8 / Dec 13 overlap; 270 to 340 are phone plots.
  for (const days of [7, 30, 90, 365]) {
    for (const plotWidth of [270, 300, 340, 600, 952, 1400]) {
      test(`${days} days at ${plotWidth}px keeps first and last without overlap`, () => {
        const labels = dailyLabels(days);
        const shown = shownFor(labels, plotWidth);
        expect(shown.has(0)).toBe(true);
        expect(shown.has(days - 1)).toBe(true);
        const boxes = extents(labels, plotWidth, shown);
        for (let index = 1; index < boxes.length; index += 1) {
          const left = boxes[index]?.[0] ?? 0;
          const previousRight = boxes[index - 1]?.[1] ?? 0;
          expect(left - previousRight).toBeGreaterThanOrEqual(4);
        }
      });
    }
  }

  test("labels stay in an even rhythm when there is room", () => {
    const labels = dailyLabels(90);
    const shown = [...shownFor(labels, 952)].sort((a, b) => a - b);
    expect(shown.slice(0, 4)).toEqual([0, 7, 14, 21]);
  });

  test("wider labels thin the rhythm instead of colliding", () => {
    const plotWidth = 600;
    const shown = xLabelIndices({
      count: 30,
      layout: "point",
      plotWidth,
      widthOf: () => 110,
      xAt: (index) => (plotWidth / 29) * index,
    });
    const sorted = [...shown].sort((a, b) => a - b);
    for (let index = 1; index < sorted.length; index += 1) {
      const gap = (((sorted[index] ?? 0) - (sorted[index - 1] ?? 0)) * plotWidth) / 29;
      expect(gap).toBeGreaterThanOrEqual(110);
    }
  });

  test("hourly labels wider than their bars stay inside the plot on phones", () => {
    expect(labelAnchor("band", 0, 24, 12, 55)).toBe("start");
    expect(labelAnchor("band", 23, 24, 12, 55)).toBe("end");
    expect(labelAnchor("band", 23, 24, 65, 55)).toBe("middle");
  });

  test("short band labels retain both endpoints", () => {
    const shown = xLabelIndices({
      count: 12,
      layout: "band",
      plotWidth: 300,
      widthOf: () => 21,
      xAt: (index) => 25 * (index + 0.5),
    });
    expect(shown.has(0)).toBe(true);
    expect(shown.has(11)).toBe(true);
  });
});

test("a wide first bar label uses the axis gutter while the last stays inside the chart", () => {
  expect(labelAnchor("band", 0, 30, 36, 44)).toBe("middle");
  expect(labelAnchor("band", 29, 30, 36, 44)).toBe("end");
  expect(labelAnchor("band", 0, 90, 12, 44)).toBe("start");
});

test("stacks losses down from zero, apart from the gains", () => {
  expect(stackSpans([5, -2, 3, -4])).toEqual([
    { from: 0, to: 5 },
    { from: 0, to: -2 },
    { from: 5, to: 8 },
    { from: -2, to: -6 },
  ]);
});

test("a loss far smaller than the gains does not claim a whole step of the axis", () => {
  expect(stackScale([160, 80], [0, -1])).toMatchObject({ min: -1, max: 200 });
  expect(stackScale([160, 80], [0, -1]).ticks[0]).toBe(0);
  expect(stackScale([0, 10], [-40, 0]).min).toBeLessThanOrEqual(-40);
  expect(stackScale([0], [-3]).ticks).toContain(0);
});

test("scales a long history without spreading samples into function arguments", () => {
  const values = Array.from({ length: 250000 }, (_, index) => index % 101);
  expect(niceScale(values)).toEqual({ min: 0, max: 100, ticks: [0, 25, 50, 75, 100] });
});

test("extreme opposite readings still project onto the ends and midpoint of the plot", () => {
  const scale = niceScale([-Number.MAX_VALUE, Number.MAX_VALUE]);
  const { plot, yAt } = layoutPlot({
    axes: false,
    count: 3,
    formatTick: String,
    height: 105,
    layout: "point",
    measureLabel: () => 0,
    scale,
    width: 200,
  });
  expect(yAt(Number.MAX_VALUE)).toBe(plot.top);
  expect(yAt(-Number.MAX_VALUE)).toBe(plot.bottom);
  expect(yAt(0)).toBe(54);
});
