import type { TelemetrySurface } from "./index";

/** Where people decide to buy. Nothing else is ever recorded. */
const recordedPaths: Record<TelemetrySurface, ReadonlySet<string>> = {
  marketing: new Set(["/pricing"]),
  app: new Set(["/register", "/verify-email", "/legal-acceptance", "/onboarding", "/checkout"]),
  docs: new Set(),
};

/** Inside this attribute the words are OpenPost's own, so a recording may show them. */
const shownWords = "[data-replay-words]";
const wordAttributes =
  /^(?:alt|title|label|value|placeholder|content|srcdoc|aria-(?:label|description|placeholder|roledescription|valuetext))$/;
const addressAttributes = /^(?:href|xlink:href|src|srcset|poster|action|formaction|data|rr_src)$/;

export function isRecordedPath(surface: TelemetrySurface, path: string): boolean {
  return recordedPaths[surface].has(path.replace(/(?<=.)\/$/, ""));
}

function hideWords(text: string): string {
  return text.replace(/\S/g, "*");
}

/** An address without its query, which can hold a sign-in token or an email. */
function plainAddress(value: string, baseURL: string): URL | null {
  try {
    const url = new URL(value, baseURL);
    url.search = "";
    url.hash = "";
    url.username = "";
    url.password = "";
    return url;
  } catch {
    return null;
  }
}

function recordedPageAddress(value: string, surface: TelemetrySurface): string {
  const url = plainAddress(value, value);
  if (!url) return "";
  return isRecordedPath(surface, url.pathname) ? url.href : `${url.origin}/`;
}

/** Only files the page itself was built from. Uploaded pictures stay out. */
function builtFileAddress(value: string, baseURL: string): string {
  const url = plainAddress(value, baseURL);
  return url && url.pathname.startsWith("/_app/") ? url.href : "";
}

export function replayOptions(surface: TelemetrySurface): Record<string, unknown> {
  const options = {
    maskAllInputs: true,
    // Paddle's payment form is a frame. Its content is out of reach and its address is not ours.
    blockSelector: "iframe",
    recordCrossOriginIframes: false,
    recordHeaders: false,
    recordBody: false,
    collectFonts: false,
    captureCanvas: { recordCanvas: false },
    maskCapturedNetworkRequestFn: (request: { name?: string }) => ({
      name: recordedPageAddress(request.name ?? "", surface),
    }),
  };
  // The pricing page is the same for everyone. The app shows people their own details.
  if (surface === "marketing") return options;
  return {
    ...options,
    maskTextSelector: "*",
    maskTextFn: (text: string, element: Element | null) =>
      element?.closest(shownWords) ? text : hideWords(text),
    maskAttributeFn: (name: string, value: string, element: Element) => {
      if (wordAttributes.test(name)) return element.closest(shownWords) ? value : hideWords(value);
      if (addressAttributes.test(name)) return builtFileAddress(value, element.baseURI);
      return value;
    },
  };
}
