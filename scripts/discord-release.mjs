import { appendFileSync, readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";

const identity = {
  username: "OpenPost Releases",
  avatar_url: "https://avatars.githubusercontent.com/u/316708436?v=4",
};
const noMentions = { allowed_mentions: { parse: [] } };
const maxHighlights = 4;
const demoLink =
  /\[([^\]\n]+)\]\((https:\/\/openpo\.st\/changelog-clips\/([a-z0-9]+(?:-[a-z0-9]+)*)\.mp4)\)$/;
const titles = new Map([
  ["Added", "New"],
  ["Changed", "Changed"],
  ["Fixed", "Fixed"],
  ["Unchanged distributions", "Unchanged downloads"],
]);

// Keep a single source for the notes. Older published releases still contain
// the previous heading and explanatory paragraph.
export function announcement(release) {
  const groups = new Map();
  const clips = new Map();
  let section = "Highlights";
  for (const raw of (release.body || "").split("\n")) {
    const line = raw.trim();
    const heading = /^#{1,4}\s+(.+)$/.exec(line);
    if (heading) {
      section = titles.get(heading[1]) || heading[1];
      continue;
    }
    if (!line || line === "These distributions retain their existing versions and downloads.")
      continue;
    const text = line.replace(/^[-*]\s+/, "").replace(demoLink, (_, label, url, slug) => {
      if (!clips.has(slug)) {
        const feature = line
          .replace(/^[-*]\s+/, "")
          .replace(demoLink, "")
          .trim();
        clips.set(slug, feature.split(/(?<=[.!?])\s/)[0] || label);
      }
      return "[▶️](" + url + ")";
    });
    if (!groups.has(section)) groups.set(section, []);
    groups.get(section).push("• " + text);
  }

  // Discord limits a field to 1,024 characters and an embed to 6,000.
  // Stop at a whole item so links and formatting always stay intact.
  const fields = [];
  let budget = 5400;
  let abbreviated = false;
  const order = new Set(["New", "Changed", "Fixed", ...groups.keys()]);
  for (const name of order) {
    if (!groups.has(name)) continue;
    const field = { name: name.slice(0, 256), value: "" };
    for (const line of groups.get(name)) {
      const next = field.value ? field.value + "\n" + line : line;
      if (next.length > 1024 || field.name.length + next.length > budget || fields.length >= 24) {
        abbreviated = true;
        break;
      }
      field.value = next;
    }
    if (field.value) {
      fields.push(field);
      budget -= field.name.length + field.value.length;
    }
  }
  const links = [
    `[${abbreviated ? "All changes" : "Release notes"}](${release.url})`,
    "[Open app](https://app.openpo.st)",
    "[Self-host](https://openpo.st/docs/self-hosting)",
  ].join(" · ");
  const embed = {
    title: "OpenPost " + release.tagName,
    url: release.url,
    color: 12012549,
    description:
      clips.size > maxHighlights
        ? `**[Watch all ${clips.size} demos](https://openpo.st/changelog#${release.tagName})**\n${links}`
        : links,
    fields,
    timestamp: release.publishedAt,
  };
  return { summary: { ...noMentions, embeds: [embed] }, clips };
}

// Prefer the first demo from each topic (analytics-share, analytics-export, etc.)
// in release order, then fill any remaining slots from the same topics.
function highlights(clips) {
  const topics = new Set();
  const first = [];
  const others = [];
  for (const entry of clips) {
    const topic = entry[0].split("-", 1)[0];
    if (topics.has(topic)) others.push(entry);
    else first.push(entry);
    topics.add(topic);
    if (first.length === maxHighlights) break;
  }
  return first.concat(others).slice(0, maxHighlights);
}

function highlightCaption(text) {
  const line = text.trim().replace(/\r?\n+/g, " · ");
  const chars = Array.from(line);
  return chars.length <= 180 ? line : chars.slice(0, 179).join("").trimEnd() + "…";
}

function* clipGroups(clips, captions) {
  const grouped = clips.size > 3;
  const large = clips.size > maxHighlights;
  let number = 0;
  let group = [];
  let length = 0;
  for (const [slug, fallback] of large ? highlights(clips) : clips) {
    number++;
    const text = captions[slug] ?? fallback;
    const description = large ? highlightCaption(text) : text.slice(0, 1000);
    const caption = grouped ? `**${number}.** ${description}` : description;
    const filename = grouped ? `${number}-${slug}.mp4` : `${slug}.mp4`;
    if (group.length === (grouped ? maxHighlights : 1) || length + caption.length > 2000) {
      yield group;
      group = [];
      length = 0;
    }
    group.push({ slug, caption, filename });
    length += caption.length + 1; // Allow for the newline before the next caption.
  }
  if (group.length) yield group;
}

function clipUpload(group, readClip) {
  const form = new FormData();
  const attachments = group.map(({ slug, filename }, id) => {
    const bytes = readClip(slug);
    if (!bytes.length || bytes.length > 500000) throw Error("Invalid demo size for " + slug);
    form.set(`files[${id}]`, new Blob([bytes], { type: "video/mp4" }), filename);
    return { id, filename };
  });
  form.set(
    "payload_json",
    JSON.stringify({
      ...identity,
      ...noMentions,
      flags: 1 << 12, // SUPPRESS_NOTIFICATIONS
      content: group.map(({ caption }) => caption).join("\n"),
      attachments,
    }),
  );
  return form;
}

async function discord(webhook, method, id, body) {
  const url = new URL(webhook);
  if (url.protocol !== "https:" || !["discord.com", "discordapp.com"].includes(url.hostname)) {
    throw Error("Expected a Discord webhook");
  }
  if (id) url.pathname = url.pathname.replace(/\/$/, "") + "/messages/" + id;
  url.searchParams.set("wait", "true");
  for (let attempt = 0; ; attempt++) {
    const multipart = body instanceof FormData;
    const response = await fetch(url, {
      method,
      redirect: "error",
      signal: AbortSignal.timeout(30000),
      headers: multipart ? {} : { "Content-Type": "application/json" },
      body: multipart ? body : JSON.stringify(body),
    }).catch(() => {
      throw Error("Discord response lost. Check the channel before sending again.");
    });
    // Retry an explicit rate refusal only. A timeout may already have posted.
    if (response.status === 429 && attempt < 2) {
      const { retry_after: seconds } = await response.json();
      if (seconds >= 0 && seconds <= 30) {
        await delay(Math.ceil(seconds * 1000) + 100);
        continue;
      }
    }
    if (!response.ok) throw Error("Discord returned HTTP " + response.status);
    const message = await response.json();
    if (!/^\d{17,20}$/.test(message.id) || (id && message.id !== id)) {
      throw Error("Could not verify the Discord message");
    }
    return message;
  }
}

export async function deliver(
  release,
  { mode, messageID, clip, send, readClip, captions = {}, receipt },
) {
  if (
    release.isDraft ||
    !release.publishedAt ||
    !/^v\d+\.\d+\.\d+$/.test(release.tagName) ||
    !release.url.endsWith("/releases/tag/" + release.tagName)
  ) {
    throw Error("Expected a published stable release");
  }
  const { summary, clips } = announcement(release);
  const edit = mode !== "publish";
  if (
    !["publish", "edit", "edit-and-clips", "clip"].includes(mode) ||
    (edit ? !/^\d{17,20}$/.test(messageID) : messageID) ||
    (mode === "clip" ? !clips.has(clip) : clip)
  )
    throw Error("Invalid announcement mode, message ID or clip");
  if (edit) {
    const existing = await send("GET", messageID);
    if (existing.embeds?.[0]?.url !== release.url)
      throw Error("Discord message links to a different release");
  }
  if (mode !== "clip") {
    const result = edit
      ? await send("PATCH", messageID, summary)
      : await send("POST", "", { ...identity, ...summary });
    if (result.embeds?.[0]?.url !== release.url)
      throw Error("Discord did not confirm the release link");
    receipt("Announcement", result.id);
  }
  if (mode === "edit") return;
  const selected = mode === "clip" ? new Map([[clip, clips.get(clip)]]) : clips;
  for (const group of clipGroups(selected, captions)) {
    const result = await send("POST", "", clipUpload(group, readClip));
    for (const [id, { slug, filename }] of group.entries()) {
      if (result.attachments?.[id]?.filename !== filename)
        throw Error("Unconfirmed attachment for " + slug);
    }
    for (const { slug } of group) receipt(slug, result.id);
  }
}

async function main() {
  const {
    DISCORD_WEBHOOK_URL,
    GITHUB_STEP_SUMMARY,
    GITHUB_RUN_ATTEMPT,
    ANNOUNCEMENT_MODE,
    MESSAGE_ID,
    CLIP,
  } = process.env;
  if (!DISCORD_WEBHOOK_URL) {
    console.log("Discord release webhook is not configured. Skipping announcement.");
    return;
  }
  if (Number(GITHUB_RUN_ATTEMPT) > 1 && ANNOUNCEMENT_MODE !== "edit") {
    throw Error(
      "Check the channel and dispatch Announce Release for any missing posts. Re-running can duplicate messages.",
    );
  }
  const release = JSON.parse(readFileSync(0, "utf8"));
  await deliver(release, {
    mode: ANNOUNCEMENT_MODE || "publish",
    messageID: MESSAGE_ID,
    clip: CLIP,
    captions: JSON.parse(readFileSync("config/changelog-captions.json", "utf8")),
    readClip: (slug) => readFileSync("apps/marketing/static/changelog-clips/" + slug + ".mp4"),
    send: (method, id, body) => discord(DISCORD_WEBHOOK_URL, method, id, body),
    receipt: (name, id) => {
      const line = name + " · Discord message " + id;
      console.log(line);
      if (GITHUB_STEP_SUMMARY) appendFileSync(GITHUB_STEP_SUMMARY, "- " + line + "\n");
    },
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
