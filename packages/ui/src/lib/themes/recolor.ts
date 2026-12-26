import type {
  ThemeColorToken,
  ThemeColorTokens,
  ThemeComponentRecipe,
  ThemeComponentRecipes,
  ThemeManifest,
  ThemeScheme,
  ThemeSchemeManifest,
} from "./contracts.js";
import { colorAlpha, oklch, toOklch, type Oklch } from "./oklch.js";
import {
  isSafeThemeSchemeManifestValues,
  themeColorContrastRatio,
  themeColorIssues,
} from "./validation.js";

/**
 * Changes one colour or one component of a theme and keeps the rest readable. Text moves lighter
 * or darker until it can be read on its new background, and hover and pressed states follow their
 * fill, so a theme edited here always passes the checks the server applies.
 */

/** Colours that sit a small step away from another one, and keep that step. */
const STATES: Partial<Record<ThemeColorToken, readonly ThemeColorToken[]>> = {
  surface: ["cardHover"],
  sidebar: ["navigationHover"],
  field: ["fieldHover", "fieldFocus"],
  actionLink: ["actionLinkHover"],
  actionFocal: ["actionFocalHover", "actionFocalActive"],
  actionPrimary: ["actionPrimaryHover", "actionPrimaryActive"],
  actionOrdinary: ["actionOrdinaryHover", "actionOrdinaryActive"],
  actionQuiet: ["actionQuietHover", "actionQuietActive"],
  actionDestructive: ["actionDestructiveHover", "actionDestructiveActive"],
};

/** Colours that change with another one for as long as the two are the same. */
const TWINS: Partial<Record<ThemeColorToken, readonly ThemeColorToken[]>> = {
  canvas: ["browserSurface"],
  surface: ["chrome", "browserChrome"],
  surfaceSunken: ["disabled", "fieldDisabled"],
  ink: [
    "chromeInk",
    "sidebarInk",
    "selectionInk",
    "workspaceInk",
    "fieldInk",
    "actionOrdinaryInk",
    "actionQuietInk",
    "focus",
  ],
  mutedInk: ["disabledInk", "fieldDisabledInk"],
  border: ["sidebarBorder"],
  selection: ["workspace"],
  actionFocal: ["brand", "caret"],
  actionFocalInk: ["brandInk"],
  actionLink: ["link"],
  fieldBorder: ["input", "actionOrdinaryBorder"],
  sidebarActive: ["navigationActive"],
  sidebarActiveInk: ["navigationActiveInk"],
};

const DITHERED_FILLS = ["actionFocal", "actionPrimary", "actionOrdinary"] as const;
const STEP = 0.02;
const OFFSETS = [
  0,
  ...Array.from({ length: 24 }, (_, index) => [(index + 1) * STEP, -(index + 1) * STEP]).flat(),
];
const FOCUS_BLUE = ["oklch(0.5 0.17 255)", "oklch(0.74 0.13 255)"];

function withColors(
  scheme: ThemeSchemeManifest,
  colors: Partial<ThemeColorTokens>,
): ThemeSchemeManifest {
  return { ...scheme, colors: { ...scheme.colors, ...colors } };
}

/** `state` at the same distance from `next` as it was from `previous`. */
function follow(previous: Oklch, state: string, next: Oklch): string {
  const from = toOklch(state) ?? previous;
  const distance = from.l - previous.l;
  const lightness = next.l + distance;
  return oklch(
    lightness >= 0 && lightness <= 1 ? lightness : next.l - distance,
    previous.c > 0.02 ? (next.c * from.c) / previous.c : next.c,
    next.h,
    colorAlpha(state),
  );
}

/** Puts a colour in place, together with the ones that depend on it. */
function place(
  scheme: ThemeSchemeManifest,
  token: ThemeColorToken,
  next: Oklch,
): ThemeSchemeManifest {
  const { colors } = scheme;
  const previous = colors[token];
  // A clear button has no colour of its own. Its states are measured from the page behind it.
  const clear = colorAlpha(previous) === 0;
  const from = toOklch(clear ? colors.canvas : previous) ?? next;
  const color = oklch(next.l, next.c, next.h, clear ? 1 : colorAlpha(previous));
  const changed: Partial<ThemeColorTokens> = { [token]: color };
  for (const twin of TWINS[token] ?? []) if (colors[twin] === previous) changed[twin] = color;
  for (const state of STATES[token] ?? []) changed[state] = follow(from, colors[state], next);
  return withColors(scheme, changed);
}

/** The same colour, lighter or darker, once it can be read on every one of `backgrounds`. */
function readableOn(
  colors: ThemeColorTokens,
  foreground: ThemeColorToken,
  backgrounds: readonly { token: ThemeColorToken; minimum: number }[],
): string {
  const color = toOklch(colors[foreground]);
  if (!color) return colors[foreground];
  const candidates = [...OFFSETS.map((offset) => color.l + offset), 0, 1]
    .filter((lightness) => lightness >= 0 && lightness <= 1)
    .map((lightness) => oklch(lightness, color.c, color.h));
  const reads = (candidate: string) =>
    backgrounds.every(({ token, minimum }) =>
      [colors.canvas, colors.surface].every(
        (base) => (themeColorContrastRatio(candidate, colors[token], base) ?? 0) >= minimum,
      ),
    );
  return candidates.find(reads) ?? colors[foreground];
}

function withReadableText(scheme: ThemeSchemeManifest): ThemeSchemeManifest {
  let next = scheme;
  // One text sits on several backgrounds, so moving it for one can need a second look at another.
  for (let round = 0; round < 6; round += 1) {
    const failing = new Map<ThemeColorToken, { token: ThemeColorToken; minimum: number }[]>();
    for (const { foreground, background, minimum } of themeColorIssues(next)) {
      if (!foreground || !background || !minimum) continue;
      failing.set(foreground, [...(failing.get(foreground) ?? []), { token: background, minimum }]);
    }
    if (failing.size === 0) return next;
    next = withColors(
      next,
      Object.fromEntries(
        [...failing].map(([foreground, backgrounds]) => [
          foreground,
          readableOn(next.colors, foreground, backgrounds),
        ]),
      ),
    );
  }
  return next;
}

/** The scheme with text and focus ring moved until every check passes, when that is enough. */
function settle(scheme: ThemeSchemeManifest, chosen?: ThemeColorToken) {
  if (isSafeThemeSchemeManifestValues(scheme)) return scheme;
  const next = withReadableText(scheme);
  if (isSafeThemeSchemeManifestValues(next)) return next;
  if (chosen === "focus" || !themeColorIssues(next).some(({ check }) => check === "focus"))
    return undefined;
  return [next.colors.ink, ...FOCUS_BLUE]
    .map((focus) => withColors(next, { focus }))
    .find(isSafeThemeSchemeManifestValues);
}

function recolored(scheme: ThemeSchemeManifest, token: ThemeColorToken, color: Oklch) {
  for (const offset of OFFSETS) {
    const lightness = color.l + offset;
    if (lightness < 0 || lightness > 1) continue;
    const next = settle(place(scheme, token, { ...color, l: lightness }), token);
    if (next) return next;
  }
  return undefined;
}

/**
 * Gives a theme's `token` another colour in one scheme. The colour itself moves lighter or darker
 * only when nothing around it can make up for it, and the caller can tell from the returned theme.
 * Undefined when no shade of it works there.
 */
export function applyThemeColor(
  theme: ThemeManifest,
  appearance: ThemeScheme,
  token: ThemeColorToken,
  color: string,
): ThemeManifest | undefined {
  const scheme = theme.schemes[appearance];
  const wanted = toOklch(color);
  if (!scheme || !wanted) return undefined;
  const next = recolored(scheme, token, wanted);
  return next && { ...theme, schemes: { ...theme.schemes, [appearance]: next } };
}

/** The dots of a dithered button need a fill some way from the text on it. */
function withBalancedDither(scheme: ThemeSchemeManifest): ThemeSchemeManifest {
  let next = scheme;
  for (const fill of DITHERED_FILLS) {
    const color = toOklch(next.colors[fill]);
    if (!color) continue;
    const balanced = OFFSETS.map((offset) => color.l + offset)
      .filter((lightness) => lightness >= 0 && lightness <= 1)
      .map((lightness) => withReadableText(place(next, fill, { ...color, l: lightness })))
      .find((candidate) => {
        const { colors } = candidate;
        const alone = Object.fromEntries(
          DITHERED_FILLS.flatMap((other) =>
            (["", "Ink", "Hover", "Active"] as const).map((part) => [
              `${other}${part}`,
              colors[`${fill}${part}`],
            ]),
          ),
        );
        return !themeColorIssues(withColors(candidate, alone)).some(
          ({ check }) => check === "dither-texture",
        );
      });
    if (balanced) next = balanced;
  }
  return next;
}

/** Changes how one kind of component is drawn, in every scheme. Undefined when the colours rule it out. */
export function applyThemeRecipe<Recipe extends ThemeComponentRecipe>(
  theme: ThemeManifest,
  recipe: Recipe,
  value: ThemeComponentRecipes[Recipe],
): ThemeManifest | undefined {
  const schemes = { ...theme.schemes };
  for (const appearance of theme.supportedSchemes) {
    const scheme = schemes[appearance];
    if (!scheme) continue;
    const drawn = { ...scheme, components: { ...scheme.components, [recipe]: value } };
    const next = settle(drawn) ?? settle(withBalancedDither(drawn));
    if (!next) return undefined;
    schemes[appearance] = next;
  }
  return { ...theme, schemes };
}
