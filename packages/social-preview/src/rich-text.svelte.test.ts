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

  it("highlights Discord mentions, raw tags, markdown links and angle-bracket URLs", () => {
    const text =
      "Hey @everyone and @rodrgds (<@12345> <@&999> <#42>) see [docs](https://openpo.st/docs) and <https://openpo.st>";
    expect(entities(text, "discord")).toEqual([
      ["mention", "@everyone"],
      ["mention", "@rodrgds"],
      ["mention", "<@12345>"],
      ["mention", "<@&999>"],
      ["mention", "<#42>"],
      ["url", "docs"],
      ["url", "https://openpo.st"],
    ]);
    const tokens = richTextTokens(text, "discord");
    expect(tokens.map((t) => t.text).join("")).toBe(text);
    const mdLink = tokens.find((t) => t.display === "docs");
    expect(mdLink?.href).toBe("https://openpo.st/docs");
  });

  it("highlights explicit selected mention ranges including multi-word names on LinkedIn and Discord", () => {
    const text = "Shoutout to @OpenPost Labs and @Release Crew!";
    expect(
      richTextTokens(text, "linkedin", [{ start: 12, end: 26 }])
        .filter((token) => token.kind !== "text")
        .map((token) => [token.kind, token.text]),
    ).toEqual([["mention", "@OpenPost Labs"]]);
    expect(
      richTextTokens(text, "discord", [{ start: 31, end: 44 }])
        .filter((token) => token.kind !== "text")
        .map((token) => [token.kind, token.text]),
    ).toEqual([
      ["mention", "@OpenPost"],
      ["mention", "@Release Crew"],
    ]);
  });

  it("auto-links bare domains on networks that link them without false positives", () => {
    const text =
      "Check openpo.st/docs and www.example.com (not v9.4.0 or index.ts or me@example.com)";
    expect(entities(text, "x")).toEqual([
      ["url", "openpo.st/docs"],
      ["url", "example.com"],
    ]);
    const bare = richTextTokens(text, "linkedin").find((t) => t.text === "openpo.st/docs");
    expect(bare?.href).toBe("https://openpo.st/docs");
    // Mastodon and Discord do not auto-link bare domains without a scheme.
    expect(entities(text, "mastodon")).toEqual([]);
    expect(entities(text, "discord")).toEqual([]);
  });

  it("highlights Reddit communities/users and Lemmy/PieFed mentions and markdown links", () => {
    expect(
      entities("Crosspost from r/selfhosted by u/rodrgds — [guide](https://openpo.st)", "reddit"),
    ).toEqual([
      ["mention", "r/selfhosted"],
      ["mention", "u/rodrgds"],
      ["url", "guide"],
    ]);
    expect(
      entities(
        "See !selfhosted@lemmy.world cc @alice@piefed.social [link](https://openpo.st)",
        "lemmy",
      ),
    ).toEqual([
      ["mention", "!selfhosted@lemmy.world"],
      ["mention", "@alice@piefed.social"],
      ["url", "link"],
    ]);
  });
});
