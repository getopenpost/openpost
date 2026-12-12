import { docsBasePath } from "@openpost/social-images";

// Reader order: using the hosted product first, building on it next, running
// your own instance last. Keep in step with `content/docs/meta.json`.
export const documentationSections = [
  { id: "guides", label: "Guides", href: "/guides" },
  { id: "video-editor", label: "Video Editor", href: "/video-editor" },
  { id: "image-editor", label: "Image Editor", href: "/image-editor" },
  { id: "workflows", label: "Automations", href: "/workflows" },
  { id: "mcp", label: "AI assistants", href: "/mcp" },
  { id: "automate", label: "Developers", href: "/automate" },
  { id: "api-reference", label: "API reference", href: "/api-reference" },
  { id: "self-hosting", label: "Self-hosting", href: "/self-hosting" },
] as const;

export type DocumentationSection = (typeof documentationSections)[number];

function localPathname(pathname: string) {
  return pathname.startsWith(docsBasePath) ? pathname.slice(docsBasePath.length) || "/" : pathname;
}

export function isDocumentationHome(pathname: string) {
  return localPathname(pathname).replace(/\/$/u, "") === "";
}

/** The section that owns a route. The home page and guides share search filtering. */
export function documentationSection(pathname: string): DocumentationSection {
  const localPath = localPathname(pathname);
  return (
    documentationSections.find(
      ({ href }) => localPath === href || localPath.startsWith(`${href}/`),
    ) ?? documentationSections[0]
  );
}

// Where a reader in each section goes when something does not work.
const sectionHelp: Record<DocumentationSection["id"], { href: string; label: string }> = {
  guides: { href: "/guides/troubleshooting", label: "Troubleshooting" },
  "video-editor": {
    href: "/video-editor/browser-and-recovery",
    label: "Browser support and recovery",
  },
  "image-editor": { href: "/image-editor/saving-and-recovery", label: "Saving and recovery" },
  workflows: { href: "/workflows/runs", label: "Inspect and stop runs" },
  mcp: { href: "/mcp/mcp-guide/use-cases", label: "Assistant troubleshooting" },
  automate: { href: "/automate/api/reliability", label: "Retries and errors" },
  "api-reference": { href: "/automate/api/reliability", label: "Retries and errors" },
  "self-hosting": {
    href: "/self-hosting/integrations/troubleshooting",
    label: "Troubleshoot social connections",
  },
};

export function documentationHelp(pathname: string) {
  return sectionHelp[documentationSection(pathname).id];
}
