import { expect, it } from "vitest";
import {
  joinPostText,
  mentionTarget,
  postTextForDestination,
  nativeMentionTarget,
  readMentionMetadata,
  remapMentionMetadata,
  supportsAccountMentionLookup,
  type MentionTarget,
} from "./mentions";

it("projects reusable snapshots by selected UTF-8 spans through a joined thread", () => {
  const target: MentionTarget = {
    provider: "workspace",
    kind: "profile",
    id: "guest",
    profiles: [
      { provider: "x", text: "@guest_x" },
      {
        provider: "bluesky",
        text: "@guest.bsky.social",
        target: { provider: "bluesky", kind: "person", id: "did:plc:ewvi7nxzyoun6zhxrhs64oiz" },
      },
    ],
  };
  const shared = joinPostText([
    { body: " 🚀 Hi @guest ", mentions: [{ start: 9, end: 15, text: "@guest", target }] },
    { body: "@guest is plain" },
  ]);
  expect(postTextForDestination(shared, "x")).toEqual({
    body: "🚀 Hi @guest_x\n\n@guest is plain",
    mentions: [],
  });
  expect(postTextForDestination(shared, "youtube")).toEqual({
    body: "🚀 Hi @guest\n\n@guest is plain",
    mentions: [],
  });
  const bsky = postTextForDestination(shared, "bluesky");
  expect(bsky.body).toBe("🚀 Hi @guest.bsky.social\n\n@guest is plain");
  expect(bsky.mentions).toEqual([
    {
      start: 8,
      end: 26,
      text: "@guest.bsky.social",
      target: { provider: "bluesky", kind: "person", id: "did:plc:ewvi7nxzyoun6zhxrhs64oiz" },
    },
  ]);
  expect(
    readMentionMetadata(shared.body, { version: 1, spans: shared.mentions })?.spans[0].target,
  ).toEqual(target);
});

it("keeps selected Discord mentions and searches only bot-connected Discord accounts", () => {
  const body = "Hey @Launch crew";
  const metadata = readMentionMetadata(body, {
    version: 1,
    spans: [
      {
        start: 4,
        end: 16,
        text: "@Launch crew",
        target: { provider: "discord", kind: "role", id: "555" },
      },
    ],
  });
  expect(metadata?.spans[0]?.target).toEqual({ provider: "discord", kind: "role", id: "555" });
  expect(nativeMentionTarget({ provider: "discord", kind: "role", id: "555" })).toBeNull();

  expect(supportsAccountMentionLookup("discord", "bot")).toBe(true);
  expect(supportsAccountMentionLookup("discord", "webhook")).toBe(false);
  expect(supportsAccountMentionLookup("bluesky")).toBe(true);
  expect(supportsAccountMentionLookup("x")).toBe(false);
});

it("preserves the guild of a Discord broadcast and accepts legacy unscoped selections", () => {
  const legacy = { provider: "discord", kind: "everyone", id: "here" };
  const selected = { ...legacy, authority: "123" };
  expect(mentionTarget(legacy)).toEqual(legacy);
  expect(mentionTarget(selected)).toEqual(selected);
  expect(mentionTarget({ ...legacy, authority: "https://discord.com" })).toBeNull();
  expect(mentionTarget({ ...selected, kind: "role", id: "555" })).toBeNull();
});

it("keeps literal byte order marks between selected mentions and rejects mismatched bytes", () => {
  const target: MentionTarget = {
    provider: "workspace",
    kind: "profile",
    id: "guest",
    profiles: [{ provider: "x", text: "@x" }],
  };
  const role: MentionTarget = { provider: "discord", kind: "role", id: "123" };
  const body = "@a\ufeff@b";
  expect(
    postTextForDestination(
      {
        body,
        mentions: [
          { start: 0, end: 2, text: "@a", target },
          { start: 5, end: 7, text: "@b", target: role },
        ],
      },
      "x",
    ),
  ).toEqual({ body: "@x\ufeff@b", mentions: [{ start: 5, end: 7, text: "@b", target: role }] });
  expect(
    readMentionMetadata(body, {
      version: 1,
      spans: [{ start: 2, end: 7, text: "@b", target: role }],
    }),
  ).toBeUndefined();
});

it("refuses ambiguous overlapping labels after a body-only rewrite", () => {
  const target: MentionTarget = { provider: "discord", kind: "role", id: "123" };
  expect(() =>
    remapMentionMetadata("aba", "ababa", {
      version: 1,
      spans: [{ start: 0, end: 3, text: "aba", target }],
    }),
  ).toThrow("mention_metadata_required");
  expect(() =>
    remapMentionMetadata("abc bcd", "abcd", {
      version: 1,
      spans: [
        { start: 0, end: 3, text: "abc", target },
        { start: 4, end: 7, text: "bcd", target },
      ],
    }),
  ).toThrow("mention_metadata_required");
});
