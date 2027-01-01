import type { ScratchpadItem } from "@openpost/query-catalog";
import type { ScratchpadInput } from "@/lib/scratchpad";

/** The words that become the post. Someone else's quote or link never does. */
export function postWords(idea: Pick<ScratchpadInput, "draft_text" | "text">): string {
  return idea.draft_text?.trim() ? idea.draft_text : idea.text?.trim() ? idea.text : "";
}

export function ideaIsEmpty(input: ScratchpadInput): boolean {
  return !(
    input.text?.trim() ||
    input.source_url?.trim() ||
    input.source_excerpt?.trim() ||
    input.draft_text?.trim() ||
    input.media_ids?.length ||
    input.reference_ids?.length
  );
}

export function ideaChanged(input: ScratchpadInput, saved: ScratchpadInput): boolean {
  return (Object.keys(input) as (keyof ScratchpadInput)[]).some(
    (key) => key !== "expected_revision" && !Array.isArray(input[key]) && input[key] !== saved[key],
  );
}

/** A post or another idea points at it, so deleting asks first and cannot be undone. */
export function ideaIsLinked(item: ScratchpadItem, all: readonly ScratchpadItem[]): boolean {
  return (
    Boolean(item.publication_id) || all.some((other) => other.reference_ids?.includes(item.id))
  );
}

/** The same idea as new, for bringing a deleted one back. */
export function ideaCopy(input: ScratchpadInput): ScratchpadInput {
  const { expected_revision: _, ...content } = input;
  return content;
}

/** Newest first. Editing an old idea does not move it. */
export function newestFirst(items: readonly ScratchpadItem[]): ScratchpadItem[] {
  return [...items].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
}

export function matchingIdeas(items: readonly ScratchpadItem[], search: string) {
  const term = search.trim().toLowerCase();
  if (!term) return items;
  return items.filter((item) =>
    [
      item.text,
      item.draft_text,
      item.source_author,
      item.source_url,
      item.source_excerpt,
      item.planned_date,
    ].some((value) => value.toLowerCase().includes(term)),
  );
}
