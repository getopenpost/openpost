import { browserExtensions } from "./extensions.js";
export { browserExtensions } from "./extensions.js";
import { counterPlatforms } from "./counter-platforms.js";
export { counterPlatforms } from "./counter-platforms.js";
import { previewTools } from "./preview-tools.js";
export { previewTools } from "./preview-tools.js";
import { marketingGuides } from "./guides.js";
import { mediaTools } from "./media-tools.js";
export {
  mediaTools,
  imageConversions,
  imageFormats,
  mediaConversionTools,
  mediaToolThumbnailTone,
  videoFormats,
  audioFormats,
} from "./media-tools.js";
export { marketingGuides } from "./guides.js";
export { crossPostingSlug } from "./cross-posting.js";

export const marketingSiteUrl = "https://openpo.st";
export const docsBasePath = "/docs";
export const docsSiteUrl = `${marketingSiteUrl}${docsBasePath}`;

export function docsPath(pathname = "/") {
  const normalized = pathname === "/" ? "" : `/${pathname.replace(/^\/+/, "")}`;
  return `${docsBasePath}${normalized}`;
}

export function trimRoute(pathname) {
  const path = pathname.split(/[?#]/u, 1)[0];
  let start = 0;
  let end = path.length;
  while (path[start] === "/") start++;
  while (end > start && path[end - 1] === "/") end--;
  return path.slice(start, end);
}

function marketingSocialImageUrl(entry) {
  return `${marketingSiteUrl}/og/${entry.key}.png`;
}

const platformNames = [
  ["x", "X"],
  ["mastodon", "Mastodon"],
  ["pixelfed", "Pixelfed"],
  ["peertube", "PeerTube"],
  ["lemmy", "Lemmy"],
  ["piefed", "PieFed"],
  ["bluesky", "Bluesky"],
  ["linkedin", "LinkedIn"],
  ["threads", "Threads"],
  ["facebook", "Facebook Pages"],
  ["instagram", "Instagram"],
  ["tiktok", "TikTok"],
  ["youtube", "YouTube"],
  ["pinterest", "Pinterest"],
  ["snapchat", "Snapchat"],
  ["googlebusiness", "Google Business"],
  ["telegram", "Telegram"],
  ["discord", "Discord"],
  ["devnull", "dev/null"],
];

export const standaloneTools = Object.freeze([
  {
    slug: "social-media-video-editor",
    name: "Social media video editor",
    title: "Free social media video editor - OpenPost Video Editor",
    summary: "Cut clips and add captions in your browser, with no watermark.",
    description:
      "Record or import footage, edit it for four social formats, and export your video without a watermark. Free in your browser, with no account.",
  },
  {
    slug: "social-media-image-editor",
    name: "Social media image editor",
    title: "Free social media image editor - OpenPost Image Editor",
    summary: "Design a post graphic or carousel and export with no watermark.",
    description:
      "Create social posts, carousel pages, Story slides, and thumbnails in your browser. Free to use, with no account and no watermark.",
  },
  {
    slug: "multi-platform-character-counter",
    name: "Social media character counter",
    title: "Free social media character counter - OpenPost",
    summary: "See if your draft fits each network’s limit.",
    description: `Paste one draft and check it against the character limits and counting rules for ${counterPlatforms.length} social networks at once. Free, with no account.`,
  },
  {
    slug: "post-preview-generator",
    name: "Post preview generator",
    title: "Free social post preview generator - OpenPost",
    summary: "See how your post and media look on each network before you publish.",
    description:
      "Preview your social post's text, links, media, and supported formats before you publish. A free post preview generator with no account needed.",
  },
  {
    slug: "thread-splitter",
    name: "Thread splitter",
    title: "Free thread splitter for X, Bluesky & Threads - OpenPost",
    summary: "Break a long draft into posts that fit your network’s limit.",
    description:
      "Split a long post into numbered parts within each network's character limit. Review, copy, or continue your thread in OpenPost.",
  },
  {
    slug: "fediverse-handle-checker",
    name: "Social handle checker",
    title: "Fediverse and Bluesky handle checker - OpenPost",
    summary: "Check a Bluesky or Mastodon handle before you post it.",
    description:
      "Check that a Fediverse or Bluesky handle is written correctly, then choose whether to run a live check. Free in your browser, with no account.",
  },
  {
    slug: "linkedin-text-formatter",
    name: "LinkedIn text formatter",
    title: "LinkedIn text formatter without fake Unicode - OpenPost",
    summary: "Clean up spacing and bullets for LinkedIn.",
    description:
      "Clean up spacing, shorten paragraphs, and check the length of a LinkedIn post without fake Unicode styles that screen readers struggle with.",
  },
  {
    slug: "best-time-to-post-calculator",
    name: "Timezone posting planner",
    title: "Free timezone posting planner for social media - OpenPost",
    summary: "Map your weekly posting slots to your audience’s timezone.",
    description:
      "Turn your audience's active hours and timezone into a weekly social media posting plan you can reuse. Free in your browser, with no account.",
  },
  {
    slug: "utm-link-builder",
    name: "UTM link builder",
    title: "Free UTM link builder - OpenPost",
    summary: "Tag a link with UTM parameters and copy it.",
    description:
      "Add UTM campaign tags to a link, then copy a clean, trackable URL for your social post. Free in your browser, with no account needed.",
  },
]);

const toolPages = [...browserExtensions, ...previewTools, ...mediaTools, ...standaloneTools];

const staticMarketingEntries = [
  {
    path: "/guides",
    key: "guides",
    title: "Social media guides and tool comparisons - OpenPost",
    socialTitle: "Make more of your work. Find a better way.",
    description:
      "Practical guides for solo founders: choose social media tools, turn product updates into posts, and schedule content across platforms.",
    label: "Guides & comparisons",
    kind: "document",
    agentRepresentation: "static",
    agentDiscovery: { membership: "primary" },
    priority: "0.8",
  },
  {
    path: "/comparisons",
    key: "comparisons",
    title: "Compare publishing, image and video tools - OpenPost",
    socialTitle: "Compare your tools. Choose for the job.",
    description:
      "Compare OpenPost with Buffer, Postiz, Metricool, Hootsuite, Ferryman, Photoshop, DaVinci Resolve and Premiere Pro. Sourced costs, limits, and reasons to choose each tool.",
    label: "Comparisons",
    kind: "document",
    agentRepresentation: "static",
    agentDiscovery: { membership: "primary" },
    priority: "0.8",
  },
  ...marketingGuides.map((guide) => ({
    path: `/guides/${guide.slug}`,
    key: `guide-${guide.slug}`,
    title:
      guide.pageTitle ??
      (guide.question.startsWith("OpenPost") ? guide.question : `${guide.question} - OpenPost`),
    socialTitle: guide.question,
    description: guide.socialDescription,
    label: guide.comparison ? "Tool comparison" : "Content guide",
    kind: "document",
    agentRepresentation: "static",
    agentDiscovery: { membership: guide.pair ? "optional" : "primary" },
    priority: "0.7",
    lastModified: guide.reviewedAt,
  })),
  {
    path: "/",
    key: "home",
    title: "OpenPost - Social media content and scheduling for founders",
    socialTitle: "Your socials, on steroids.",
    description:
      "Create, edit, and schedule social content in OpenPost. Turn GitHub releases and RSS feeds into drafts with visual workflows, AI, and review steps.",
    label: "The content team for companies of one",
    kind: "home",
    agentRepresentation: "static",
    agentDiscovery: { membership: "primary" },
    priority: "1.0",
  },
  {
    path: "/pricing",
    key: "pricing",
    title: "Pricing: Hosted plans and free self-hosting - OpenPost",
    socialTitle: "A content system that grows with your company.",
    description:
      "Compare OpenPost Hosted plans for solo founders, teams, and agencies, with clear limits on accounts, posts, media, and seats. Self-hosting is free.",
    label: "Hosted service plans",
    kind: "workflow",
    agentRepresentation: "static",
    agentDiscovery: { membership: "primary" },
    priority: "0.9",
  },
  {
    path: "/agencies",
    key: "agencies",
    title: "Social media scheduling for agencies - OpenPost",
    socialTitle: "One workspace per client.",
    description:
      "Give each client a separate OpenPost workspace, let clients approve posts before they are scheduled, and compare what each Hosted plan covers for client work.",
    label: "OpenPost for agencies",
    kind: "workflow",
    agentRepresentation: "static",
    agentDiscovery: { membership: "primary" },
    priority: "0.8",
  },
  {
    path: "/platforms",
    key: "platforms",
    title: "Social platform integrations in OpenPost",
    socialTitle: "Your business. Your channels.",
    description:
      "Find ideas and tools for your next Instagram, LinkedIn, Facebook, TikTok, or YouTube post. Check which channels work with your account.",
    label: `Explore your social channels`,
    kind: "platforms",
    agentRepresentation: "static",
    agentDiscovery: { membership: "primary" },
    priority: "0.9",
  },
  {
    path: "/tools",
    key: "tools",
    title: "Free social media tools, no account needed - OpenPost",
    socialTitle: "Useful social tools. No account required.",
    description:
      "Preview social posts, split threads, format LinkedIn text, edit images and videos, or convert files. Use OpenPost's free browser tools without an account.",
    label: "OpenPost free tools",
    kind: "tools-index",
    agentRepresentation: "static",
    agentDiscovery: { membership: "optional" },
    priority: "0.8",
  },
  {
    path: "/faq",
    key: "faq",
    title: "FAQ: scheduling, free trial and billing - OpenPost",
    socialTitle: "A few answers before you start.",
    description:
      "Get quick answers about making content and scheduling posts in OpenPost, plus how your free trial, billing, and account security work.",
    label: "Frequently asked questions",
    kind: "document",
    agentRepresentation: "static",
    agentDiscovery: { membership: "primary" },
    priority: "0.7",
  },
  {
    path: "/security",
    key: "security",
    title: "Security controls and responsibilities - OpenPost",
    socialTitle: "Your accounts. Your control.",
    description:
      "See how OpenPost encrypts account keys, limits tool access, and protects sign-in sessions, and which security tasks stay with you.",
    label: "Security",
    kind: "security",
    agentRepresentation: "static",
    agentDiscovery: { membership: "primary" },
    priority: "0.7",
  },
  {
    path: "/trust",
    key: "trust",
    title: "Where OpenPost stores your data and who can access it",
    socialTitle: "Where your data goes.",
    description:
      "See where OpenPost Cloud stores your data, which services help run it, who can access it, and how to export or delete your data.",
    label: "Your data in OpenPost",
    kind: "security",
    agentRepresentation: "static",
    agentDiscovery: { membership: "primary" },
    priority: "0.6",
  },
  {
    path: "/about",
    key: "about",
    title: "About OpenPost: who builds it and why",
    socialTitle: "Why OpenPost exists and who runs it.",
    description:
      "Meet the maker behind OpenPost and the idea behind a simpler way to create and schedule content for your business.",
    label: "About OpenPost",
    kind: "document",
    agentRepresentation: "static",
    agentDiscovery: { membership: "primary" },
    priority: "0.7",
  },
  {
    path: "/contact",
    key: "contact",
    title: "Contact OpenPost: support, billing and security",
    socialTitle: "Contact OpenPost support or the community.",
    description:
      "Find the right OpenPost contact for product, account, billing, privacy, security, community, and contribution questions.",
    label: "Contact OpenPost",
    kind: "document",
    agentRepresentation: "static",
    agentDiscovery: { membership: "primary" },
    priority: "0.6",
  },
  {
    path: "/changelog",
    key: "changelog",
    title: "OpenPost changelog: new features, improvements and fixes",
    socialTitle: "What changed in OpenPost, in plain language.",
    description:
      "Read what changed in OpenPost in plain language: new tools, improvements, and fixes, with a feed you can follow for future updates.",
    label: "Changelog",
    kind: "document",
    agentRepresentation: "static",
    agentDiscovery: { membership: "unlisted" },
    priority: "0.6",
  },
  {
    path: "/privacy",
    key: "privacy",
    title: "Privacy Policy: how OpenPost handles your data",
    socialTitle: "OpenPost privacy policy.",
    description:
      "Read how OpenPost collects, uses, shares, protects, exports, and deletes your data in the Hosted service, and who to contact about privacy.",
    label: "Legal",
    kind: "document",
    agentRepresentation: "static",
    agentDiscovery: { membership: "unlisted" },
    priority: "0.4",
  },
  {
    path: "/terms",
    key: "terms",
    title: "Terms of Service for OpenPost Hosted accounts",
    socialTitle: "OpenPost terms of service.",
    description:
      "Read the terms for OpenPost Hosted accounts, plans and billing, connected social networks, publishing, and acceptable use of the service.",
    label: "Legal",
    kind: "document",
    agentRepresentation: "static",
    agentDiscovery: { membership: "unlisted" },
    priority: "0.4",
  },
  {
    path: "/refunds",
    key: "refunds",
    title: "Refund Policy: cancellations and refunds - OpenPost",
    socialTitle: "OpenPost refund policy.",
    description:
      "Learn how to cancel an OpenPost plan, request a refund, report a billing error, and use the mandatory consumer rights that apply to you.",
    label: "Legal",
    kind: "document",
    agentRepresentation: "static",
    agentDiscovery: { membership: "unlisted" },
    priority: "0.4",
  },
];

const platformEntries = platformNames.map(([slug, name]) => ({
  path: `/platforms/${slug}`,
  key: `platform-${slug}`,
  title: `${name} content and scheduling - OpenPost`,
  socialTitle: name,
  description: `Explore post ideas, editing tools, and posting options for your business on ${name}, and check what OpenPost supports for ${name} accounts.`,
  label: "Channel guide",
  kind: "platform",
  agentRepresentation: "platform",
  agentDiscovery: { membership: "optional", section: "platforms" },
  subject: name,
  platform: slug,
  priority: "0.7",
}));

const previewToolSlugs = new Set(previewTools.map((tool) => tool.slug));

// Preview tool copy is short card text; its search description names the free tool too.
function toolDescription(tool) {
  if (!previewToolSlugs.has(tool.slug)) return tool.description;
  const detail = tool.description[0].toLowerCase() + tool.description.slice(1);
  return `Free ${tool.name}: ${detail} No account needed.`;
}

const toolEntries = toolPages.map((tool) => ({
  path: `/tools/${tool.slug}`,
  key: `tool-${tool.slug}`,
  title: tool.title,
  socialTitle: tool.name,
  description: toolDescription(tool),
  label: "Free browser tool",
  kind: "tool",
  agentRepresentation: "tool",
  agentDiscovery: { membership: "optional", section: "tools" },
  subject: tool.name,
  priority: "0.6",
}));

export const marketingRouteManifest = Object.freeze(
  [...staticMarketingEntries, ...platformEntries, ...toolEntries].map((entry) => {
    const resolved = {
      ...entry,
      id: `marketing:${entry.key}`,
      canonical: canonicalMarketingUrl(entry.path),
      imageAlt: `${/[.?!]$/u.test(entry.socialTitle) ? entry.socialTitle : `${entry.socialTitle}.`} ${entry.label}. OpenPost preview card.`,
    };
    return { ...resolved, imageUrl: marketingSocialImageUrl(resolved) };
  }),
);

const prerenderSections = new Set(["/platforms", "/tools", "/guides"]);

export function marketingPrerenderEntries(section) {
  const normalizedSection = normalizeMarketingPath(section);
  if (!prerenderSections.has(normalizedSection)) {
    throw new Error(`Unknown marketing prerender section: ${section}`);
  }
  const prefix = `${normalizedSection}/`;
  return marketingRouteManifest.flatMap((entry) => {
    if (!entry.path.startsWith(prefix)) return [];
    const slug = entry.path.slice(prefix.length);
    return slug && !slug.includes("/") ? [{ slug }] : [];
  });
}

const marketingByPath = new Map(marketingRouteManifest.map((entry) => [entry.path, entry]));

export function normalizeMarketingPath(pathname) {
  return `/${trimRoute(pathname ?? "")}`;
}

// Only catalogue-owned public paths are safe analytics dimensions. Unknown
// paths can contain user data and must never be forwarded to analytics.
export function marketingTelemetryPath(pathname) {
  const path = normalizeMarketingPath(pathname);
  return marketingByPath.has(path) ? path : "/unknown";
}

export function canonicalMarketingUrl(pathname) {
  const path = normalizeMarketingPath(pathname);
  return path === "/" ? marketingSiteUrl : `${marketingSiteUrl}${path}`;
}

export function marketingAgentMarkdownUrl(entry) {
  if (!entry.agentDiscovery) return undefined;
  return entry.path === "/" ? `${marketingSiteUrl}/index.md` : `${entry.canonical}.md`;
}

export function resolveMarketingSocial(pathname) {
  const path = normalizeMarketingPath(pathname);
  const exact = marketingByPath.get(path);
  if (exact) return exact;

  const fallback = marketingByPath.get("/");
  const resolved = {
    ...fallback,
    path,
    canonical: canonicalMarketingUrl(path),
  };
  return { ...resolved, imageUrl: marketingSocialImageUrl(resolved) };
}
