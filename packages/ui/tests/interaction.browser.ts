import Donut from "../src/lib/components/dither/donut-chart.svelte";
import Area from "../src/lib/components/dither/area-chart.svelte";
import Bar from "../src/lib/components/dither/bar-chart.svelte";
import Line from "../src/lib/components/dither/line-chart.svelte";
import { afterEach, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";

import { tick, mount, unmount, type Component, type ComponentProps } from "svelte";
import Layers from "./layers.fixture.svelte";
import { Calendar } from "../src/lib/components/calendar/index.js";
import Slider from "../src/lib/components/slider/slider.svelte";
import Sparkline from "../src/lib/components/dither/sparkline.svelte";
import Radar from "../src/lib/components/dither/radar-chart.svelte";
import "./browser.css";

const mounted: Record<string, unknown>[] = [];
async function render<Props extends Record<string, unknown>>(
  component: Component<Props>,
  props: Props,
) {
  mounted.push(mount(component, { target: document.body, props }));
  await tick();
}
async function cleanup() {
  await Promise.all(mounted.splice(0).map((component) => unmount(component)));
}
afterEach(async () => {
  await cleanup();
  document.documentElement.removeAttribute("style");
  document.documentElement.dir = "";
});

const button = (name: string) => page.getByRole("button", { name, exact: true });
const slot = (name: string) => document.querySelector<HTMLElement>(`[data-slot="${name}"]`)!;
const fire = (target: EventTarget, type: string, y = 0) =>
  target.dispatchEvent(
    new PointerEvent(type, {
      bubbles: true,
      isPrimary: true,
      pointerId: 8,
      clientX: 90,
      clientY: y,
    }),
  );

async function open(props: ComponentProps<typeof Layers> = {}) {
  await render(Layers, props);
  await button("Edit").click();
  await expect.element(page.getByRole("dialog")).toBeVisible();
  return slot("panel-content");
}

it.each(["blur", "lostpointercapture", "pointercancel"])(
  "abandons a drawer drag on %s",
  async (event) => {
    const panel = await open();
    const header = slot("panel-header");
    fire(header, "pointerdown");
    fire(header, "pointermove", 6);
    fire(header, "pointermove", 110);
    expect(panel.style.transform).toContain("104px");
    if (event === "blur") window.dispatchEvent(new Event("blur"));
    else fire(header, event);
    fire(header, "pointermove", 500);
    fire(header, "pointerup", 500);
    await expect.poll(() => panel.style.transform, { timeout: 800 }).toBe("");
    expect(panel.isConnected).toBe(true);
  },
);

it("ignores an earlier discard decision after saving and reopening", async () => {
  const answer = Promise.withResolvers<boolean>();
  const ask = vi.fn(() => answer.promise);
  await open({ onBeforeClose: ask });
  await userEvent.keyboard("{Escape}");
  expect(ask).toHaveBeenCalledOnce();
  await button("Edit link").click();
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
  await button("Edit").click();
  answer.resolve(true);
  await answer.promise;
  await tick();
  expect(slot("panel-content").dataset.state).toBe("open");
});

it("keeps enlarged RTL labels and floating layers inside the phone", async () => {
  document.documentElement.dir = "rtl";
  document.documentElement.style.fontSize = "200%";
  const label = "bartholomew.fitzgerald@northwind-industries-holdings.example.com";
  const panel = await open({ label });

  const fits = (element: HTMLElement) => {
    expect.soft(element.scrollWidth).toBeLessThanOrEqual(element.clientWidth + 1);
    expect.soft(element.getBoundingClientRect().width).toBeLessThanOrEqual(innerWidth);
  };
  fits(panel);
  fits(slot("badge"));
  fits(button(label).element() as HTMLElement);
  await button("Options").click();
  await expect.element(page.getByText(label, { exact: true }).last()).toBeVisible();
  fits(slot("popover-content"));
  await userEvent.keyboard("{Escape}");
  await expect.element(button("Options")).toHaveFocus();
  await button("Actions").click();
  await expect.element(page.getByRole("menu")).toBeVisible();
  fits(slot("dropdown-menu-content"));
  const row = page.getByRole("menuitem", { name: label });
  await expect.element(row).toHaveAccessibleDescription("Requires access");
  expect.soft(row.element().hasAttribute("title")).toBe(false);
  await userEvent.keyboard("{Escape}");
  await expect.element(button("Actions")).toHaveFocus();
});

it("dismisses a nested popover on a stopped press in the panel", async () => {
  const panel = await open();
  await button("Options").click();
  await expect.element(page.getByText("Edit link", { exact: true }).last()).toBeVisible();
  fire(button("Canvas").element(), "pointerdown");
  await expect.poll(() => slot("popover-content"), { timeout: 800 }).toBeNull();
  expect(panel.isConnected).toBe(true);
});

it("renders all seven narrow weekday headings even when initials repeat", async () => {
  await render(Calendar, { type: "single", weekdayFormat: "narrow", locale: "en-US" });
  expect(document.querySelectorAll("th")).toHaveLength(7);
});

it("does not commit or move after a cancelled slider drag", async () => {
  const commit = vi.fn(),
    cancel = vi.fn();
  await render(Slider, {
    ariaLabel: "Opacity",
    value: 20,
    onValueCommit: commit,
    onValueCancel: cancel,
  });
  const root = slot("slider-root");
  fire(root, "pointerdown");
  fire(root, "pointercancel");
  await tick();
  fire(document, "pointermove");
  fire(document, "pointerup");
  await tick();
  expect(cancel).toHaveBeenCalledOnce();
  expect(commit).not.toHaveBeenCalled();
  expect(slot("slider-thumb").getAttribute("aria-valuenow")).toBe("20");
});

it("draws finite geometry for missing readings and a zero radar maximum", async () => {
  await render(Sparkline, { label: "Visits", data: [1, NaN, Infinity, 7], interactive: true });
  await render(Radar, {
    axes: ["Views", "Clicks", "Shares"],
    series: [{ label: "Today", values: [0, 0, 0] }],
    max: 0,
  });
  await expect.poll(() => document.querySelectorAll("svg").length).toBeGreaterThanOrEqual(2);
  expect.soft(document.querySelectorAll("svg")[0].outerHTML).not.toMatch(/NaN|Infinity/);
  expect.soft(document.querySelectorAll("svg")[1].outerHTML).not.toMatch(/NaN|Infinity/);
  document.querySelector<HTMLElement>(".sparkline")!.focus();
  await userEvent.keyboard("{Home}");
  expect(document.querySelector(".spark-readout")?.textContent).toBe("1");
  await userEvent.keyboard("{End}");
  expect(document.querySelector(".spark-readout")?.textContent).toBe("7");
});

it("leaves a hidden legend out of the tab order and handles repeated account names", async () => {
  await render(Donut, {
    label: "Followers",
    legend: false,
    data: [
      { label: "Studio", value: 28 },
      { label: "Gallery", value: 0 },
    ],
  });
  expect.soft(document.querySelectorAll("button")).toHaveLength(0);
  await cleanup();
  await render(Donut, {
    label: "Followers",
    legend: true,
    data: [
      { label: "Studio", value: 28 },
      { label: "Studio", value: 0 },
    ],
  });
  expect(document.querySelectorAll("button")).toHaveLength(2);
});

it.each([
  ["line", Line],
  ["area", Area],
  ["bar", Bar],
] as const)(
  "keeps equally named %s series distinct in the data table and legend",
  async (_, Chart) => {
    await render(Chart, {
      data: [{ day: "Mon", a: 12, b: 38 }],
      x: "day",
      series: [
        { label: "Studio", value: "a" },
        { label: "Studio", value: "b" },
      ],
      legend: true,
    });
    await expect.poll(() => document.querySelectorAll("button").length).toBe(2);
    expect([...document.querySelectorAll("td")].map((cell) => cell.textContent)).toEqual([
      "12",
      "38",
    ]);
  },
);

it("cancels a queued chart readout on Escape", async () => {
  await render(Bar, {
    data: [{ day: "Mon", a: 12 }],
    x: "day",
    series: [{ label: "Studio", value: "a" }],
    interactive: true,
  });
  const plot = document.querySelector<HTMLElement>(".cartesian-root")!;
  await expect.poll(() => plot.querySelector("svg")).not.toBeNull();
  plot.focus();
  fire(plot, "pointermove");
  plot.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  await new Promise<void>((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
  );
  await tick();
  expect(document.querySelector('[aria-live="polite"]')?.textContent?.trim()).toBe("");
});

it("keeps keyboard selection and focus after pointer cancellation in RTL", async () => {
  document.documentElement.dir = "rtl";
  const commit = vi.fn();
  await render(Slider, { ariaLabel: "Opacity", value: 20, onValueCommit: commit });
  const root = slot("slider-root");
  fire(root, "pointerdown");
  fire(root, "lostpointercapture");
  await expect.element(page.getByRole("slider")).toHaveFocus();
  await userEvent.keyboard("{ArrowLeft}{Home}{End}");
  expect(commit.mock.calls.map((args) => args[0])).toEqual([21, 0, 100]);
});

it("ignores an old release after Escape and immediate reopen", async () => {
  await open();
  const header = slot("panel-header");
  fire(header, "pointerdown");
  fire(header, "pointermove", 6);
  fire(header, "pointermove", 250);
  await userEvent.keyboard("{Escape}");
  await expect.element(button("Edit")).toHaveFocus();
  await button("Edit").click();
  fire(window, "pointerup", 600);
  await expect.element(page.getByRole("dialog")).toBeVisible();
  expect(slot("panel-content").style.transform).toBe("");
});

it.each([390, 1280])("restores keyboard focus after repeated menu opens at %ipx", async (width) => {
  await page.viewport(width, 840);
  document.documentElement.classList.add("dark");
  try {
    await open();
    const trigger = button("Actions");
    for (let i = 0; i < 3; i++) {
      await trigger.click();
      const menu = page.getByRole("menu");
      await expect.element(menu).toBeVisible();
      await expect.poll(() => menu.element().contains(document.activeElement)).toBe(true);
      await userEvent.keyboard("{End}");
      await expect.element(page.getByRole("menuitem", { name: "Copy" })).toHaveFocus();
      await userEvent.keyboard("{Escape}");
      await expect.element(trigger).toHaveFocus();
    }
  } finally {
    document.documentElement.classList.remove("dark");
    await page.viewport(320, 780);
  }
});
