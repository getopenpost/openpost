/**
 * The browsers our built style sheets are written for. Vite's own list starts before `:dir()` and
 * writes a list of languages in its place. That list ignores `dir`, so a left-to-right area of an
 * Arabic page, such as a timeline, would be mirrored with the rest.
 */
export const cssTarget = ["chrome120", "edge120", "firefox121", "safari16.4", "ios16.4"];
