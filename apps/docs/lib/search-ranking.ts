import { documentationSection, type DocumentationSection } from "./sections";

export type SearchResult = {
  id: string;
  url: string;
  type: "page" | "heading" | "text";
  content: string;
  breadcrumbs?: string[];
};

// Reference and agent pages repeat every product word; readers searching all
// docs usually want the guide first. A section filter turns this off.
const demotedSections = new Set<DocumentationSection["id"]>(["api-reference", "mcp", "automate"]);
const DEMOTION = 6;
const TITLE_MATCH = 4;

function words(value: string) {
  return value.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
}

/**
 * Reorders page groups so user guides rank above API and assistant pages and
 * title matches rise, then keeps one snippet per page so results scan quickly.
 */
export function rankSearchResults<T extends SearchResult>(
  results: readonly T[],
  query: string,
  tag?: string,
): T[] {
  const groups: { page: T; snippets: T[]; score: number }[] = [];
  for (const result of results) {
    if (result.type === "page" || groups.length === 0) {
      groups.push({ page: result, snippets: [], score: groups.length });
    } else {
      groups.at(-1)!.snippets.push(result);
    }
  }
  const terms = words(query);
  for (const group of groups) {
    if (!tag && demotedSections.has(documentationSection(group.page.url).id)) {
      group.score += DEMOTION;
    }
    const title = new Set(words(group.page.content));
    if (
      terms.length > 0 &&
      terms.every((term) => title.has(term) || [...title].some((word) => word.startsWith(term)))
    ) {
      group.score -= TITLE_MATCH;
    }
  }
  return groups
    .map((group, index) => ({ ...group, index }))
    .sort((a, b) => a.score - b.score || a.index - b.index)
    .flatMap(({ page, snippets }) =>
      page.type === "page" ? [page, ...snippets.slice(0, 1)] : [page, ...snippets],
    );
}
