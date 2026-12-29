export {
  browserExtensions,
  counterPlatforms,
  previewTools,
  mediaTools,
  imageConversions,
  imageFormats,
  mediaConversionTools,
  mediaToolThumbnailTone,
  videoFormats,
  audioFormats,
  marketingGuides,
  standaloneTools,
  marketingSiteUrl,
  docsBasePath,
  docsSiteUrl,
  docsPath,
  marketingRouteManifest,
  marketingPrerenderEntries,
  normalizeMarketingPath,
  marketingTelemetryPath,
  canonicalMarketingUrl,
  marketingAgentMarkdownUrl,
  resolveMarketingSocial,
} from "./marketing.js";

import {
  docsBasePath,
  docsPath,
  docsSiteUrl,
  marketingRouteManifest,
  normalizeMarketingPath,
  trimRoute,
} from "./marketing.js";
import { docsPageCatalog } from "./docs-catalog.js";

export const marketingSocialEntries = marketingRouteManifest;
import { docsRouteFromPage } from "./docs-route.js";

export { docsRouteFromPage } from "./docs-route.js";

export function docsSocialImageKey(route) {
  const routeWithoutBase = route?.startsWith(`${docsBasePath}/`)
    ? route.slice(docsBasePath.length)
    : route === docsBasePath
      ? "/"
      : route;
  return trimRoute(routeWithoutBase ?? "").replaceAll("/", "--") || "home";
}

export function docsSocialImageUrlForRoute(route) {
  return `${docsSiteUrl}/og/${docsSocialImageKey(route)}.png`;
}

function docsSocialImageUrl(entry) {
  return `${docsSiteUrl}/og/${entry.key}.png`;
}

function matchesSection(route, prefix) {
  return route === prefix || route.startsWith(`${prefix}/`);
}

function docsSectionForRoute(route) {
  if (route === "/") return "OpenPost docs";
  if (matchesSection(route, "/guides")) return "User guide";
  if (matchesSection(route, "/video-editor")) return "Video editor";
  if (matchesSection(route, "/image-editor")) return "Image editor";
  if (matchesSection(route, "/workflows")) return "Workflows";
  if (matchesSection(route, "/mcp")) return "MCP guide";
  if (matchesSection(route, "/automate")) return "Automation";
  if (matchesSection(route, "/api-reference")) return "API reference";
  if (matchesSection(route, "/self-hosting")) return "Self-hosting";
  return "OpenPost docs";
}

const docsSectionDescriptions = {
  "OpenPost docs":
    "Learn how to create, adapt, schedule, publish, and track content with OpenPost.",
  "User guide":
    "Use OpenPost to create posts, manage accounts, schedule campaigns, track results, and answer comments.",
  "Video editor":
    "Record, trim, caption, grade, and export social videos in OpenPost Video Editor.",
  "Image editor": "Design social graphics, carousels, and templates in OpenPost Image Editor.",
  Workflows: "Automate content creation, review, and scheduling with visual OpenPost Workflows.",
  "MCP guide": "Connect AI assistants to OpenPost without sharing social account credentials.",
  Automation: "Automate OpenPost with the HTTP API, CLI, TypeScript SDK, or n8n.",
  "API reference":
    "Authenticate and call OpenPost HTTP API endpoints with full request and response schemas.",
  "Self-hosting":
    "Run OpenPost as one container with PostgreSQL included, local media, and provider integrations.",
};

export function docsDescriptionForPage(page) {
  return docsSectionDescriptions[docsSectionForRoute(docsRouteFromPage(page))];
}

export function resolveDocsSocial({ page, title, description }) {
  const route = docsRouteFromPage(page);
  const cleanTitle = title?.trim() || "OpenPost documentation";
  const section = docsSectionForRoute(route);
  const cleanDescription = description?.trim() || docsSectionDescriptions[section];
  const key = docsSocialImageKey(route);

  const resolved = {
    id: `docs:${key}`,
    path: route,
    key,
    title: `${cleanTitle} | OpenPost Docs`,
    socialTitle: cleanTitle,
    description: cleanDescription,
    label: section,
    kind: "docs",
    canonical: route === "/" ? docsSiteUrl : `${docsSiteUrl}${route}`,
    imageAlt: `${cleanTitle}. OpenPost documentation social preview.`,
  };
  return { ...resolved, imageUrl: docsSocialImageUrl(resolved) };
}

export const docsSocialEntries = Object.freeze(
  docsPageCatalog.map((entry) => ({
    ...resolveDocsSocial(entry),
    page: entry.page,
    route: entry.route,
    agentRepresentation: entry.agentRepresentation,
    agentDiscovery: entry.agentDiscovery,
    agentCorpus: entry.agentCorpus,
  })),
);

const documentationRoutes = new Set(docsSocialEntries.map((entry) => entry.route));

export function documentationTelemetryPath(pathname) {
  const path = normalizeMarketingPath(pathname);
  const route =
    path === docsBasePath
      ? "/"
      : path.startsWith(`${docsBasePath}/`)
        ? path.slice(docsBasePath.length)
        : path;
  return documentationRoutes.has(route) ? docsPath(route) : `${docsBasePath}/unknown`;
}
