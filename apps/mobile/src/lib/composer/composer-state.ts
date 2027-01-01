import { countPlatformText } from "@openpost/platform-text";
import { mobileRenditionTextFields } from "@/lib/publication-renditions";
import type { ResolvedDestinationCapability } from "@/lib/destination-readiness";
import { platformKey } from "@/lib/format";
import type { ComposerDraft } from "./use-composer-draft";

type Saveable = Pick<
  ComposerDraft,
  "snapshot" | "body" | "attachments" | "unsaved" | "annotatedRenditionEdits"
>;

export function hasContent({
  snapshot,
  body,
  attachments,
}: Pick<ComposerDraft, "snapshot" | "body" | "attachments">): boolean {
  return Boolean(body.trim() || attachments.length || (snapshot.segments?.length ?? 0) > 1);
}

/**
 * Drafts save themselves. A planned post, or one somebody is reviewing, changes only when asked,
 * because saving it changes what goes out or ends the review.
 */
export function savesItself(draft: Saveable): boolean {
  const { snapshot, unsaved } = draft;
  if (!unsaved || (snapshot.status !== "draft" && snapshot.status !== "ready")) return false;
  if (snapshot.review_state) return false;
  // Text written for an account joins the thread on its first save, under a name typing could miss.
  const joins = (snapshot.segments?.length ?? 0) > 1;
  const stored = new Set(snapshot.renditions?.map((item) => item.social_account_id));
  if (joins && Object.keys(draft.annotatedRenditionEdits).some((id) => !stored.has(id)))
    return false;
  return Boolean(snapshot.id) || hasContent(draft);
}

export function saveState({
  online,
  saving,
  stored,
  unsaved,
}: {
  online: boolean;
  saving: boolean;
  /** The server has this post. */
  stored: boolean;
  unsaved: boolean;
}): string {
  if (saving) return "Saving";
  if (!online && (unsaved || !stored)) return "Offline";
  if (unsaved) return "Unsaved changes";
  return stored ? "Saved" : "";
}

export type PrimaryAction = {
  label: string;
  action: "publish" | "schedule" | "save" | "accounts" | "time";
};

/** The one filled button. Its word is exactly what happens, or what is missing first. */
export function primaryAction({
  hasAccounts,
  now,
  past,
  status,
  timed,
}: {
  hasAccounts: boolean;
  /** Someone chose to send it straight away. */
  now: boolean;
  past: boolean;
  status: string;
  timed: boolean;
}): PrimaryAction | null {
  if (status === "published" || status === "publishing") return null;
  if (now)
    return hasAccounts
      ? { action: "publish", label: "Publish now" }
      : { action: "accounts", label: "Choose accounts" };
  if (status === "scheduled") return { action: "save", label: "Save changes" };
  if (!timed) return { action: "save", label: "Save draft" };
  if (!hasAccounts) return { action: "accounts", label: "Choose accounts" };
  if (past) return { action: "time", label: "Choose a later time" };
  return { action: "schedule", label: "Schedule" };
}

/**
 * The post with the words on the screen in place of the saved ones, so an account that follows
 * them shows what was just typed.
 */
export function currentPost({
  snapshot,
  body,
  canonicalTextEdits,
}: Pick<ComposerDraft, "snapshot" | "body" | "canonicalTextEdits">): ComposerDraft["snapshot"] {
  return {
    ...snapshot,
    segments:
      snapshot.segments?.map((segment, index) => {
        const edit = canonicalTextEdits[segment.id];
        return {
          ...segment,
          body: edit?.body ?? (index === 0 ? body : segment.body),
          ...(edit?.mentions
            ? {
                settings: {
                  ...segment.settings,
                  mentions: { version: 1 as const, spans: edit.mentions },
                },
              }
            : {}),
        };
      }) ?? null,
  };
}

export function accountTextFields(
  draft: Pick<ComposerDraft, "snapshot" | "body" | "canonicalTextEdits">,
  accountId: string,
) {
  const fields = mobileRenditionTextFields(currentPost(draft), accountId);
  const unstored =
    !draft.snapshot.segments?.length &&
    !draft.snapshot.renditions?.some((item) => item.social_account_id === accountId);
  return unstored ? fields.map((field) => ({ ...field, value: draft.body })) : fields;
}

export type TextRoom = { accountId: string; platform: string; left: number };

/** Characters left where space runs out first, one answer per network. */
export function tightestRooms(
  accounts: readonly {
    id: string;
    platform: string;
    texts: readonly string[];
    capability?: Pick<ResolvedDestinationCapability, "text_limit" | "content">;
  }[],
  count = 2,
): TextRoom[] {
  const byNetwork = new Map<string, TextRoom>();
  for (const { id, platform, texts, capability } of accounts) {
    const limit = capability?.content?.body?.max_length || capability?.text_limit;
    if (!limit || !texts.length) continue;
    const key = platformKey(platform);
    const left = limit - Math.max(...texts.map((text) => countPlatformText(key, text)));
    const known = byNetwork.get(key);
    if (!known || left < known.left) byNetwork.set(key, { accountId: id, platform: key, left });
  }
  return [...byNetwork.values()].sort((a, b) => a.left - b.left).slice(0, count);
}

/**
 * The account to show first when the shared post is empty but an account has its own words or
 * pictures, such as a post AI drew for each network. An empty page would look like a lost post.
 */
export function firstWrittenAccount({
  renditions,
  segments,
}: Pick<ComposerDraft["snapshot"], "renditions" | "segments">): string | null {
  if (segments?.some(({ body, media }) => body.trim() || media?.length)) return null;
  const written = renditions?.find((rendition) =>
    rendition.segments?.some(({ body_override, media }) => body_override?.trim() || media?.length),
  );
  return written?.social_account_id ?? null;
}
