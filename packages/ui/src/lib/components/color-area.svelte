<script lang="ts">
  import type { HSVColor } from "../color.js";

  /** Saturation across, brightness up. The hue comes from the strip below it. */
  let {
    color,
    hex,
    label,
    oninput,
    oncommit,
  }: {
    color: HSVColor;
    hex: string;
    label: string;
    oninput: (color: HSVColor) => void;
    oncommit: (color: HSVColor) => void;
  } = $props();

  let area = $state<HTMLElement | null>(null);
  /** Where the color was when the drag began. Set only while one is under way. */
  let before: HSVColor | undefined;
  let latest: HSVColor | undefined;

  const clamped = (value: number) => Math.min(100, Math.max(0, value));

  function move(s: number, v: number): void {
    latest = { h: color.h, s: clamped(s), v: clamped(v) };
    oninput(latest);
  }

  function follow(event: PointerEvent): void {
    if (!area) return;
    const box = area.getBoundingClientRect();
    move(
      ((event.clientX - box.left) / box.width) * 100,
      100 - ((event.clientY - box.top) / box.height) * 100,
    );
  }

  function settle(): void {
    if (latest) oncommit(latest);
    latest = before = undefined;
  }

  const steps = new Map<string, [number, number]>([
    ["ArrowLeft", [-1, 0]],
    ["ArrowRight", [1, 0]],
    ["ArrowUp", [0, 1]],
    ["ArrowDown", [0, -1]],
    ["PageUp", [0, 10]],
    ["PageDown", [0, -10]],
    ["Home", [-100, 0]],
    ["End", [100, 0]],
  ]);
</script>

<div
  bind:this={area}
  dir="ltr"
  role="slider"
  tabindex="0"
  aria-label={label}
  aria-valuemin={0}
  aria-valuemax={100}
  aria-valuenow={Math.round(color.s)}
  aria-valuetext={hex.toUpperCase()}
  class="relative h-36 cursor-crosshair touch-none rounded-md ring-1 ring-foreground/10 outline-none ring-inset focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-popover"
  style:background="linear-gradient(to top, #000, #0000), linear-gradient(to right, #fff, hsl({color.h}
	100% 50%))"
  onpointerdown={(event) => {
    if (event.button !== 0) return;
    before = color;
    event.currentTarget.setPointerCapture(event.pointerId);
    follow(event);
  }}
  onpointermove={(event) => {
    if (before) follow(event);
  }}
  onpointerup={settle}
  onpointercancel={() => {
    if (before) move(before.s, before.v);
    settle();
  }}
  onkeydown={(event) => {
    const step = steps.get(event.key);
    if (!step) return;
    event.preventDefault();
    const by = event.shiftKey ? 10 : 1;
    move(color.s + step[0] * by, color.v + step[1] * by);
  }}
  onkeyup={settle}
  onblur={settle}
>
  <span
    class="pointer-events-none absolute size-4 -translate-x-1/2 translate-y-1/2 rounded-full border-2 border-background ring-1 ring-foreground/60"
    style:left="{color.s}%"
    style:bottom="{color.v}%"
    style:background={hex}
  ></span>
</div>
