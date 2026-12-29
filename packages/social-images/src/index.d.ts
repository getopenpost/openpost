export * from "./marketing.js";

import type { MarketingRouteEntry, SocialEntry } from "./marketing.js";

export const marketingSocialEntries: readonly MarketingRouteEntry[];

export type DocumentationDiscoverySection =
  | "user-guide"
  | "providers"
  | "cli"
  | "mcp"
  | "installation"
  | "self-hosting"
  | "configuration"
  | "operations"
  | "api"
  | "development";

export interface DocumentationPageEntry extends SocialEntry {
  page: string;
  route: string;
  agentRepresentation:
    | {
        membership: "ordinary";
        sizeException?: { reviewed: true; reason: string };
      }
    | { membership: "special"; reason: string };
  agentDiscovery:
    | { membership: "primary"; section?: DocumentationDiscoverySection }
    | {
        membership: "optional" | "unlisted";
        section?: DocumentationDiscoverySection;
      };
  agentCorpus:
    | { membership: "included"; section: DocumentationDiscoverySection }
    | { membership: "excluded"; reason: string };
}

export function docsSocialImageKey(route: string): string;
export function docsSocialImageUrlForRoute(route: string): string;
export const docsSocialEntries: readonly DocumentationPageEntry[];
export function documentationTelemetryPath(pathname: string): string;
export function docsRouteFromPage(page: string): string;
export function docsDescriptionForPage(page: string): string;
export function resolveDocsSocial(input: {
  page: string;
  title?: string;
  description?: string;
}): SocialEntry;
