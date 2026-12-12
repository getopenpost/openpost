import { afterEach, mock } from "bun:test";

export const SERVER_KEY = "openpost.server.baseUrl";
export const TOKEN_KEY = "openpost.auth.token";
export const WORKSPACE_KEY = "openpost.workspace.id";
export const TRANSACTION_KEY = "openpost.identity.pending";

type Write = { kind: "set" | "delete"; key: string; value?: string };
type Operation = Write | { kind: "get"; key: string; value: string };

// Each pause or failure applies to the next matching operation in this suite.
export function mockSecureStore() {
  const values = new Map<string, string>();
  const failures: { write: Write; message: string }[] = [];
  const releases = new Set<() => void>();
  let pending: { operation: Operation; wait: () => Promise<void> } | undefined;

  function pause(operation: Operation) {
    const started = Promise.withResolvers<void>();
    const resumed = Promise.withResolvers<void>();
    releases.add(resumed.resolve);
    pending = {
      operation,
      async wait() {
        pending = undefined;
        started.resolve();
        await resumed.promise;
        releases.delete(resumed.resolve);
      },
    };
    return { started: started.promise, release: resumed.resolve };
  }

  function failWrite(write: Write, message = "SecureStore write failed") {
    failures.push({ write, message });
  }

  async function write(key: string, value?: string) {
    const kind = value === undefined ? "delete" : "set";
    const matches = (expected: Operation) =>
      expected.kind === kind &&
      expected.key === key &&
      (expected.value === undefined || expected.value === value);
    if (pending && matches(pending.operation)) await pending.wait();
    const index = failures.findIndex(({ write }) => matches(write));
    if (index >= 0) throw new Error(failures.splice(index, 1)[0].message);
    if (value === undefined) values.delete(key);
    else values.set(key, value);
  }

  const secureStore = {
    async getItemAsync(key: string) {
      if (pending?.operation.kind === "get" && pending.operation.key === key) {
        const { value } = pending.operation;
        await pending.wait();
        return value;
      }
      return values.get(key) ?? null;
    },
    setItemAsync: (key: string, value: string) => write(key, value),
    deleteItemAsync: (key: string) => write(key),
  };
  mock.module("expo-secure-store", () => secureStore);
  afterEach(() => {
    for (const release of releases) release();
    releases.clear();
    pending = undefined;
    failures.length = 0;
  });
  return { values, secureStore, pause, failWrite };
}
