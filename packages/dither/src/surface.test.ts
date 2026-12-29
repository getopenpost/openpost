import { afterEach, describe, expect, test } from "bun:test";
import { ditherSurface } from "./surface";

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const dispose of cleanups.splice(0).reverse()) dispose();
});

class MockStyle {
  readonly values = new Map<string, string>();
  readonly setCalls: { name: string; value: string }[] = [];
  readonly removeCalls: string[] = [];

  setProperty(name: string, value: string) {
    this.values.set(name, value);
    this.setCalls.push({ name, value });
  }

  removeProperty(name: string) {
    this.values.delete(name);
    this.removeCalls.push(name);
  }
}

class MockElement extends EventTarget {
  readonly style = new MockStyle();
  readonly attributes = new Map<string, string>();
  readonly querySelectorCalls: string[] = [];
  childElementCount = 0;
  hasAlwaysChild = false;
  ancestorDitherTheme = false;
  isDisabled = false;
  isFocusVisible = false;
  rect = { width: 100, height: 40 };

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  setAttribute(name: string, value: string) {
    this.attributes.set(name, value);
  }

  removeAttribute(name: string) {
    this.attributes.delete(name);
  }

  matches(selector: string): boolean {
    if (selector.includes(":disabled")) return this.isDisabled;
    if (selector === ":focus-visible") return this.isFocusVisible;
    return false;
  }

  closest(selector: string): Element | null {
    if (selector === '[data-theme-button="dither"]') {
      return this.ancestorDitherTheme ? (this as unknown as Element) : null;
    }
    return null;
  }

  querySelector(selector: string): Element | null {
    this.querySelectorCalls.push(selector);
    if (selector === '[data-dither-button="always"]' && this.hasAlwaysChild) {
      return {} as Element;
    }
    return null;
  }

  getBoundingClientRect() {
    return this.rect;
  }
}

function setupDomEnv(rootThemeButton: string | null = "dither") {
  const rootElement = new MockElement();
  if (rootThemeButton !== null) {
    rootElement.setAttribute("data-theme-button", rootThemeButton);
  }

  let mutationObserverCreates = 0;
  let mutationObserverActive = 0;
  const mutationObservers: {
    target: unknown;
    callback: MutationCallback;
    disconnected: boolean;
  }[] = [];

  let resizeObserverCreates = 0;
  let resizeObserverActive = 0;
  const resizeObservers: {
    callback: ResizeObserverCallback;
    targets: Set<Element>;
    disconnected: boolean;
  }[] = [];

  let matchMediaCalls = 0;
  const mediaListeners = new Map<string, Set<EventListener>>();
  const mediaQueries = new Map<
    string,
    { matches: boolean; mql: EventTarget & { matches: boolean } }
  >();

  const getMediaQuery = (query: string) => {
    matchMediaCalls += 1;
    let state = mediaQueries.get(query);
    if (!state) {
      const listeners = new Set<EventListener>();
      mediaListeners.set(query, listeners);
      const target = new EventTarget();
      const baseAdd = target.addEventListener.bind(target);
      const baseRemove = target.removeEventListener.bind(target);
      const mql = Object.assign(target, {
        matches: query === "(hover: hover)",
        addEventListener(type: string, listener: EventListenerOrEventListenerObject | null) {
          if (type === "change" && typeof listener === "function") listeners.add(listener);
          baseAdd(type, listener);
        },
        removeEventListener(type: string, listener: EventListenerOrEventListenerObject | null) {
          if (type === "change" && typeof listener === "function") listeners.delete(listener);
          baseRemove(type, listener);
        },
      });
      state = { matches: mql.matches, mql };
      mediaQueries.set(query, state);
    }
    return state.mql;
  };

  const windowListeners = new Map<string, Set<EventListener>>();
  const mockWindow = new EventTarget();
  const baseWinAdd = mockWindow.addEventListener.bind(mockWindow);
  const baseWinRemove = mockWindow.removeEventListener.bind(mockWindow);
  const windowObj = Object.assign(mockWindow, {
    matchMedia: getMediaQuery,
    addEventListener(type: string, listener: EventListenerOrEventListenerObject | null) {
      if (typeof listener === "function") {
        let set = windowListeners.get(type);
        if (!set) {
          set = new Set();
          windowListeners.set(type, set);
        }
        set.add(listener);
      }
      baseWinAdd(type, listener);
    },
    removeEventListener(type: string, listener: EventListenerOrEventListenerObject | null) {
      if (typeof listener === "function") {
        windowListeners.get(type)?.delete(listener);
      }
      baseWinRemove(type, listener);
    },
  });

  let nextFrameId = 0;
  const rafQueue = new Map<number, FrameRequestCallback>();

  const globals = {
    window: windowObj,
    matchMedia: getMediaQuery,
    document: { documentElement: rootElement },
    getComputedStyle: () => ({
      getPropertyValue(prop: string) {
        if (prop === "--dither-button-start") return "0.15";
        if (prop === "--dither-enabled") return "1";
        return "";
      },
    }),
    MutationObserver: class {
      private record: {
        target: unknown;
        callback: MutationCallback;
        disconnected: boolean;
      };
      constructor(callback: MutationCallback) {
        mutationObserverCreates += 1;
        mutationObserverActive += 1;
        this.record = { target: null, callback, disconnected: false };
        mutationObservers.push(this.record);
      }
      observe(target: unknown) {
        this.record.target = target;
      }
      disconnect() {
        if (!this.record.disconnected) {
          this.record.disconnected = true;
          mutationObserverActive -= 1;
        }
      }
    },
    ResizeObserver: class {
      private record: {
        callback: ResizeObserverCallback;
        targets: Set<Element>;
        disconnected: boolean;
      };
      constructor(callback: ResizeObserverCallback) {
        resizeObserverCreates += 1;
        resizeObserverActive += 1;
        this.record = { callback, targets: new Set(), disconnected: false };
        resizeObservers.push(this.record);
      }
      observe(target: Element) {
        this.record.targets.add(target);
      }
      unobserve(target: Element) {
        this.record.targets.delete(target);
      }
      disconnect() {
        if (!this.record.disconnected) {
          this.record.disconnected = true;
          this.record.targets.clear();
          resizeObserverActive -= 1;
        }
      }
    },
    requestAnimationFrame: (callback: FrameRequestCallback) => {
      const id = ++nextFrameId;
      rafQueue.set(id, callback);
      return id;
    },
    cancelAnimationFrame: (id: number) => {
      rafQueue.delete(id);
    },
  };

  for (const [key, value] of Object.entries(globals)) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key);
    cleanups.push(() => {
      if (original) Object.defineProperty(globalThis, key, original);
      else Reflect.deleteProperty(globalThis, key);
    });
    Object.defineProperty(globalThis, key, { configurable: true, value });
  }

  return {
    rootElement,
    windowObj,
    counts: () => ({
      mutationObserverCreates,
      mutationObserverActive,
      resizeObserverCreates,
      resizeObserverActive,
      matchMediaCalls,
      reducedListeners: mediaListeners.get("(prefers-reduced-motion: reduce)")?.size ?? 0,
      windowPointerUpListeners: windowListeners.get("pointerup")?.size ?? 0,
      pendingRafs: rafQueue.size,
    }),
    triggerResize(nodes: MockElement[], height = 40, width = 100) {
      for (const observer of resizeObservers) {
        if (observer.disconnected) continue;
        const entries = nodes
          .filter((node) => observer.targets.has(node as unknown as Element))
          .map(
            (node) =>
              ({
                target: node as unknown as Element,
                borderBoxSize: [{ inlineSize: width, blockSize: height }],
              }) as unknown as ResizeObserverEntry,
          );
        if (entries.length > 0) observer.callback(entries, {} as ResizeObserver);
      }
    },
    triggerRootMutation(attributeName: string) {
      for (const observer of mutationObservers) {
        if (observer.disconnected || observer.target !== rootElement) continue;
        observer.callback([{ attributeName } as MutationRecord], {} as MutationObserver);
      }
    },
    setReducedMotion(matches: boolean) {
      const mql = mediaQueries.get("(prefers-reduced-motion: reduce)")?.mql;
      if (!mql) return;
      mql.matches = matches;
      mql.dispatchEvent(new Event("change"));
    },
    stepRaf(time: number) {
      const batch = [...rafQueue.entries()];
      rafQueue.clear();
      for (const [, cb] of batch) cb(time);
    },
  };
}

describe("ditherSurface shared observers and refcounted cleanup", () => {
  test("50 interactive buttons share 1 theme observer, 1 resize observer, 1 matchMedia listener, and clean up to 0", () => {
    const env = setupDomEnv("dither");
    const buttons: MockElement[] = [];
    const handles: ReturnType<typeof ditherSurface>[] = [];

    for (let i = 0; i < 50; i += 1) {
      const btn = new MockElement();
      buttons.push(btn);
      handles.push(
        ditherSurface(btn as unknown as HTMLElement, { kind: "button", interactive: true }),
      );
    }
    cleanups.push(() => {
      for (const handle of handles) handle.destroy();
    });

    const atRest = env.counts();
    expect(atRest.mutationObserverCreates).toBe(1);
    expect(atRest.mutationObserverActive).toBe(1);
    expect(atRest.resizeObserverCreates).toBe(1);
    expect(atRest.resizeObserverActive).toBe(1);
    expect(atRest.reducedListeners).toBe(1);
    expect(atRest.matchMediaCalls).toBe(2); // 1 reduced-motion + 1 hover, shared by all 50
    expect(atRest.windowPointerUpListeners).toBe(0);
    expect(atRest.pendingRafs).toBe(0);

    // Pressing two buttons registers only ONE shared window pointerup listener.
    buttons[0]!.dispatchEvent(new Event("pointerdown"));
    buttons[1]!.dispatchEvent(new Event("pointerdown"));
    expect(env.counts().windowPointerUpListeners).toBe(1);

    // Releasing removes the shared window pointerup listener.
    env.windowObj.dispatchEvent(new Event("pointerup"));
    expect(env.counts().windowPointerUpListeners).toBe(0);

    // Destroying all 50 surfaces cleans up every shared observer and listener.
    for (const handle of handles.splice(0)) handle.destroy();
    const afterDestroy = env.counts();
    expect(afterDestroy.mutationObserverActive).toBe(0);
    expect(afterDestroy.resizeObserverActive).toBe(0);
    expect(afterDestroy.reducedListeners).toBe(0);
    expect(afterDestroy.windowPointerUpListeners).toBe(0);
    expect(afterDestroy.pendingRafs).toBe(0);
  });

  test("non-interactive panels do not subscribe to theme observer or matchMedia", () => {
    const env = setupDomEnv("dither");
    const panel = new MockElement();
    const handle = ditherSurface(panel as unknown as HTMLElement, { kind: "surface" });
    cleanups.push(() => handle.destroy());

    const counts = env.counts();
    expect(counts.mutationObserverCreates).toBe(0);
    expect(counts.resizeObserverCreates).toBe(1);
    expect(counts.matchMediaCalls).toBe(0);
    expect(counts.windowPointerUpListeners).toBe(0);

    handle.destroy();
    expect(env.counts().resizeObserverActive).toBe(0);
  });
});

describe("ditherSurface quantized key stability and style write deduplication", () => {
  test("skips redundant --dither-mask writes for same-row resizes and tiny animation deltas", () => {
    const env = setupDomEnv("dither");
    const node = new MockElement();
    const handle = ditherSurface(node as unknown as HTMLElement, {
      kind: "surface",
      interactive: true,
    });
    cleanups.push(() => handle.destroy());

    // 35px and 36px both quantize to 18 Bayer rows (2px cells).
    env.triggerResize([node], 35);
    const maskWritesAfterFirst = node.style.setCalls.filter(
      (c) => c.name === "--dither-mask",
    ).length;
    expect(maskWritesAfterFirst).toBe(1);

    env.triggerResize([node], 36);
    const maskWritesAfterSameRow = node.style.setCalls.filter(
      (c) => c.name === "--dither-mask",
    ).length;
    expect(maskWritesAfterSameRow).toBe(1);

    // Start hover animation toward intensity = 1.
    node.dispatchEvent(new Event("pointerenter"));
    expect(env.counts().pendingRafs).toBe(1);

    // Advance by tiny 0.01ms frames so quantized intensity stays within the same 0.01 bucket (0.2340..0.2344 -> 23).
    env.stepRaf(100);
    const writesAfterFirstFrame = node.style.setCalls.filter(
      (c) => c.name === "--dither-mask",
    ).length;
    env.stepRaf(100.01);
    env.stepRaf(100.02);
    env.stepRaf(100.03);
    const writesAfterTinySteps = node.style.setCalls.filter(
      (c) => c.name === "--dither-mask",
    ).length;
    expect(writesAfterTinySteps).toBe(writesAfterFirstFrame);

    // Run until settled: frame loop stops cleanly at idle.
    let time = 100.1;
    for (let i = 0; i < 40 && env.counts().pendingRafs > 0; i += 1) {
      time += 32;
      env.stepRaf(time);
    }
    expect(env.counts().pendingRafs).toBe(0);
    expect(node.style.setCalls.filter((c) => c.name === "--dither-mask").length).toBeGreaterThan(
      writesAfterFirstFrame,
    );
  });

  test("reduced motion snaps immediately without scheduling animation frames", () => {
    const env = setupDomEnv("dither");
    const node = new MockElement();
    const handle = ditherSurface(node as unknown as HTMLElement, {
      kind: "button",
      interactive: true,
    });
    cleanups.push(() => handle.destroy());

    env.triggerResize([node], 44);
    env.setReducedMotion(true);

    const restMask = node.style.values.get("--dither-mask");
    node.dispatchEvent(new Event("pointerenter"));
    expect(env.counts().pendingRafs).toBe(0);
    expect(node.style.values.get("--dither-mask")).not.toBe(restMask);
  });
});

describe("ditherSurface avoids repeated querySelector on theme changes", () => {
  test("caches descendant [data-dither-button='always'] lookup across theme observer updates", () => {
    const env = setupDomEnv("pill");
    const wrapper = new MockElement();
    wrapper.childElementCount = 1;
    wrapper.hasAlwaysChild = true;

    const handle = ditherSurface(wrapper as unknown as HTMLElement, { kind: "button" });
    cleanups.push(() => handle.destroy());

    expect(wrapper.querySelectorCalls.length).toBe(1);

    // Repeated theme flips on <html> do not re-run querySelector on the wrapper.
    env.rootElement.setAttribute("data-theme-button", "dither");
    env.triggerRootMutation("data-theme-button");
    env.rootElement.setAttribute("data-theme-button", "pill");
    env.triggerRootMutation("data-theme-button");
    env.rootElement.setAttribute("class", "dark");
    env.triggerRootMutation("class");

    expect(wrapper.querySelectorCalls.length).toBe(1);

    // Leaf nodes (childElementCount === 0) never invoke querySelector at all.
    const leaf = new MockElement();
    leaf.childElementCount = 0;
    const leafHandle = ditherSurface(leaf as unknown as HTMLElement, { kind: "button" });
    cleanups.push(() => leafHandle.destroy());
    expect(leaf.querySelectorCalls.length).toBe(0);
  });
});
