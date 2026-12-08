/**
 * Callout titles, shared by the MDX `Callout` component and the agent Markdown
 * renderer in scripts/generate-agent-surfaces.mjs.
 */
export const calloutLabels = /** @type {const} */ ({
  note: "Note",
  tip: "Tip",
  warning: "Warning",
  todo: "This page is being written",
});

/** Fumadocs callout names, so pasted examples keep working. */
export const calloutAliases = /** @type {const} */ ({
  info: "note",
  idea: "tip",
  warn: "warning",
  error: "warning",
});
