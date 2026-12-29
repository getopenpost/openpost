export type SearchResult = {
  id: string;
  url: string;
  type: "page" | "heading" | "text";
  content: string;
  breadcrumbs?: string[];
};

// How many places a page drops when a reader searches all docs. Most readers
// use the hosted product and want a guide. Reference pages repeat every product
// word, the home page only lists other pages, and a network's page under
// Self-hosting is about creating a developer app, which a hosted reader never
// needs. The longest matching path applies. A section filter turns this off.
const demotions: Record<string, number> = {
  "/": 10,
  "/guides": 0,
  "/video-editor": 4,
  "/image-editor": 4,
  "/workflows": 4,
  "/mcp": 2,
  "/mcp/mcp-guide": 10,
  "/automate": 10,
  "/api-reference": 14,
  "/self-hosting": 10,
  "/self-hosting/integrations": 24,
};
const FULL_TITLE_MATCH = 10;
const CLOSE_TITLE = 4;
const PART_TITLE_MATCH = 4;
const LEAD_MATCH = 7;
const MAX_PAGES = 12;

// Words that say nothing about the subject of a question.
const fillerWords = new Set(
  "a an and are can do does for from how i in is it me my of on or the to what where with you your".split(
    " ",
  ),
);

function words(value: string) {
  return value.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
}

function subjectWords(value: string) {
  return words(value).filter((word) => !fillerWords.has(word));
}

/** What to look up for a typed question: its subject, or all of it when nothing is left. */
export function searchTerm(query: string): string {
  return subjectWords(query).join(" ") || query;
}

function demotion(url: string) {
  const path = url.replace(/[?#].*$/u, "");
  let match = "";
  for (const prefix of Object.keys(demotions)) {
    const applies = path === prefix || (prefix !== "/" && path.startsWith(`${prefix}/`));
    if (applies && prefix.length > match.length) match = prefix;
  }
  return demotions[match] ?? 0;
}

function matchCount(value: string, terms: readonly string[]) {
  const candidates = subjectWords(value);
  return terms.filter((term) => candidates.some((word) => word.startsWith(term))).length;
}

/** How well a title answers the query: all of its words, then few others. */
function titleScore(title: string, terms: readonly string[]) {
  const matched = matchCount(title, terms);
  if (matched === 0) return 0;
  if (matched < terms.length) return PART_TITLE_MATCH * (matched / terms.length);
  return FULL_TITLE_MATCH + CLOSE_TITLE * Math.min(1, matched / subjectWords(title).length);
}

/** A heading, or the summary above the first heading, that has every word. */
function matchingLead<T extends SearchResult>(snippets: readonly T[], terms: readonly string[]) {
  return snippets.find(
    ({ type, url, content }) =>
      (type === "heading" || !url.includes("#")) && matchCount(content, terms) === terms.length,
  );
}

/**
 * Reorders page groups so user guides rank above reference and server setup
 * and title matches rise, then keeps the best pages with one snippet each so
 * results scan quickly.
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
  const terms = subjectWords(query);
  for (const group of groups) {
    if (!tag) group.score += demotion(group.page.url);
    group.score -= titleScore(group.page.content, terms);
    const lead = terms.length > 0 && matchingLead(group.snippets, terms);
    if (lead) {
      group.score -= LEAD_MATCH;
      if (group.page.type === "page") group.snippets = [lead];
    }
  }
  return groups
    .map((group, index) => ({ ...group, index }))
    .sort((a, b) => a.score - b.score || a.index - b.index)
    .slice(0, MAX_PAGES)
    .flatMap(({ page, snippets }) =>
      page.type === "page" ? [page, ...snippets.slice(0, 1)] : [page, ...snippets],
    );
}
