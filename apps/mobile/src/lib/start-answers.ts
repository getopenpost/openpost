import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import {
  appBrandingQueryKey,
  bootstrapOpensWorkspace,
  openPostBootstrapQueryKeys,
  openPostQueryKeys,
  seedAppBootstrap,
  themeQueryKeys,
  type AppBootstrap,
} from "@openpost/query-catalog";
import type { QueryClient } from "@tanstack/react-query";
import * as FileSystem from "expo-file-system/legacy";

// The app opens with the answers this phone had last, and the server corrects them a moment later,
// like apps/web/src/lib/start-answers.ts. They belong to one app version, because another one may
// expect another shape, to one signed-in session and to one workspace. They hold no posts.
const KEPT_FOR_MS = 7 * 24 * 60 * 60 * 1000;

export type StartIdentity = {
  readonly version: string;
  readonly serverBaseUrl: string | null;
  readonly token: string | null;
  readonly workspaceId: string | null;
};

type StartAnswers = {
  owner: string;
  savedAt: number;
  bootstrap: AppBootstrap;
  answers: [key: readonly unknown[], data: unknown][];
};

let generation = 0;
let pending: Promise<unknown> = Promise.resolve();

function file(): string {
  return `${FileSystem.cacheDirectory}start-answers.json`;
}

function enqueue<T>(operation: () => Promise<T>): Promise<T> {
  const result = pending.then(operation);
  pending = result.catch(() => undefined);
  return result;
}

function ownerOf({ version, serverBaseUrl, token, workspaceId }: StartIdentity): string {
  return bytesToHex(
    sha256(utf8ToBytes(JSON.stringify([version, serverBaseUrl, token, workspaceId]))),
  );
}

function startQueryKeys(workspaceId: string): (readonly unknown[])[] {
  return [
    openPostQueryKeys.accounts(workspaceId),
    openPostQueryKeys.socialSets(workspaceId),
    openPostQueryKeys.capabilities(),
    appBrandingQueryKey(workspaceId),
    themeQueryKeys.resolved(workspaceId, "light"),
    themeQueryKeys.resolved(workspaceId, "dark"),
  ];
}

export async function rememberStartAnswers(
  queryClient: QueryClient,
  identity: StartIdentity,
): Promise<void> {
  const { token, workspaceId } = identity;
  if (!token || !workspaceId) return;
  const read = queryClient
    .getQueriesData<AppBootstrap>({ queryKey: openPostBootstrapQueryKeys.appRoot() })
    .map(([, data]) => data)
    .filter((data) => data?.authenticated)
    .at(-1);
  if (!read) return;
  // The person may have switched workspace since the session was read.
  const bootstrap: AppBootstrap = {
    ...read,
    workspaces:
      queryClient.getQueryData<AppBootstrap["workspaces"]>(
        openPostBootstrapQueryKeys.workspaces(),
      ) ?? read.workspaces,
    selected_workspace_id: workspaceId,
    selected_workspace_settings:
      queryClient.getQueryData<AppBootstrap["selected_workspace_settings"]>(
        openPostBootstrapQueryKeys.workspaceSettings(workspaceId),
      ) ?? null,
  };
  if (!bootstrapOpensWorkspace(bootstrap, workspaceId)) return;
  const kept: StartAnswers = {
    owner: ownerOf(identity),
    savedAt: Date.now(),
    bootstrap,
    answers: startQueryKeys(workspaceId).flatMap((key): StartAnswers["answers"] => {
      const data = queryClient.getQueryData(key);
      return data === undefined ? [] : [[key, data]];
    }),
  };
  const startedIn = generation;
  await enqueue(async () => {
    if (startedIn === generation) await FileSystem.writeAsStringAsync(file(), JSON.stringify(kept));
  }).catch(() => undefined);
}

export function forgetStartAnswers(): Promise<void> {
  generation += 1;
  return enqueue(() => FileSystem.deleteAsync(file(), { idempotent: true }));
}

/** Opens with last time's answers. The caller confirms the session with the server afterwards. */
export async function restoreStartAnswers(
  queryClient: QueryClient,
  identity: StartIdentity,
  isCurrent: () => boolean,
): Promise<boolean> {
  if (!identity.token || !identity.workspaceId) return false;
  const kept = await enqueue(readStartAnswers).catch(() => undefined);
  if (!kept || !isCurrent()) return false;
  if (
    kept.owner !== ownerOf(identity) ||
    Date.now() - kept.savedAt > KEPT_FOR_MS ||
    !bootstrapOpensWorkspace(kept.bootstrap, identity.workspaceId)
  ) {
    await forgetStartAnswers().catch(() => undefined);
    return false;
  }
  seedAppBootstrap(queryClient, kept.bootstrap);
  // Old from the start, so whatever shows them also asks the server again.
  for (const [key, data] of kept.answers) queryClient.setQueryData(key, data, { updatedAt: 0 });
  return true;
}

async function readStartAnswers(): Promise<StartAnswers | undefined> {
  if (!(await FileSystem.getInfoAsync(file())).exists) return undefined;
  // SAFETY: only rememberStartAnswers writes this file, and the owner check covers its shape.
  return JSON.parse(await FileSystem.readAsStringAsync(file())) as StartAnswers;
}
