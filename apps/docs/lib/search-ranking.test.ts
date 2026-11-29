import { expect, test } from "bun:test";
import { rankSearchResults, type SearchResult } from "./search-ranking";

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
