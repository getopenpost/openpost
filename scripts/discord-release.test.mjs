import { expect, test } from "bun:test";
import { announcement, deliver } from "./discord-release.mjs";

const first = "https://openpo.st/changelog-clips/pick-cover.mp4";
const second = "https://openpo.st/changelog-clips/add-subtitles.mp4";
const release = {
  tagName: "v9.21.0",
  publishedAt: "2026-12-19T16:53:28Z",
  url: "https://github.com/getopenpost/openpost/releases/tag/v9.21.0",
  body: [
    "## Fixed\n\n- Keep your draft.",
    "## Added\n- Pick a cover. [Watch the demo](" +
      first +
      ")\n- Add subtitles. Choose a language. [Demo](" +
      second +
      ")",
    "### Unchanged distributions\n\nThese distributions retain their existing versions and downloads.\n\n- [CLI](https://example.org/cli)",
  ].join("\n\n\n"),
};
const messageID = "1583890145030053921";

test("the Discord summary leads with features and keeps the previous download links", () => {
  const { summary, clips } = announcement(release);
  const [embed] = summary.embeds;
  expect(embed.fields.map((f) => f.name)).toEqual(["New", "Fixed", "Unchanged downloads"]);
  expect(embed.fields[0].value).toBe(
    "• Pick a cover. [▶️](" + first + ")\n• Add subtitles. Choose a language. [▶️](" + second + ")",
  );
  expect(embed.fields.at(-1).value).toBe("• [CLI](https://example.org/cli)");
  expect(embed.url).toBe(release.url);
  expect([...clips]).toEqual([
    ["pick-cover", "Pick a cover."],
    ["add-subtitles", "Add subtitles."],
  ]);
});

test("long releases stop at a complete bullet and link to all changes", () => {
  const body = Array.from(
    { length: 35 },
    (_, i) => "## Topic " + i + "\n- " + "a".repeat(780) + "\n- " + "b".repeat(780),
  ).join("\n");
  const { summary } = announcement({ ...release, body });
  const [embed] = summary.embeds;
  expect(embed.fields.every((f) => f.value.length <= 1024 && !f.value.includes("b"))).toBe(true);
  expect(
    embed.fields.reduce(
      (n, f) => n + f.value.length + f.name.length,
      embed.title.length + embed.description.length,
    ),
  ).toBeLessThan(6000);
  expect(embed.description).toContain("[All changes](" + release.url + ")");
});

function fakeDiscord(mode) {
  const calls = [];
  const receipts = [];
  return {
    calls,
    receipts,
    mode,
    messageID: mode === "publish" ? "" : messageID,
    readClip: (slug) => Buffer.from(slug),
    receipt: (name, id) => receipts.push([name, id]),
    async send(method, id, body) {
      calls.push({ method, id, body });
      if (body instanceof FormData) {
        const { name } = body.get("files[0]");
        return { id: "clip-" + calls.length, attachments: [{ filename: name }] };
      }
      return { id: messageID, embeds: [{ url: release.url }] };
    },
  };
}

test("edits the right release before sending one captioned attachment per trusted clip", async () => {
  const discord = fakeDiscord("edit-and-clips");
  await deliver(
    {
      ...release,
      body:
        release.body +
        "\n- Also here. [Demo](" +
        first +
        ")\n- External [Demo](https://example.com/other.mp4)",
    },
    { ...discord, captions: { "pick-cover": "Choose a frame." } },
  );
  expect(discord.calls.map(({ method, id }) => [method, id])).toEqual([
    ["GET", messageID],
    ["PATCH", messageID],
    ["POST", ""],
    ["POST", ""],
  ]);
  expect(discord.calls[1].body.allowed_mentions.parse).toEqual([]);
  expect(discord.calls[1].body.username).toBeUndefined();
  const [, , cover, subtitles] = discord.calls;
  const data = JSON.parse(cover.body.get("payload_json"));
  expect(data.content).toBe("Choose a frame.");
  expect(data.allowed_mentions.parse).toEqual([]);
  expect(data.attachments[0].filename).toBe("pick-cover.mp4");
  expect(cover.body.get("files[0]").type).toBe("video/mp4");
  expect(await cover.body.get("files[0]").text()).toBe("pick-cover");
  expect(JSON.parse(subtitles.body.get("payload_json")).content).toBe("Add subtitles.");
  expect(discord.receipts.map(([name]) => name)).toEqual([
    "Announcement",
    "pick-cover",
    "add-subtitles",
  ]);
});

test("never edits a different release or silently posts a new announcement", async () => {
  const discord = fakeDiscord("edit");
  await expect(
    deliver({ ...release, url: "https://github.com/other/project/releases/tag/v9.21.0" }, discord),
  ).rejects.toThrow("different release");
  await expect(deliver(release, { ...discord, messageID: "" })).rejects.toThrow();
  expect(discord.calls.map((c) => c.method)).toEqual(["GET"]);
});

test("a lost attachment response does not replay the announcement and a single clip can be repaired", async () => {
  const discord = fakeDiscord("publish");
  await expect(
    deliver(release, {
      ...discord,
      async send(...args) {
        const response = await discord.send(...args);
        if (discord.calls.length === 3) throw Error("lost response");
        return response;
      },
    }),
  ).rejects.toThrow("lost response");
  expect(discord.calls).toHaveLength(3);
  expect(discord.receipts.map(([name]) => name)).toEqual(["Announcement", "pick-cover"]);
  const repair = fakeDiscord("clip");
  await deliver(release, { ...repair, clip: "add-subtitles" });
  expect(repair.calls.map((c) => c.method)).toEqual(["GET", "POST"]);
  expect(repair.receipts.map(([name]) => name)).toEqual(["add-subtitles"]);
  await expect(deliver(release, { ...repair, clip: "../outside" })).rejects.toThrow();
});
