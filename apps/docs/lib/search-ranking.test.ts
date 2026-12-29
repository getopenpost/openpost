import { expect, test } from "bun:test";
import { rankSearchResults, searchTerm, type SearchResult } from "./search-ranking";
import { searchText } from "./search-text";

const page = (url: string, content: string): SearchResult => ({
  id: url,
  url,
  type: "page",
  content,
});
const text = (url: string, content: string): SearchResult => ({
  id: `${url}#${content}`,
  url,
  type: "text",
  content,
});

const captionsQuery = [
  page("/mcp/mcp-guide/video-editing", "Edit videos with an agent"),
  text("/mcp/mcp-guide/video-editing", "Ask for captions"),
  page("/api-reference/media/list-media", "List media"),
  page("/video-editor/speech", "Speech and captions"),
  text("/video-editor/speech", "Generate captions from the transcript"),
  text("/video-editor/speech", "Style captions"),
];

test("guides outrank agent and API pages, with one snippet per page", () => {
  expect(rankSearchResults(captionsQuery, "captions").map((result) => result.id)).toEqual([
    "/video-editor/speech",
    "/video-editor/speech#Generate captions from the transcript",
    "/mcp/mcp-guide/video-editing",
    "/mcp/mcp-guide/video-editing#Ask for captions",
    "/api-reference/media/list-media",
  ]);
});

test("a section filter keeps the search engine's order", () => {
  const filtered = [page("/mcp/a", "Connect Claude"), page("/mcp/b", "Captions with an agent")];
  expect(rankSearchResults(filtered, "connect", "mcp").map((result) => result.id)).toEqual([
    "/mcp/a",
    "/mcp/b",
  ]);
});

test("title matches rise within the same audience", () => {
  const results = [
    page("/guides/publishing", "Create and publish"),
    page("/guides/scheduling", "Schedule posts"),
  ];
  expect(rankSearchResults(results, "schedule").map((result) => result.id)).toEqual([
    "/guides/scheduling",
    "/guides/publishing",
  ]);
});

test("a network name leads to connecting an account, not to creating a developer app", () => {
  const results = [
    page("/self-hosting/integrations/instagram", "Instagram"),
    text("/self-hosting/integrations/instagram", "Create a Meta app for Instagram"),
    page("/self-hosting/integrations", "Set up social integrations"),
    page("/guides/accounts", "Connect accounts"),
    text("/guides/accounts", "Connect Instagram and your other networks"),
  ];
  for (const query of ["connect instagram", "How do I connect Instagram?", "instagram"]) {
    expect(rankSearchResults(results, query)[0]?.url).toBe("/guides/accounts");
  }
  expect(rankSearchResults(results, "instagram", "self-hosting")[0]?.url).toBe(
    "/self-hosting/integrations/instagram",
  );
});

test("questions are looked up by their subject", () => {
  expect(searchTerm("What can an AI assistant do?")).toBe("ai assistant");
  expect(searchTerm("how to")).toBe("how to");
});

test("cards and callouts are indexed as words, not as component source", () => {
  expect(
    searchText(
      '<Card href="/guides/posts" icon="Send" title="Drafts &amp; &quot;queue&quot;" description="Find any post." />',
    ),
  ).toBe('Drafts & "queue": Find any post.');
  expect(searchText('Before <Callout type="warn" title="Note">Keep it.</Callout> after')).toBe(
    "Before Note: Keep it. after",
  );
  expect(searchText("Run `openpost post list` when a < b")).toBe(
    "Run `openpost post list` when a < b",
  );
});

test("show the heading that earned the page its rank", () => {
  const title = page("/guides/posts", "Publish a post");
  const heading = {
    ...text("/guides/posts#scheduled", "Schedule posts"),
    type: "heading" as const,
  };
  expect(
    rankSearchResults(
      [title, text("/guides/posts#edit", "Edit a draft"), heading],
      "schedule posts",
    ),
  ).toEqual([title, heading]);
});
