import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { referencedMessageKeys } from "./i18n-source-usage.mjs";
import { readCatalogs, translationCoverage } from "./translation-coverage.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const paraglideDirectory = path.join(root, "apps/web", "src", "lib", "paraglide");
const sourceFilePattern = /\.(?:js|svelte|ts)$/;
const readConcurrency = 64;

async function sourceFiles(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = [];
  const subdirectories = [];
  for (const entry of entries) {
    const entryPath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      if (entryPath !== paraglideDirectory) subdirectories.push(entryPath);
    } else if (sourceFilePattern.test(entry.name)) {
      files.push(entryPath);
    }
  }
  if (subdirectories.length > 0) {
    const nested = await Promise.all(subdirectories.map(sourceFiles));
    for (const group of nested) files.push(...group);
  }
  return files;
}

const [{ baseLocale, catalogs }, distinctMessagesRaw, webSourceFiles] = await Promise.all([
  readCatalogs(root),
  readFile(path.join(root, "config", "i18n-distinct-messages.json"), "utf8"),
  sourceFiles(path.join(root, "apps/web", "src")),
]);
const locales = [...catalogs.keys()];

const referenceLocale = baseLocale;
const referenceCatalog = catalogs.get(referenceLocale);
const referenceKeys = new Set(Object.keys(referenceCatalog));
const referenceKeyList = [...referenceKeys];
const unchangedThemeMessages = new Set([
  // Product name. Its surrounding copy is localized where context is needed.
  "theme_library_workshop",
]);
let failed = false;

function placeholders(message) {
  if (!message.includes("{")) return [];
  return [
    ...new Set([...message.matchAll(/\{([A-Za-z][\w]*)\b[^}]*\}/g)].map((match) => match[1])),
  ].sort();
}

function sameList(left, right) {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function isSingleWord(message) {
  return /^[\p{L}\p{N}]+(?:[-/][\p{L}\p{N}]+)*$/u.test(message.trim());
}

function translationArtifact(message) {
  if (/\bPLCE\d+\b|プレース\d+/i.test(message)) return "placeholder stand-in";
  if (/^(?:译|翻译)[：:]|^(?:translation|translated)[：:]/i.test(message)) {
    return "translation marker";
  }
  return null;
}

// Type checking rejects calls to missing messages. Unused ones would only grow
// every locale catalog and the generated message modules.
const usedKeys = new Set();
let fileIndex = 0;
await Promise.all(
  Array.from({ length: Math.min(readConcurrency, webSourceFiles.length) }, async () => {
    while (fileIndex < webSourceFiles.length) {
      const sourcePath = webSourceFiles[fileIndex++];
      const source = await readFile(sourcePath, "utf8");
      for (const key of referencedMessageKeys(source)) usedKeys.add(key);
    }
  }),
);
const unusedKeys = referenceKeyList.filter((key) => !key.startsWith("$") && !usedKeys.has(key));
if (unusedKeys.length > 0) {
  failed = true;
  console.error(
    `${referenceLocale}.json has messages no frontend source uses; remove them from every locale:`,
  );
  console.error(`  ${unusedKeys.sort().join(", ")}`);
}

// One English text has one message, so each phrase is translated once. Keys
// that share English but need different translations (homonyms, grammatical
// agreement) are listed in config/i18n-distinct-messages.json.
const distinctMessages = JSON.parse(distinctMessagesRaw);
const keysByText = new Map();
for (const key of referenceKeyList) {
  if (key.startsWith("$")) continue;
  const text = referenceCatalog[key];
  let list = keysByText.get(text);
  if (!list) {
    list = [];
    keysByText.set(text, list);
  }
  list.push(key);
}
const duplicateMessages = [...keysByText].filter(
  ([text, keys]) => keys.length > 1 && !keys.every((key) => distinctMessages[text]?.includes(key)),
);
if (duplicateMessages.length > 0) {
  failed = true;
  console.error(
    `${referenceLocale}.json repeats English text. Reuse the existing message, or list keys that need different translations in config/i18n-distinct-messages.json:`,
  );
  for (const [text, keys] of duplicateMessages)
    console.error(`  ${JSON.stringify(text)}: ${keys.join(", ")}`);
}
const staleDistinct = Object.entries(distinctMessages).flatMap(([text, keys]) =>
  keys.filter((key) => referenceCatalog[key] !== text || keysByText.get(text).length < 2),
);
if (staleDistinct.length > 0) {
  failed = true;
  console.error(
    `config/i18n-distinct-messages.json lists keys that no longer share that English text:`,
  );
  console.error(`  ${staleDistinct.join(", ")}`);
}

const referencePlaceholders = new Map(
  referenceKeyList.map((key) => [key, placeholders(referenceCatalog[key])]),
);
const themeKeys = referenceKeyList.filter((key) => key.startsWith("theme_"));
const singleWordThemeKeys = new Set(themeKeys.filter((key) => isSingleWord(referenceCatalog[key])));
const unchangedThemeLimit = Math.max(12, Math.floor(themeKeys.length / 10));

for (const locale of locales) {
  if (locale === referenceLocale) continue;
  const catalog = catalogs.get(locale);
  const keys = new Set(Object.keys(catalog));
  // Missing messages fall back to English at runtime, so new copy may land in
  // en.json alone. Messages English no longer has are stale and must go.
  const extra = [...keys].filter((key) => !referenceKeys.has(key)).sort();
  if (extra.length > 0) {
    failed = true;
    console.error(`${locale}.json has messages ${referenceLocale}.json no longer has:`);
    console.error(`  ${extra.join(", ")}`);
  }

  const placeholderMismatches = [];
  const invalidMessages = [];
  for (const key of referenceKeyList) {
    if (!keys.has(key)) continue;
    const message = catalog[key];
    const expectedPlaceholders = referencePlaceholders.get(key);
    const actualPlaceholders = typeof message === "string" ? placeholders(message) : [];
    if (!sameList(expectedPlaceholders, actualPlaceholders)) {
      placeholderMismatches.push([key, expectedPlaceholders, actualPlaceholders]);
    }
    if (typeof message !== "string" || message.trim().length === 0) {
      invalidMessages.push([key, "empty or non-string message"]);
    } else {
      const artifact = translationArtifact(message);
      if (artifact) invalidMessages.push([key, artifact]);
    }
  }

  if (placeholderMismatches.length > 0) {
    failed = true;
    console.error(`${locale}.json changes placeholders used by ${referenceLocale}.json:`);
    for (const [key, expected, found] of placeholderMismatches) {
      console.error(`  ${key}: expected {${expected.join(", ")}}, found {${found.join(", ")}}`);
    }
  }

  if (invalidMessages.length > 0) {
    failed = true;
    console.error(`${locale}.json contains invalid translation artifacts:`);
    for (const [key, reason] of invalidMessages) console.error(`  ${key}: ${reason}`);
  }

  const unchangedThemeKeys = themeKeys.filter(
    (key) => !unchangedThemeMessages.has(key) && catalog[key] === referenceCatalog[key],
  );
  const untranslatedThemeMessages = unchangedThemeKeys.filter(
    (key) => !singleWordThemeKeys.has(key),
  );
  if (untranslatedThemeMessages.length > 0) {
    failed = true;
    console.error(`${locale}.json leaves multiword theme messages in English:`);
    console.error(`  ${untranslatedThemeMessages.join(", ")}`);
  }

  if (unchangedThemeKeys.length > unchangedThemeLimit) {
    failed = true;
    console.error(
      `${locale}.json leaves ${unchangedThemeKeys.length} theme messages in English; the limit is ${unchangedThemeLimit}.`,
    );
  }

  if (!catalog.common_language || catalog.common_language === referenceCatalog.common_language) {
    failed = true;
    console.error(`${locale}.json must localize common_language for the locale picker.`);
  }
}

if (failed) process.exit(1);
const coverage = translationCoverage(catalogs, referenceLocale);
const perLocale = coverage.locales
  .map(({ locale, translated, total }) => `${locale} ${Math.floor((translated / total) * 100)}%`)
  .join(", ");
console.log(
  `Translation catalogs are consistent (${referenceKeys.size} messages, ${coverage.percent}% translated: ${perLocale}).`,
);
