import type { Publication } from "@/lib/query-cache";
import type { ComposerDraft } from "./use-composer-draft";

type Post = Pick<Publication, "segments" | "renditions">;
type TextEdits = Pick<
  ComposerDraft,
  "canonicalTextEdits" | "trackedLinks" | "renditionTextEdits" | "annotatedRenditionEdits"
>;

function rename<T>(record: Record<string, T>, name: (key: string) => string): Record<string, T> {
  return Object.keys(record).some((key) => name(key) !== key)
    ? Object.fromEntries(Object.entries(record).map(([key, value]) => [name(key), value]))
    : record;
}

/**
 * Edits are named after the parts of the stored post. The first save gives those parts ids, and
 * someone may still be typing when it lands, so the edits move to the new names.
 */
export function carryEdits<T extends TextEdits>(before: Post, after: Post, edits: T): T {
  const firstId = before.segments?.length ? undefined : after.segments?.[0]?.id;
  const source = (key: string) => (key === "first" && firstId ? firstId : key);
  const known = new Set(before.renditions?.map((item) => item.social_account_id));
  const added = new Map(
    (after.renditions ?? [])
      .filter((item) => !known.has(item.social_account_id))
      .map((item) => [item.social_account_id, item]),
  );

  function field(accountId: string, key: string): string {
    const rendition = added.get(accountId);
    if (!rendition?.segments?.length || key.startsWith("segment:")) return key;
    const id = key === "body" ? after.segments?.[0]?.id : key.slice("source:".length);
    if (rendition.segments.some((segment) => segment.source_overrides?.length))
      return `source:${id}`;
    const segment = rendition.segments.find((item) => item.publication_segment_id === id);
    return segment ? `segment:${segment.position}` : key;
  }

  function accounts<V>(record: Record<string, Readonly<Record<string, V>>>) {
    if (!Object.keys(record).some((id) => added.has(id))) return record;
    return Object.fromEntries(
      Object.entries(record).map(([id, fields]) => [
        id,
        rename({ ...fields }, (key) => field(id, key)),
      ]),
    );
  }

  return {
    ...edits,
    canonicalTextEdits: rename(edits.canonicalTextEdits, source),
    trackedLinks: rename(edits.trackedLinks, source),
    renditionTextEdits: accounts(edits.renditionTextEdits),
    annotatedRenditionEdits: accounts(edits.annotatedRenditionEdits),
  };
}
