import { afterEach, describe, expect, it, vi } from "vitest";
import {
  BrowserTelemetry,
  configureTelemetry,
  installConsoleErrorBridge,
  installGlobalErrorCapture,
  type BrowserTelemetryConfig,
  type TelemetryPreference,
} from "./index";

type Properties = Record<string, unknown>;
type SDKEvent = {
  event: string;
  properties: Properties;
  $set?: Properties;
  $set_once?: Properties;
};

function fakeSDK() {
  return {
    init: vi.fn<(token: string, options: Properties) => void>(),
    capture: vi.fn<(event: string, properties?: Properties) => void>(),
    captureException: vi.fn<(error: Error, properties?: Properties) => void>(),
    identify: vi.fn<(id: string, properties?: Properties) => void>(),
    register: vi.fn<(properties: Properties) => void>(),
    reset: vi.fn(),
    opt_out_capturing: vi.fn(),
    startSessionRecording: vi.fn(),
    stopSessionRecording: vi.fn(),
    get_distinct_id: vi.fn(() => "browser-user-1"),
    get_session_id: vi.fn(() => "session-1"),
    get_property: vi.fn<(name: string) => unknown>(),
  };
}

const globalSDK = fakeSDK();
vi.mock("posthog-js", () => ({ default: globalSDK }));

function settings(sdk: ReturnType<typeof fakeSDK>) {
  return sdk.init.mock.calls[0]![1] as Properties & {
    before_send: (event: SDKEvent) => SDKEvent | null;
  };
}

function preferenceStore(preference: TelemetryPreference | null = "persistent") {
  const store = {
    preference,
    privacySignal: false,
    acceptedRecording: () => false,
    read() {
      return this.preference;
    },
    write: vi.fn((value: TelemetryPreference) => {
      store.preference = value;
    }),
    privacySignalEnabled() {
      return this.privacySignal;
    },
    clearSDKState: vi.fn(),
    reload: vi.fn(),
  };
  return store;
}

function telemetry(preference: TelemetryPreference | null = "persistent") {
  const sdk = fakeSDK();
  const store = preferenceStore(preference);
  const subject = new BrowserTelemetry(sdk, () => true, store);
  return { sdk, store, subject };
}

function configuredTelemetry(preference: TelemetryPreference | null = "persistent") {
  const fixture = telemetry(preference);
  fixture.subject.configure(configuredApp);
  return fixture;
}

function loadingTelemetry(preference: TelemetryPreference | null = "persistent") {
  const sdk = fakeSDK();
  const store = preferenceStore(preference);
  let resolve!: (value: typeof sdk) => void;
  const pending = new Promise<typeof sdk>((done) => {
    resolve = done;
  });
  const load = vi.fn(() => pending);
  const subject = new BrowserTelemetry(load, () => true, store);
  function finish() {
    resolve(sdk);
    return pending;
  }
  return { sdk, store, subject, load, finish };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const configuredApp: BrowserTelemetryConfig = {
  enabled: true,
  projectToken: "phc_test",
  apiHost: "https://e.example.com/",
  uiHost: "https://eu.posthog.com/",
  environment: "test",
  edition: "cloud",
  version: "1.2.3",
  revision: "abc123",
  surface: "app",
};

describe("BrowserTelemetry", () => {
  it("SDK failures cannot interrupt identity changes, requests, or declining consent", () => {
    for (const method of [
      "identify",
      "reset",
      "get_distinct_id",
      "get_session_id",
      "opt_out_capturing",
    ] as const) {
      const { sdk, store, subject } = configuredTelemetry();
      subject.identify("actor-a");
      sdk[method].mockImplementation(() => {
        throw new Error("SDK unavailable");
      });
      expect(() => subject.identify("actor-b")).not.toThrow();
      expect(() => subject.resetIdentity()).not.toThrow();
      expect(() => subject.requestHeaders()).not.toThrow();
      expect(() => subject.setPreference("off")).not.toThrow();
      expect(subject.requestHeaders()).toEqual({});
      expect(store.preference).toBe("off");
      expect(settings(sdk).before_send({ event: "signup started", properties: {} })).toBeNull();
    }
  });

  it("delayed browser SDK loading cannot attribute an earlier actor's events to a new actor", async () => {
    const { sdk, subject, finish } = loadingTelemetry();
    subject.configure(configuredApp);
    subject.identify("actor-a");
    subject.capture("media uploaded", { count: 1, source: "upload" });
    subject.captureException(new Error("actor-a failure"));
    subject.resetIdentity();
    subject.identify("actor-b");
    await finish();
    expect(sdk.identify.mock.calls.map(([id]) => id)).toEqual(["actor-b"]);
    expect(sdk.capture).not.toHaveBeenCalled();
    expect(sdk.captureException).not.toHaveBeenCalled();
  });

  it("reconfiguration respects a later stored decline or privacy signal", () => {
    for (const privacy of [false, true]) {
      const { sdk, store, subject } = configuredTelemetry();
      if (privacy) store.privacySignal = true;
      else store.preference = "off";
      subject.configure(configuredApp);
      subject.capture("signup started");
      expect(subject.preferenceStatus()).toBe("off");
      expect(sdk.capture).not.toHaveBeenCalled();
      expect(subject.requestHeaders()).toEqual({});
      expect(sdk.opt_out_capturing).toHaveBeenCalledOnce();
    }
  });

  it("acceptance records the current safe route after navigation without consent", () => {
    vi.stubGlobal("window", {
      location: { origin: "https://example.test", pathname: "/pricing" },
    });
    const { sdk, subject } = configuredTelemetry(null);
    subject.capturePageView("/");
    subject.capturePageView("/pricing");
    expect(sdk.capture).not.toHaveBeenCalled();
    subject.setPreference("persistent");
    expect(sdk.capture.mock.calls.map(([, properties]) => properties?.path)).toEqual(["/pricing"]);
  });

  it.each(["new", "stored"])(
    "retries a failed download and delivers events once with %s consent",
    async (consent) => {
      vi.useFakeTimers();
      const sdk = fakeSDK();
      const load = vi.fn(async () => sdk).mockRejectedValueOnce(new Error("offline"));
      const subject = new BrowserTelemetry(
        load,
        () => true,
        preferenceStore(consent === "new" ? null : "persistent"),
      );
      subject.configure(configuredApp);
      if (consent === "new") subject.setPreference("persistent");
      subject.capture("signup started");
      await vi.advanceTimersByTimeAsync(5000);
      expect(load).toHaveBeenCalledTimes(2);
      expect(sdk.init).toHaveBeenCalledOnce();
      expect(sdk.capture.mock.calls).toEqual([["signup started", {}]]);
    },
  );

  it("downloads only after consent and preserves capture while loading", async () => {
    const { sdk, subject, load, finish } = loadingTelemetry(null);
    subject.configure({ ...configuredApp, enabled: false });
    subject.configure(configuredApp);
    expect(load).not.toHaveBeenCalled();
    subject.setPreference("persistent");
    subject.configure(configuredApp);
    expect(load).toHaveBeenCalledOnce();
    subject.identify("user-late");
    subject.capture("signup started");
    subject.captureException(new Error("loading failure"));
    expect(sdk.capture).not.toHaveBeenCalled();
    await finish();
    expect(sdk.init).toHaveBeenCalledOnce();
    expect(sdk.identify.mock.calls.map(([id]) => id)).toEqual(["user-late"]);
    expect(sdk.capture.mock.calls).toEqual([["signup started", {}]]);
    expect(sdk.captureException.mock.calls.map(([error]) => error.message)).toEqual([
      "loading failure",
    ]);
  });

  it.each(["off", "disabled", "privacy"])(
    "respects %s changes during SDK loading",
    async (change) => {
      const { sdk, store, subject, finish } = loadingTelemetry();
      subject.configure(configuredApp);
      subject.capture("signup started");
      if (change === "off") subject.setPreference("off");
      if (change === "disabled") subject.configure({ ...configuredApp, enabled: false });
      if (change === "privacy") store.privacySignal = true;
      await finish();
      expect(sdk.init).not.toHaveBeenCalled();
      expect(sdk.capture).not.toHaveBeenCalled();
    },
  );

  it.each(["retained", "declined"])("bounds SDK retries with %s consent", async (consent) => {
    vi.useFakeTimers();
    const load = vi.fn(async () => {
      throw new Error("offline");
    });
    const subject = new BrowserTelemetry(load, () => true, preferenceStore());
    subject.configure(configuredApp);
    await vi.advanceTimersByTimeAsync(0);
    expect(load).toHaveBeenCalledOnce();
    if (consent === "declined") subject.setPreference("off");
    await vi.advanceTimersByTimeAsync(60000);
    const stoppedAt = load.mock.calls.length;
    if (consent === "declined") expect(stoppedAt).toBe(1);
    else {
      expect(stoppedAt).toBeGreaterThan(1);
      expect(stoppedAt).toBeLessThanOrEqual(4);
    }
    await vi.advanceTimersByTimeAsync(60000);
    expect(load).toHaveBeenCalledTimes(stoppedAt);
  });

  it("uses private browser defaults and flushes queued identity and events", () => {
    const { sdk, subject } = telemetry();
    subject.identify("user-1");
    subject.capture("signup started");
    subject.configure(configuredApp);

    // Private defaults only: every key below has a privacy consequence, so a
    // PostHog option change that weakens them must break this test on purpose.
    expect(settings(sdk)).toMatchObject({
      autocapture: false,
      capture_pageview: false,
      capture_performance: {
        network_timing: false,
        web_vitals_attribution: false,
      },
      persistence: "localStorage+cookie",
      person_profiles: "identified_only",
      disable_session_recording: true,
      disable_capture_url_hashes: true,
      opt_out_useragent_filter: false,
    });
    expect(sdk.register.mock.calls[0]?.[0]).toMatchObject({ analytics_mode: "persistent" });
    expect(sdk.identify.mock.calls.map(([id]) => id)).toEqual(["user-1"]);
    expect(sdk.capture.mock.calls[0]?.[0]).toBe("signup started");
  });

  it("sends nothing while the visitor has not chosen an analytics mode", () => {
    const { sdk, subject } = telemetry(null);
    subject.identify("user-1");
    subject.capture("signup started");

    subject.configure(configuredApp);
    subject.capture("signup started");
    subject.captureException(new Error("not sent"));

    expect(subject.preferenceStatus()).toBe("undecided");
    expect(sdk.init).not.toHaveBeenCalled();
    expect(sdk.capture).not.toHaveBeenCalled();
    expect(sdk.captureException).not.toHaveBeenCalled();
    expect(subject.requestHeaders()).toEqual({});
  });

  it("starts persistent analytics at consent without replaying pre-consent events", () => {
    const { sdk, store, subject } = telemetry(null);
    subject.capture("signup started");
    subject.configure(configuredApp);

    subject.setPreference("persistent");

    expect(store.write.mock.calls).toEqual([["persistent"]]);
    expect(sdk.init).toHaveBeenCalledOnce();
    expect(sdk.capture).not.toHaveBeenCalled();
    subject.capture("signup started");
    expect(sdk.capture.mock.calls).toEqual([["signup started", {}]]);
  });

  it("keeps cookieless analytics personless and omits correlation headers", () => {
    const { sdk, store, subject } = telemetry("cookieless");
    subject.identify("user-1");
    subject.configure(configuredApp);

    expect(settings(sdk)).toMatchObject({
      persistence: "memory",
      cookieless_mode: "always",
      cross_subdomain_cookie: false,
      person_profiles: "never",
    });
    expect(sdk.register.mock.calls[0]?.[0]).toMatchObject({ analytics_mode: "cookieless" });
    expect(sdk.identify).not.toHaveBeenCalled();
    expect(subject.requestHeaders()).toEqual({});
    expect(store.clearSDKState.mock.calls).toEqual([["phc_test"]]);
  });

  it("honors browser privacy signals as a complete analytics opt-out", () => {
    const { sdk, store, subject } = telemetry();
    store.privacySignal = true;

    subject.configure(configuredApp);
    subject.setPreference("persistent");

    expect(subject.preferenceStatus()).toBe("off");
    expect(sdk.init).not.toHaveBeenCalled();
    expect(store.write.mock.calls).toEqual([["off"]]);
    expect(store.clearSDKState.mock.calls).toEqual([["phc_test"]]);
  });

  it("clears SDK state and reloads when an initialized mode changes", () => {
    const { sdk, store, subject } = configuredTelemetry();

    subject.setPreference("off");

    // Revocation must discard buffered SDK requests, not just reset identity.
    expect(sdk.opt_out_capturing).toHaveBeenCalledOnce();
    expect(sdk.reset).toHaveBeenCalledOnce();
    expect(store.clearSDKState.mock.calls).toEqual([["phc_test"]]);
    expect(store.reload).toHaveBeenCalledOnce();
  });

  it("uses the originating route template for SDK-owned lifecycle and Web Vitals URLs", () => {
    const location = {
      origin: "https://app.openpo.st",
      pathname: "/publications/private-publication-id",
    };
    vi.stubGlobal("window", { location });
    vi.stubGlobal("document", { title: "Publications" });
    const { sdk, subject } = configuredTelemetry();
    subject.capturePageView("/publications/[id]");

    location.pathname = "/settings";
    subject.capturePageView("/settings");

    const event = settings(sdk).before_send({
      event: "$web_vitals",
      properties: {
        $current_url:
          "https://app.openpo.st/publications/private-publication-id?token=secret#private",
        $pathname: "/publications/private-publication-id",
        $initial_pathname: "/publications/private-publication-id",
        $session_entry_pathname: "/publications/private-publication-id",
        $session_entry_url:
          "https://app.openpo.st/publications/private-publication-id?token=secret#private",
        $referrer: "https://search.example/private/path?query=secret",
        $session_entry_referrer: "https://search.example/private/path?query=secret",
        title: "Private launch artwork",
        $title: "Private launch artwork",
        $web_vitals_LCP_event: {
          name: "LCP",
          value: 123,
          $current_url: "https://app.openpo.st/publications/private-publication-id?token=secret",
          navigationURL: "https://app.openpo.st/publications/private-publication-id?token=secret",
          entries: [
            {
              name: "https://cdn.example/private-project-name.png?token=secret",
              url: "https://cdn.example/private-project-name.png?token=secret",
            },
          ],
        },
      },
    });

    expect(event?.properties).toMatchObject({
      $current_url: "https://app.openpo.st/publications/[id]",
      $pathname: "/publications/[id]",
      $initial_pathname: "/publications/[id]",
      $session_entry_pathname: "/publications/[id]",
      $session_entry_url: "https://app.openpo.st/publications/[id]",
      $referrer: "https://search.example",
      $session_entry_referrer: "https://search.example",
      $web_vitals_LCP_event: {
        $current_url: "https://app.openpo.st/publications/[id]",
        navigationURL: "https://app.openpo.st/publications/[id]",
      },
    });
    expect(event?.properties).not.toHaveProperty("title");
    expect(event?.properties).not.toHaveProperty("$title");
    expect(event?.properties?.$web_vitals_LCP_event).not.toHaveProperty("entries");
    expect(JSON.stringify(event)).not.toContain("private-project-name");
  });

  it("rejects direct identity values instead of identifying them", () => {
    const { sdk, subject } = configuredTelemetry();

    subject.identify("person@example.com");
    subject.identify("https://provider.example/users/raw-id");

    expect(sdk.identify).not.toHaveBeenCalled();
  });

  it("does not expose credentials or capture events when disabled", () => {
    const { sdk, subject } = telemetry();
    subject.configure({ ...configuredApp, enabled: false });
    subject.capture("signup started");

    expect(sdk.init).not.toHaveBeenCalled();
    expect(sdk.capture).not.toHaveBeenCalled();
  });

  it.each([
    ["first composition started", { signal: "text" }], // Only the server records this milestone.
    ["unknown event", {}],
    ["signup started", { content: "private draft" }],
    ["signup started", { email: "person@example.com" }],
    ["signup started", { access_token: "provider-token" }],
    ["signup started", { return_url: "https://example.test/callback?code=secret" }],
    ["signup started", { provider_account_id: "provider-user-123" }],
  ] as const)("rejects disallowed browser events and properties: %s %j", (name, properties) => {
    const { sdk, subject } = configuredTelemetry();
    // Exercise the runtime boundary without relying on the TypeScript catalogue.
    const capture = subject.capture.bind(subject) as (name: string, properties: Properties) => void;
    capture(name, properties);
    expect(sdk.capture).not.toHaveBeenCalled();
  });

  const recommendation = {
    platform: "bluesky",
    rank_bucket: "1-3",
    mutual_count_bucket: "2-3",
    follows_viewer: true,
  };

  it("rejects sensitive values even when the property name is allowed", () => {
    const { sdk, subject } = configuredTelemetry();
    for (const platform of [
      "https://bsky.app/profile/jane",
      "person@example.com",
      "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjMifQ.signature",
      "token=private-token",
    ]) {
      subject.capture("growth recommendation shown", { ...recommendation, platform });
    }
    subject.capture("billing checkout opened", {
      billing_period: "monthly",
      plan_id: "private draft",
    });
    subject.capture("billing checkout failed", {
      billing_period: "monthly",
      plan_id: "founder",
      // SAFETY: Paddle's own words must not get through where a kind is expected.
      error_kind: "Card ending 4242 was declined" as "payment_declined",
    });
    expect(sdk.capture).not.toHaveBeenCalled();
    subject.capture("growth recommendation shown", { ...recommendation });
    expect(sdk.capture.mock.calls).toEqual([["growth recommendation shown", recommendation]]);
  });

  it("allows only privacy-safe growth properties and drops IDs/handles", () => {
    const { sdk, subject } = configuredTelemetry();
    const profile = {
      platform: "mastodon",
      rank_bucket: "4-6",
      mutual_count_bucket: "0",
      follows_viewer: false,
    };
    subject.capture("growth opened", { platform_count: 2 });
    subject.capture("growth recommendation shown", { ...recommendation });
    subject.capture("growth profile opened", { ...profile });
    expect(sdk.capture.mock.calls).toEqual([
      ["growth opened", { platform_count: 2 }],
      ["growth recommendation shown", recommendation],
      ["growth profile opened", profile],
    ]);
    // SAFETY: Exercise the runtime boundary with independently forbidden properties.
    const captureUnchecked = subject.capture.bind(subject) as (
      name: string,
      properties: Properties,
    ) => void;
    for (const [key, value] of Object.entries({
      handle: "@jane",
      account_id: "acc-123",
      recommendation_id: "rec-1",
      bio: "secret bio",
      workspace_id: "ws-1",
    })) {
      captureUnchecked("growth recommendation shown", { ...recommendation, [key]: value });
      expect(sdk.capture).toHaveBeenCalledTimes(3);
    }
    captureUnchecked("growth opened", { platform_count: 2, workspace_id: "ws-1" });
    expect(sdk.capture).toHaveBeenCalledTimes(3);
  });

  it("scrubs common secrets and captures the same error object once", () => {
    const { sdk, subject } = configuredTelemetry();
    const error = new Error("Failed https://example.com/callback?code=secret user@example.com");
    subject.captureException(error);
    subject.captureException(error);

    expect(sdk.captureException).toHaveBeenCalledOnce();
    expect(sdk.captureException.mock.calls[0]?.[0].message).not.toContain("secret");
    expect(sdk.captureException.mock.calls[0]?.[0].message).not.toContain("user@example.com");
    expect(sdk.captureException.mock.calls[0]?.[0].message).not.toContain("https://example.com");
  });

  it("retains public Svelte error codes without collecting URL parameters", () => {
    const { sdk, subject } = configuredTelemetry();
    subject.captureException(new Error("https://svelte.dev/e/each_key_duplicate?token=secret"));
    expect(sdk.captureException.mock.calls[0]?.[0].message).toBe(
      "Svelte error: each_key_duplicate",
    );
  });

  it("preserves safe messages from non-Error rejection reasons", () => {
    const { sdk, subject } = configuredTelemetry();
    subject.captureException({
      name: "AbortError",
      message: "Storage failed at https://example.com/?token=secret",
    });
    expect(sdk.captureException.mock.calls[0]?.[0].name).toBe("AbortError");
    expect(sdk.captureException.mock.calls[0]?.[0].message).toContain("Storage failed");
    expect(sdk.captureException.mock.calls[0]?.[0].message).not.toContain("secret");
  });

  it("retains source-map asset locations through the SDK before_send boundary", () => {
    vi.stubGlobal("window", {
      location: { origin: "https://app.openpo.st", pathname: "/" },
    });
    const { sdk } = configuredTelemetry();
    const event = settings(sdk).before_send({
      event: "$exception",
      properties: {
        $exception_list: [
          {
            stacktrace: {
              frames: [
                {
                  filename:
                    "https://app.openpo.st/_app/immutable/chunks/editor.ABC123.js?token=secret",
                  lineno: 12,
                  colno: 3,
                },
                {
                  filename: "https://private.example/assets/customer-file.js?token=secret",
                  lineno: 4,
                },
              ],
            },
          },
        ],
      },
    });
    expect(event?.properties.$exception_list).toEqual([
      {
        stacktrace: {
          frames: [
            {
              filename: "https://app.openpo.st/_app/immutable/chunks/editor.ABC123.js",
              lineno: 12,
              colno: 3,
            },
            { filename: "[redacted-url]", lineno: 4 },
          ],
        },
      },
    ]);
    expect(JSON.stringify(event)).not.toContain("secret");
    expect(JSON.stringify(event)).not.toContain("customer-file");
  });

  it("redacts foreign stack URLs while retaining source-map asset URLs", () => {
    vi.stubGlobal("window", {
      location: { origin: "https://app.openpo.st", pathname: "/" },
    });
    const { sdk, subject } = configuredTelemetry();
    const error = new Error("Navigation failed");
    error.stack = [
      "Error: Navigation failed",
      "    at load (https://app.openpo.st/_app/immutable/chunks/app.ABC123.js:12:3?token=secret)",
      "    at reset (https://example.com/reset/path-secret:4:2)",
    ].join("\n");

    subject.captureException(error);

    const stack = sdk.captureException.mock.calls[0]?.[0].stack ?? "";
    expect(stack).toContain("https://app.openpo.st/_app/immutable/chunks/app.ABC123.js:12:3");
    expect(stack).toContain("[redacted-url]");
    expect(stack).not.toContain("path-secret");
    expect(stack).not.toContain("token=secret");
  });

  it("retains same-origin public Next chunks while redacting other same-origin paths", () => {
    vi.stubGlobal("window", {
      location: { origin: "https://openpo.st", pathname: "/docs" },
    });
    const { sdk, subject } = configuredTelemetry();
    const error = new Error("Docs navigation failed");
    error.stack = [
      "Error: Docs navigation failed",
      "    at load (https://openpo.st/_next/static/chunks/webpack.ABC123.js:1:100?token=secret)",
      "    at render (https://openpo.st/docs/_next/static/chunks/main.ABC123.js:2:200#secret)",
      "    at open (https://openpo.st/docs/guide?token=secret:3:4)",
      "    at remote (https://cdn.example/assets/widget.js:5:6)",
    ].join("\n");

    subject.captureException(error);

    const stack = sdk.captureException.mock.calls[0]?.[0].stack ?? "";
    expect(stack).toContain("https://openpo.st/_next/static/chunks/webpack.ABC123.js:1:100");
    expect(stack).toContain("https://openpo.st/docs/_next/static/chunks/main.ABC123.js:2:200");
    expect(stack).not.toContain("token=secret");
    expect(stack).not.toContain("#secret");
    expect(stack).not.toContain("openpo.st/docs/guide");
    expect(stack).not.toContain("cdn.example/assets/widget.js");
  });

  const clickIDs = [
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
    "$initial_fbclid",
    "$initial_msclkid",
    "$initial_kx",
  ];

  it("strips advertising click identifiers from the outgoing SDK payload", () => {
    vi.stubGlobal("window", {
      location: { origin: "https://app.openpo.st", pathname: "/settings" },
    });
    const { sdk } = configuredTelemetry();
    const event = settings(sdk).before_send({
      event: "$pageview",
      properties: {
        $current_url: "https://app.openpo.st/settings",
        ...Object.fromEntries(clickIDs.map((key) => [key, "ad-click-id"])),
        $set: { fbclid: "ad-click-id", gclid: "ad-click-id" },
        $set_once: {
          $initial_fbclid: "ad-click-id",
          $initial_gclid: "ad-click-id",
          $initial_kx: "ad-click-id",
        },
        $exception_list: [{ fbclid: "ad-click-id", lineno: 12 }],
        distinct_id: "browser-user-1",
        $session_id: "session-1",
        surface: "app",
      },
    });
    const properties = event?.properties;
    for (const key of clickIDs) expect(properties).not.toHaveProperty(key);
    expect(JSON.stringify(properties)).not.toContain("ad-click-id");
    // Protocol and application identifiers keep their own policies.
    expect(properties).toMatchObject({
      distinct_id: "browser-user-1",
      $session_id: "session-1",
      surface: "app",
    });
  });

  it("cleans the person properties the SDK sends beside the event", () => {
    vi.stubGlobal("window", {
      location: { origin: "https://app.openpo.st", pathname: "/onboarding" },
    });
    const { sdk } = configuredTelemetry();
    const identify = (firstVisit: string) =>
      settings(sdk).before_send({
        event: "$identify",
        properties: { distinct_id: "user-1" },
        $set: { $internal_or_test_user: false },
        $set_once: {
          $initial_current_url: firstVisit,
          $initial_pathname: new URL(firstVisit).pathname,
          $initial_referrer: "https://www.google.com/search?q=private",
          $initial_referring_domain: "www.google.com",
          $initial_utm_source: "newsletter",
          $initial_gclid: "ad-click-id",
        },
      });

    const fromApp = identify(
      "https://app.openpo.st/verify-email?challenge=secret-id&email=person%40example.com",
    );
    expect(fromApp?.$set).toEqual({ $internal_or_test_user: false });
    expect(fromApp?.$set_once).toEqual({
      $initial_current_url: "https://app.openpo.st/unknown",
      $initial_pathname: "/unknown",
      $initial_referrer: "https://www.google.com",
      $initial_referring_domain: "www.google.com",
      $initial_utm_source: "newsletter",
    });

    // The public page that brought someone here is worth keeping, without its query.
    expect(identify("https://openpo.st/pricing?ref=person%40example.com")?.$set_once).toMatchObject(
      { $initial_current_url: "https://openpo.st/pricing", $initial_pathname: "/pricing" },
    );
  });

  it("passes click identifiers to the SDK property denylist", () => {
    const { sdk } = configuredTelemetry();
    expect(settings(sdk).property_denylist).toEqual(expect.arrayContaining(clickIDs));
  });
});

describe("page recordings", () => {
  function visit(
    path: string,
    options: {
      accepted?: boolean;
      preference?: TelemetryPreference;
      config?: Partial<BrowserTelemetryConfig>;
    } = {},
  ) {
    vi.stubGlobal("window", { location: { origin: "https://app.openpo.st", pathname: path } });
    const sdk = fakeSDK();
    const store = preferenceStore(options.preference ?? "persistent");
    store.acceptedRecording = () => options.accepted ?? true;
    const loadRecorder = vi.fn(async () => {});
    const subject = new BrowserTelemetry(sdk, () => true, store, loadRecorder);
    subject.configure({ ...configuredApp, ...options.config });
    subject.capturePageView(path);
    return { sdk, store, subject, loadRecorder };
  }
  const settle = () => new Promise((resolve) => setTimeout(resolve));

  it("records the pages where people decide to buy, and stops on the next page", async () => {
    const { sdk, subject } = visit("/checkout");
    await settle();
    expect(sdk.startSessionRecording).toHaveBeenCalledOnce();
    expect(sdk.stopSessionRecording).not.toHaveBeenCalled();

    subject.capturePageView("/today");
    expect(sdk.stopSessionRecording).toHaveBeenCalledOnce();
    subject.capturePageView("/publications/[id]");
    await settle();
    expect(sdk.startSessionRecording).toHaveBeenCalledOnce();
  });

  it.each([
    ["a page inside the app", visit.bind(null, "/publications", {})],
    [
      "someone who accepted before recordings existed",
      visit.bind(null, "/checkout", { accepted: false }),
    ],
    ["cookie-free analytics", visit.bind(null, "/checkout", { preference: "cookieless" as const })],
    ["someone who declined", visit.bind(null, "/checkout", { preference: "off" as const })],
    ["a self-hosted server", visit.bind(null, "/checkout", { config: { edition: "community" } })],
    [
      "the public site",
      visit.bind(null, "/checkout", { config: { surface: "marketing" as const } }),
    ],
  ])("never records %s", async (_name, open) => {
    const { sdk, loadRecorder } = open();
    await settle();
    expect(loadRecorder).not.toHaveBeenCalled();
    expect(sdk.startSessionRecording).not.toHaveBeenCalled();
  });

  it("does not start when the person left while the recorder was loading", async () => {
    const { sdk, subject } = visit("/register");
    subject.capturePageView("/login");
    await settle();
    expect(sdk.startSessionRecording).not.toHaveBeenCalled();
  });

  it("starts once someone who accepted earlier accepts the new wording", async () => {
    const { sdk, store, subject } = visit("/checkout", { accepted: false });
    store.acceptedRecording = () => true;
    subject.setPreference("persistent");
    await settle();
    expect(sdk.startSessionRecording).toHaveBeenCalledOnce();
  });

  it("sends a recording untouched, without the first address beside it", () => {
    const { sdk } = visit("/checkout");
    const recording = { event: "$snapshot", properties: { $snapshot_data: [{ title: "kept" }] } };
    const sent = settings(sdk).before_send({
      ...recording,
      $set_once: { $initial_current_url: "https://app.openpo.st/register?redirect=secret" },
    });
    expect(sent?.properties).toBe(recording.properties);
    expect(JSON.stringify(sent)).not.toContain("secret");
  });

  it("drops recordings from people who never accepted them", () => {
    const { sdk } = visit("/checkout", { accepted: false });
    expect(settings(sdk).before_send({ event: "$snapshot", properties: {} })).toBeNull();
  });

  it("hides people's words, attributes and address details in the app", () => {
    type Masks = {
      maskTextFn(text: string, element: unknown): string;
      maskAttributeFn(name: string, value: string, element: unknown): string;
      maskCapturedNetworkRequestFn(request: { name: string }): { name: string };
    };
    const { sdk } = visit("/checkout");
    const masks = settings(sdk).session_recording as Masks;
    const theirs = { closest: () => null, baseURI: "https://app.openpo.st/checkout" };
    const ours = { closest: () => ({}), baseURI: "https://app.openpo.st/checkout" };

    expect(masks.maskTextFn("ana@example.com", theirs)).toBe("***************");
    expect(masks.maskTextFn("$29 a month", ours)).toBe("$29 a month");
    expect(masks.maskAttributeFn("aria-label", "Ana Reis", theirs)).toBe("*** ****");
    expect(masks.maskAttributeFn("src", "/media/face.png?token=1", theirs)).toBe("");
    expect(masks.maskAttributeFn("href", "/login?redirect=/invite/abc", ours)).toBe("");
    expect(masks.maskAttributeFn("src", "/_app/immutable/logo.svg", theirs)).toBe(
      "https://app.openpo.st/_app/immutable/logo.svg",
    );
    expect(masks.maskAttributeFn("class", "flex gap-2", theirs)).toBe("flex gap-2");
    const address = (name: string) => masks.maskCapturedNetworkRequestFn({ name }).name;
    expect(address("https://app.openpo.st/verify-email?token=abc#x")).toBe(
      "https://app.openpo.st/verify-email",
    );
    expect(address("https://app.openpo.st/publications/pub_1")).toBe("https://app.openpo.st/");
  });
});

describe("installGlobalErrorCapture", () => {
  let removeCapture: () => void;
  afterEach(() => removeCapture());

  async function listen(
    runtime: EventTarget,
    recover?: Parameters<typeof installGlobalErrorCapture>[0],
  ) {
    vi.stubGlobal("window", runtime);
    vi.stubGlobal("document", { cookie: "openpost_analytics=v1:persistent" });
    vi.stubGlobal("navigator", {});
    globalSDK.captureException.mockClear();
    globalSDK.init.mockClear();
    configureTelemetry(configuredApp);
    await vi.waitFor(() => expect(globalSDK.init).toHaveBeenCalledOnce());
    removeCapture = installGlobalErrorCapture(recover);
    return (message: string, error: Error | null = new Error(message)) => {
      const event = Object.assign(new Event("error", { cancelable: true }), { message, error });
      runtime.dispatchEvent(event);
      return event;
    };
  }

  it("drops browser warnings and contentless script errors but keeps real errors", async () => {
    const runtime = Object.assign(new EventTarget(), {
      location: { origin: "https://app.openpo.st", pathname: "/image-editor/[id]" },
    });
    const dispatch = await listen(runtime);
    dispatch("ResizeObserver loop completed with undelivered notifications.", null);
    dispatch("ResizeObserver loop limit exceeded", null);
    dispatch("Script error.", null);
    runtime.dispatchEvent(
      Object.assign(new Event("unhandledrejection"), {
        reason: new DOMException("PostHog request timed out after 3000ms", "AbortError"),
      }),
    );
    expect(globalSDK.captureException).not.toHaveBeenCalled();

    dispatch("Script error.");
    expect(globalSDK.captureException).toHaveBeenCalledOnce();
    dispatch("Canvas failed");
    expect(globalSDK.captureException.mock.calls.map(([error]) => error.message)).toEqual([
      "Script error.",
      "Canvas failed",
    ]);
  });

  it("drops cancelled work, skipped page transitions and pages that need a connection", async () => {
    const runtime = new EventTarget();
    await listen(runtime);
    const reject = (reason: unknown) =>
      runtime.dispatchEvent(Object.assign(new Event("unhandledrejection"), { reason }));
    reject(new DOMException("signal is aborted without reason", "AbortError"));
    reject(Object.assign(new Error("Import cancelled"), { name: "MediaImportCancelledError" }));
    reject(
      new DOMException("Transition was aborted because of invalid state", "InvalidStateError"),
    );
    vi.stubGlobal("navigator", { onLine: false });
    reject(
      new TypeError("Failed to fetch dynamically imported module: /_app/immutable/nodes/9.js"),
    );
    console.error("Could not load", new DOMException("The user aborted a request.", "AbortError"));
    expect(globalSDK.captureException).not.toHaveBeenCalled();

    reject(new DOMException("The object is in an invalid state.", "InvalidStateError"));
    expect(globalSDK.captureException).toHaveBeenCalledOnce();
  });

  it("does not report a page that reloads to fetch a new release", async () => {
    const runtime = new EventTarget();
    const dispatch = await listen(runtime, async () => ({
      kind: "reloaded",
      assetPath: "/_app/immutable/nodes/9.js",
      attempt: 1,
    }));
    dispatch("Failed to fetch dynamically imported module: /_app/immutable/nodes/9.js");
    await new Promise((resolve) => setTimeout(resolve));
    expect(globalSDK.captureException).not.toHaveBeenCalled();
    dispatch("Canvas failed");
    expect(globalSDK.captureException).toHaveBeenCalledOnce();
  });

  it("does not report an error already handled by an earlier listener", async () => {
    const runtime = new EventTarget();
    runtime.addEventListener("error", (event) => event.preventDefault(), { once: true });
    const dispatch = await listen(runtime);
    expect(dispatch("Importing a module script failed.").defaultPrevented).toBe(true);
    expect(globalSDK.captureException).not.toHaveBeenCalled();
    dispatch("Unhandled canvas failure");
    expect(globalSDK.captureException).toHaveBeenCalledOnce();
    expect(globalSDK.captureException.mock.calls[0]?.[0].message).toBe("Unhandled canvas failure");
  });
});

describe("anonymous identity", () => {
  it("keeps the visitor from the public site until somebody signs out", () => {
    const { sdk, subject } = configuredTelemetry();
    sdk.get_property.mockReturnValue("anonymous");
    subject.resetIdentity();
    expect(sdk.reset).not.toHaveBeenCalled();

    subject.identify("user-1");
    subject.resetIdentity();
    expect(sdk.reset).toHaveBeenCalledOnce();

    // A session that ended while this page was closed left its user behind.
    sdk.get_property.mockReturnValue("identified");
    subject.resetIdentity();
    expect(sdk.reset).toHaveBeenCalledTimes(2);
  });
});

describe("deployment context", () => {
  it("restores deployment super-properties after identity resets", () => {
    const { sdk, subject } = configuredTelemetry();
    const initialRegisters = sdk.register.mock.calls.length;

    subject.identify("user-1");
    subject.identify("user-2");
    subject.resetIdentity();

    expect(sdk.reset).toHaveBeenCalledTimes(2);
    // One restore per identify plus one per explicit reset.
    expect(sdk.identify.mock.calls.map(([id]) => id)).toEqual(["user-1", "user-2"]);
    expect(sdk.register.mock.calls.length).toBe(initialRegisters + 3);
    expect(sdk.register.mock.calls.at(-1)?.[0]).toMatchObject({
      surface: "app",
      environment: "test",
      revision: "abc123",
    });
    // The previous user identity is never restored, only safe deployment context.
    expect(JSON.stringify(sdk.register.mock.calls.at(-1)?.[0])).not.toContain("user-");
  });

  it("attaches deployment context to immediate and buffered exceptions", async () => {
    const { sdk: immediateSDK, subject: immediate } = configuredTelemetry();
    immediate.captureException(new Error("immediate failure"), {
      error_boundary: "window_error",
    });
    expect(immediateSDK.captureException.mock.calls[0]?.[1]).toMatchObject({
      error_boundary: "window_error",
      surface: "app",
      environment: "test",
      revision: "abc123",
    });

    const { sdk, subject, finish } = loadingTelemetry();
    subject.configure(configuredApp);
    subject.captureException(new Error("loading failure"));
    await finish();
    expect(sdk.captureException).toHaveBeenCalledOnce();
    expect(sdk.captureException.mock.calls[0]?.[1]).toMatchObject({
      surface: "app",
      revision: "abc123",
    });
  });
});

describe("installConsoleErrorBridge", () => {
  it("forwards logged failures while preserving console output", () => {
    const capture = vi.fn();
    const original = vi.fn();
    const target = { error: original };
    const uninstall = installConsoleErrorBridge(capture, target);

    const failure = new Error("Failed to load workspaces");
    target.error(failure);
    target.error("Failed to save draft:", { draft: 1 });

    expect(original).toHaveBeenCalledTimes(2);
    expect(original).toHaveBeenNthCalledWith(1, failure);
    expect(capture).toHaveBeenCalledTimes(2);
    expect(capture).toHaveBeenNthCalledWith(1, failure, {
      error_boundary: "console_error",
    });
    const synthetic = capture.mock.calls[1]?.[0] as Error;
    expect(synthetic).toBeInstanceOf(Error);
    expect(synthetic.message).toBe('Failed to save draft: {"draft":1}');
    expect(capture.mock.calls[1]?.[1]).toEqual({
      error_boundary: "console_error",
    });

    uninstall();
    expect(target.error).toBe(original);
  });

  it("preserves the source exception when a logger adds context", () => {
    const capture = vi.fn();
    const target = { error: vi.fn() };
    installConsoleErrorBridge(capture, target);
    const failure = new DOMException("The cached file changed", "InvalidStateError");
    target.error("[video-editor:WorkspaceFS]", "createProject failed", failure);
    expect(capture).toHaveBeenCalledWith(failure, {
      error_boundary: "console_error",
    });
  });

  it("drops benign browser delivery noise but keeps real failures", () => {
    const capture = vi.fn();
    const original = vi.fn();
    const target = { error: original };
    installConsoleErrorBridge(capture, target);

    target.error("ResizeObserver loop completed with undelivered notifications.");
    target.error("Script error.");
    target.error(new Error("ResizeObserver loop completed with undelivered notifications."));
    expect(capture).not.toHaveBeenCalled();
    // Console output is always preserved.
    expect(original).toHaveBeenCalledTimes(3);

    const failure = new Error("Canvas failed");
    target.error(failure);
    expect(capture).toHaveBeenCalledOnce();
    expect(capture).toHaveBeenCalledWith(failure, {
      error_boundary: "console_error",
    });
  });

  it("never loops when telemetry logging itself fails", () => {
    const original = vi.fn();
    const target = { error: original };
    installConsoleErrorBridge((error) => {
      target.error("telemetry failed", error);
    }, target);
    target.error("original failure");
    expect(original).toHaveBeenCalledTimes(2);
  });
});

it("treats a malformed consent cookie as undecided", () => {
  vi.stubGlobal("document", { cookie: "openpost_analytics=%ZZ" });
  const sdk = fakeSDK();
  const subject = new BrowserTelemetry(sdk, () => true);
  subject.configure(configuredApp);
  expect(subject.preferenceStatus()).toBe("undecided");
  expect(sdk.init).not.toHaveBeenCalled();
});

it("declines consent and clears accessible storage when cookies and localStorage are blocked", () => {
  const removeItem = vi.fn();
  const blocked = () => {
    throw new DOMException("blocked", "SecurityError");
  };
  vi.stubGlobal("document", Object.defineProperty({}, "cookie", { get: blocked, set: blocked }));
  vi.stubGlobal("window", {
    location: { protocol: "https:", hostname: "app.openpo.st" },
    get localStorage() {
      return blocked();
    },
    sessionStorage: { removeItem },
  });
  const sdk = fakeSDK();
  const subject = new BrowserTelemetry(sdk, () => true);
  subject.configure(configuredApp);
  subject.setPreference("off");
  expect(subject.preferenceStatus()).toBe("off");
  expect(sdk.init).not.toHaveBeenCalled();
  expect(removeItem).toHaveBeenCalledWith("ph_phc_test_posthog");
});

it("does not let a failed SDK initialization or identity read interrupt the app", () => {
  const { subject, sdk } = telemetry();
  sdk.register.mockImplementationOnce(() => {
    throw new Error("storage");
  });
  expect(() => subject.configure(configuredApp)).not.toThrow();
  expect(settings(sdk).before_send({ event: "example", properties: {} })).toBeNull();
  const active = configuredTelemetry();
  active.sdk.get_property.mockImplementation(() => {
    throw new Error("blocked");
  });
  expect(() => active.subject.resetIdentity()).not.toThrow();
  expect(active.sdk.reset).toHaveBeenCalledOnce();
});

it("keeps a decline effective when the browser silently drops the preference write", () => {
  const reload = vi.fn();
  const storage = { removeItem: vi.fn() };
  vi.stubGlobal("window", {
    location: { protocol: "https:", hostname: "app.openpo.st", reload },
    localStorage: storage,
    sessionStorage: storage,
  });
  vi.stubGlobal("document", {
    get cookie() {
      return "openpost_analytics=v2:persistent";
    },
    set cookie(_value: string) {},
  });
  const sdk = fakeSDK();
  const subject = new BrowserTelemetry(sdk, () => true);
  subject.configure(configuredApp);
  subject.setPreference("off");
  expect(sdk.opt_out_capturing).toHaveBeenCalledOnce();
  expect(reload).not.toHaveBeenCalled();
  expect(subject.preferenceStatus()).toBe("off");
  expect(settings(sdk).before_send({ event: "example", properties: {} })).toBeNull();
});
