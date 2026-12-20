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
        const attachments = [...body.values()]
          .filter((value) => value instanceof Blob)
          .map((file) => ({ filename: file.name }));
        return { id: "clip-" + calls.length, attachments };
      }
      return { id: messageID, embeds: [{ url: release.url }] };
    },
  };
}

function demoRelease(count) {
  const body = Array.from(
    { length: count },
    (_, i) => `- Feature ${i + 1}. [Demo](https://openpo.st/changelog-clips/demo-${i + 1}.mp4)`,
  ).join("\n");
  return { ...release, body };
}

test("up to three demos stay separate and four share a numbered, silent video post", async () => {
  for (const count of [1, 3, 4]) {
    const discord = fakeDiscord("publish");
    await deliver(demoRelease(count), { ...discord, captions: { "demo-1": "**One**\nTry it." } });
    const [summary, ...posts] = discord.calls;
    expect(summary.body.flags).toBeUndefined();
    expect(summary.body.embeds[0].description).not.toContain("Watch all");
    const size = count <= 3 ? 1 : 4;
    expect(posts).toHaveLength(Math.ceil(count / size));
    const receipts = [["Announcement", messageID]];
    let number = 1;
    for (const [index, { body }] of posts.entries()) {
      const data = JSON.parse(body.get("payload_json"));
      expect(data.allowed_mentions.parse).toEqual([]);
      expect(data.flags).toBe(4096);
      const lines = [];
      const remaining = Math.min(size, count - number + 1);
      expect(data.attachments).toHaveLength(remaining);
      for (let id = 0; id < remaining; id++, number++) {
        const slug = `demo-${number}`;
        const caption = number === 1 ? "**One**\nTry it." : `Feature ${number}.`;
        lines.push(size === 1 ? caption : `**${number}.** ${caption}`);
        const filename = size === 1 ? `${slug}.mp4` : `${number}-${slug}.mp4`;
        expect(data.attachments[id]).toEqual({ id, filename });
        const file = body.get(`files[${id}]`);
        expect(file.name).toBe(filename);
        expect(await file.text()).toBe(slug);
        receipts.push([slug, "clip-" + (index + 2)]);
      }
      expect(data.content).toBe(lines.join("\n"));
    }
    expect(discord.receipts).toEqual(receipts);
  }
});

test("large releases link to all unique demos and send one varied set of highlights", async () => {
  const slugs = [
    "analytics-share",
    "analytics-export",
    "repeat-post",
    "client-link",
    "poll-options",
  ];
  const body = [...slugs, ...Array.from({ length: 24 }, (_, i) => `extra-${i}`), "repeat-post"]
    .map((slug) => `- Try ${slug}. [Demo](https://openpo.st/changelog-clips/${slug}.mp4)`)
    .join("\n");
  const captions = {
    "analytics-share": "**Share a chart**\nSave a PNG.",
    "repeat-post": "Repeat ".repeat(200),
    "client-link": "Invite ".repeat(200),
  };
  for (const mode of ["publish", "edit-and-clips"]) {
    const discord = fakeDiscord(mode);
    await deliver({ ...release, body }, { ...discord, captions });
    expect(discord.calls.map((call) => call.method)).toEqual(
      mode === "publish" ? ["POST", "POST"] : ["GET", "PATCH", "POST"],
    );
    const [embed] = discord.calls.at(-2).body.embeds;
    expect(embed.description.split("\n")[0]).toContain(
      "[Watch all 29 demos](https://openpo.st/changelog#v9.21.0)",
    );
    const data = JSON.parse(discord.calls.at(-1).body.get("payload_json"));
    expect(data.flags).toBe(4096);
    expect(data.allowed_mentions.parse).toEqual([]);
    expect(data.content.length).toBeLessThanOrEqual(2000);
    expect(data.content).toContain("**1.** **Share a chart** · Save a PNG.");
    expect(data.content).toContain("**4.** Try poll-options.");
    expect(data.attachments.map(({ filename }) => filename)).toEqual([
      "1-analytics-share.mp4",
      "2-repeat-post.mp4",
      "3-client-link.mp4",
      "4-poll-options.mp4",
    ]);
    expect(discord.receipts.map(([name]) => name)).toEqual([
      "Announcement",
      "analytics-share",
      "repeat-post",
      "client-link",
      "poll-options",
    ]);
  }
  const repair = fakeDiscord("clip");
  await deliver({ ...release, body }, { ...repair, clip: "extra-23" });
  expect(repair.calls.map((call) => call.method)).toEqual(["GET", "POST"]);
  expect(repair.calls[1].body.get("files[0]").name).toBe("extra-23.mp4");
});

test("long captions wrap to another message before crossing Discord's content limit", async () => {
  const discord = fakeDiscord("publish");
  const captions = { "demo-1": "a".repeat(1000), "demo-2": "b".repeat(1000) };
  await deliver(demoRelease(4), { ...discord, captions });
  const contents = discord.calls
    .slice(1)
    .map(({ body }) => JSON.parse(body.get("payload_json")).content);
  expect(contents).toEqual([
    "**1.** " + captions["demo-1"],
    "**2.** " + captions["demo-2"] + "\n**3.** Feature 3.\n**4.** Feature 4.",
  ]);
});

test("a bad file stops its group before upload, and missing confirmations stop further posts", async () => {
  const invalid = fakeDiscord("publish");
  await expect(
    deliver(demoRelease(5), {
      ...invalid,
      readClip: (slug) => Buffer.alloc(slug === "demo-3" ? 500001 : 1),
    }),
  ).rejects.toThrow("Invalid demo size for demo-3");
  expect(invalid.calls).toHaveLength(1);

  const partial = fakeDiscord("publish");
  await expect(
    deliver(demoRelease(5), {
      ...partial,
      async send(...args) {
        const response = await partial.send(...args);
        response.attachments?.pop();
        return response;
      },
    }),
  ).rejects.toThrow("Unconfirmed attachment for demo-4");
  expect(partial.calls).toHaveLength(2);
  expect(partial.receipts).toEqual([["Announcement", messageID]]);
});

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
