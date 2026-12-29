<script lang="ts">
  import { tick } from "svelte";
  import { Slider as SliderPrimitive } from "bits-ui";
  import { cn } from "../../utils";

  let {
    value = $bindable(0),
    min = 0,
    max = 100,
    step = 1,
    disabled = false,
    ariaLabel,
    ariaValueText,
    ariaDescribedBy,
    onValueChange,
    onValueCommit,
    onValueCancel,
    onKeydown,
    class: className,
    trackClass = "",
    rangeClass = "",
    dir,
  }: {
    value?: number;
    min?: number;
    max?: number;
    step?: number;
    disabled?: boolean;
    ariaLabel?: string;
    ariaValueText?: string;
    ariaDescribedBy?: string;
    onValueChange?: (value: number) => void;
    onValueCommit?: (value: number) => void;
    onValueCancel?: () => void;
    onKeydown?: (event: KeyboardEvent) => void;
    class?: string;
    trackClass?: string;
    rangeClass?: string;
    /** Fill direction; follows the document (so Arabic fills from the right) unless a track's meaning is fixed, such as a hue gradient. */
    dir?: "ltr" | "rtl";
  } = $props();

  let root = $state<HTMLElement | null>(null);
  // Follow the nearest `dir`, so sliders inside left-to-right editor canvases stay left-to-right.
  const resolvedDir = $derived(
    dir ?? (root?.closest("[dir]")?.getAttribute("dir") === "rtl" ? "rtl" : "ltr"),
  );

  let keyboardGestureActive = false;
  let pendingKeyboardCommit: number | null = null;
  let before: number | undefined;
  let generation = $state(0);
  let drag: AbortController | undefined;

  function startDrag(event: PointerEvent) {
    if (disabled || event.button !== 0 || drag) return;
    flushKeyboardCommit();
    before = value;
    drag = new AbortController();
    const { signal } = drag;
    window.addEventListener("blur", cancelGesture, { signal });
    const cancelPointer = (end: PointerEvent) => {
      if (end.pointerId === event.pointerId) cancelGesture();
    };
    window.addEventListener("pointercancel", cancelPointer, { signal, capture: true });
    window.addEventListener("lostpointercapture", cancelPointer, { signal, capture: true });
  }

  $effect(() => () => drag?.abort());

  function handleValueChange(nextValue: number): void {
    if (before === undefined) return;
    onValueChange?.(nextValue);
  }

  function endInteraction(): void {
    before = undefined;
    drag?.abort();
    drag = undefined;
  }

  function isSliderKey(key: string): boolean {
    return (
      key === "ArrowLeft" ||
      key === "ArrowRight" ||
      key === "ArrowUp" ||
      key === "ArrowDown" ||
      key === "PageUp" ||
      key === "PageDown" ||
      key === "Home" ||
      key === "End"
    );
  }

  function handleValueCommit(nextValue: number): void {
    if (keyboardGestureActive) {
      pendingKeyboardCommit = nextValue;
      return;
    }
    if (!drag) return;
    endInteraction();
    onValueCommit?.(nextValue);
  }

  function flushKeyboardCommit(): void {
    if (!keyboardGestureActive) return;
    keyboardGestureActive = false;
    endInteraction();
    if (pendingKeyboardCommit === null) return;
    const nextValue = pendingKeyboardCommit;
    pendingKeyboardCommit = null;
    onValueCommit?.(nextValue);
  }

  function cancelGesture(): void {
    if (before === undefined) return;
    value = before;
    // Bits only ends a drag on document pointerup/leave. Discard its active
    // document listeners so a later pointermove cannot change a cancelled value.
    if (drag) {
      const focused = root?.contains(document.activeElement);
      generation++;
      if (focused)
        void tick().then(() =>
          root?.querySelector<HTMLElement>('[role="slider"]')?.focus({ preventScroll: true }),
        );
    }
    keyboardGestureActive = false;
    pendingKeyboardCommit = null;
    endInteraction();
    onValueCancel?.();
  }
</script>

{#key generation}
  <SliderPrimitive.Root
    data-slot="slider-root"
    type="single"
    dir={resolvedDir}
    bind:ref={root}
    bind:value
    {min}
    {max}
    {step}
    {disabled}
    onValueChange={handleValueChange}
    onpointerdowncapture={startDrag}
    onValueCommit={handleValueCommit}
    onkeydowncapture={(event) => {
      if (event.key === "Escape" && before !== undefined) {
        event.preventDefault();
        event.stopPropagation();
        cancelGesture();
      } else if (!disabled && !drag && isSliderKey(event.key)) {
        keyboardGestureActive = true;
        before ??= value;
      }
    }}
    onkeydown={(event) => onKeydown?.(event)}
    onkeyup={(event) => {
      if (isSliderKey(event.key)) flushKeyboardCommit();
    }}
    onfocusout={(event) => {
      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) flushKeyboardCommit();
    }}
    class={cn(
      "relative flex h-5 w-full touch-none items-center select-none data-disabled:cursor-not-allowed data-disabled:opacity-50 [@media(pointer:coarse)]:h-11",
      className,
    )}
  >
    {#snippet children({ thumbItems })}
      <span
        data-slot="slider-track"
        class={cn("relative h-1.5 w-full grow overflow-hidden rounded-full bg-muted", trackClass)}
      >
        <SliderPrimitive.Range
          data-slot="slider-range"
          class={cn("absolute h-full bg-primary data-[orientation=vertical]:w-full", rangeClass)}
        />
      </span>
      {#each thumbItems as thumb (thumb.index)}
        <SliderPrimitive.Thumb
          index={thumb.index}
          aria-label={ariaLabel}
          aria-valuetext={ariaValueText}
          aria-describedby={ariaDescribedBy}
          data-slot="slider-thumb"
          class="relative block size-3.5 shrink-0 rounded-full border-0 bg-transparent shadow-none ring-ring/50 transition-[color,box-shadow] after:absolute after:top-1/2 after:left-1/2 after:size-3.5 after:-translate-x-1/2 after:-translate-y-1/2 after:rounded-full after:border-2 after:border-primary after:bg-background after:shadow-sm after:content-[''] hover:ring-4 focus-visible:ring-4 focus-visible:outline-none disabled:pointer-events-none disabled:opacity-50 md:border-2 md:border-primary md:bg-background md:shadow-sm md:after:hidden [@media(pointer:coarse)]:size-11 [@media(pointer:coarse)]:border-0 [@media(pointer:coarse)]:bg-transparent [@media(pointer:coarse)]:shadow-none [@media(pointer:coarse)]:after:block"
        />
      {/each}
    {/snippet}
  </SliderPrimitive.Root>
{/key}
