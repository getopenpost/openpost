import { readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { sourceFiles } from "./check-query-shared.mjs";

const sourceRoots = ["apps/web", "apps/marketing"];
const nativeControlPattern = /<(input|select|textarea)\b/gu;
const primitiveImplementations = new Set([
  "packages/ui/src/lib/components/input/input.svelte",
  "packages/ui/src/lib/components/textarea/textarea.svelte",
  // The shadcn-svelte calendar keeps a transparent native select behind its
  // styled month and year captions for mobile-picker and form semantics.
  "packages/ui/src/lib/components/calendar/calendar-month-select.svelte",
  "packages/ui/src/lib/components/calendar/calendar-year-select.svelte",
]);

const svelteExtensions = new Set([".svelte"]);
const nativeControlTestPattern = /<(?:input|select|textarea)\b/u;
const skippedDirectories = ["node_modules", ".svelte-kit", "build", "dist", "static", "paraglide"];

function svelteFiles(directory, filesCache) {
  if (filesCache?.has(directory)) return filesCache.get(directory);
  const files = sourceFiles(directory, {
    extensions: svelteExtensions,
    skipDirectoryNames: skippedDirectories,
  });
  filesCache?.set(directory, files);
  return files;
}

function readCachedSource(file, sourceCache) {
  if (sourceCache?.has(file)) return sourceCache.get(file);
  const source = readFileSync(file, "utf8");
  sourceCache?.set(file, source);
  return source;
}

function lineAt(source, index) {
  let line = 1;
  let pos = -1;
  while ((pos = source.indexOf("\n", pos + 1)) !== -1 && pos < index) {
    line += 1;
  }
  return line;
}

export function findNativeFormControlViolations(repoRoot, caches) {
  const violations = [];
  for (const sourceRoot of sourceRoots) {
    const root = resolve(repoRoot, sourceRoot);
    for (const file of svelteFiles(root, caches?.files)) {
      const repoPath = relative(repoRoot, file).replaceAll("\\", "/");
      if (primitiveImplementations.has(repoPath)) continue;
      const source = readCachedSource(file, caches?.sources);
      if (!nativeControlTestPattern.test(source)) continue;
      for (const match of source.matchAll(nativeControlPattern)) {
        violations.push({
          file: repoPath,
          line: lineAt(source, match.index),
          control: match[1],
        });
      }
    }
  }
  return violations;
}

// Physical Tailwind direction utilities do not mirror for Arabic. Centering
// with left-1/2 plus a translate stays physical because it is symmetric.
const value = String.raw`(?:\d+(?:\.\d+)?|px|auto|full|\d+/\d+|\[[^\]\s"'\x60]+\]|\([^)\s"'\x60]+\))`;
const radius = String.raw`(?:none|xs|sm|md|lg|xl|2xl|3xl|4xl|full|\[[^\]\s"'\x60]+\]|\([^)\s"'\x60]+\))`;
const before = String.raw`(?<=^|[\s"'\x60:!{(,])`;
const after = String.raw`(?=$|[\s"'\x60}),!=])`;
const physicalDirectionPattern = new RegExp(
  [
    String.raw`-?(?:scroll-)?[mp][lr]-${value}`,
    String.raw`-?(?:left|right)-(?!1/2${after})${value}`,
    String.raw`border-[lr](?:-[\w\[\]#%./()-]+)?`,
    String.raw`rounded-(?:[tb])?[lr](?:-${radius})?`,
    String.raw`(?:text|float)-(?:left|right)`,
  ]
    .map((token) => `${before}${token}${after}`)
    .join("|"),
  "gu",
);
const directionRoots = ["apps/web/src", "packages/ui/src", "packages/social-preview/src"];

export function findPhysicalDirectionClasses(repoRoot, caches) {
  const violations = [];
  for (const sourceRoot of directionRoots) {
    for (const file of svelteFiles(resolve(repoRoot, sourceRoot), caches?.files)) {
      if (/\.(?:test|spec)\./u.test(file)) continue;
      const rawSource = readCachedSource(file, caches?.sources);
      const source = rawSource.includes("<style")
        ? rawSource.replace(/<style[\s\S]*?<\/style>/gu, (block) => block.replace(/[^\n]/gu, " "))
        : rawSource;
      for (const match of source.matchAll(physicalDirectionPattern)) {
        violations.push({
          file: relative(repoRoot, file).replaceAll("\\", "/"),
          line: lineAt(source, match.index),
          token: match[0],
        });
      }
    }
  }
  return violations;
}

// ThemeIcon mirrors arrow-like roles itself (svg[data-mirror-rtl] in packages/ui style.css);
// a second flip on the call site cancels it, so arrows point backwards in Arabic.
const iconFlipPattern = /<ThemeIcon\b[^>]*?\brtl:(?:-scale-x-100|rotate-180|scale-x-\[-1\])/gu;

export function findDoubleMirroredIcons(repoRoot, caches) {
  const violations = [];
  for (const sourceRoot of directionRoots) {
    for (const file of svelteFiles(resolve(repoRoot, sourceRoot), caches?.files)) {
      if (/\.(?:test|spec)\./u.test(file)) continue;
      const source = readCachedSource(file, caches?.sources);
      if (!source.includes("ThemeIcon")) continue;
      for (const match of source.matchAll(iconFlipPattern)) {
        violations.push({
          file: relative(repoRoot, file).replaceAll("\\", "/"),
          line: lineAt(source, match.index),
        });
      }
    }
  }
  return violations;
}

// A button's own height wins over `h-auto` on touch screens, so stacked text spills out of it.
// `multiline` frees the height everywhere. Link buttons sit in a line of text.
const buttonTagPattern = /<Button\b(?:[^<>{}]|\{(?:[^{}]|\{[^{}]*\})*\})*>/gu;

export function findClippedButtons(repoRoot, caches) {
  const violations = [];
  for (const sourceRoot of [...directionRoots, "apps/marketing/src", "apps/ui-site/src"]) {
    for (const file of svelteFiles(resolve(repoRoot, sourceRoot), caches?.files)) {
      const source = readCachedSource(file, caches?.sources);
      for (const match of source.matchAll(buttonTagPattern)) {
        const [tag] = match;
        if (!/\b(?:h-auto|whitespace-normal)\b/u.test(tag)) continue;
        if (/\bmultiline\b|variant="link"/u.test(tag)) continue;
        violations.push({
          file: relative(repoRoot, file).replaceAll("\\", "/"),
          line: lineAt(source, match.index),
        });
      }
    }
  }
  return violations;
}

function main() {
  const repoRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));
  const caches = { files: new Map(), sources: new Map() };
  const violations = findNativeFormControlViolations(repoRoot, caches);
  const nativeTextViolations = [];
  for (const file of sourceFiles(resolve(repoRoot, "apps/mobile/src/app"), {
    extensions: new Set([".tsx"]),
    skipDirectoryNames: ["node_modules"],
  })) {
    const source = readFileSync(file, "utf8");
    if (!source.includes("react-native")) continue;
    for (const match of source.matchAll(/import\s*\{([^}]+)\}\s*from\s*["']react-native["']/gu)) {
      if (match[1].split(",").some((name) => /^Text(?:\s+as\s+\w+)?$/u.test(name.trim()))) {
        nativeTextViolations.push(relative(repoRoot, file));
      }
    }
  }
  const directionViolations = findPhysicalDirectionClasses(repoRoot, caches);
  for (const violation of findDoubleMirroredIcons(repoRoot, caches)) {
    directionViolations.push(violation);
    process.stderr.write(
      `- ${violation.file}:${violation.line} ThemeIcon already mirrors arrow roles in right-to-left languages; remove the rtl: flip\n`,
    );
  }
  for (const violation of directionViolations.filter((entry) => entry.token)) {
    process.stderr.write(
      `- ${violation.file}:${violation.line} ${violation.token} does not mirror for right-to-left languages; use the logical utility (ms, me, ps, pe, start, end, text-start, border-s, rounded-s)\n`,
    );
  }
  const clippedButtons = findClippedButtons(repoRoot, caches);
  for (const violation of clippedButtons) {
    process.stderr.write(
      `- ${violation.file}:${violation.line} a Button that wraps needs multiline, not h-auto or whitespace-normal\n`,
    );
  }
  if (directionViolations.length > 0 || clippedButtons.length > 0) process.exitCode = 1;
  if (
    directionViolations.length + clippedButtons.length > 0 &&
    violations.length === 0 &&
    nativeTextViolations.length === 0
  )
    return;
  if (violations.length === 0 && nativeTextViolations.length === 0) {
    process.stdout.write(
      "ui-consistency: shared form primitives, native text and logical direction utilities cover page controls\n",
    );
    return;
  }

  process.stderr.write(
    "ui-consistency: use the shared Shadcn-svelte Input, Textarea, Select/AppSelect, Checkbox, RadioGroup, Slider, or Switch primitive:\n",
  );
  for (const violation of violations) {
    process.stderr.write(`- ${violation.file}:${violation.line} native <${violation.control}>\n`);
  }
  for (const file of nativeTextViolations) {
    process.stderr.write(
      `- ${file} use NativeText for Dynamic Type instead of react-native Text\n`,
    );
  }
  process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
