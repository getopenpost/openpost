import type { ThemeFamilyId, ThemeManifest, ThemeScheme } from "../contracts.js";
import { colors, familyTypography, scheme, theme } from "./shared.js";

/**
 * Every built-in theme shares one recipe: Workshop's warm structure, Calm's
 * spacing, and the dither signature on actions, charts, progress, skeletons
 * and empty states. A palette only chooses colours, so each built-in reads as
 * the same product in a different ink.
 */
interface HousePalette {
  /** Hue of the accent and of the tint on selection and active navigation. */
  accentHue: number;
  /** Lightness and chroma of the focal fill in light and dark schemes. */
  focal: { light: [number, number]; dark: [number, number] };
  /** Hue and chroma of the paper and charcoal neutrals. */
  neutralHue: number;
  neutralChroma: number;
  /** Chroma of the selection tint. Monochrome palettes keep it near zero. */
  tintChroma: number;
  /** Focus ring colour when the charcoal ink would match the focal fill. */
  focus?: { light: string; dark: string };
  /** Five chart hues. The first carries the accent. */
  chartHues: readonly [number, number, number, number, number];
}

function round(value: number) {
  return Number(value.toFixed(3));
}

function ok(lightness: number, chroma: number, hue: number) {
  return `oklch(${round(lightness)} ${round(chroma)} ${hue})`;
}

function houseScheme(palette: HousePalette, appearance: ThemeScheme) {
  const dark = appearance === "dark";
  const { accentHue: hue, neutralHue: nh, tintChroma: tint } = palette;
  const nc = palette.neutralChroma;

  const canvas = dark ? ok(0.16, nc * 2.5, nh) : ok(0.985, nc, nh);
  const surface = dark ? ok(0.195, nc * 3, nh) : "oklch(1 0 0)";
  const raised = dark ? ok(0.225, nc * 3, nh) : "oklch(1 0 0)";
  const sunken = dark ? ok(0.135, nc * 2.5, nh) : ok(0.955, nc * 1.5, nh);
  const ink = dark ? ok(0.94, nc, nh) : ok(0.2, nc * 4, nh);
  const mutedInk = dark ? ok(0.72, nc * 2.5, nh) : ok(0.5, nc * 5, nh);
  const border = dark ? ok(0.28, nc * 3.5, nh) : ok(0.905, nc * 2, nh);
  const fieldBorder = dark ? ok(0.38, nc * 3.5, nh) : ok(0.82, nc * 2.5, nh);
  const navigationActive = dark ? ok(0.28, tint * 1.3, hue) : ok(0.935, tint, hue);
  const navigationActiveInk = dark ? ok(0.95, tint * 0.4, hue) : ok(0.25, tint * 2, hue);

  const [focalL, focalC] = dark ? palette.focal.dark : palette.focal.light;
  const focal = ok(focalL, focalC, hue);
  const focalInk = dark ? ok(0.14, nc * 3, nh) : ok(0.99, nc, nh);
  const focalHover = dark ? ok(focalL + 0.05, focalC * 0.92, hue) : ok(focalL - 0.04, focalC, hue);
  const focalActive = dark
    ? ok(focalL + 0.09, focalC * 0.82, hue)
    : ok(focalL - 0.08, focalC * 0.94, hue);

  const primary = dark ? ok(0.9, nc * 1.5, nh) : ok(0.24, nc * 5, nh);
  const primaryInk = dark ? ok(0.16, nc * 3, nh) : ok(0.985, nc, nh);
  const dangerFill = dark ? "oklch(0.35 0.1 25)" : "oklch(0.53 0.19 25)";
  const chart = (index: number) => {
    const chartHue = palette.chartHues[index]!;
    // Yellows and greens read lighter, so they sit a little higher to keep their chroma.
    const warm = chartHue >= 60 && chartHue <= 110;
    return dark
      ? ok(warm ? 0.8 : 0.74, 0.15, chartHue)
      : ok(warm ? 0.62 : 0.54, warm ? 0.14 : 0.16, chartHue);
  };

  return scheme(
    {
      colors: colors({
        canvas,
        ink,
        surface,
        surfaceRaised: raised,
        surfaceSunken: sunken,
        mutedInk,
        border,
        input: fieldBorder,
        fieldBorder,
        // The ring stays charcoal so it never blends into the focal fill it surrounds.
        focus: palette.focus ? (dark ? palette.focus.dark : palette.focus.light) : ink,
        caret: focal,
        link: dark ? ok(Math.max(focalL, 0.78), focalC * 0.85, hue) : ok(0.48, focalC, hue),
        selection: dark ? ok(0.3, tint * 1.4, hue) : ok(0.93, tint * 1.2, hue),
        selectionInk: ink,
        actionFocal: focal,
        actionFocalInk: focalInk,
        actionFocalHover: focalHover,
        actionFocalActive: focalActive,
        actionPrimary: primary,
        actionPrimaryInk: primaryInk,
        actionPrimaryHover: dark ? ok(0.94, nc, nh) : ok(0.2, nc * 4, nh),
        actionPrimaryActive: dark ? ok(0.97, nc, nh) : ok(0.16, nc * 4, nh),
        actionOrdinary: surface,
        actionOrdinaryInk: ink,
        actionOrdinaryBorder: fieldBorder,
        actionOrdinaryHover: dark ? raised : sunken,
        actionOrdinaryActive: navigationActive,
        danger: dark ? "oklch(0.66 0.19 25)" : "oklch(0.53 0.19 25)",
        dangerInk: dark ? "oklch(0.12 0.01 50)" : "oklch(0.99 0 0)",
        actionDestructive: `color-mix(in oklch, ${dangerFill} 12%, transparent)`,
        actionDestructiveHover: `color-mix(in oklch, ${dangerFill} 20%, transparent)`,
        actionDestructiveActive: `color-mix(in oklch, ${dangerFill} 28%, transparent)`,
        actionDestructiveInk: dark ? "oklch(0.83 0.12 25)" : "oklch(0.43 0.18 25)",
        success: dark ? "oklch(0.27 0.05 155)" : "oklch(0.95 0.03 155)",
        successInk: dark ? "oklch(0.82 0.11 155)" : "oklch(0.37 0.09 155)",
        warning: dark ? "oklch(0.28 0.05 85)" : "oklch(0.96 0.04 85)",
        warningInk: dark ? "oklch(0.86 0.11 85)" : "oklch(0.42 0.09 75)",
        info: dark ? "oklch(0.27 0.05 255)" : "oklch(0.95 0.025 255)",
        infoInk: dark ? "oklch(0.83 0.1 255)" : "oklch(0.42 0.13 255)",
        sidebar: dark ? sunken : ok(0.975, nc * 1.5, nh),
        sidebarInk: ink,
        sidebarActive: navigationActive,
        sidebarActiveInk: navigationActiveInk,
        navigationHover: dark ? ok(0.22, nc * 3, nh) : ok(0.95, nc * 2, nh),
        navigationActive,
        navigationActiveInk,
        chart1: chart(0),
        chart2: chart(1),
        chart3: chart(2),
        chart4: chart(3),
        chart5: chart(4),
      }),
      typography: familyTypography("geist", { titleTracking: "-0.02em" }),
      spacing: { sectionGap: "1.75rem", componentGap: "0.875rem" },
      shape: {
        radius: "0.5rem",
        radiusSm: "0.375rem",
        radiusMd: "0.5rem",
        radiusLg: "0.75rem",
        radiusMedia: "0.75rem",
      },
      elevation: { card: "none", focalAction: "none" },
      shell: { contentMaxWidth: "68rem", sidebarWidth: "15rem" },
      components: {
        button: "dither",
        card: "outlined",
        navigation: "quiet",
        tabs: "underline",
        input: "outlined",
        select: "outlined",
        badge: "tonal",
        toolbar: "flat",
        decoration: "dither",
      },
    },
    appearance,
  );
}

export function houseTheme(
  id: ThemeFamilyId,
  name: string,
  description: string,
  palette: HousePalette,
  revision = 1,
): ThemeManifest {
  return {
    ...theme(id, name, description, "lucide", {
      light: houseScheme(palette, "light"),
      dark: houseScheme(palette, "dark"),
    }),
    revision: `builtin-v${revision}`,
  };
}
