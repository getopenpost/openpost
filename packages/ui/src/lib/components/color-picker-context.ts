import { getContext, setContext } from "svelte";

export interface ColorPickerPreset {
  id: string;
  name: string;
  value: string;
}

export interface ColorPickerPaletteSource {
  readonly brandColors: readonly ColorPickerPreset[];
  /** Colors already used in the open design, shown first. */
  readonly documentColors?: readonly string[];
  /** Fallback for pickers that do not pass their own recent colors. */
  readonly recentColors?: readonly string[];
}

const COLOR_PICKER_PALETTE = Symbol("openpost-color-picker-palette");

export function provideColorPickerPalette(source: ColorPickerPaletteSource): void {
  setContext(COLOR_PICKER_PALETTE, source);
}

export function useOptionalColorPickerPalette(): ColorPickerPaletteSource | undefined {
  return getContext<ColorPickerPaletteSource | undefined>(COLOR_PICKER_PALETTE);
}
