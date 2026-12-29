import { describe, expect, test } from "vitest";
import {
  THEME_ICON_ROLES,
  type ThemeIconPackId,
  type ThemeIconRole,
} from "../src/lib/themes/contracts";
import {
  createThemeIconPackTracker,
  parseThemeIconPack,
  readThemeIconPackFromElement,
  type ThemeIconPackDocument,
  type ThemeIconPackObserver,
  type ThemeIconPackScopeElement,
} from "../src/lib/themes/icons/pack-scope";
import {
  createThemeIconRegistry,
  getLoadedThemeIcon,
  getThemeIcon,
} from "../src/lib/themes/icons/registry";
import type { ThemeIconData, ThemeIconPack } from "../src/lib/themes/icons/types";

function makePack(id: ThemeIconPackId, marker: string): ThemeIconPack {
  const icons = Object.fromEntries(
    THEME_ICON_ROLES.map((role) => [
      role,
      { viewBox: "0 0 24 24", body: `<path data-pack="${marker}" d="M0 0h24v24H0z"/>` },
    ]),
  ) as Record<ThemeIconRole, ThemeIconData>;
  return { id, icons };
}

interface MockElement extends ThemeIconPackScopeElement {
  parent: MockElement | null;
  attributes: Map<string, string>;
  setAttribute(name: string, value: string): void;
  removeAttribute(name: string): void;
}

function createMockElement(parent: MockElement | null = null): MockElement {
  const attributes = new Map<string, string>();
  const element: MockElement = {
    parent,
    attributes,
    getAttribute(name) {
      return attributes.get(name) ?? null;
    },
    hasAttribute(name) {
      return attributes.has(name);
    },
    setAttribute(name, value) {
      attributes.set(name, value);
    },
    removeAttribute(name) {
      attributes.delete(name);
    },
    closest(selector) {
      if (selector !== "[data-theme-icon-pack]") return null;
      let cursor: MockElement | null = element;
      while (cursor) {
        if (cursor.attributes.has("data-theme-icon-pack")) return cursor;
        cursor = cursor.parent;
      }
      return null;
    },
  };
  return element;
}

function createMockDocument() {
  const root = createMockElement(null);
  const listeners = new Map<string, Set<EventListener>>();
  const doc: ThemeIconPackDocument & {
    documentElement: MockElement;
    listenerCount(type: string): number;
    dispatchThemeChange(target: unknown): void;
  } = {
    documentElement: root,
    addEventListener(type, listener) {
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(listener);
    },
    removeEventListener(type, listener) {
      listeners.get(type)?.delete(listener);
    },
    listenerCount(type) {
      return listeners.get(type)?.size ?? 0;
    },
    dispatchThemeChange(target) {
      const event = { target } as unknown as Event;
      for (const listener of listeners.get("openpost:themechange") ?? []) {
        listener(event);
      }
    },
  };
  return doc;
}

describe("theme icon synchronous cache lookup", () => {
  test("resolves the statically bundled default Lucide pack synchronously", () => {
    const loaded = getLoadedThemeIcon("lucide", "check");
    expect(loaded).toBeDefined();
    expect(loaded).toEqual(getThemeIcon("lucide", "check"));
  });

  test("returns undefined for unloaded packs and resolves synchronously once loaded", async () => {
    const lucide = makePack("lucide", "lucide");
    const tabler = makePack("tabler", "tabler");
    let tablerLoads = 0;

    const registry = createThemeIconRegistry(
      {
        lucide: async () => ({ default: lucide }),
        "heroicons-outline": async () => ({ default: makePack("heroicons-outline", "ho") }),
        "heroicons-solid": async () => ({ default: makePack("heroicons-solid", "hs") }),
        phosphor: async () => ({ default: makePack("phosphor", "phosphor") }),
        tabler: async () => {
          tablerLoads += 1;
          return { default: tabler };
        },
      },
      lucide,
    );

    expect(registry.getLoadedIcon("lucide", "check")).toEqual(lucide.icons.check);
    expect(registry.getLoadedIcon("tabler", "check")).toBeUndefined();
    expect(registry.getIcon("tabler", "check")).toEqual(lucide.icons.check);

    await registry.loadPack("tabler");
    expect(tablerLoads).toBe(1);
    expect(registry.getLoadedIcon("tabler", "check")).toEqual(tabler.icons.check);
    expect(registry.getIcon("tabler", "check")).toEqual(tabler.icons.check);
  });
});

describe("shared refcounted theme icon pack tracker", () => {
  test("shares one MutationObserver and one document listener across many subscribers and cleans up at 0", () => {
    const doc = createMockDocument();
    const observers: Array<{
      target: unknown;
      callback: () => void;
      disconnected: boolean;
    }> = [];

    const tracker = createThemeIconPackTracker(doc, {
      createObserver(callback): ThemeIconPackObserver {
        const record = { target: null as unknown, callback, disconnected: false };
        observers.push(record);
        return {
          observe(target) {
            record.target = target;
          },
          disconnect() {
            record.disconnected = true;
          },
        };
      },
    });

    const received: ThemeIconPackId[] = [];
    const unsubscribes: Array<() => void> = [];
    for (let i = 0; i < 200; i += 1) {
      unsubscribes.push(
        tracker.subscribeScope(doc.documentElement, (pack) => {
          if (i === 0) received.push(pack);
        }),
      );
    }

    expect(observers).toHaveLength(1);
    expect(observers[0]!.target).toBe(doc.documentElement);
    expect(doc.listenerCount("openpost:themechange")).toBe(1);
    expect(tracker.activeScopeCount).toBe(1);
    expect(tracker.hasDocumentListener).toBe(true);

    // Mutate attribute and trigger MutationObserver callback
    doc.documentElement.setAttribute("data-theme-icon-pack", "tabler");
    observers[0]!.callback();
    expect(received).toEqual(["tabler"]);

    // Theme change dispatched on documentElement updates root pack without triggering non-root listeners
    let nonRootHits = 0;
    const stopNonRoot = tracker.subscribeNonRootThemeChange(() => {
      nonRootHits += 1;
    });
    doc.documentElement.setAttribute("data-theme-icon-pack", "phosphor");
    doc.dispatchThemeChange(doc.documentElement);
    expect(received).toEqual(["tabler", "phosphor"]);
    expect(nonRootHits).toBe(0);

    // Clean up all subscribers -> observer disconnects & document listener removes
    for (const unsub of unsubscribes) unsub();
    expect(observers[0]!.disconnected).toBe(true);
    expect(tracker.activeScopeCount).toBe(0);
    expect(tracker.hasDocumentListener).toBe(true); // nonRoot listener still active

    stopNonRoot();
    expect(tracker.hasDocumentListener).toBe(false);
    expect(doc.listenerCount("openpost:themechange")).toBe(0);
  });

  test("supports scoped preview ancestors independently and falls back to root when cleared", () => {
    const doc = createMockDocument();
    doc.documentElement.setAttribute("data-theme-icon-pack", "tabler");

    const preview = createMockElement(doc.documentElement);
    preview.setAttribute("data-theme-icon-pack", "phosphor");
    const iconEl = createMockElement(preview);

    const observers = new Map<unknown, { callback: () => void; disconnected: boolean }>();
    const tracker = createThemeIconPackTracker(doc, {
      createObserver(callback): ThemeIconPackObserver {
        let targetRef: unknown;
        return {
          observe(target) {
            targetRef = target;
            observers.set(target, { callback, disconnected: false });
          },
          disconnect() {
            const entry = observers.get(targetRef);
            if (entry) entry.disconnected = true;
          },
        };
      },
    });

    expect(readThemeIconPackFromElement(iconEl)).toBe("phosphor");
    expect(parseThemeIconPack("unknown-pack")).toBe("lucide");

    const rootUpdates: ThemeIconPackId[] = [];
    const previewUpdates: ThemeIconPackId[] = [];
    let nonRootEvents = 0;

    const stopRoot = tracker.subscribeScope(doc.documentElement, (p) => rootUpdates.push(p));
    const stopPreview1 = tracker.subscribeScope(preview, (p) => previewUpdates.push(p));
    const stopPreview2 = tracker.subscribeScope(preview, () => undefined);
    const stopNonRoot = tracker.subscribeNonRootThemeChange(() => {
      nonRootEvents += 1;
    });

    // Two scopes total (root + preview), still only ONE document listener
    expect(tracker.activeScopeCount).toBe(2);
    expect(observers.size).toBe(2);
    expect(doc.listenerCount("openpost:themechange")).toBe(1);

    // Updating preview container updates preview subscribers and signals non-root themechange
    preview.setAttribute("data-theme-icon-pack", "heroicons-outline");
    doc.dispatchThemeChange(preview);
    expect(previewUpdates).toEqual(["heroicons-outline"]);
    expect(rootUpdates).toEqual([]);
    expect(nonRootEvents).toBe(1);

    // Clearing preview attribute falls back to document root's pack ("tabler")
    preview.removeAttribute("data-theme-icon-pack");
    observers.get(preview)!.callback();
    expect(previewUpdates).toEqual(["heroicons-outline", "tabler"]);

    // Subsequent root pack change propagates to inherited preview scope too
    doc.documentElement.setAttribute("data-theme-icon-pack", "heroicons-solid");
    doc.dispatchThemeChange(doc.documentElement);
    expect(rootUpdates).toEqual(["heroicons-solid"]);
    expect(previewUpdates).toEqual(["heroicons-outline", "tabler", "heroicons-solid"]);

    // Releasing one preview subscriber keeps preview observer alive; releasing both disconnects it
    stopPreview1();
    expect(observers.get(preview)!.disconnected).toBe(false);
    stopPreview2();
    expect(observers.get(preview)!.disconnected).toBe(true);
    expect(tracker.activeScopeCount).toBe(1);

    stopRoot();
    stopNonRoot();
    expect(observers.get(doc.documentElement)!.disconnected).toBe(true);
    expect(tracker.activeScopeCount).toBe(0);
    expect(tracker.hasDocumentListener).toBe(false);
  });
});
