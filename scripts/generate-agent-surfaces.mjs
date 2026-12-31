import { constants } from "node:fs";
import { access, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { parse, parseFragment } from "parse5";
import {
  docsSiteUrl,
  docsSocialEntries,
  docsRouteFromPage,
  marketingAgentMarkdownUrl,
  marketingRouteManifest,
  marketingSiteUrl,
} from "../packages/social-images/src/index.js";
import { calloutAliases, calloutLabels } from "../apps/docs/components/mdx/callout-tones.mjs";
import { generateMarketingDiscoveryArtifacts } from "./public-agent-discovery.mjs";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const generatedNotice =
  "<!-- Generated from the canonical OpenPost public page. Do not edit this build artifact. -->";
const maximumRepresentationBytes = 256 * 1024;
const corpusWarningBytes = 1024 * 1024;
const maximumCorpusBytes = 2 * 1024 * 1024;
const maximumPagesHeaderRules = 100;
const maximumPagesHeaderLineCharacters = 2000;
const generatedVaryHeaderMarker = "# OpenPost canonical Vary rules (generated)";
const privateRoutePattern =
  /^\/(?:login|register|onboarding|checkout|organizations|workspaces|publications|renditions|media|settings|billing|oauth|api)(?:[/.?#]|$)/iu;
const privateApplicationOrigins = new Set(["https://app.openpo.st"]);
const publicContentOrigins = new Set(["https://openpo.st"]);
const productionArtifactURLs = new Set([
  "https://openpo.st/index.md",
  "https://openpo.st/docs/index.md",
]);
const ignoredMarketingTags = new Set([
  "audio",
  "button",
  "form",
  "input",
  "label",
  "nav",
  "noscript",
  "option",
  "script",
  "select",
  "source",
  "style",
  "svg",
  "template",
  "textarea",
  "video",
]);

function headerRuleCount(contents) {
  return contents.split("\n").filter((line) => line && !/^\s/u.test(line) && !line.startsWith("#"))
    .length;
}

function headerPatternMatches(pattern, pathname) {
  const wildcard = pattern.indexOf("*");
  if (wildcard === -1) return pattern === pathname;
  if (pattern.indexOf("*", wildcard + 1) !== -1) return false;
  const prefix = pattern.slice(0, wildcard);
  const suffix = pattern.slice(wildcard + 1);
  return (
    pathname.startsWith(prefix) &&
    pathname.endsWith(suffix) &&
    pathname.length >= prefix.length + suffix.length
  );
}

function hasOriginVaryRule(contents, pathname) {
  const lines = contents.split("\n");
  for (let ruleIndex = 0; ruleIndex < lines.length; ruleIndex += 1) {
    if (!headerPatternMatches(lines[ruleIndex], pathname)) continue;
    for (let index = ruleIndex + 1; index < lines.length && /^\s/u.test(lines[index]); index += 1) {
      if (lines[index].trim() === "Vary: Accept") return true;
    }
  }
  return false;
}

function compactHeaderPatterns(pathnames, maximumPatterns) {
  const patterns = new Set(pathnames);
  if (patterns.size <= maximumPatterns) return [...patterns].sort();

  const namespaces = new Map();
  for (const pathname of pathnames) {
    const match = /^\/([^/]+)\//u.exec(pathname);
    if (!match) continue;
    const pattern = `/${match[1]}/*`;
    const members = namespaces.get(pattern) ?? [];
    members.push(pathname);
    namespaces.set(pattern, members);
  }

  const candidates = [...namespaces]
    .filter(([, members]) => members.length > 1)
    .sort(
      ([leftPattern, leftMembers], [rightPattern, rightMembers]) =>
        rightMembers.length - leftMembers.length || leftPattern.localeCompare(rightPattern),
    );
  for (const [pattern, members] of candidates) {
    if (patterns.size <= maximumPatterns) break;
    for (const member of members) patterns.delete(member);
    patterns.add(pattern);
  }

  return [...patterns].sort();
}

export function renderOriginVaryHeaders(baseHeaders, pages) {
  const [operatorHeaders] = baseHeaders.split(`\n${generatedVaryHeaderMarker}\n`, 1);
  const canonicalPaths = [...new Set(pages.map((page) => new URL(page.canonical).pathname))].sort(
    (left, right) => (left < right ? -1 : left > right ? 1 : 0),
  );
  const uncoveredPaths = canonicalPaths.filter(
    (pathname) => !hasOriginVaryRule(operatorHeaders, pathname),
  );
  const availablePatterns = maximumPagesHeaderRules - headerRuleCount(operatorHeaders);
  const generatedPatterns = compactHeaderPatterns(uncoveredPaths, availablePatterns);
  const blocks = generatedPatterns.map((pattern) => `${pattern}\n  Vary: Accept`).join("\n");
  const rendered = `${operatorHeaders.trimEnd()}\n${generatedVaryHeaderMarker}\n${blocks}\n`;
  const count = headerRuleCount(rendered);
  if (count > maximumPagesHeaderRules) {
    throw new Error(
      `Cloudflare Pages _headers uses ${count} rules; Free limit is ${maximumPagesHeaderRules}`,
    );
  }
  for (const line of rendered.split("\n")) {
    if (line.length > maximumPagesHeaderLineCharacters) {
      throw new Error(
        `Cloudflare Pages _headers line uses ${line.length} characters; limit is ${maximumPagesHeaderLineCharacters}`,
      );
    }
  }
  return rendered;
}
const transparentMarketingTags = new Set([
  "abbr",
  "address",
  "article",
  "aside",
  "dd",
  "del",
  "details",
  "div",
  "dl",
  "dt",
  "figcaption",
  "figure",
  "footer",
  "header",
  "hr",
  "ins",
  "kbd",
  "main",
  "mark",
  "picture",
  "s",
  "samp",
  "section",
  "small",
  "span",
  "sub",
  "sup",
  "time",
  "u",
  "var",
]);

function marketingHTMLArtifact(routePath) {
  return routePath === "/" ? "index.html" : `${routePath.slice(1)}.html`;
}

function marketingMarkdownArtifact(routePath) {
  return routePath === "/" ? "index.md" : `${routePath.slice(1)}.md`;
}

function documentationHTMLArtifact(page) {
  const route = docsRouteFromPage(page);
  return route === "/" ? "index.html" : `${route.replace(/^\//u, "")}.html`;
}

function documentationMarkdownArtifact(page) {
  return page.replace(/\.mdx?$/u, ".md");
}

function documentationMarkdownURL(route) {
  const entry = docsSocialEntries.find(
    (candidate) =>
      candidate.route === route && candidate.agentRepresentation.membership === "ordinary",
  );
  if (!entry) {
    throw new Error(`unknown documentation agent route ${route}`);
  }
  return new URL(documentationMarkdownArtifact(entry.page), `${docsSiteUrl}/`).href;
}

const documentationDiscoverySections = [
  ["user-guide", "User guide", "Create, schedule, publish, and review work in the OpenPost app."],
  ["video-editor", "Video Editor", "Create, edit, export, and publish video."],
  ["image-editor", "Image Editor", "Create, edit, export, and publish images and carousels."],
  ["workflows", "Automations", "Build, test, and manage built-in content workflows."],
  ["automate", "Developers", "Use the SDK, HTTP API, CLI, or n8n with OpenPost."],
  ["mcp", "AI assistants", "Connect an AI assistant to your OpenPost workspace."],
  ["self-hosting", "Self-hosting", "Run and maintain the complete OpenPost service."],
  ["api", "API", "Read the API guide and follow its authoritative OpenAPI JSON contract."],
];
const documentationSectionTitles = new Map(
  documentationDiscoverySections.map(([key, title]) => [key, title]),
);

function attribute(node, name) {
  return node.attrs?.find((candidate) => candidate.name === name)?.value;
}

function children(node) {
  return node?.childNodes ?? [];
}

function descendants(root) {
  if (!root) return [];
  const result = [];
  const stack = [root];
  while (stack.length > 0) {
    const node = stack.pop();
    result.push(node);
    const childNodes = node.childNodes;
    if (childNodes) {
      for (let index = childNodes.length - 1; index >= 0; index -= 1) {
        stack.push(childNodes[index]);
      }
    }
  }
  return result;
}

function element(root, tagName) {
  if (!root) return undefined;
  const stack = [root];
  while (stack.length > 0) {
    const node = stack.pop();
    if (node.tagName === tagName) return node;
    const childNodes = node.childNodes;
    if (childNodes) {
      for (let index = childNodes.length - 1; index >= 0; index -= 1) {
        stack.push(childNodes[index]);
      }
    }
  }
  return undefined;
}

function headMetadata(document) {
  const head = element(document, "head");
  const title = element(head, "title")
    ?.childNodes?.map((node) => node.value ?? "")
    .join("")
    .trim();
  const description = descendants(head).find(
    (node) => node.tagName === "meta" && attribute(node, "name") === "description",
  );
  const canonical = descendants(head).find(
    (node) => node.tagName === "link" && attribute(node, "rel") === "canonical",
  );
  return {
    title,
    description: attribute(description, "content"),
    canonical: attribute(canonical, "href"),
  };
}

function absoluteUrl(value, canonical) {
  if (!value || value.startsWith("#")) return `${canonical.replace(/\/$/u, "")}${value ?? ""}`;
  if (/^(?:mailto:|tel:)/u.test(value)) return value;
  if (
    value.startsWith("/") &&
    !value.startsWith("/docs/") &&
    (canonical === docsSiteUrl || canonical.startsWith(`${docsSiteUrl}/`))
  ) {
    return `${docsSiteUrl}${value}`;
  }
  return new URL(value, canonical).href;
}

function textContent(node) {
  if (node.nodeName === "#text") return node.value ?? "";
  return children(node).map(textContent).join("");
}

function renderTable(node, canonical) {
  const caption = children(node).find((candidate) => candidate.tagName === "caption");
  const rows = descendants(node)
    .filter((candidate) => candidate.tagName === "tr")
    .map((row) =>
      children(row)
        .filter((cell) => cell.tagName === "th" || cell.tagName === "td")
        .map((cell) => renderNodes(children(cell), canonical).replace(/\s+/gu, " ").trim()),
    )
    .filter((row) => row.length > 0);
  if (rows.length === 0) return "";
  const width = Math.max(...rows.map((row) => row.length));
  const normalized = rows.map((row) => [...row, ...Array(width - row.length).fill("")]);
  const [header, ...body] = normalized;
  const lines = [
    `| ${header.join(" | ")} |`,
    `| ${Array(width).fill("---").join(" | ")} |`,
    ...body.map((row) => `| ${row.join(" | ")} |`),
  ];
  const captionText = caption ? `${renderNodes(children(caption), canonical).trim()}\n\n` : "";
  return `\n\n${captionText}${lines.join("\n")}\n\n`;
}

function renderNode(node, canonical, listDepth = 0) {
  if (node.nodeName === "#text") return (node.value ?? "").replace(/\s+/gu, " ");
  const tag = node.tagName;
  if (!tag) return renderNodes(children(node), canonical, listDepth);
  if (
    attribute(node, "data-agent-exclude") !== undefined ||
    attribute(node, "hidden") !== undefined ||
    attribute(node, "aria-hidden") === "true"
  )
    return "";
  if (ignoredMarketingTags.has(tag)) return "";
  if (/^h[1-6]$/u.test(tag)) {
    return `\n\n${"#".repeat(Number(tag[1]))} ${renderNodes(children(node), canonical).trim()}\n\n`;
  }
  if (tag === "p") return `\n\n${renderNodes(children(node), canonical, listDepth).trim()}\n\n`;
  if (tag === "br") return "\n";
  if (tag === "strong" || tag === "b")
    return `**${renderNodes(children(node), canonical).trim()}**`;
  if (tag === "em" || tag === "i") return `*${renderNodes(children(node), canonical).trim()}*`;
  if (tag === "code" && node.parentNode?.tagName !== "pre") {
    return `\`${textContent(node).trim()}\``;
  }
  if (tag === "pre") return `\n\n\`\`\`\n${textContent(node).trim()}\n\`\`\`\n\n`;
  if (tag === "a") {
    const label = renderNodes(children(node), canonical).trim();
    const href = attribute(node, "href");
    const resolved = href ? absoluteUrl(href, canonical) : undefined;
    if (resolved && privateApplicationOrigins.has(new URL(resolved).origin)) return label;
    if (!label || !resolved) return label;
    if (label.includes("\n")) {
      const linkedHeading = label.replace(
        /^(#{1,6}) (.+)$/mu,
        (_match, markers, title) => `${markers} [${title}](${resolved})`,
      );
      if (linkedHeading !== label) return `\n\n${linkedHeading}\n\n`;
      return `\n\n${label}\n\n[${textContent(node).replace(/\s+/gu, " ").trim()}](${resolved})\n\n`;
    }
    return `[${label}](${resolved})`;
  }
  if (tag === "img") {
    const alt = attribute(node, "alt")?.trim();
    const source = attribute(node, "src");
    return alt && source ? `![${alt}](${absoluteUrl(source, canonical)})` : "";
  }
  if (tag === "li") {
    const marker = node.parentNode?.tagName === "ol" ? "1." : "-";
    return `${"  ".repeat(listDepth)}${marker} ${renderNodes(children(node), canonical, listDepth + 1).trim()}\n`;
  }
  if (tag === "ul" || tag === "ol") {
    return `\n${children(node)
      .filter((child) => child.tagName === "li")
      .map((child) => renderNode(child, canonical, listDepth))
      .join("")}\n`;
  }
  if (tag === "blockquote") {
    return `\n\n${renderNodes(children(node), canonical)
      .trim()
      .split("\n")
      .map((line) => `> ${line}`)
      .join("\n")}\n\n`;
  }
  if (tag === "table") return renderTable(node, canonical);
  if (tag === "summary") return `\n\n**${renderNodes(children(node), canonical).trim()}**\n\n`;
  if (transparentMarketingTags.has(tag)) return renderNodes(children(node), canonical, listDepth);
  throw new Error(`${canonical}: unsupported meaning-bearing <${tag}>`);
}

function renderNodes(nodes, canonical, listDepth = 0) {
  return nodes.map((node) => renderNode(node, canonical, listDepth)).join("");
}

function cleanMarkdown(markdown) {
  return `${markdown
    .replace(/[ \t]+\n/gu, "\n")
    .replace(/\n{3,}/gu, "\n\n")
    .trim()}\n`;
}

function representation({ title, description, canonical, body }) {
  if (!title || !description || !canonical) {
    throw new Error(`page metadata requires title, description, and canonical URL`);
  }
  const cleanedBody = cleanMarkdown(body);
  const h1Count = withoutFencedContent(cleanedBody)
    .split("\n")
    .filter((line) => /^# /u.test(line)).length;
  if (h1Count !== 1) {
    throw new Error(`${canonical}: generated representation must contain exactly one H1`);
  }
  return cleanMarkdown(`${generatedNotice}

Title: ${title}
Description: ${description}
Canonical: ${canonical}
Source: [${canonical}](${canonical})

${cleanedBody}`);
}

function marketingRepresentation(sourceOrDocument, page) {
  const document =
    typeof sourceOrDocument === "string" ? parse(sourceOrDocument) : sourceOrDocument;
  const metadata = headMetadata(document);
  if (metadata.canonical) metadata.canonical = new URL(metadata.canonical).href;
  if (page.route) {
    const routeCanonical = new URL(page.route.canonical).href;
    for (const field of ["title", "description"]) {
      if (metadata[field] !== page.route[field]) {
        throw new Error(
          `${routeCanonical}: rendered ${field} does not match canonical route metadata`,
        );
      }
    }
    if (metadata.canonical !== routeCanonical) {
      throw new Error(`${routeCanonical}: rendered canonical URL does not match route metadata`);
    }
  }
  const main = element(document, "main");
  if (!main)
    throw new Error(`${metadata.canonical ?? "marketing page"}: missing semantic main content`);
  return {
    ...metadata,
    markdown: representation({
      ...metadata,
      body: renderNodes(children(main), metadata.canonical),
    }),
  };
}

function mapFenceAwareLines(source, transform) {
  let fenced = false;
  return source
    .split("\n")
    .map((line) => {
      const fenceDelimiter = /^\s*(?:```|~~~)/u.test(line);
      if (fenceDelimiter) {
        fenced = !fenced;
      }
      return transform(line, fenced, fenceDelimiter);
    })
    .join("\n");
}

function mapOutsideFences(source, transform) {
  return mapFenceAwareLines(source, (line, fenced, fenceDelimiter) =>
    fenced || fenceDelimiter ? line : transform(line),
  );
}

function withoutFencedContent(source) {
  return mapFenceAwareLines(source, (line, fenced, fenceDelimiter) =>
    fenced || fenceDelimiter ? "" : line,
  );
}

function validateRepresentationSafety(markdown, canonical) {
  const exposed = withoutFencedContent(markdown);
  if (/\b(?:data-sveltekit(?:-[\w-]+)?|__sveltekit(?:_[\w-]+)?|__NEXT_DATA__)\b/iu.test(exposed)) {
    throw new Error(`${canonical}: generated representation contains serialized application state`);
  }
  if (/<script\b|<!--@include:|^:::[ \t]/imu.test(exposed)) {
    throw new Error(
      `${canonical}: generated representation contains an unresolved source construct`,
    );
  }
}

function rewriteMarkdownLinks(source, canonical) {
  return mapOutsideFences(source, (line) =>
    line.replace(/(!?\[[^\]]*\])\(([^)\s]+)([^)]*)\)/gu, (_match, label, target, suffix) => {
      if (target.startsWith("#") || /^(?:mailto:|tel:)/u.test(target))
        return `${label}(${target}${suffix})`;
      const resolved = absoluteUrl(target, canonical);
      if (privateApplicationOrigins.has(new URL(resolved).origin)) {
        return label.replace(/^!?\[|\]$/gu, "");
      }
      return `${label}(${resolved}${suffix})`;
    }),
  );
}

function transformOutsideFencedBlocks(source, transform) {
  const lines = source.split("\n");
  const output = [];
  let plain = [];
  let fenced = false;
  const flush = () => {
    if (plain.length > 0) output.push(transform(plain.join("\n")));
    plain = [];
  };
  for (const line of lines) {
    if (/^\s*(?:```|~~~)/u.test(line)) {
      if (!fenced) flush();
      output.push(line);
      fenced = !fenced;
    } else if (fenced) {
      output.push(line);
    } else {
      plain.push(line);
    }
  }
  flush();
  return output.join("\n");
}

function componentAttributes(tag) {
  return Object.fromEntries(
    [...tag.matchAll(/\b([A-Za-z]+)=(?:"([^"]*)"|'([^']*)')/gu)].map((match) => [
      match[1],
      match[2] ?? match[3],
    ]),
  );
}

// Documentation MDX components (apps/docs/components/mdx) rendered as plain
// Markdown. Tags are handled one at a time because fenced code may sit
// between an opening and a closing tag.
function renderDocsComponents(source, sourcePath, state) {
  const cardLine = (tag) => {
    const { href, title, description, meta } = componentAttributes(tag);
    if (!href || !title) throw new Error(`${sourcePath}: cards require href and title`);
    const details = [description, meta].filter(Boolean).join(" ");
    return `- [${title}](${href})${details ? `: ${details}` : ""}`;
  };
  return (
    source
      // The formatter wraps text inside components, splitting link labels;
      // links are rewritten line by line, so join them first.
      .replace(/\[([^\]\n]*)\n\s*([^\]\n]*)\]\(/gu, "[$1 $2](")
      .replace(/<(?:Card|TaskCard|FeatureTile)\b[^>]*\/>/gu, cardLine)
      .replace(/<Screenshot\b[^>]*\/>/gu, (tag) => {
        const { src, alt, caption } = componentAttributes(tag);
        if (!src || !alt) throw new Error(`${sourcePath}: Screenshot requires src and alt`);
        return `![${alt}](${src})${caption ? `\n\n${caption}` : ""}`;
      })
      .replace(/<(?:Demo|Video)\b[^>]*\/>/gu, (tag) => {
        const { src, poster, alt, caption } = componentAttributes(tag);
        if (!src || !poster || !alt) {
          throw new Error(`${sourcePath}: Demo requires src, poster, and alt`);
        }
        return `![${alt}](${poster})\n\n[Watch the demo](${src})${caption ? `: ${caption}` : "."}`;
      })
      .replace(/<Kbd>([^<]*)<\/Kbd>/gu, "`$1`")
      .replace(/<Callout\b[^>]*>/gu, (tag) => {
        const { type = "note", title } = componentAttributes(tag);
        return `**${title ?? calloutLabels[calloutAliases[type] ?? type] ?? calloutLabels.note}:** `;
      })
      .replace(/<Steps>/gu, () => {
        state.step = 0;
        return "";
      })
      .replace(/<Step\b[^>]*?(\/)?>/gu, (tag, selfClosing) => {
        state.step += 1;
        const { title } = componentAttributes(tag);
        return `**Step ${state.step}${title ? `: ${title}` : ""}**${selfClosing ? "" : "\n"}`;
      })
      .replace(/<Tab\b[^>]*>/gu, (tag) => `**${componentAttributes(tag).title ?? "Option"}**\n`)
      .replace(/<WhatsNext>/gu, "## What's next\n")
      .replace(/<BeforeYouStart>/gu, "**Before you start:**\n")
      .replace(/<AgentPrompt\b[^>]*>/gu, (tag) => {
        const { title = "Hand this to your coding agent" } = componentAttributes(tag);
        return `**${title}:**\n`;
      })
      .replace(/<SectionHero\b[^>]*>/gu, (tag) => {
        const { href, action } = componentAttributes(tag);
        return href && action ? `[${action}](${href})\n` : "";
      })
      .replace(
        /<\/?(?:Callout|Steps|Step|Tabs|Tab|Cards|TaskCards|FeatureTiles|Journey|WhatsNext|LinkGrid|BeforeYouStart|SectionHero|AgentPrompt)\b[^>]*>/gu,
        "",
      )
  );
}

function normalizeRawHtml(source, canonical, sourcePath) {
  const componentState = { step: 0 };
  return transformOutsideFencedBlocks(source, (plainSource) => {
    let markerPrefix = "\u{e000}OPENPOST_INLINE_CODE_";
    while (plainSource.includes(markerPrefix)) markerPrefix = `\u{e000}${markerPrefix}`;
    const inlineCode = [];
    let normalized = plainSource.replace(/`[^`\n]+`/gu, (code) => {
      inlineCode.push(code);
      return `${markerPrefix}${inlineCode.length - 1}\u{e001}`;
    });
    normalized = normalized.replace(/<!--[\s\S]*?-->/gu, "");
    normalized = renderDocsComponents(normalized, sourcePath, componentState);
    normalized = normalized.replace(
      /^import \{ SetupScreenshot \} from ["']@\/components\/setup-screenshot["'];?\s*$/gmu,
      "",
    );
    normalized = normalized.replace(/<SetupScreenshot\b[^>]*\/>/gu, (component) => {
      const node = element(parseFragment(component), "setupscreenshot");
      const src = attribute(node, "src");
      const alt = attribute(node, "alt");
      const caption = attribute(node, "caption");
      if (!src || !alt || !caption) {
        throw new Error(`${sourcePath}: SetupScreenshot requires src, alt, and caption`);
      }
      const sourceUrl = attribute(node, "sourceurl");
      const attribution = sourceUrl
        ? ` [Screenshot from Postiz's guide](${absoluteUrl(sourceUrl, canonical)}).${attribute(node, "edited") !== undefined ? " Example values edited with AI." : ""} Portal layouts may change.`
        : "";
      return `![${alt}](${absoluteUrl(src, canonical)})\n\n${caption}${attribution}`;
    });
    const supportedBlock =
      /<(p|section|div|aside|details|table|ul|ol|blockquote|figure)(?:\s[^>]*)?>[\s\S]*?<\/\1>/giu;
    let previous;
    do {
      previous = normalized;
      normalized = normalized.replace(supportedBlock, (html) =>
        renderNodes(children(parseFragment(html)), canonical).trim(),
      );
    } while (normalized !== previous);
    normalized = normalized.replace(/<(?:img|br)\b[^>]*>/giu, (html) =>
      renderNodes(children(parseFragment(html)), canonical).trim(),
    );
    const unsupported = normalized.match(/<\/?([A-Za-z][\w-]*)\b[^>]*>/u);
    if (unsupported) {
      throw new Error(
        `${sourcePath}: unsupported meaning-bearing <${unsupported[1].toLowerCase()}>`,
      );
    }
    for (const [index, code] of inlineCode.entries()) {
      normalized = normalized.replaceAll(`${markerPrefix}${index}\u{e001}`, code);
    }
    return normalized;
  });
}

function documentationRepresentation(source, page) {
  const maintainedBody = source.replace(/^---\n[\s\S]*?\n---\n?/u, "");
  if (/<!--@include:|^:::[ \t]/mu.test(withoutFencedContent(maintainedBody))) {
    throw new Error(`${page.sourcePath}: unsupported legacy documentation directive`);
  }
  const bodyWithoutSourceHeading = maintainedBody.replace(/^\s*#\s+.+(?:\n+|$)/u, "");
  const normalizedBody = rewriteMarkdownLinks(
    normalizeRawHtml(bodyWithoutSourceHeading, page.canonical, page.sourcePath),
    page.canonical,
  );
  return {
    title: page.title,
    description: page.description,
    canonical: page.canonical,
    markdown: representation({
      ...page,
      body: [`# ${page.title}`, normalizedBody].filter(Boolean).join("\n\n"),
    }),
  };
}

export function discoveryDocument(discovery) {
  const renderLinks = (links) =>
    links.map((link) => `- [${link.title}](${link.url}): ${link.description}`).join("\n");
  const renderGuidance = (title, items) =>
    items?.length ? `## ${title}\n\n${items.map((item) => `- ${item}`).join("\n")}` : "";
  const primary = discovery.links.filter(
    (link) => (link.classification ?? "primary") === "primary",
  );
  const optional = discovery.links.filter((link) => link.classification === "optional");
  const sections = (discovery.sections ?? [])
    .map(
      (section) =>
        `## ${section.title}\n\n${section.description ? `> ${section.description}\n\n` : ""}${renderLinks(section.links)}`,
    )
    .join("\n\n");
  const guidance = [
    renderGuidance("When to use OpenPost", discovery.whenToUse),
    renderGuidance("When OpenPost is not a fit", discovery.whenNotToUse),
  ]
    .filter(Boolean)
    .join("\n\n");
  return cleanMarkdown(
    `# ${discovery.title}\n\n> ${discovery.description}${guidance ? `\n\n${guidance}` : ""}\n\n${renderLinks(primary)}${optional.length ? `\n\n## Optional\n\n${renderLinks(optional)}` : ""}${sections ? `\n\n${sections}` : ""}`,
  );
}

function sitemapDocument(projection, pages) {
  const sections = new Map();
  for (const page of pages) {
    const section =
      projection.surface === "marketing"
        ? ({ platform: "Channels", tool: "Free tools" }[page.route?.kind] ?? "OpenPost")
        : (documentationSectionTitles.get(page.catalog?.agentCorpus?.section) ?? "Documentation");
    const entries = sections.get(section) ?? [];
    entries.push(
      `- [${page.title}](${artifactURL(page)}): ${page.description}\n  Canonical: ${page.canonical}`,
    );
    sections.set(section, entries);
  }
  return cleanMarkdown(`# ${projection.discovery.title} Markdown sitemap

> Alternate representations of public pages. Cite each page's canonical HTML URL.

${[...sections].map(([title, entries]) => `## ${title}\n\n${entries.join("\n")}`).join("\n\n")}`);
}

function demoteCorpusHeadings(source) {
  return mapOutsideFences(source, (line) =>
    line.replace(
      /^(#{1,6})\s+/u,
      (_match, markers) => `${"#".repeat(Math.min(6, markers.length + 2))} `,
    ),
  );
}

function artifactBaseURL(page) {
  return page.catalog?.kind === "docs" || page.canonical.startsWith(`${docsSiteUrl}/`)
    ? `${docsSiteUrl}/`
    : `${marketingSiteUrl}/`;
}

function artifactURL(page) {
  return new URL(page.outputPath, artifactBaseURL(page)).href;
}

function corpusArtifactURL(page) {
  return artifactURL(page);
}

function corpusLinks(markdown, page, artifactsByCanonical) {
  return mapOutsideFences(markdown, (line) =>
    line.replace(
      /(!?)\[([^\]]*)\]\(([^)\s]+)(?:\s+[^)]*)?\)/gu,
      (_match, imageMarker, label, target) => {
        const url = new URL(target, page.canonical);
        const artifact = artifactsByCanonical.get(normalizedPublicURL(url.href));
        if (artifact) return `${imageMarker}[${label}](${artifact}${url.hash})`;
        const intentionalNative =
          publicContentOrigins.has(url.origin) &&
          (url.pathname.startsWith("/changelog-clips/") ||
            url.pathname.startsWith("/assets/") ||
            url.pathname.startsWith("/docs/assets/") ||
            url.pathname.startsWith("/clients/") ||
            url.pathname.startsWith("/docs/clients/") ||
            url.pathname.startsWith("/og/") ||
            url.pathname.startsWith("/docs/og/") ||
            url.pathname === "/openapi.json" ||
            url.pathname === "/docs/openapi.json");
        if (intentionalNative) return `${imageMarker}[${label}](${url.href})`;
        return label;
      },
    ),
  );
}

/** Authored tables are padded for people reading the source. Agents pay for every space. */
function compactTables(source) {
  return mapOutsideFences(source, (line) => {
    if (!line.startsWith("|")) return line;
    if (/^[|:\s-]+$/u.test(line)) return line.replace(/-{4,}/gu, "---");
    return line.replace(/ {2,}\|/gu, " |");
  });
}

function corpusPageBody(page, artifactsByCanonical) {
  const headingStart = page.markdown.search(/^# /mu);
  if (headingStart < 0) throw new Error(`${page.canonical}: corpus source has no page heading`);
  const body = page.markdown.slice(headingStart).replace(/^# .+(?:\n+|$)/u, "");
  return compactTables(corpusLinks(demoteCorpusHeadings(body), page, artifactsByCanonical)).trim();
}

function corpusDocument(corpus, generatedPages) {
  const artifactsByCanonical = new Map(
    generatedPages.map((page) => [normalizedPublicURL(page.canonical), corpusArtifactURL(page)]),
  );
  if (corpus.surface === "marketing") {
    const included = generatedPages.filter(
      (page) => page.route?.agentDiscovery?.membership === "primary",
    );
    return cleanMarkdown(`# ${corpus.title}

> Selected public product pages. Use llms.txt or sitemap.md to discover the complete catalogue, and cite canonical HTML URLs.

${included.map((page) => `## ${page.title}\n\nCanonical: ${page.canonical}\nSource: [${page.title}](${artifactURL(page)})\n\n${corpusPageBody(page, artifactsByCanonical)}`).join("\n\n")}`);
  }
  const includedBySection = new Map();
  for (const page of generatedPages) {
    const policy = page.catalog?.agentCorpus;
    if (!policy) throw new Error(`${page.canonical}: missing canonical corpus metadata`);
    if (policy.membership === "excluded") {
      if (!policy.reason?.trim()) {
        throw new Error(`${page.canonical}: corpus exclusion requires a reason`);
      }
      continue;
    }
    if (policy.membership !== "included" || !documentationSectionTitles.has(policy.section)) {
      throw new Error(`${page.canonical}: invalid canonical corpus metadata`);
    }
    const pages = includedBySection.get(policy.section) ?? [];
    pages.push(page);
    includedBySection.set(policy.section, pages);
  }

  const sections = documentationDiscoverySections.flatMap(([key, title]) => {
    const pages = includedBySection.get(key) ?? [];
    if (pages.length === 0) return [];
    return [
      `## ${title}\n\n${pages
        .map((page) => {
          const body = corpusPageBody(page, artifactsByCanonical);
          const source = corpusArtifactURL(page);
          return `### ${page.title}\n\nSource: [${source}](${source})${body ? `\n\n${body}` : ""}`;
        })
        .join("\n\n")}`,
    ];
  });
  return cleanMarkdown(`# ${corpus.title}

> This documentation-only file is an OpenPost convenience artifact for reading the selected public documentation as one bounded corpus.
>
> It is not part of the llms.txt v2 proposal. Use llms.txt for the discovery index and each page's canonical URL for current source provenance.

${sections.join("\n\n")}`);
}

async function requireSource(sourcePath) {
  try {
    await access(sourcePath, constants.R_OK);
  } catch {
    throw new Error(`missing canonical source: ${sourcePath}`);
  }
}

function validateDiscovery(projection, generatedPages) {
  const outputPaths = new Set(generatedPages.map((page) => page.outputPath));
  if (outputPaths.size !== generatedPages.length) {
    const duplicate = generatedPages.find(
      (page, index) =>
        generatedPages.findIndex((candidate) => candidate.outputPath === page.outputPath) !== index,
    );
    throw new Error(`duplicate output path: ${duplicate.outputPath}`);
  }
  const canonicalRoutes = new Set(
    generatedPages.map((page) => normalizedPublicURL(page.canonical)),
  );
  if (canonicalRoutes.size !== generatedPages.length) {
    const duplicate = generatedPages.find(
      (page, index) =>
        generatedPages.findIndex(
          (candidate) =>
            normalizedPublicURL(candidate.canonical) === normalizedPublicURL(page.canonical),
        ) !== index,
    );
    throw new Error(`duplicate canonical route: ${duplicate.canonical}`);
  }
  const artifactURLs = new Set(generatedPages.map(artifactURL));
  const discoveryLinks = [
    ...projection.discovery.links,
    ...(projection.discovery.sections ?? []).flatMap((section) => section.links),
  ];
  for (const link of projection.discovery.links) {
    if (!new Set(["primary", "optional"]).has(link.classification ?? "primary")) {
      throw new Error(`invalid discovery classification for ${link.url}`);
    }
  }
  for (const link of discoveryLinks) {
    const url = new URL(link.url);
    if (privateApplicationOrigins.has(url.origin) || privateRoutePattern.test(url.pathname)) {
      throw new Error(`discovery link exposes a private application route: ${link.url}`);
    }
    const knownArtifacts = new Set([
      ...artifactURLs,
      ...(projection.knownArtifactURLs ?? productionArtifactURLs),
    ]);
    if (publicContentOrigins.has(url.origin) && !knownArtifacts.has(url.href)) {
      throw new Error(`discovery link has no generated artifact: ${link.url}`);
    }
  }
}

function normalizedPublicURL(value) {
  const url = new URL(value);
  url.hash = "";
  url.search = "";
  if (url.pathname !== "/") url.pathname = url.pathname.replace(/\/$/u, "");
  return url.href;
}

function markdownLinks(markdown) {
  return withoutFencedContent(markdown).matchAll(/!?\[[^\]]*\]\(([^)\s]+)(?:\s+[^)]*)?\)/gu);
}

async function mapWithConcurrency(items, concurrency, fn) {
  if (items.length === 0) return [];
  const results = new Array(items.length);
  let nextIndex = 0;
  const workerCount = Math.max(1, Math.min(concurrency, items.length));
  async function worker() {
    while (nextIndex < items.length) {
      const index = nextIndex++;
      results[index] = await fn(items[index], index);
    }
  }
  await Promise.all(Array.from({ length: workerCount }, worker));
  return results;
}

function validateRepresentationLinks(
  markdown,
  canonical,
  knownCanonicalURLs = [],
  knownFragmentsByCanonical = new Map(),
  knownCanonicalPrefixes = [],
) {
  const known =
    knownCanonicalURLs instanceof Set
      ? knownCanonicalURLs
      : new Set(knownCanonicalURLs.map(normalizedPublicURL));
  for (const match of markdownLinks(markdown)) {
    const url = new URL(match[1], canonical);
    if (privateApplicationOrigins.has(url.origin)) {
      throw new Error(`${canonical}: generated representation exposes private link ${url.href}`);
    }
    if (!publicContentOrigins.has(url.origin)) continue;
    if (
      url.pathname.startsWith("/assets/") ||
      url.pathname.startsWith("/docs/assets/") ||
      url.pathname.startsWith("/clients/") ||
      url.pathname.startsWith("/docs/clients/") ||
      url.pathname.startsWith("/og/") ||
      url.pathname.startsWith("/docs/og/")
    )
      continue;
    if (known.size === 0) continue;
    if (
      !known.has(normalizedPublicURL(url.href)) &&
      !knownCanonicalPrefixes.some((prefix) => url.href.startsWith(prefix))
    ) {
      throw new Error(`${canonical}: broken internal link ${url.href}`);
    }
    const targetFragments = knownFragmentsByCanonical.get(normalizedPublicURL(url.href));
    if (
      url.hash &&
      targetFragments &&
      !targetFragments.has(decodeURIComponent(url.hash.slice(1)))
    ) {
      throw new Error(`${canonical}: broken internal fragment ${url.hash}`);
    }
  }
}

function decodeHTMLAttribute(value) {
  if (!value || !value.includes("&")) return value;
  const fragment = parseFragment(`<a v="${value.replaceAll('"', "&quot;")}"></a>`);
  return attribute(fragment.childNodes[0], "v") ?? value;
}

function stripIgnoredRawTagBodies(html) {
  if (typeof HTMLRewriter !== "function") return html;
  return new HTMLRewriter()
    .on("script, style", {
      text(chunk) {
        chunk.remove();
      },
    })
    .transform(html);
}

function parseMarketingHTML(html) {
  return parse(stripIgnoredRawTagBodies(html));
}

function extractHTMLInspectionWithParse5(html, { needHeadLinks = false } = {}) {
  const document = parse(html);
  const head = needHeadLinks ? element(document, "head") : undefined;
  const headLinks = head
    ? descendants(head)
        .filter((node) => node.tagName === "link")
        .map((node) => ({
          rel: attribute(node, "rel"),
          type: attribute(node, "type"),
          href: attribute(node, "href"),
        }))
    : undefined;
  return { fragments: htmlFragments(document), headLinks };
}

// Any other start tag closes the head, wherever `</head>` is written.
const headElements = new Set([
  "base",
  "basefont",
  "bgsound",
  "link",
  "meta",
  "noframes",
  "noscript",
  "script",
  "style",
  "template",
  "title",
]);

function extractHTMLInspection(html, { needHeadLinks = false } = {}) {
  if (typeof HTMLRewriter !== "function") {
    return extractHTMLInspectionWithParse5(html, { needHeadLinks });
  }

  // HTMLRewriter reports tags as written and builds no tree. It serves the pages
  // our builds emit; markup whose tree can differ from its tags goes to parse5.
  const fragments = new Set();
  const headLinks = needHeadLinks ? [] : undefined;
  let foreignDepth = 0;
  let htmlTemplateDepth = 0;
  let headDepth = 0;
  let headTextDepth = 0;
  let sawHead = false;
  let fallbackToParse5 = false;

  const onClose = (el, close) => {
    const opened = el.tagName.toLowerCase();
    el.onEndTag((end) => {
      if (end.name.toLowerCase() !== opened) fallbackToParse5 = true;
      close();
    });
  };

  const rewriter = new HTMLRewriter()
    .on("svg, math", {
      element(el) {
        if (el.selfClosing) return;
        foreignDepth += 1;
        onClose(el, () => {
          foreignDepth -= 1;
        });
      },
    })
    .on("template", {
      element(el) {
        // Below `<svg>` or `<math>` a template is an HTML one only under an integration
        // point such as `<desc>` or `<mtext>`, and HTML `<template />` stays open.
        if (foreignDepth > 0 || el.selfClosing) {
          fallbackToParse5 = true;
          return;
        }
        // Capture `<template id="...">` itself before entering template contents.
        if (htmlTemplateDepth === 0) {
          const id = el.getAttribute("id");
          if (id) fragments.add(decodeHTMLAttribute(id));
        }
        htmlTemplateDepth += 1;
        onClose(el, () => {
          htmlTemplateDepth -= 1;
        });
      },
    })
    .on("[id]", {
      element(el) {
        if (el.tagName.toLowerCase() === "template" || htmlTemplateDepth > 0) return;
        const id = el.getAttribute("id");
        if (id) fragments.add(decodeHTMLAttribute(id));
      },
    });

  if (needHeadLinks) {
    rewriter
      .on("head", {
        element(el) {
          if (sawHead || el.selfClosing || foreignDepth > 0) {
            fallbackToParse5 = true;
            return;
          }
          sawHead = true;
          headDepth += 1;
          onClose(el, () => {
            headDepth -= 1;
          });
        },
        text(chunk) {
          // Text directly in the head closes it, like any element it cannot hold.
          if (headTextDepth > 0 || htmlTemplateDepth > 0) return;
          if (/[^\t\n\f\r ]/u.test(chunk.text)) fallbackToParse5 = true;
        },
      })
      .on("head *", {
        element(el) {
          // An element keeps one end tag handler, and `<template>` already has its own.
          if (htmlTemplateDepth > 0) return;
          if (!headElements.has(el.tagName.toLowerCase())) {
            fallbackToParse5 = true;
          } else if (el.canHaveContent) {
            headTextDepth += 1;
            onClose(el, () => {
              headTextDepth -= 1;
            });
          }
        },
      })
      .on("link", {
        element(el) {
          if (headDepth === 0 || htmlTemplateDepth > 0) return;
          headLinks.push({
            rel: decodeHTMLAttribute(el.getAttribute("rel")) ?? undefined,
            type: decodeHTMLAttribute(el.getAttribute("type")) ?? undefined,
            href: decodeHTMLAttribute(el.getAttribute("href")) ?? undefined,
          });
        },
      });
  }

  rewriter.transform(html);
  if (fallbackToParse5 || (needHeadLinks && (!sawHead || headDepth !== 0))) {
    return extractHTMLInspectionWithParse5(html, { needHeadLinks });
  }
  return { fragments, headLinks };
}

function htmlFragments(sourceOrDocument) {
  const document =
    typeof sourceOrDocument === "string" ? parse(sourceOrDocument) : sourceOrDocument;
  const ids = new Set();
  const stack = [document];
  while (stack.length > 0) {
    const node = stack.pop();
    const id = attribute(node, "id");
    if (id) ids.add(id);
    const childNodes = node.childNodes;
    if (childNodes) {
      for (let index = childNodes.length - 1; index >= 0; index -= 1) {
        stack.push(childNodes[index]);
      }
    }
  }
  return ids;
}

async function verifyWrittenArtifacts(projection, generatedPages, corpus) {
  await mapWithConcurrency(generatedPages, 32, async (page) => {
    const output = await readFile(path.join(projection.outputDirectory, page.outputPath), "utf8");
    if (output !== page.markdown) {
      throw new Error(`generated artifact does not match its canonical source: ${page.outputPath}`);
    }
  });
  const [discovery, writtenCorpus] = await Promise.all([
    readFile(path.join(projection.outputDirectory, "llms.txt"), "utf8"),
    corpus !== undefined
      ? readFile(path.join(projection.outputDirectory, "llms-full.txt"), "utf8")
      : undefined,
  ]);
  if (discovery !== discoveryDocument(projection.discovery)) {
    throw new Error("generated llms.txt does not match its canonical discovery metadata");
  }
  if (corpus !== undefined && writtenCorpus !== corpus) {
    throw new Error("generated llms-full.txt does not match its canonical corpus metadata");
  }
}

function validateHTMLDiscoveryLinks(links, page) {
  const markdownURL = artifactURL(page);
  const discoveryPath = new URL("llms.txt", artifactBaseURL(page)).pathname;
  const hasMarkdown = links.some(
    (link) =>
      link.rel === "alternate" &&
      link.type === "text/markdown" &&
      absoluteUrl(link.href, page.canonical) === markdownURL,
  );
  const hasDiscovery = links.some(
    (link) =>
      link.rel === "alternate" &&
      link.type === "text/plain" &&
      new URL(link.href, page.canonical).pathname === discoveryPath,
  );
  if (!hasMarkdown || !hasDiscovery) {
    throw new Error(`${page.canonical}: canonical HTML is missing Agent-readable discovery links`);
  }
}

function validateHTMLDiscovery(sourceOrDocument, page) {
  const document =
    typeof sourceOrDocument === "string" ? parse(sourceOrDocument) : sourceOrDocument;
  const head = element(document, "head");
  const links = descendants(head)
    .filter((node) => node.tagName === "link")
    .map((node) => ({
      rel: attribute(node, "rel"),
      type: attribute(node, "type"),
      href: attribute(node, "href"),
    }));
  validateHTMLDiscoveryLinks(links, page);
}

export async function generateAgentSurface(projection) {
  const knownFragmentsByCanonical = new Map();
  const discoveryHeadLinksByPath = new Map();
  const neededDiscoveryPaths = new Set();
  for (const page of projection.pages) {
    if (page.discoveryHTMLPath) neededDiscoveryPaths.add(path.resolve(page.discoveryHTMLPath));
  }

  if (projection.surface !== "marketing") {
    await mapWithConcurrency(projection.fragmentSources ?? [], 32, async (target) => {
      await requireSource(target.sourcePath);
      const resolvedPath = path.resolve(target.sourcePath);
      const needHeadLinks = neededDiscoveryPaths.has(resolvedPath);
      const { fragments, headLinks } = extractHTMLInspection(
        await readFile(target.sourcePath, "utf8"),
        { needHeadLinks },
      );
      knownFragmentsByCanonical.set(normalizedPublicURL(target.canonical), fragments);
      if (needHeadLinks) {
        discoveryHeadLinksByPath.set(resolvedPath, headLinks);
      }
    });
  }

  const marketingVisitedPaths = new Set();
  const generatedPages = await mapWithConcurrency(projection.pages, 32, async (page) => {
    let rendered;
    let marketingDocument;
    if (projection.surface === "marketing") {
      await requireSource(page.sourcePath);
      marketingVisitedPaths.add(path.resolve(page.sourcePath));
      marketingDocument = parseMarketingHTML(await readFile(page.sourcePath, "utf8"));
      rendered = marketingRepresentation(marketingDocument, page);
    } else {
      await requireSource(page.sourcePath);
      const source = await readFile(page.sourcePath, "utf8");
      rendered = documentationRepresentation(source, page);
    }
    const generated = { ...page, ...rendered };
    if (privateRoutePattern.test(new URL(generated.canonical).pathname)) {
      throw new Error(`generated page exposes a private application route: ${generated.canonical}`);
    }
    validateRepresentationSafety(generated.markdown, generated.canonical);
    if (Buffer.byteLength(generated.markdown, "utf8") > maximumRepresentationBytes) {
      const exception = page.catalog?.agentRepresentation?.sizeException;
      if (exception?.reviewed !== true || !exception.reason?.trim()) {
        throw new Error(
          `${generated.canonical}: representation exceeds 256 KiB without a reviewed exception`,
        );
      }
    }
    if (page.discoveryHTMLPath) {
      const resolvedDiscoveryPath = path.resolve(page.discoveryHTMLPath);
      let headLinks = discoveryHeadLinksByPath.get(resolvedDiscoveryPath);
      if (headLinks) {
        discoveryHeadLinksByPath.delete(resolvedDiscoveryPath);
      } else {
        await requireSource(page.discoveryHTMLPath);
        ({ headLinks } = extractHTMLInspection(await readFile(page.discoveryHTMLPath, "utf8"), {
          needHeadLinks: true,
        }));
      }
      validateHTMLDiscoveryLinks(headLinks, generated);
    } else if (projection.surface === "marketing") {
      validateHTMLDiscovery(marketingDocument, generated);
    }
    if (projection.surface === "marketing") {
      const normalizedCanonical = normalizedPublicURL(generated.canonical);
      if (!knownFragmentsByCanonical.has(normalizedCanonical)) {
        knownFragmentsByCanonical.set(normalizedCanonical, htmlFragments(marketingDocument));
      }
    }
    return generated;
  });

  if (projection.surface === "marketing") {
    const remainingFragmentSources = (projection.fragmentSources ?? []).filter(
      (target) =>
        !knownFragmentsByCanonical.has(normalizedPublicURL(target.canonical)) ||
        !marketingVisitedPaths.has(path.resolve(target.sourcePath)),
    );
    await mapWithConcurrency(remainingFragmentSources, 32, async (target) => {
      await requireSource(target.sourcePath);
      const { fragments } = extractHTMLInspection(await readFile(target.sourcePath, "utf8"));
      knownFragmentsByCanonical.set(normalizedPublicURL(target.canonical), fragments);
    });
  }

  const knownCanonicalSet = new Set((projection.knownCanonicalURLs ?? []).map(normalizedPublicURL));
  for (const generated of generatedPages) {
    validateRepresentationLinks(
      generated.markdown,
      generated.canonical,
      knownCanonicalSet,
      knownFragmentsByCanonical,
      projection.knownCanonicalPrefixes,
    );
  }
  validateDiscovery(projection, generatedPages);

  let corpus;
  if (projection.corpus) {
    corpus = corpusDocument(projection.corpus, generatedPages);
    const corpusBytes = Buffer.byteLength(corpus, "utf8");
    if (corpusBytes >= maximumCorpusBytes) {
      throw new Error(`documentation llms-full.txt reaches or exceeds 2 MiB`);
    }
    if (corpusBytes > corpusWarningBytes) {
      (projection.warn ?? console.warn)(
        `documentation llms-full.txt exceeds 1 MiB (${corpusBytes} bytes)`,
      );
    }
  }

  const headersPath = path.join(projection.outputDirectory, "_headers");
  await Promise.all([
    mapWithConcurrency(generatedPages, 32, async (page) => {
      await writeFile(
        path.join(projection.outputDirectory, page.outputPath),
        page.markdown,
        "utf8",
      );
    }),
    writeFile(
      path.join(projection.outputDirectory, "llms.txt"),
      discoveryDocument(projection.discovery),
      "utf8",
    ),
    writeFile(
      path.join(projection.outputDirectory, "sitemap.md"),
      sitemapDocument(projection, generatedPages),
      "utf8",
    ),
    corpus !== undefined
      ? writeFile(path.join(projection.outputDirectory, "llms-full.txt"), corpus, "utf8")
      : Promise.resolve(),
    (async () => {
      try {
        await writeFile(
          headersPath,
          renderOriginVaryHeaders(await readFile(headersPath, "utf8"), generatedPages),
          "utf8",
        );
      } catch (error) {
        if (error.code !== "ENOENT" || projection.originHeadersRequired) throw error;
      }
    })(),
  ]);
  await verifyWrittenArtifacts(projection, generatedPages, corpus);
  return generatedPages;
}

export const productionProjections = {
  marketing: {
    surface: "marketing",
    corpus: { title: "OpenPost Product Overview", surface: "marketing" },
    originHeadersRequired: true,
    outputDirectory: path.join(repositoryRoot, "apps/marketing/dist"),
    pages: marketingRouteManifest
      .filter((route) => ["static", "platform", "tool"].includes(route.agentRepresentation))
      .map((route) => ({
        sourcePath: path.join(
          repositoryRoot,
          "apps/marketing/dist",
          marketingHTMLArtifact(route.path),
        ),
        outputPath: marketingMarkdownArtifact(route.path),
        route,
      })),
    knownCanonicalURLs: [
      ...marketingRouteManifest.map((entry) => entry.canonical),
      ...docsSocialEntries.map((entry) => entry.canonical),
      "https://openpo.st/docs/openapi.json",
      // The Atom feed is a prerendered endpoint, not a catalogued page; the changelog links to it.
      "https://openpo.st/changelog.xml",
    ],
    knownArtifactURLs: [
      documentationMarkdownURL("/"),
      "https://openpo.st/docs/openapi.json",
      documentationMarkdownURL("/guides/publishing"),
      documentationMarkdownURL("/automate"),
      documentationMarkdownURL("/automate/cli"),
      documentationMarkdownURL("/mcp"),
    ],
    fragmentSources: marketingRouteManifest.map((route) => ({
      canonical: route.canonical,
      sourcePath: path.join(
        repositoryRoot,
        "apps/marketing/dist",
        marketingHTMLArtifact(route.path),
      ),
    })),
    discovery: {
      title: "OpenPost",
      description: "Create, adapt, schedule, and track social content from one workspace.",
      whenToUse: [
        "Use OpenPost to turn product work, launches, updates, lessons, and ideas into destination-specific social content.",
        "Use it to draft, schedule, publish, and track work across supported social networks from one workspace.",
        "Use its HTTP API, CLI, or MCP server when software or an AI assistant needs scoped access to the same publishing system.",
        "Use the complete open-source service when you need to run the application on infrastructure you control.",
      ],
      whenNotToUse: [
        "OpenPost is not a social network, public feed, social-listening service, or general search index of social posts.",
        "It does not bypass social-network approval, permissions, formats, limits, outages, or account readiness.",
        "It is not a substitute for human review of facts, rights, account selection, media, alt text, timing, or an agent's proposed change.",
      ],
      links: [
        ...marketingRouteManifest
          .filter(
            (route) =>
              route.agentRepresentation === "static" &&
              route.agentDiscovery.membership !== "unlisted",
          )
          .map((route) => ({
            title: route.path === "/" ? "OpenPost overview" : route.title,
            description: route.description,
            url: new URL(marketingMarkdownArtifact(route.path), `${marketingSiteUrl}/`).href,
            classification: route.agentDiscovery.membership,
          })),
        {
          title: "OpenPost documentation",
          description: "Read the user, self-hosting, and API documentation.",
          url: documentationMarkdownURL("/"),
          classification: "primary",
        },
      ],
      sections: [
        {
          title: "Developer and agent interfaces",
          description:
            "Choose the maintained interface that matches the client, then follow its token and workspace boundaries.",
          links: [
            {
              title: "OpenPost developer entry point",
              description: "Choose the HTTP API, CLI, or MCP server for the job.",
              url: documentationMarkdownURL("/automate"),
            },
            {
              title: "OpenAPI JSON",
              description: "Use the authoritative OpenAPI 3.1 HTTP API contract.",
              url: "https://openpo.st/docs/openapi.json",
            },
            {
              title: "OpenPost CLI",
              description: "Use a terminal, script, CI job, cron job, or deploy process.",
              url: documentationMarkdownURL("/automate/cli"),
            },
            {
              title: "OpenPost MCP server",
              description: "Connect an AI assistant with explicit read and change scopes.",
              url: documentationMarkdownURL("/mcp"),
            },
            {
              title: "Agent-assisted publishing",
              description: "Follow the human-reviewed workflow for agent-prepared publishing work.",
              url: documentationMarkdownURL("/guides/publishing"),
            },
          ],
        },
        {
          title: "Optional platforms",
          description: "Destination-specific formats, setup needs, limits, and readiness notes.",
          links: marketingRouteManifest
            .filter((entry) => entry.agentDiscovery?.section === "platforms")
            .map((entry) => ({
              title: entry.title,
              description: entry.description,
              url: marketingAgentMarkdownUrl(entry),
            })),
        },
        {
          title: "Optional browser tools",
          description:
            "Browser-only tools for preparing content. These pages describe local interactive behavior, not a public machine API.",
          links: marketingRouteManifest
            .filter((entry) => entry.agentDiscovery?.section === "tools")
            .map((entry) => ({
              title: entry.title,
              description: entry.description,
              url: marketingAgentMarkdownUrl(entry),
            })),
        },
      ],
    },
  },
  documentation: {
    surface: "documentation",
    originHeadersRequired: true,
    corpus: { title: "OpenPost Documentation Full Corpus" },
    outputDirectory: path.join(repositoryRoot, "apps/docs/out"),
    pages: docsSocialEntries
      .filter((entry) => entry.agentRepresentation.membership === "ordinary")
      .map((entry) => ({
        sourcePath: path.join(repositoryRoot, "apps/docs/content/docs", entry.page),
        discoveryHTMLPath: path.join(
          repositoryRoot,
          "apps/docs/out",
          documentationHTMLArtifact(entry.page),
        ),
        outputPath: documentationMarkdownArtifact(entry.page),
        page: entry.page,
        route: entry.route,
        catalog: entry,
        canonical: entry.canonical,
        title: entry.socialTitle,
        description: entry.description,
      })),
    knownCanonicalURLs: [
      ...docsSocialEntries.map((entry) => entry.canonical),
      ...marketingRouteManifest.map((entry) => entry.canonical),
      "https://openpo.st/docs/openapi.json",
      // Generated by public-agent-discovery during the marketing build and linked from the CLI guide.
      "https://openpo.st/.well-known/agent-skills/openpost-cli.tar.gz",
    ],
    knownCanonicalPrefixes: ["https://openpo.st/docs/api-reference/"],
    knownArtifactURLs: [
      "https://openpo.st/index.md",
      "https://openpo.st/docs/openapi.json",
      "https://openpo.st/docs/llms-full.txt",
    ],
    fragmentSources: docsSocialEntries.map((entry) => ({
      canonical: entry.canonical,
      sourcePath: path.join(repositoryRoot, "apps/docs/out", documentationHTMLArtifact(entry.page)),
    })),
    discovery: {
      title: "OpenPost Documentation",
      description:
        "Guides to publishing, image and video editing, automation, self-hosting, and the OpenPost API.",
      whenToUse: [
        "Use the user guide for work in the OpenPost web or mobile app.",
        "Use the Video Editor and Image Editor guides for browser editing, export, and publishing workflows.",
        "Use the Automate and AI assistants guides for the SDK, HTTP API, CLI, n8n, skills, and MCP.",
        "Use the API reference and authoritative OpenAPI JSON contract for automation and agent access.",
        "Use the self-hosting guide to install, configure, back up, and upgrade an OpenPost instance.",
      ],
      whenNotToUse: [
        "Do not treat documentation as proof that a social provider or exact account can publish a format today; check current readiness and run the documented live test.",
        "Do not use public docs to infer private workspace data, tokens, connected accounts, drafts, schedules, or publishing results.",
      ],
      links: [
        ...docsSocialEntries
          .filter(
            (entry) => entry.page === "index.mdx" && entry.agentDiscovery.membership === "primary",
          )
          .map((entry) => ({
            title: "OpenPost documentation home",
            description: entry.description,
            url: new URL(documentationMarkdownArtifact(entry.page), `${docsSiteUrl}/`).href,
            classification: entry.agentDiscovery.membership,
          })),
        {
          title: "OpenPost product overview",
          description: "See the public product overview and Hosted service path.",
          url: "https://openpo.st/index.md",
          classification: "optional",
        },
        {
          title: "OpenPost documentation full corpus",
          description:
            "Read the selected public documentation as one bounded OpenPost convenience artifact.",
          url: "https://openpo.st/docs/llms-full.txt",
          classification: "optional",
        },
      ],
      sections: documentationDiscoverySections.map(([key, title, description]) => ({
        title,
        description,
        links: [
          ...docsSocialEntries
            .filter(
              (entry) =>
                entry.agentDiscovery.membership === "primary" &&
                entry.agentDiscovery.section === key,
            )
            .map((entry) => ({
              title: entry.socialTitle,
              description: entry.description,
              url: new URL(documentationMarkdownArtifact(entry.page), `${docsSiteUrl}/`).href,
            })),
          ...(key === "api"
            ? [
                {
                  title: "OpenAPI JSON",
                  description: "Use the authoritative machine-readable HTTP API contract.",
                  url: "https://openpo.st/docs/openapi.json",
                },
              ]
            : []),
        ],
      })),
    },
  },
};

async function main() {
  const surface = process.argv[2] === "--surface" ? process.argv[3] : undefined;
  if (!surface || !(surface in productionProjections)) {
    throw new Error(
      "Usage: bun scripts/generate-agent-surfaces.mjs --surface marketing|documentation",
    );
  }
  const projection = productionProjections[surface];
  if (surface === "documentation") {
    const sitemap = await readFile(path.join(projection.outputDirectory, "sitemap.xml"), "utf8");
    projection.knownCanonicalURLs = [
      ...projection.knownCanonicalURLs,
      ...[...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((match) => match[1]),
    ];
  }
  if (surface === "marketing") {
    const directory = path.join(projection.outputDirectory, "changelog-clips");
    for (const file of await readdir(directory)) {
      if (!/^[a-z0-9]+(?:-[a-z0-9]+)*\.mp4$/.test(file)) continue;
      await access(path.join(directory, file.replace(/\.mp4$/, ".webp")));
      projection.knownCanonicalURLs.push(
        new URL("/changelog-clips/" + file, marketingSiteUrl).href,
      );
    }
  }
  await generateAgentSurface(projection);
  if (surface === "marketing") {
    await generateMarketingDiscoveryArtifacts({
      outputDirectory: productionProjections.marketing.outputDirectory,
    });
  }
  console.log(`Generated ${surface} Agent-readable pages and llms.txt.`);
}

if (import.meta.main) await main();
