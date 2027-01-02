import { isChunkLoadError } from "./chunk-recovery";

/**
 * The one list of things browsers report as errors although nothing in OpenPost
 * went wrong. Every reporter asks it, so a call site never has to.
 */
export function isNotAFailure(value: unknown): boolean {
  return (
    isCancellation(value) ||
    isResizeObserverWarning(value) ||
    isAnalyticsTimeout(value) ||
    isSkippedPageTransition(value) ||
    isContentlessScriptError(value) ||
    (isChunkLoadError(value) && isOffline())
  );
}

export function isErrorObject(value: unknown): value is Error | DOMException {
  return (
    value instanceof Error || (typeof DOMException !== "undefined" && value instanceof DOMException)
  );
}

const cancellationNames = new Set(["AbortError", "MediaImportCancelledError"]);

/** Somebody left the page, pressed Cancel or started the same work again. */
function isCancellation(value: unknown): boolean {
  return isErrorObject(value) && cancellationNames.has(value.name);
}

const resizeObserverDeliveryWarnings = new Set([
  "ResizeObserver loop completed with undelivered notifications.",
  "ResizeObserver loop limit exceeded",
]);

/** Delivery noise, with or without an error object. */
function isResizeObserverWarning(value: unknown): boolean {
  const message = isErrorObject(value) ? value.message : value;
  return typeof message === "string" && resizeObserverDeliveryWarnings.has(message.trim());
}

/** PostHog gives up on its own slow requests. That says nothing about our app. */
function isAnalyticsTimeout(value: unknown): boolean {
  return isErrorObject(value) && value.message.startsWith("PostHog request timed out");
}

/** The browser dropped the animation between two pages. The page itself changed. */
function isSkippedPageTransition(value: unknown): boolean {
  return (
    typeof DOMException !== "undefined" &&
    value instanceof DOMException &&
    value.message.startsWith("Transition was ")
  );
}

const contentlessScriptErrors = new Set(["script error", "script error."]);

/** All a browser says about a script of another site. A real error with these words still counts. */
function isContentlessScriptError(value: unknown): boolean {
  return typeof value === "string" && contentlessScriptErrors.has(value.trim().toLowerCase());
}

/** Without a connection a page cannot load. The error page's retry fetches it later. */
function isOffline(): boolean {
  return typeof navigator !== "undefined" && navigator.onLine === false;
}
