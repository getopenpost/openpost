/**
 * One look for every menu surface: dropdown, context menu and menubar.
 *
 * - Surfaces are opaque `bg-popover` with one border and shadow, never glass.
 * - Content never grows past the space Bits measures for it; it scrolls inside
 *   only when the viewport cannot fit it, and Floating UI flips it first.
 * - Rows share one height, highlight, destructive colour and shortcut column.
 *   The icon column is styled in `style.css` (`[data-menu-leading]`). A
 *   disabled row's reason is a hidden description (`[data-slot='menu-item-reason']`):
 *   it is announced after the row's name and shown as a hover tooltip, never
 *   as an inline line or as part of the name.
 * - Menus grow from their trigger and leave at once. Bits focuses a menu when the pointer
 *   leaves one of its rows, so a menu that fades out takes focus back from the trigger and
 *   loses it when it unmounts.
 */

const surface =
  "z-50 min-w-[min(9rem,calc(100vw-1rem))] max-w-[calc(100vw-1rem)] wrap-anywhere overflow-x-hidden overflow-y-auto overscroll-contain rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-(--theme-shadow-popover) duration-100 outline-none data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 motion-reduce:animate-none! **:data-[slot$=-item]:focus:bg-foreground/10 **:data-[slot$=-item]:data-highlighted:bg-foreground/10 **:data-[slot$=-separator]:bg-foreground/5 **:data-[slot$=-sub-trigger]:focus:bg-foreground/10 **:data-[slot$=-sub-trigger]:data-open:bg-foreground/10";

export const menuContentClass = {
  dropdown: `relative origin-(--bits-dropdown-menu-content-transform-origin) ${surface} max-h-(--bits-dropdown-menu-content-available-height)`,
  context: `relative origin-(--bits-context-menu-content-transform-origin) ${surface} max-h-(--bits-context-menu-content-available-height)`,
  menubar: `relative origin-(--bits-menubar-content-transform-origin) ${surface} max-h-(--bits-menubar-content-available-height)`,
} as const;

/**
 * A phone menu that rises from the bottom edge as a sheet. It keeps the menu
 * surface and rows; only placement and motion change.
 * It moves with transitions, never keyframes, so a finger can catch it halfway.
 */
export const menuSheetContentClass = `${surface} fixed inset-x-0 bottom-0 max-w-none max-h-[min(85dvh,40rem)] rounded-none rounded-t-xl border-x-0 border-b-0 px-2 pt-5 pb-[max(0.5rem,env(safe-area-inset-bottom))] animate-none! transition-[opacity,transform] duration-300 ease-[cubic-bezier(0.32,0.72,0,1)] data-closed:pointer-events-none data-closed:duration-200 motion-safe:starting:transform-[translateY(100%)] motion-safe:data-closed:transform-[translateY(100%)] motion-reduce:starting:opacity-0 motion-reduce:data-closed:opacity-0`;

/**
 * Sub-content height is capped by the space Bits measures for it. Bits names every
 * submenu's floating CSS variables `menu`, whichever kind of menu it belongs to.
 */
export const menuSubContentClass = {
  dropdown: `relative origin-(--bits-menu-content-transform-origin) ${surface} max-h-(--bits-menu-content-available-height) w-auto max-w-[calc(100vw-1rem)] min-w-32`,
  context: `relative origin-(--bits-menu-content-transform-origin) ${surface} max-h-(--bits-menu-content-available-height) min-w-32`,
  menubar: `relative origin-(--bits-menu-content-transform-origin) ${surface} max-h-(--bits-menu-content-available-height) min-w-32`,
} as const;

export const menuItemClass =
  "relative flex min-h-7 [@media(pointer:coarse)]:min-h-11 cursor-default flex-wrap items-center gap-x-2 rounded-md px-2 py-1 text-(length:--app-text-ui)/5 outline-hidden select-none focus:bg-accent focus:text-accent-foreground not-data-[variant=destructive]:focus:**:text-accent-foreground data-inset:ps-7.5 data-[variant=destructive]:text-action-destructive-foreground data-[variant=destructive]:focus:bg-action-destructive-hover data-[variant=destructive]:focus:text-action-destructive-foreground data-[variant=destructive]:*:[svg]:text-action-destructive-foreground data-disabled:pointer-events-none data-disabled:opacity-50 data-blocked:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-3.5";

/** Checkbox and radio rows put their check at the inline end, like every other menu. */
export const menuToggleItemClass =
  "relative flex min-h-7 [@media(pointer:coarse)]:min-h-11 cursor-default items-center gap-2 rounded-md py-1 pe-8 ps-2 text-(length:--app-text-ui)/5 outline-hidden select-none focus:bg-accent focus:text-accent-foreground focus:**:text-accent-foreground data-inset:ps-7.5 data-disabled:pointer-events-none data-disabled:opacity-50 data-blocked:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-3.5";

export const menuToggleIndicatorClass =
  "pointer-events-none absolute end-2 flex items-center justify-center";

export const menuSubTriggerClass =
  "flex min-h-7 [@media(pointer:coarse)]:min-h-11 cursor-default items-center gap-2 rounded-md px-2 py-1 text-(length:--app-text-ui)/5 outline-hidden select-none focus:bg-accent focus:text-accent-foreground not-data-[variant=destructive]:focus:**:text-accent-foreground data-inset:ps-7.5 data-open:bg-accent data-open:text-accent-foreground data-disabled:pointer-events-none data-disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-3.5";

/** Shortcuts sit in their own end column, at the label's size, in muted text. */
export const menuShortcutClass =
  "ms-auto ps-4 font-sans tracking-normal whitespace-nowrap text-muted-foreground tabular-nums";

export const menuLabelClass = "px-2 py-1.5 text-xs text-muted-foreground data-inset:ps-7.5";

export const menuGroupHeadingClass =
  "px-2 pt-1.5 pb-1 text-xs font-medium text-muted-foreground data-inset:ps-7.5";

export const menuSeparatorClass = "-mx-1 my-1 h-px bg-border/50";

/** Submenus open after a short pause so a diagonal sweep does not flash them. */
export const SUBMENU_OPEN_DELAY_MS = 100;

/**
 * A disabled row with a reason stays focusable and announced as unavailable, so
 * pointer, keyboard and screen-reader users all meet the reason. A disabled
 * row's `title` is treated as its reason when no `reason` is passed.
 */
export function menuItemReason(
  disabled: boolean | null | undefined,
  reason: string | null | undefined,
  title: string | null | undefined,
): string {
  if (!disabled) return "";
  return (reason ?? title ?? "").trim();
}

/** The document's reading direction; menus portal to the body, so they follow it. */
export function documentDirection(): "ltr" | "rtl" {
  return typeof document !== "undefined" && document.documentElement.dir === "rtl" ? "rtl" : "ltr";
}

/** Submenus open toward the inline end and flip when that side has no room. */
export function submenuSide(): "left" | "right" {
  return documentDirection() === "rtl" ? "left" : "right";
}
