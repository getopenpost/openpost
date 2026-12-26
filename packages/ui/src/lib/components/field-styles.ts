/**
 * One look and one size scale for everything that draws a field: Input,
 * Textarea, Select trigger, NativeSelect, InputGroup and the colour field.
 *
 * Height, text, padding and radius belong together. Pick a size instead of
 * overriding one of them from a caller. `default` and `sm` match the Button of
 * the same name; `xs` is a 24px editor row. Touch screens get 44px and 16px
 * text at every size, because iOS zooms into smaller text.
 */
export type FieldSize = "default" | "sm" | "xs";

/** Border, fill and states. The size classes own the metrics. */
export const fieldSurfaceClass =
  "border border-field-border bg-field text-field-foreground transition-colors [transition-duration:var(--theme-duration-fast)] outline-none hover:bg-field-hover";

/** States of a control that takes focus itself; InputGroup mirrors them from its child. */
export const fieldStateClass =
  "focus-visible:border-ring focus-visible:bg-field-focus focus-visible:ring-2 focus-visible:ring-ring/30 disabled:cursor-not-allowed disabled:border-transparent disabled:bg-field-disabled disabled:text-field-disabled-foreground aria-invalid:border-destructive aria-invalid:ring-2 aria-invalid:ring-destructive/20 dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40";

/** Text size and corners, shared with multi-line fields. */
export const fieldTextClass: Record<FieldSize, string> = {
  default: "rounded-md text-sm [@media(pointer:coarse)]:text-base",
  sm: "rounded-md text-sm [@media(pointer:coarse)]:text-base",
  xs: "rounded-[0.3125rem] text-[0.75rem]/4 [@media(pointer:coarse)]:text-base",
};

/** Inline padding. */
export const fieldPaddingClass: Record<FieldSize, string> = {
  default: "px-3",
  sm: "px-2.5",
  xs: "px-1.5",
};

/** Height of a single-line field. */
export const fieldHeightClass: Record<FieldSize, string> = {
  default: "py-0 h-[var(--theme-control-height)] [@media(pointer:coarse)]:min-h-11",
  sm: "py-0 h-[var(--theme-compact-control-height)] [@media(pointer:coarse)]:min-h-11",
  xs: "py-0 h-6 [@media(pointer:coarse)]:min-h-11",
};

/** A whole single-line field: surface, states and one size. */
export function fieldClass(size: FieldSize = "default"): string {
  return `${fieldSurfaceClass} ${fieldStateClass} ${fieldTextClass[size]} ${fieldPaddingClass[size]} ${fieldHeightClass[size]}`;
}
