import { describe, expect, it } from "vitest";
import { richTextTokens } from "./rich-text";

function entities(text: string, platform: Parameters<typeof richTextTokens>[1]) {
  return richTextTokens(text, platform)
    .filter((token) => token.kind !== "text")
    .map((token) => [token.kind, token.display ?? token.text]);
}

describe("richTextTokens", () => {
  const post =
    "Shipped! https://openpo.st/docs/getting-started/install. Thanks @rodrgds #buildinpublic $TSLA";

  it("links a LinkedIn URL and hashtag as written, leaving a typed mention as text", () => {
    expect(entities(post, "linkedin")).toEqual([
      ["url", "https://openpo.st/docs/getting-started/install"],
      ["hashtag", "#buildinpublic"],
    ]);
  });

  it("shortens X links like t.co display URLs and links cashtags", () => {
    expect(entities(post, "x")).toEqual([
      ["url", "openpo.st/docs/getting-st…"],
      ["mention", "@rodrgds"],
      ["hashtag", "#buildinpublic"],
      ["cashtag", "$TSLA"],
    ]);
  });

  it("leaves Instagram URLs as plain text", () => {
    expect(entities(post, "instagram")).toEqual([
      ["mention", "@rodrgds"],
      ["hashtag", "#buildinpublic"],
    ]);
  });

  it("links only the first Threads tag, which becomes the topic", () => {
    expect(entities("#one and #two", "threads")).toEqual([["hashtag", "#one"]]);
  });

  it("keeps the source text intact and skips word-internal symbols", () => {
    const text = "Mail me@example.com, issue a#b, see (https://example.com/a_(b)) #1";
    expect(
      richTextTokens(text, "mastodon")
        .map((token) => token.text)
        .join(""),
    ).toBe(text);
    expect(entities(text, "mastodon")).toEqual([["url", "example.com/a_(b)"]]);
  });

  it("links fediverse mentions with a remote domain", () => {
    expect(entities("cc @alice@mastodon.social", "mastodon")).toEqual([
      ["mention", "@alice@mastodon.social"],
    ]);
  });
});
