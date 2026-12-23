// Gives Paddle's inline payment form the colours and shapes of our default
// theme. Paddle keeps one style per account, sandbox and live apart, so run it
// once for each after the default theme changes:
//
//   bun scripts/paddle-checkout-style.ts                      print the style
//   bun scripts/paddle-checkout-style.ts --key-file <path>    apply it
//
// The key needs checkout_settings.read and checkout_settings.write. Its prefix
// says whether it belongs to sandbox or live.
import { readFileSync } from "node:fs";

import { defaultTheme } from "../packages/ui/src/lib/themes/builtins/default";

type Scheme = "light" | "dark";

function hex(color: string): string {
  const value = Bun.color(color, "hex");
  if (!value) throw new Error(`Paddle needs a plain colour, not ${color}`);
  return value;
}

function modeStyle(scheme: Scheme) {
  const colors = defaultTheme.schemes[scheme]!.colors;
  const button = {
    background_color: hex(colors.actionOrdinary),
    background_color_hover: hex(colors.actionOrdinaryHover),
    border_color: hex(colors.actionOrdinaryBorder),
    border_color_hover: hex(colors.actionOrdinaryBorder),
    color: hex(colors.actionOrdinaryInk),
    color_hover: hex(colors.actionOrdinaryInk),
  };
  return {
    buttons: {
      payment_method: { border_color: hex(colors.input) },
      primary: {
        background_color: hex(colors.actionFocal),
        background_color_hover: hex(colors.actionFocalHover),
        border_color: hex(colors.actionFocal),
        border_color_hover: hex(colors.actionFocalHover),
        color: hex(colors.actionFocalInk),
        color_hover: hex(colors.actionFocalInk),
      },
      secondary: button,
    },
    globals: {
      focus_border_color_active: hex(colors.focus),
      focus_box_shadow_color_active: hex(colors.focus),
    },
    inputs: {
      background_color: hex(colors.field),
      border_color: hex(colors.fieldBorder),
      color: hex(colors.fieldInk),
      checkbox: { background_color: hex(colors.actionFocal) },
      text: { placeholder_color: hex(colors.mutedInk) },
    },
    labels: { color: hex(colors.ink) },
    links: { color: hex(colors.link), color_hover: hex(colors.actionLinkHover) },
    notifications: {
      container: { background_color: hex(colors.surfaceSunken), border_color: hex(colors.border) },
    },
  };
}

const style = {
  shared: {
    buttons: {
      focus_enabled: true,
      primary: { border_radius: "8px", border_width: "1px", font_size: "14px", height: "44px" },
      secondary: { border_radius: "8px", border_width: "1px", font_size: "14px", height: "40px" },
    },
    globals: {
      // Paddle writes its own notes in Lato whatever this says, so one font needs Lato.
      font_family: "Lato, Helvetica Neue, HelveticaNeue, Helvetica, Arial, sans-serif",
      use_container_padding: false,
    },
    inputs: {
      border_radius: "8px",
      border_width: "1px",
      box_shadow: false,
      font_size: "14px",
      height: "40px",
      checkbox: { border_radius: "4px" },
    },
    labels: { font_size: "13px", font_weight: "bold", position: "top-left", visible: true },
    links: { font_size: "13px" },
    notifications: { container: { border_radius: "8px" }, text: { font_size: "14px" } },
  },
  modes: { light: modeStyle("light"), dark: modeStyle("dark") },
};

const keyFile = process.argv.indexOf("--key-file");
if (keyFile === -1) {
  console.log(JSON.stringify(style, null, 2));
  process.exit(0);
}

const key = readFileSync(process.argv[keyFile + 1] ?? "", "utf8").trim();
const sandbox = key.startsWith("pdl_sdbx_");
if (!sandbox && !key.startsWith("pdl_live_")) throw new Error("This is not a Paddle API key");
const endpoint = `https://${sandbox ? "sandbox-api" : "api"}.paddle.com/checkout-styles`;

async function request(method: "GET" | "PATCH", body?: unknown) {
  const response = await fetch(endpoint, {
    method,
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(20_000),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`Paddle answered ${response.status}: ${text}`);
  return JSON.parse(text).data;
}

// Printed first, so the old style can be put back.
console.log(`Before (${sandbox ? "sandbox" : "live"}):`, JSON.stringify(await request("GET")));
await request("PATCH", style);
console.log("Applied.");
