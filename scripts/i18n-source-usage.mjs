const messageImportPattern =
  /import\s*(?:\{[^}]*\bm\b[^}]*\}|\*\s*as\s+m)\s*from\s*["']#lib\/paraglide\/messages\.js["']/;

/**
 * Message keys a source file references through the Paraglide `m` namespace:
 * calls, passed function references and bracket lookups. Files without the
 * messages import reference none.
 */
export function referencedMessageKeys(source) {
  if (!messageImportPattern.test(source)) return [];
  return [
    ...new Set(
      [...source.matchAll(/\bm(?:\.([A-Za-z][A-Za-z0-9_]*)|\[(["'])([^"']+)\2\])/g)].map(
        (match) => match[1] ?? match[3],
      ),
    ),
  ].sort();
}
