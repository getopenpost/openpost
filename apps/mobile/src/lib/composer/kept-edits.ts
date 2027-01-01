import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import * as FileSystem from "expo-file-system/legacy";
import type { Attachment } from "./attachments";
import type { AnchoredLink } from "@/lib/tracked-links";
import type { RenditionTextEdits } from "@/lib/publication-renditions";
import type { PostTextValue } from "@openpost/platform-text/mentions";
import { apiRequestIdentityIsCurrent, captureApiRequestIdentity } from "../api/client";

/** What someone changed in the editor and has not saved, as of one revision of the post. */
export type KeptEdits = {
  revision: number;
  body: string;
  scheduledAt: string | null;
  selectedSocialSetId: string;
  selectionTouched: boolean;
  selectedAccounts: string[];
  canonicalTextEdits: Record<string, PostTextValue>;
  renditionTextEdits: Record<string, RenditionTextEdits>;
  annotatedRenditionEdits: Record<string, Record<string, PostTextValue>>;
  trackedLinks: Record<string, readonly AnchoredLink[]>;
  attachments: Attachment[];
};

const directory = `${FileSystem.documentDirectory}composer/`;
let pending: Promise<unknown> = Promise.resolve();
let generation = 0;

function enqueue<T>(operation: () => Promise<T>): Promise<T> {
  const result = pending.then(operation);
  pending = result.catch(() => undefined);
  return result;
}

/** Edits belong to one signed-in person on one server. Capture the scope before waiting for anything. */
export function keptEditsScope(publicationId: string) {
  const identity = captureApiRequestIdentity();
  const key = bytesToHex(
    sha256(utf8ToBytes(JSON.stringify([identity.serverBaseUrl, identity.token, publicationId]))),
  );
  const started = generation;
  return {
    file: `${directory}${key}.json`,
    current: () => started === generation && apiRequestIdentityIsCurrent(identity),
  };
}

export type KeptEditsScope = ReturnType<typeof keptEditsScope>;

function isKeptEdits(value: unknown): value is KeptEdits {
  if (!value || typeof value !== "object") return false;
  const kept = value as Partial<KeptEdits>;
  return (
    Number.isSafeInteger(kept.revision) &&
    typeof kept.body === "string" &&
    Array.isArray(kept.selectedAccounts) &&
    Array.isArray(kept.attachments) &&
    [
      kept.canonicalTextEdits,
      kept.renditionTextEdits,
      kept.annotatedRenditionEdits,
      kept.trackedLinks,
    ].every((record) => Boolean(record) && typeof record === "object")
  );
}

/** The phone may clear a picked photo it copied. An upload cut short starts again on save. */
async function stillHere(attachments: readonly Attachment[]): Promise<Attachment[]> {
  const kept = await Promise.all(
    attachments.map(async (item): Promise<Attachment | null> => {
      if (item.mediaId) return { ...item, status: "ready" };
      if (!item.uri || !(await FileSystem.getInfoAsync(item.uri)).exists) return null;
      return { ...item, status: "local" };
    }),
  );
  return kept.filter((item) => item !== null);
}

/** The posts among these with edits still waiting to be saved. */
export function postsWithKeptEdits(publicationIds: readonly string[]): Promise<Set<string>> {
  return enqueue(async () => {
    if (!(await FileSystem.getInfoAsync(directory)).exists) return new Set<string>();
    const saved = new Set(await FileSystem.readDirectoryAsync(directory));
    return new Set(
      saved.size
        ? publicationIds.filter((id) => saved.has(keptEditsScope(id).file.slice(directory.length)))
        : [],
    );
  });
}

export function readKeptEdits(scope: KeptEditsScope): Promise<KeptEdits | null> {
  return enqueue(async () => {
    if (!scope.current() || !(await FileSystem.getInfoAsync(scope.file)).exists) return null;
    try {
      const value: unknown = JSON.parse(await FileSystem.readAsStringAsync(scope.file));
      return isKeptEdits(value)
        ? { ...value, attachments: await stillHere(value.attachments) }
        : null;
    } catch {
      // A write cut short leaves nothing to restore.
      return null;
    }
  });
}

export function keepEdits(scope: KeptEditsScope, edits: KeptEdits): Promise<void> {
  return enqueue(async () => {
    if (!scope.current()) return;
    await FileSystem.makeDirectoryAsync(directory, { intermediates: true });
    await FileSystem.writeAsStringAsync(scope.file, JSON.stringify(edits));
  });
}

export function forgetKeptEdits(scope: KeptEditsScope): Promise<void> {
  return enqueue(() => FileSystem.deleteAsync(scope.file, { idempotent: true }));
}

export async function purgeKeptEdits(): Promise<void> {
  generation += 1;
  await enqueue(() => FileSystem.deleteAsync(directory, { idempotent: true }));
}
