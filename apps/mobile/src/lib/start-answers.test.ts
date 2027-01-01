import { beforeEach, describe, expect, mock, test } from "bun:test";
import {
  appBootstrapQueryOptions,
  openPostBootstrapQueryKeys,
  openPostQueryKeys,
  themeQueryKeys,
} from "@openpost/query-catalog";
import { QueryClient } from "@tanstack/react-query";
import { bootstrap } from "../../tests/fixtures/bootstrap";

const files = new Map<string, string>();
mock.module("expo-file-system/legacy", () => ({
  cacheDirectory: "file:///cache/",
  getInfoAsync: async (path: string) => ({ exists: files.has(path) }),
  readAsStringAsync: async (path: string) => files.get(path) ?? "",
  writeAsStringAsync: async (path: string, content: string) => void files.set(path, content),
  deleteAsync: async (path: string) => void files.delete(path),
}));
const { forgetStartAnswers, rememberStartAnswers, restoreStartAnswers } =
  await import("./start-answers");

const identity = {
  version: "9.0.0+1",
  serverBaseUrl: "https://openpost.example",
  token: "secret-token",
  workspaceId: "workspace-1",
};
const accounts = [{ id: "account-1", platform: "bluesky" }];

function signedInCache(answer = bootstrap()) {
  const client = new QueryClient();
  const options = appBootstrapQueryOptions({ getAppBootstrap: async () => answer }, "workspace-1");
  client.setQueryData(options.queryKey, answer);
  client.setQueryData(openPostQueryKeys.accounts("workspace-1"), accounts);
  client.setQueryData(
    [...openPostQueryKeys.all, "workspace-1", "publications"],
    [{ source_text: "An unpublished idea" }],
  );
  return client;
}

const open = (client: QueryClient, next = identity) =>
  restoreStartAnswers(client, next, () => true);

beforeEach(() => files.clear());

describe("start answers", () => {
  test("the next launch opens with the workspace and accounts, marked as due for a refresh", async () => {
    await rememberStartAnswers(signedInCache(), identity);
    const client = new QueryClient();

    expect(await open(client)).toBe(true);
    expect(client.getQueryData<unknown>(openPostBootstrapQueryKeys.workspaces())).toEqual(
      bootstrap().workspaces,
    );
    expect(client.getQueryData<unknown>(openPostQueryKeys.accounts("workspace-1"))).toEqual(
      accounts,
    );
    expect(client.getQueryState(openPostQueryKeys.accounts("workspace-1"))?.dataUpdatedAt).toBe(0);
  });

  test("the next launch opens in the workspace's theme, without a flash of the default", async () => {
    const cache = signedInCache();
    const key = themeQueryKeys.resolved("workspace-1", "dark");
    cache.setQueryData<unknown>(key, { id: "soft-blue" });
    await rememberStartAnswers(cache, identity);
    const client = new QueryClient();

    await open(client);
    expect(client.getQueryData<unknown>(key)).toEqual({ id: "soft-blue" });
  });

  test("the file holds neither posts nor the session token", async () => {
    await rememberStartAnswers(signedInCache(), identity);
    expect(files.size).toBe(1);
    const [stored] = files.values();
    expect(stored).not.toContain("An unpublished idea");
    expect(stored).not.toContain("secret-token");
  });

  test.each([
    ["another session", { token: "other-token" }],
    ["another server", { serverBaseUrl: "https://other.example" }],
    ["another app version", { version: "9.0.1+2" }],
    ["another workspace", { workspaceId: "workspace-2" }],
  ])("never opens for %s and removes the file", async (_, change) => {
    await rememberStartAnswers(signedInCache(), identity);
    const client = new QueryClient();

    expect(await open(client, { ...identity, ...change })).toBe(false);
    expect(client.getQueryCache().getAll()).toHaveLength(0);
    expect(files.size).toBe(0);
  });

  test("signing out removes the answers, including a save still on its way", async () => {
    const saving = rememberStartAnswers(signedInCache(), identity);
    await Promise.all([forgetStartAnswers(), saving]);
    expect(files.size).toBe(0);
  });

  test("a damaged file means an ordinary start", async () => {
    files.set("file:///cache/start-answers.json", '{"owner":');
    expect(await open(new QueryClient())).toBe(false);
  });

  test("someone who must accept new terms waits for the server", async () => {
    const answer = bootstrap();
    if (!answer.user) throw new Error("The fixture has a user");
    answer.user.legal_acceptance_required = true;
    await rememberStartAnswers(signedInCache(answer), identity);
    expect(files.size).toBe(0);
  });
});
