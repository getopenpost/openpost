export type TelemetrySurface = "app" | "marketing" | "docs";
export type TelemetryPreference = "persistent" | "cookieless" | "off";
export type TelemetryPreferenceStatus = TelemetryPreference | "undecided" | "unavailable";

export const telemetryConsentCopy = {
  title: "Cookies",
  description:
    "Our own analytics cookies show us how OpenPost is used. If you accept, we also record how you use the sign-up and checkout pages, with what you type hidden. No ads.",
  allowLabel: "Accept",
  offLabel: "Decline",
  optionsLabel: "More options",
  cookielessLabel: "Use cookie-free analytics",
  cookielessDescription:
    "We can count basic activity without analytics cookies or a personal profile.",
  privacyLabel: "Details",
  closeLabel: "Close",
} as const;

export * from "./chunk-recovery";
import { chunkFailureDiagnostics } from "./chunk-recovery";

export const telemetryPreferenceCookie = "openpost_analytics";
export const telemetryPreferencesEvent = "openpost:telemetry-preferences";

export interface BrowserTelemetryConfig {
  enabled: boolean;
  projectToken?: string;
  apiHost?: string;
  uiHost?: string;
  environment: string;
  edition: string;
  version?: string;
  revision?: string;
  surface: TelemetrySurface;
}

export { type TelemetryEventMap, type TelemetryEventName } from "./events";
import {
  allowlistedEventProperties,
  containsSensitiveValue,
  type TelemetryEventMap,
  type TelemetryEventName,
} from "./events";
import { isRecordedPath, replayOptions } from "./replay";

interface BrowserSDK {
  init(token: string, options: Record<string, unknown>): unknown;
  capture(event: string, properties?: Record<string, unknown>): unknown;
  captureException(error: Error, properties?: Record<string, unknown>): unknown;
  identify(distinctID: string, properties?: Record<string, unknown>): unknown;
  register(properties: Record<string, unknown>): unknown;
  reset(): unknown;
  opt_out_capturing(): unknown;
  get_distinct_id?(): string;
  get_session_id?(): string;
  get_property?(name: string): unknown;
  startSessionRecording?(): void;
  stopSessionRecording?(): void;
}

export interface TelemetryPreferenceStore {
  read(): TelemetryPreference | null;
  write(preference: TelemetryPreference): void;
  /** Whether this person accepted the wording that says some pages are recorded. */
  acceptedRecording(): boolean;
  privacySignalEnabled(): boolean;
  clearSDKState(projectToken: string): void;
  reload(): void;
}

type PendingEvent = {
  name: TelemetryEventName;
  properties: Record<string, unknown>;
};

type PendingException = { error: Error; properties: Record<string, unknown> };
type BrowserCaptureEvent = {
  event: string;
  properties?: Record<string, unknown>;
  // The SDK sends person properties beside the event properties, not in them.
  $set?: Record<string, unknown>;
  $set_once?: Record<string, unknown>;
  [key: string]: unknown;
};

const maxPendingEvents = 100;
const maxRememberedRouteTemplates = 100;
const resizeObserverDeliveryWarnings = new Set([
  "ResizeObserver loop completed with undelivered notifications.",
  "ResizeObserver loop limit exceeded",
]);
const contentlessScriptErrors = new Set(["script error", "script error."]);

function isErrorObject(value: unknown): value is Error | DOMException {
  return (
    value instanceof Error || (typeof DOMException !== "undefined" && value instanceof DOMException)
  );
}

// ResizeObserver warnings are delivery noise even with an error object.
// Only drop a cross-origin "Script error." when it has no error object.
function isResizeObserverWarning(value: unknown): boolean {
  const message = isErrorObject(value) ? value.message : value;
  return typeof message === "string" && resizeObserverDeliveryWarnings.has(message.trim());
}

// PostHog gives up on its own slow requests. That says nothing about our app.
function isAnalyticsTimeout(value: unknown): boolean {
  return isErrorObject(value) && value.message.startsWith("PostHog request timed out");
}

function isBenignBrowserWarning(value: unknown): boolean {
  return (
    isResizeObserverWarning(value) ||
    isAnalyticsTimeout(value) ||
    (typeof value === "string" && contentlessScriptErrors.has(value.trim().toLowerCase()))
  );
}

// v1 choices were made when nothing was recorded. They still hold for analytics,
// but only a choice made since v2 lets a page be recorded.
const telemetryPreferenceVersion = "v2";
const telemetryPreferenceVersions = new Set(["v1", telemetryPreferenceVersion]);
const telemetryPreferenceMaxAgeSeconds = 365 * 24 * 60 * 60;

const browserPreferenceStore: TelemetryPreferenceStore = {
  read: readBrowserTelemetryPreference,
  write: writeBrowserTelemetryPreference,
  acceptedRecording: () => readBrowserTelemetryChoice()?.version === telemetryPreferenceVersion,
  privacySignalEnabled: browserPrivacySignalEnabled,
  clearSDKState: clearBrowserSDKState,
  reload: () => window.location.reload(),
};

export class BrowserTelemetry {
  private loadedSDK: BrowserSDK | null;
  private loadingSDK: Promise<void> | null = null;
  private sdkLoadAttempts = 0;
  private sdkRetryTimer: ReturnType<typeof setTimeout> | null = null;
  private configured = false;
  private disabled = false;
  private config: BrowserTelemetryConfig | null = null;
  private preference: TelemetryPreferenceStatus = "unavailable";
  private preferenceListeners = new Set<(preference: TelemetryPreferenceStatus) => void>();
  private activeUserID: string | null = null;
  private pendingUserID: string | null = null;
  private pendingInstanceAdmin = false;
  private pendingEvents: PendingEvent[] = [];
  private pendingPageViews: string[] = [];
  private pendingExceptions: PendingException[] = [];
  private capturedErrors = new WeakSet<object>();
  private currentPagePath: string | null = null;
  private requestedPagePath: string | null = null;
  private previousPagePath: string | null = null;
  private routeTemplates = new Map<string, string>();
  private recording = false;

  constructor(
    private readonly sdkSource: BrowserSDK | (() => Promise<BrowserSDK>),
    private readonly runtimeAvailable: () => boolean = () => typeof window !== "undefined",
    private readonly preferenceStore: TelemetryPreferenceStore = browserPreferenceStore,
    private readonly loadRecorder: () => Promise<unknown> = async () => {},
  ) {
    this.loadedSDK = typeof sdkSource === "function" ? null : sdkSource;
  }

  private get sdk(): BrowserSDK {
    if (!this.loadedSDK) throw new Error("Telemetry SDK is not loaded");
    return this.loadedSDK;
  }

  // Only for best-effort calls. Identity failures must still disable capture.
  private trySDK(action: (sdk: BrowserSDK) => void): void {
    try {
      action(this.sdk);
    } catch {
      // Optional telemetry cannot change product outcomes.
    }
  }

  private get consentedMode() {
    return this.preference === "persistent" || this.preference === "cookieless"
      ? this.preference
      : undefined;
  }

  private loadSDK(): void {
    if (this.loadingSDK || typeof this.sdkSource !== "function" || this.sdkLoadAttempts >= 4)
      return;
    this.sdkLoadAttempts++;
    this.loadingSDK = this.sdkSource()
      .then((sdk) => {
        this.loadedSDK = sdk;
        if (this.config) this.configure(this.config);
      })
      .catch(() => {
        // Only consented activity remains buffered. A temporary failed download
        // must not discard the intent events that make conversion measurable.
        if (this.sdkLoadAttempts < 4 && !this.disabled && this.consentedMode) {
          this.sdkRetryTimer = setTimeout(
            () => {
              this.sdkRetryTimer = null;
              this.loadSDK();
            },
            1000 * this.sdkLoadAttempts ** 2,
          );
        }
      })
      .finally(() => {
        this.loadingSDK = null;
      });
  }

  private cancelSDKRetry(): void {
    if (this.sdkRetryTimer !== null) clearTimeout(this.sdkRetryTimer);
    this.sdkRetryTimer = null;
  }

  private canQueueCapture(): boolean {
    return (
      !this.config ||
      Boolean(this.consentedMode && (this.loadingSDK || this.sdkRetryTimer !== null))
    );
  }

  configure(config: BrowserTelemetryConfig): void {
    if (!this.runtimeAvailable()) return;
    this.cancelSDKRetry();
    if (!this.loadingSDK) this.sdkLoadAttempts = 0;
    this.config = config;
    if (!config.enabled || !config.projectToken?.trim() || !config.apiHost?.trim()) {
      this.disabled = true;
      this.setPreferenceStatus("unavailable");
      this.clearPendingCapture();
      if (this.configured) this.stopSDKCapture();
      return;
    }

    this.disabled = false;
    const preference = this.preferenceStore.privacySignalEnabled()
      ? "off"
      : (this.preferenceStore.read() ?? "undecided");
    this.setPreferenceStatus(preference);
    if (preference === "off" || preference === "undecided") {
      this.disabled = true;
      if (this.configured) this.stopSDKCapture();
      if (preference === "off") this.preferenceStore.clearSDKState(config.projectToken.trim());
      this.clearPendingCapture();
      return;
    }

    if (preference === "cookieless") {
      this.preferenceStore.clearSDKState(config.projectToken.trim());
    }

    this.initialize(config, preference);
  }

  private initialize(config: BrowserTelemetryConfig, preference: TelemetryPreference): void {
    if (preference === "off") return;
    if (!this.loadedSDK) {
      this.loadSDK();
      return;
    }

    try {
      this.sdk.init(config.projectToken!.trim(), {
        api_host: stripTrailingSlashes(config.apiHost!.trim()),
        ...(config.uiHost?.trim() ? { ui_host: stripTrailingSlashes(config.uiHost.trim()) } : {}),
        autocapture: false,
        capture_pageview: false,
        capture_pageleave: true,
        capture_heatmaps: false,
        capture_dead_clicks: false,
        capture_performance: {
          network_timing: false,
          web_vitals: true,
          web_vitals_allowed_metrics: ["CLS", "FCP", "INP", "LCP"],
          web_vitals_attribution: false,
        },
        before_send: (event: BrowserCaptureEvent | null) => this.sanitizeBrowserEvent(event),
        capture_exceptions: false,
        // updateRecording() turns this on for the few pages that may be recorded.
        disable_session_recording: true,
        session_recording: replayOptions(),
        disable_surveys: true,
        enable_recording_console_log: false,
        logs: { captureConsoleLogs: false },
        disable_capture_url_hashes: true,
        opt_out_useragent_filter: false,
        cross_subdomain_cookie: preference === "persistent",
        cookieWinsOnConflict: preference === "persistent",
        persistence: preference === "persistent" ? "localStorage+cookie" : "memory",
        ...(preference === "cookieless" ? { cookieless_mode: "always" } : {}),
        // The recursive sanitizeSDKProperties() pass below is the primary
        // removal layer for advertising/click identifiers. This SDK-level
        // denylist is defense in depth for properties the sanitizer cannot
        // reshape (for example SDK-registered super-properties applied
        // after before_send).
        property_denylist: clickIdentifierDenylist,
        person_profiles:
          preference === "persistent" && config.surface === "app" ? "identified_only" : "never",
        respect_dnt: true,
      });
      this.sdk.register(this.deploymentProperties(config, preference));
    } catch {
      this.disabled = true;
      this.clearPendingCapture();
      this.stopSDKCapture();
      return;
    }
    this.configured = true;
    this.disabled = false;

    if (preference === "persistent" && this.pendingUserID) {
      this.identify(this.pendingUserID, {
        isInstanceAdmin: this.pendingInstanceAdmin,
      });
    }
    for (const { name, properties } of this.pendingEvents.splice(0)) {
      this.trySDK((sdk) => sdk.capture(name, properties));
    }
    const pendingPageViews = this.pendingPageViews.splice(0);
    for (const pathname of pendingPageViews) this.capturePageView(pathname);
    for (const { error, properties } of this.pendingExceptions.splice(0)) {
      this.trySDK((sdk) =>
        sdk.captureException(error, { ...this.deploymentProperties(), ...properties }),
      );
    }
    if (this.requestedPagePath && pendingPageViews.length === 0) {
      this.capturePageView(this.requestedPagePath);
    }
  }

  capture<Name extends TelemetryEventName>(
    name: Name,
    ...args: TelemetryEventMap[Name] extends Record<string, never>
      ? [properties?: TelemetryEventMap[Name]]
      : [properties: TelemetryEventMap[Name]]
  ): void {
    if (this.disabled) return;
    const properties = allowlistedEventProperties(name, (args[0] ?? {}) as Record<string, unknown>);
    if (properties === null) return;
    if (!this.configured) {
      if (this.canQueueCapture() && this.pendingEvents.length < maxPendingEvents)
        this.pendingEvents.push({ name, properties });
      return;
    }
    this.trySDK((sdk) => sdk.capture(name, properties));
  }

  capturePageView(pathname: string, _title?: string): void {
    if (typeof window === "undefined") return;
    const path = cleanPath(pathname);
    this.requestedPagePath = path;
    this.rememberRouteTemplate(cleanPath(window.location.pathname), path);
    if (this.disabled) return;
    if (!this.configured) {
      if (this.canQueueCapture() && this.pendingPageViews.length < maxPendingEvents) {
        this.pendingPageViews.push(path);
      }
      return;
    }
    this.previousPagePath = this.currentPagePath;
    this.currentPagePath = path;
    this.trySDK((sdk) =>
      sdk.capture("$pageview", { $current_url: `${window.location.origin}${path}`, path }),
    );
    this.updateRecording();
  }

  private mayRecord(): boolean {
    return (
      this.configured &&
      !this.disabled &&
      this.preference === "persistent" &&
      // A self-hosted server never records anyone.
      this.config?.edition === "cloud" &&
      this.preferenceStore.acceptedRecording()
    );
  }

  private updateRecording(): void {
    const wanted =
      this.mayRecord() &&
      this.currentPagePath !== null &&
      isRecordedPath(this.config!.surface, this.currentPagePath);
    if (wanted === this.recording) return;
    this.recording = wanted;
    if (!wanted) {
      this.trySDK((sdk) => sdk.stopSessionRecording?.());
      return;
    }
    this.loadRecorder().then(
      () => {
        // The person may have moved on while the recorder downloaded.
        if (this.recording && this.mayRecord()) this.trySDK((sdk) => sdk.startSessionRecording?.());
      },
      () => {
        this.recording = false;
      },
    );
  }

  private sanitizeBrowserEvent(event: BrowserCaptureEvent | null): BrowserCaptureEvent | null {
    if (this.disabled || !this.consentedMode) return null;
    if (!event?.properties) return event;
    const fallbackPath = this.currentPagePath ?? "/unknown";
    const currentPath = routeTemplateForEvent(event.properties, this.routeTemplates, fallbackPath);
    const previousPath = event.event === "$pageview" ? this.previousPagePath : this.currentPagePath;
    const sanitize = (properties: Record<string, unknown>) =>
      sanitizeSDKProperties(properties, currentPath, previousPath, this.routeTemplates);
    const personProperties = {
      ...(event.$set ? { $set: sanitize(event.$set) } : {}),
      ...(event.$set_once ? { $set_once: sanitize(event.$set_once) } : {}),
    };
    // A recording is masked while it is made, by replayOptions(). Changing it here would break it.
    if (event.event === "$snapshot")
      return this.mayRecord() ? { ...event, ...personProperties } : null;
    return {
      ...event,
      ...personProperties,
      properties: {
        ...sanitize(event.properties),
        client: "web",
        audience: this.pendingUserID ? "authenticated" : "anonymous",
        $internal_or_test_user: this.config?.edition === "cloud" && this.pendingInstanceAdmin,
      },
    };
  }

  private rememberRouteTemplate(rawPath: string, routeTemplate: string): void {
    this.routeTemplates.delete(rawPath);
    this.routeTemplates.set(rawPath, routeTemplate);
    this.routeTemplates.set(routeTemplate, routeTemplate);
    while (this.routeTemplates.size > maxRememberedRouteTemplates) {
      const oldest = this.routeTemplates.keys().next().value;
      if (typeof oldest !== "string") break;
      this.routeTemplates.delete(oldest);
    }
  }

  identify(userID: string, options: { isInstanceAdmin?: boolean } = {}): void {
    const normalized = userID.trim();
    if (!normalized || containsSensitiveValue(normalized)) {
      this.resetIdentity();
      return;
    }
    if (this.pendingUserID !== null && this.pendingUserID !== normalized)
      this.clearPendingCapture();
    const adminChanged = this.pendingInstanceAdmin !== Boolean(options.isInstanceAdmin);
    this.pendingInstanceAdmin = Boolean(options.isInstanceAdmin);
    this.pendingUserID = normalized;
    if (
      !this.configured ||
      this.disabled ||
      this.preference !== "persistent" ||
      (this.activeUserID === normalized && !adminChanged)
    )
      return;
    try {
      if (this.activeUserID !== null) this.sdk.reset();
      this.sdk.identify(normalized, {
        $internal_or_test_user: this.config?.edition === "cloud" && this.pendingInstanceAdmin,
      });
      this.activeUserID = normalized;
    } catch {
      this.disabled = true;
      this.clearPendingCapture();
      this.stopSDKCapture();
      return;
    }
    // sdk.reset() clears super-properties; the deployment context below is
    // safe to re-register because it never contains user identity.
    this.restoreDeploymentProperties();
  }

  resetIdentity(): void {
    const signedOut = this.activeUserID !== null || !this.isAnonymousVisitor();
    this.clearPendingCapture();
    this.pendingUserID = null;
    this.pendingInstanceAdmin = false;
    this.activeUserID = null;
    if (this.configured && signedOut) {
      try {
        this.sdk.reset();
      } catch {
        this.disabled = true;
        this.stopSDKCapture();
      }
    }
    this.restoreDeploymentProperties();
  }

  // The app clears identity on every visit without a session. Someone who never
  // signed in keeps the ID the public site gave them, or their source is lost.
  private isAnonymousVisitor(): boolean {
    try {
      return this.configured && this.loadedSDK?.get_property?.("$user_state") === "anonymous";
    } catch {
      return false;
    }
  }

  private deploymentProperties(
    config = this.config,
    mode = this.consentedMode,
  ): Record<string, unknown> {
    return compactProperties({
      surface: config?.surface,
      environment: config?.environment,
      edition: config?.edition,
      version: config?.version,
      revision: config?.revision,
      analytics_mode: mode,
    });
  }

  private restoreDeploymentProperties(): void {
    if (!this.configured) return;
    this.trySDK((sdk) => sdk.register(this.deploymentProperties()));
  }

  captureException(error: unknown, properties: Record<string, unknown> = {}): void {
    if (this.disabled) return;
    if (typeof error === "object" && error !== null) {
      if (this.capturedErrors.has(error)) return;
      this.capturedErrors.add(error);
    }
    const sanitized = sanitizeError(error);
    const compacted = {
      ...this.deploymentProperties(),
      ...compactProperties(properties),
    };
    if (!this.configured) {
      if (this.canQueueCapture() && this.pendingExceptions.length < maxPendingEvents) {
        this.pendingExceptions.push({
          error: sanitized,
          properties: compacted,
        });
      }
      return;
    }
    this.trySDK((sdk) => sdk.captureException(sanitized, compacted));
  }

  requestHeaders(): Record<string, string> {
    if (!this.configured || this.disabled || this.preference !== "persistent") return {};
    try {
      const distinctID = this.sdk.get_distinct_id?.();
      const sessionID = this.sdk.get_session_id?.();
      return compactProperties({
        "X-PostHog-Distinct-ID": distinctID,
        "X-PostHog-Session-ID": sessionID,
      }) as Record<string, string>;
    } catch {
      return {};
    }
  }

  private stopSDKCapture(): void {
    // The before_send guard also prevents capture after local disablement.
    this.trySDK((sdk) => sdk.opt_out_capturing());
  }

  preferenceStatus(): TelemetryPreferenceStatus {
    return this.preference;
  }

  setPreference(preference: TelemetryPreference): void {
    if (!this.runtimeAvailable() || this.preference === "unavailable") return;
    const nextPreference = this.preferenceStore.privacySignalEnabled() ? "off" : preference;
    this.preferenceStore.write(nextPreference);
    if (nextPreference === this.preference) {
      this.updateRecording();
      return;
    }

    if (this.configured) {
      this.disabled = true;
      // opt_out_capturing() discards already-buffered SDK requests; reset()
      // alone only clears identity and would leave queued batches to flush.
      this.clearPendingCapture();
      this.stopSDKCapture();
      this.trySDK((sdk) => sdk.reset());
      if (this.config?.projectToken) {
        this.preferenceStore.clearSDKState(this.config.projectToken.trim());
      }
      this.setPreferenceStatus(nextPreference);
      // Reloading a stale consent cookie would immediately undo a decline.
      if (this.preferenceStore.read() === nextPreference) this.preferenceStore.reload();
      return;
    }

    this.setPreferenceStatus(nextPreference);
    if (nextPreference === "off") {
      this.cancelSDKRetry();
      this.clearPendingCapture();
      if (this.config?.projectToken) {
        this.preferenceStore.clearSDKState(this.config.projectToken.trim());
      }
      return;
    }
    if (this.config) {
      this.disabled = false;
      this.initialize(this.config, nextPreference);
    }
  }

  subscribePreference(listener: (preference: TelemetryPreferenceStatus) => void): () => void {
    this.preferenceListeners.add(listener);
    listener(this.preference);
    return () => this.preferenceListeners.delete(listener);
  }

  private setPreferenceStatus(preference: TelemetryPreferenceStatus): void {
    this.preference = preference;
    for (const listener of this.preferenceListeners) listener(preference);
  }

  private clearPendingCapture(): void {
    this.pendingEvents = [];
    this.pendingPageViews = [];
    this.pendingExceptions = [];
  }
}

const telemetry = new BrowserTelemetry(
  async () => {
    const { default: posthog } = await import("posthog-js");
    return posthog as unknown as BrowserSDK;
  },
  undefined,
  undefined,
  // Bundled, so the page never runs a script from another address.
  () => import("posthog-js/dist/posthog-recorder"),
);

export function configureTelemetry(config: BrowserTelemetryConfig): void {
  telemetry.configure(config);
}

export function captureTelemetryEvent<Name extends TelemetryEventName>(
  name: Name,
  ...args: TelemetryEventMap[Name] extends Record<string, never>
    ? [properties?: TelemetryEventMap[Name]]
    : [properties: TelemetryEventMap[Name]]
): void {
  telemetry.capture(name, ...(args as never));
}

export function captureTelemetryPageView(pathname: string, title?: string): void {
  telemetry.capturePageView(pathname, title);
}

export function identifyTelemetryUser(
  userID: string,
  options: { isInstanceAdmin?: boolean } = {},
): void {
  telemetry.identify(userID, options);
}

export function resetTelemetryIdentity(): void {
  telemetry.resetIdentity();
}

export function getTelemetryPreference(): TelemetryPreferenceStatus {
  return telemetry.preferenceStatus();
}

export function setTelemetryPreference(preference: TelemetryPreference): void {
  telemetry.setPreference(preference);
}

export function subscribeTelemetryPreference(
  listener: (preference: TelemetryPreferenceStatus) => void,
): () => void {
  return telemetry.subscribePreference(listener);
}

export function openTelemetryPreferences(): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(telemetryPreferencesEvent));
}

export function captureClientException(
  error: unknown,
  properties: Record<string, unknown> = {},
): void {
  telemetry.captureException(error, properties);
}

export function telemetryRequestHeaders(): Record<string, string> {
  return telemetry.requestHeaders();
}

export function telemetryDistinctID(): string {
  return telemetry.requestHeaders()["X-PostHog-Distinct-ID"] ?? "";
}

export function applyTelemetryRequestHeaders(
  headers: Headers,
  requestHeaders: Record<string, string> = telemetryRequestHeaders(),
): Headers {
  for (const [name, value] of Object.entries(requestHeaders)) {
    headers.set(name, value);
  }
  return headers;
}

function formatConsoleErrorArg(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean" || value == null) {
    return String(value);
  }
  try {
    const serialized = JSON.stringify(value);
    return typeof serialized === "string" ? serialized : "[unserializable]";
  } catch {
    return "[unserializable]";
  }
}

/**
 * Bridge console.error into exception telemetry so failures that are logged
 * but never thrown (failed loads, failed saves, guard failures) still reach
 * PostHog. The original console behavior is preserved, and a reentrancy guard
 * keeps telemetry's own logging from looping back in.
 */
export function installConsoleErrorBridge(
  capture: (error: unknown, properties: Record<string, unknown>) => void = captureClientException,
  target: Pick<Console, "error"> = console,
): () => void {
  const original = target.error;
  if (typeof original !== "function") return () => undefined;
  let capturing = false;
  const bridged = (...args: unknown[]) => {
    original.apply(target, args);
    if (capturing || args.length === 0) return;
    const originalError = args.find(isErrorObject);
    if (originalError && isResizeObserverWarning(originalError)) return;
    const error =
      originalError ??
      new Error(args.map(formatConsoleErrorArg).join(" ").trim() || "Console error");
    if (!originalError && isBenignBrowserWarning(error.message)) return;
    capturing = true;
    try {
      capture(error, { error_boundary: "console_error" });
    } finally {
      capturing = false;
    }
  };
  target.error = bridged as Console["error"];
  return () => {
    if (target.error === bridged) target.error = original;
  };
}

export function installGlobalErrorCapture(): () => void {
  if (typeof window === "undefined") return () => undefined;
  const onError = (event: ErrorEvent) => {
    if (event.defaultPrevented) return;
    // Browsers report deferred ResizeObserver notifications without a thrown application error.
    // Contentless cross-origin "Script error." reports carry no stack either.
    if (!event.error && isBenignBrowserWarning(event.message)) return;
    if (event.error && isResizeObserverWarning(event.error)) return;
    const error = event.error ?? new Error(event.message);
    captureClientException(error, {
      error_boundary: "window_error",
      ...chunkFailureDiagnostics(error),
    });
  };
  const onUnhandledRejection = (event: PromiseRejectionEvent) => {
    if (event.defaultPrevented) return;
    if (isBenignBrowserWarning(event.reason)) return;
    captureClientException(event.reason, {
      error_boundary: "unhandled_rejection",
      ...chunkFailureDiagnostics(event.reason),
    });
  };
  window.addEventListener("error", onError);
  window.addEventListener("unhandledrejection", onUnhandledRejection);
  const uninstallConsoleBridge = installConsoleErrorBridge();
  return () => {
    window.removeEventListener("error", onError);
    window.removeEventListener("unhandledrejection", onUnhandledRejection);
    uninstallConsoleBridge();
  };
}

function readBrowserTelemetryPreference(): TelemetryPreference | null {
  return readBrowserTelemetryChoice()?.preference ?? null;
}

function readBrowserTelemetryChoice(): {
  version: string;
  preference: TelemetryPreference;
} | null {
  if (typeof document === "undefined") return null;
  let value: string;
  try {
    const encoded = document.cookie
      .split(";")
      .map((part) => part.trim())
      .find((part) => part.startsWith(`${telemetryPreferenceCookie}=`))
      ?.slice(telemetryPreferenceCookie.length + 1);
    if (!encoded) return null;
    value = decodeURIComponent(encoded);
  } catch {
    // A blocked cookie jar or malformed escape sequence grants no consent.
    return null;
  }
  const [version, preference, ...extra] = value.split(":");
  if (
    version === undefined ||
    !telemetryPreferenceVersions.has(version) ||
    extra.length > 0 ||
    !isTelemetryPreference(preference)
  ) {
    return null;
  }
  return { version, preference };
}

function writeBrowserTelemetryPreference(preference: TelemetryPreference): void {
  const attributes = [
    `${telemetryPreferenceCookie}=${encodeURIComponent(`${telemetryPreferenceVersion}:${preference}`)}`,
    "Path=/",
    `Max-Age=${telemetryPreferenceMaxAgeSeconds}`,
    "SameSite=Lax",
  ];
  if (window.location.protocol === "https:") attributes.push("Secure");
  if (isOpenPostHostedHostname(window.location.hostname)) attributes.push("Domain=.openpo.st");
  writeCookie(attributes);
}

function writeCookie(attributes: string[]): void {
  try {
    document.cookie = attributes.join("; ");
  } catch {
    // A browser may disable cookies. Declining must still stop capture in memory.
  }
}

function browserPrivacySignalEnabled(): boolean {
  if (typeof navigator === "undefined") return false;
  const privacyNavigator = navigator as Navigator & {
    globalPrivacyControl?: boolean;
    msDoNotTrack?: string;
  };
  return (
    privacyNavigator.globalPrivacyControl === true ||
    [privacyNavigator.doNotTrack, privacyNavigator.msDoNotTrack].some((value) => value === "1")
  );
}

function clearBrowserSDKState(projectToken: string): void {
  if (!projectToken) return;
  const keys = [`ph_${projectToken}_posthog`, `__ph_opt_in_out_${projectToken}`];
  for (const key of keys) {
    for (const storage of ["localStorage", "sessionStorage"] as const) {
      try {
        window[storage].removeItem(key);
      } catch {
        // Each store can be blocked independently.
      }
    }
    const cookieAttributes = [
      `${key}=`,
      "Path=/",
      "Max-Age=0",
      "SameSite=Lax",
      ...(window.location.protocol === "https:" ? ["Secure"] : []),
    ];
    writeCookie(cookieAttributes);
    if (isOpenPostHostedHostname(window.location.hostname)) {
      writeCookie([...cookieAttributes, "Domain=.openpo.st"]);
    }
  }
}

function isTelemetryPreference(value: string | undefined): value is TelemetryPreference {
  return value === "persistent" || value === "cookieless" || value === "off";
}

function isOpenPostHostedHostname(hostname: string): boolean {
  return hostname === "openpo.st" || hostname.endsWith(".openpo.st");
}

function compactProperties(properties: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(properties)
      .filter(([, value]) => value !== undefined)
      .map(([key, value]) => [key, sanitizePropertyValue(value)]),
  );
}

function cleanPath(pathname: string): string {
  try {
    return new URL(pathname, "https://openpost.invalid").pathname;
  } catch {
    return "/";
  }
}

function sanitizeSDKProperties(
  properties: Record<string, unknown>,
  currentPath: string,
  previousPath: string | null,
  routeTemplates: ReadonlyMap<string, string>,
): Record<string, unknown> {
  const sanitized: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(properties)) {
    if (key === "title" || key === "$title" || key === "entries") continue;
    // Advertising/click identifiers emitted by the SDK (or arriving as
    // initial-property variants) are never product data. Drop them at
    // every nesting level: $set/$set_once containers, arrays, and nested
    // event-property objects all traverse this same sanitizer.
    if (clickIdentifierDenylist.includes(key)) continue;
    if (key === "$initial_current_url") {
      const visit = firstVisit(value, routeTemplates);
      sanitized[key] = `${visit.origin}${visit.path}`;
      continue;
    }
    if (key === "$initial_pathname") {
      sanitized[key] = firstVisit(properties.$initial_current_url ?? value, routeTemplates).path;
      continue;
    }
    if (key === "$current_url" || key === "$session_entry_url" || key === "navigationURL") {
      sanitized[key] = safeCurrentURL(value, currentPath, routeTemplates);
      continue;
    }
    if (key === "$pathname") {
      sanitized[key] = currentPath;
      continue;
    }
    if (key === "$session_entry_pathname") {
      sanitized[key] = routeTemplateForPath(value, routeTemplates, currentPath);
      continue;
    }
    if (key === "$prev_pageview_pathname") {
      sanitized[key] = routeTemplateForPath(value, routeTemplates, previousPath ?? currentPath);
      continue;
    }
    if (key === "$referrer" || key === "$initial_referrer" || key === "$session_entry_referrer") {
      sanitized[key] = safeReferrerOrigin(value);
      continue;
    }
    // PostHog parses Error.stack before this hook. Retain the same public asset
    // locations here so source-map resolution survives the second privacy pass.
    if (key === "filename" && typeof value === "string" && looksLikeURL(value)) {
      sanitized[key] = scrubStackURL(value);
      continue;
    }
    if (key === "url" && typeof value === "string") continue;
    if (key === "name" && typeof value === "string" && looksLikeURL(value)) continue;
    if (Array.isArray(value)) {
      sanitized[key] = value.map((entry) =>
        entry && typeof entry === "object"
          ? sanitizeSDKProperties(
              entry as Record<string, unknown>,
              currentPath,
              previousPath,
              routeTemplates,
            )
          : typeof entry === "string" && looksLikeURL(entry)
            ? "[redacted-url]"
            : entry,
      );
      continue;
    }
    if (value && typeof value === "object") {
      sanitized[key] = sanitizeSDKProperties(
        value as Record<string, unknown>,
        currentPath,
        previousPath,
        routeTemplates,
      );
      continue;
    }
    sanitized[key] = typeof value === "string" && looksLikeURL(value) ? "[redacted-url]" : value;
  }
  return sanitized;
}

/**
 * Advertising/click identifiers the installed posthog-js SDK attaches to
 * events (campaign properties plus first-touch variants). Protocol and
 * application identifiers (distinct IDs, session/window IDs, workspace or
 * job IDs) are intentionally absent: they have separate privacy policies.
 */
const clickIdentifiers = [
  "fbclid",
  "gclid",
  "gclsrc",
  "dclid",
  "gbraid",
  "wbraid",
  "msclkid",
  "ttclid",
  "twclid",
  "li_fat_id",
  "igshid",
  "mc_cid",
  "rdt_cid",
  "epik",
  "qclid",
  "sccid",
  "irclid",
  "_kx",
];
const clickIdentifierDenylist = [
  ...clickIdentifiers,
  ...clickIdentifiers.map((key) => (key === "_kx" ? "$initial_kx" : `$initial_${key}`)),
];

function looksLikeURL(value: string): boolean {
  return /^(?:https?:)?\/\//iu.test(value.trim());
}

function routeTemplateForEvent(
  properties: Record<string, unknown>,
  routeTemplates: ReadonlyMap<string, string>,
  fallbackPath: string,
): string {
  for (const value of [properties.$current_url, properties.$pathname]) {
    const routeTemplate = routeTemplateForPath(value, routeTemplates);
    if (routeTemplate) return routeTemplate;
  }
  return fallbackPath;
}

function routeTemplateForPath(
  value: unknown,
  routeTemplates: ReadonlyMap<string, string>,
  fallbackPath?: string,
): string {
  if (typeof value !== "string") return fallbackPath ?? "";
  const path = cleanPath(value);
  return routeTemplates.get(path) ?? fallbackPath ?? "";
}

function safeCurrentURL(
  value: unknown,
  fallbackPath: string,
  routeTemplates: ReadonlyMap<string, string>,
): string {
  if (typeof value === "string") {
    try {
      const url = new URL(value, window.location.origin);
      const pathname = routeTemplates.get(url.pathname) ?? fallbackPath;
      return `${url.origin}${pathname}`;
    } catch {
      // Fall through to the current browser origin.
    }
  }
  return `${window.location.origin}${fallbackPath}`;
}

// A first visit can be on another OpenPost surface or in an earlier page load,
// so its route may be unknown here. Only plain public-site paths are kept as is.
function firstVisit(
  value: unknown,
  routeTemplates: ReadonlyMap<string, string>,
): { origin: string; path: string } {
  const unknown = { origin: window.location.origin, path: "/unknown" };
  if (typeof value !== "string") return unknown;
  try {
    const url = new URL(value, window.location.origin);
    const publicPath =
      url.origin === "https://openpo.st" && /^\/[a-z0-9/-]*$/.test(url.pathname)
        ? url.pathname
        : undefined;
    return {
      origin: url.origin,
      path: routeTemplates.get(url.pathname) ?? publicPath ?? unknown.path,
    };
  } catch {
    return unknown;
  }
}

function safeReferrerOrigin(value: unknown): string {
  if (typeof value !== "string" || value.length === 0) return "";
  try {
    return new URL(value).origin;
  } catch {
    return "[redacted-url]";
  }
}

function stripTrailingSlashes(value: string): string {
  let end = value.length;
  while (value[end - 1] === "/") end--;
  return value.slice(0, end);
}

function sanitizeError(value: unknown): Error {
  const source =
    value instanceof Error
      ? value
      : typeof Event !== "undefined" && value instanceof Event
        ? new Error(`${value.constructor.name || "Event"}: ${value.type || "unknown"}`)
        : (errorFromObject(value) ??
          new Error(typeof value === "string" ? value : "Unknown client error"));
  // Production Svelte errors contain only a documentation URL. Preserve the
  // public error code before URL redaction, without retaining query values.
  const message = (source.message || "Unknown client error").replace(
    /https:\/\/svelte\.dev\/e\/([a-z_]+)(?:[?#]\S*|(?=\s|$))/g,
    "Svelte error: $1",
  );
  const result = new Error(scrubPropertyString(message));
  result.name = source.name || "Error";
  if (source.stack) result.stack = scrubStack(source.stack);
  return result;
}

function errorFromObject(value: unknown): Error | null {
  if (typeof value !== "object" || value === null) return null;
  try {
    const message = Object.getOwnPropertyDescriptor(value, "message")?.value;
    if (typeof message !== "string" || !message) return null;
    const error = new Error(message);
    const name = Object.getOwnPropertyDescriptor(value, "name")?.value;
    if (typeof name === "string" && /^[A-Za-z][A-Za-z0-9]{0,63}$/.test(name)) {
      error.name = name;
    }
    const stack = Object.getOwnPropertyDescriptor(value, "stack")?.value;
    if (typeof stack === "string") error.stack = stack;
    return error;
  } catch {
    return null;
  }
}

function sanitizePropertyValue(value: unknown): unknown {
  if (typeof value === "string") return scrubPropertyString(value);
  if (Array.isArray(value)) return value.map(sanitizePropertyValue);
  if (value && typeof value === "object") {
    return compactProperties(value as Record<string, unknown>);
  }
  return value;
}

function scrubPropertyString(value: string): string {
  return truncate(
    scrubSensitiveText(value).replace(/https?:\/\/[^\s)\]}]+/gi, "[redacted-url]"),
    200,
  );
}

function scrubStack(value: string): string {
  return scrubSensitiveText(value.replace(/https?:\/\/[^\s)\]}]+/gi, scrubStackURL));
}

function scrubStackURL(value: string): string {
  const withoutQueryOrFragment = value.split(/[?#]/, 1)[0]!;
  try {
    const url = new URL(withoutQueryOrFragment);
    if (typeof window === "undefined" || url.origin !== window.location.origin) {
      return "[redacted-url]";
    }
    const pathname = url.pathname;
    if (
      // SvelteKit and the public static bundles keep compiled JavaScript
      // under /_app/immutable or /assets; the docs static export keeps it
      // under /_next/static or /docs/_next/static for its /docs base path.
      /^\/(?:_app\/immutable|assets|(?:docs\/)?_next\/static)\/[A-Za-z0-9._~!$&'()*+,;=:@%/-]+\.m?js(?::\d+){0,2}$/.test(
        pathname,
      )
    ) {
      return `${url.origin}${pathname}`;
    }
  } catch {
    // Invalid absolute URLs are redacted below.
  }
  return "[redacted-url]";
}

function scrubSensitiveText(value: string): string {
  return value
    .replace(/([?&](?:token|code|secret|key|signature|state)=)[^&\s)]+/gi, "$1[redacted]")
    .replace(/\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi, "Bearer [redacted]")
    .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, "[redacted-email]");
}

function truncate(value: string, maxLength: number): string {
  return value.length <= maxLength ? value : `${value.slice(0, maxLength - 1)}…`;
}
