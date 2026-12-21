const messageImportNeedle = "#lib/paraglide/messages.js";
const messageImportPattern =
  /import\s*(?:\{[^}]*\bm\b[^}]*\}|\*\s*as\s+m)\s*from\s*["']#lib\/paraglide\/messages\.js["']/;
const messageKeyPattern = /\bm(?:\.([A-Za-z][A-Za-z0-9_]*)|\[(["'])([^"']+)\2\])/g;

/**
 * Message keys a source file references through the Paraglide `m` namespace:
 * calls, passed function references and bracket lookups. Files without the
 * messages import reference none.
 */
export function referencedMessageKeys(source) {
  if (!source.includes(messageImportNeedle) || !messageImportPattern.test(source)) return [];
  const keys = new Set();
  messageKeyPattern.lastIndex = 0;
  let match;
  while ((match = messageKeyPattern.exec(source)) !== null) {
    keys.add(match[1] ?? match[3]);
  }
  return [...keys].sort();
}
