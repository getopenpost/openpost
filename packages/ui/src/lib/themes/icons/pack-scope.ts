import { THEME_ICON_PACK_IDS, type ThemeIconPackId } from "../contracts.js";

const THEME_ICON_PACK_SET: ReadonlySet<string> = new Set(THEME_ICON_PACK_IDS);

export function isThemeIconPackId(value: string | null): value is ThemeIconPackId {
  return value !== null && THEME_ICON_PACK_SET.has(value);
}

export function parseThemeIconPack(value: string | null): ThemeIconPackId {
  return isThemeIconPackId(value) ? value : "lucide";
}

export interface ThemeIconPackScopeElement {
  getAttribute(name: string): string | null;
  hasAttribute?(name: string): boolean;
  closest(selector: string): ThemeIconPackScopeElement | null;
}

export interface ThemeIconPackDocument {
  documentElement: ThemeIconPackScopeElement | null;
  addEventListener(type: string, listener: EventListener): void;
  removeEventListener(type: string, listener: EventListener): void;
}

export interface ThemeIconPackObserver {
  observe(target: Node, options?: MutationObserverInit): void;
  disconnect(): void;
}

export interface ThemeIconPackTrackerOptions {
  createObserver?: (callback: () => void) => ThemeIconPackObserver | null;
}

export interface ThemeIconPackTracker {
  subscribeScope(
    scope: ThemeIconPackScopeElement,
    onChange: (pack: ThemeIconPackId) => void,
  ): () => void;
  subscribeNonRootThemeChange(onChange: () => void): () => void;
  readonly activeScopeCount: number;
  readonly hasDocumentListener: boolean;
}

export function readThemeIconPackFromElement(
  element: ThemeIconPackScopeElement | null | undefined,
): ThemeIconPackId {
  const raw = element?.closest("[data-theme-icon-pack]")?.getAttribute("data-theme-icon-pack");
  return parseThemeIconPack(raw ?? null);
}

interface ScopeEntry {
  pack: ThemeIconPackId;
  observer: ThemeIconPackObserver | null;
  listeners: Set<(pack: ThemeIconPackId) => void>;
}

const defaultCreateObserver = (callback: () => void): ThemeIconPackObserver | null => {
  if (typeof MutationObserver === "undefined") return null;
  return new MutationObserver(callback);
};

export function createThemeIconPackTracker(
  doc: ThemeIconPackDocument,
  options: ThemeIconPackTrackerOptions = {},
): ThemeIconPackTracker {
  const createObserver = options.createObserver ?? defaultCreateObserver;
  const scopes = new Map<ThemeIconPackScopeElement, ScopeEntry>();
  const nonRootListeners = new Set<() => void>();
  let listening = false;

  const syncEntry = (scope: ThemeIconPackScopeElement, entry: ScopeEntry) => {
    const next = readThemeIconPackFromElement(scope);
    if (next === entry.pack) return;
    entry.pack = next;
    for (const listener of entry.listeners) {
      listener(next);
    }
  };

  const syncRootAndInherited = () => {
    const root = doc.documentElement;
    if (root) {
      const rootEntry = scopes.get(root);
      if (rootEntry) syncEntry(root, rootEntry);
    }
    for (const [scope, entry] of scopes) {
      if (scope !== root && !(scope.hasAttribute?.("data-theme-icon-pack") ?? false)) {
        syncEntry(scope, entry);
      }
    }
  };

  const handleThemeChange: EventListener = (event) => {
    const root = doc.documentElement;
    const target = event?.target as ThemeIconPackScopeElement | null;

    if (root && target === root) {
      syncRootAndInherited();
      return;
    }

    if (root) {
      const rootEntry = scopes.get(root);
      if (rootEntry) syncEntry(root, rootEntry);
    }
    for (const [scope, entry] of scopes) {
      if (scope !== root) syncEntry(scope, entry);
    }
    for (const listener of nonRootListeners) {
      listener();
    }
  };

  const ensureDocumentListener = () => {
    if (listening) return;
    doc.addEventListener("openpost:themechange", handleThemeChange);
    listening = true;
  };

  const releaseDocumentListenerIfIdle = () => {
    if (!listening || scopes.size > 0 || nonRootListeners.size > 0) return;
    doc.removeEventListener("openpost:themechange", handleThemeChange);
    listening = false;
  };

  return {
    subscribeScope(scope, onChange) {
      let entry = scopes.get(scope);
      if (!entry) {
        const currentEntry: ScopeEntry = {
          pack: readThemeIconPackFromElement(scope),
          observer: null,
          listeners: new Set(),
        };
        const observer = createObserver(() => {
          if (scope === doc.documentElement) {
            syncRootAndInherited();
          } else {
            syncEntry(scope, currentEntry);
          }
        });
        observer?.observe(scope as unknown as Node, {
          attributes: true,
          attributeFilter: ["data-theme-icon-pack"],
        });
        currentEntry.observer = observer;
        entry = currentEntry;
        scopes.set(scope, entry);
        ensureDocumentListener();
      }

      entry.listeners.add(onChange);
      let active = true;
      return () => {
        if (!active) return;
        active = false;
        entry.listeners.delete(onChange);
        if (entry.listeners.size === 0) {
          entry.observer?.disconnect();
          scopes.delete(scope);
          releaseDocumentListenerIfIdle();
        }
      };
    },

    subscribeNonRootThemeChange(onChange) {
      nonRootListeners.add(onChange);
      ensureDocumentListener();
      let active = true;
      return () => {
        if (!active) return;
        active = false;
        nonRootListeners.delete(onChange);
        releaseDocumentListenerIfIdle();
      };
    },

    get activeScopeCount() {
      return scopes.size;
    },

    get hasDocumentListener() {
      return listening;
    },
  };
}

const trackers = new WeakMap<ThemeIconPackDocument, ThemeIconPackTracker>();

export function getThemeIconPackTracker(doc: ThemeIconPackDocument): ThemeIconPackTracker {
  let tracker = trackers.get(doc);
  if (!tracker) {
    tracker = createThemeIconPackTracker(doc);
    trackers.set(doc, tracker);
  }
  return tracker;
}
