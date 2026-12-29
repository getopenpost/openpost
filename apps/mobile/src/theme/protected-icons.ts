export const NATIVE_PROTECTED_ICON_ROLES = [
  "camera",
  "download",
  "error",
  "gallery",
  "image",
  "info",
  "loading",
  "pause",
  "play",
  "success",
  "upload",
  "video",
  "warning",
] as const;
export type NativeProtectedIconRole = (typeof NATIVE_PROTECTED_ICON_ROLES)[number];

export interface NativeProtectedIconGlyph {
  readonly viewBox: string;
  readonly body: string;
  readonly sourceGlyphId: string;
}

const PROTECTED_GLYPHS: Readonly<Record<NativeProtectedIconRole, NativeProtectedIconGlyph>> = {
  camera: {
    sourceGlyphId: "camera",
    viewBox: "0 0 24 24",
    body: '<g fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2"><path d="M13.997 4a2 2 0 0 1 1.76 1.05l.486.9A2 2 0 0 0 18.003 7H20a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2h1.997a2 2 0 0 0 1.759-1.048l.489-.904A2 2 0 0 1 10.004 4z"/><circle cx="12" cy="13" r="3"/></g>',
  },
  download: {
    sourceGlyphId: "download",
    viewBox: "0 0 24 24",
    body: '<g fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2"><path d="M12 15V3"/><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m7 10 5 5 5-5"/></g>',
  },
  error: {
    sourceGlyphId: "octagon-x",
    viewBox: "0 0 24 24",
    body: '<g fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2"><path d="m15 9-6 6"/><path d="M2.586 16.726A2 2 0 0 1 2 15.312V8.688a2 2 0 0 1 .586-1.414l4.688-4.688A2 2 0 0 1 8.688 2h6.624a2 2 0 0 1 1.414.586l4.688 4.688A2 2 0 0 1 22 8.688v6.624a2 2 0 0 1-.586 1.414l-4.688 4.688a2 2 0 0 1-1.414.586H8.688a2 2 0 0 1-1.414-.586z"/><path d="m9 9 6 6"/></g>',
  },
  gallery: {
    sourceGlyphId: "images",
    viewBox: "0 0 24 24",
    body: '<g fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2"><path d="m22 11-1.296-1.296a2.4 2.4 0 0 0-3.408 0L11 16"/><path d="M4 8a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2"/><circle cx="13" cy="7" r="1" fill="currentColor"/><rect x="8" y="2" width="14" height="14" rx="2"/></g>',
  },
  image: {
    sourceGlyphId: "image",
    viewBox: "0 0 24 24",
    body: '<g fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2"><rect width="18" height="18" x="3" y="3" rx="2" ry="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21"/></g>',
  },
  info: {
    sourceGlyphId: "info",
    viewBox: "0 0 24 24",
    body: '<g fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2"><circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/></g>',
  },
  loading: {
    sourceGlyphId: "loader-circle",
    viewBox: "0 0 24 24",
    body: '<path fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M21 12a9 9 0 1 1-6.219-8.56"/>',
  },
  pause: {
    sourceGlyphId: "pause",
    viewBox: "0 0 24 24",
    body: '<g fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2"><rect x="14" y="3" width="5" height="18" rx="1"/><rect x="5" y="3" width="5" height="18" rx="1"/></g>',
  },
  play: {
    sourceGlyphId: "play",
    viewBox: "0 0 24 24",
    body: '<path fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M5 5a2 2 0 0 1 3.008-1.728l11.997 6.998a2 2 0 0 1 .003 3.458l-12 7A2 2 0 0 1 5 19z"/>',
  },
  success: {
    sourceGlyphId: "circle-check",
    viewBox: "0 0 24 24",
    body: '<g fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2"><circle cx="12" cy="12" r="10"/><path d="m9 12 2 2 4-4"/></g>',
  },
  upload: {
    sourceGlyphId: "upload",
    viewBox: "0 0 24 24",
    body: '<g fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2"><path d="M12 3v12"/><path d="m17 8-5-5-5 5"/><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/></g>',
  },
  video: {
    sourceGlyphId: "video",
    viewBox: "0 0 24 24",
    body: '<g fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2"><path d="m16 13 5.223 3.482a.5.5 0 0 0 .777-.416V7.87a.5.5 0 0 0-.752-.432L16 10.5"/><rect x="2" y="6" width="14" height="12" rx="2"/></g>',
  },
  warning: {
    sourceGlyphId: "triangle-alert",
    viewBox: "0 0 24 24",
    body: '<g fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2"><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"/><path d="M12 9v4"/><path d="M12 17h.01"/></g>',
  },
};

export function resolveNativeProtectedIcon(
  role: NativeProtectedIconRole,
): NativeProtectedIconGlyph {
  return PROTECTED_GLYPHS[role];
}
