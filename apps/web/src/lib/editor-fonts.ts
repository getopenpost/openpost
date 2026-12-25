import { getAuthenticatedMediaURL } from '#lib/media-url.ts';
import { editorFontAssetFamily } from '#lib/editor-font-identity.ts';

export interface EditorBrandFont {
	id: string;
	media_id: string;
	family: string;
	css_family?: string;
	/** Family persisted by the editor when preview CSS uses a runtime alias. */
	selection_family?: string;
	weight: number;
	style: 'normal' | 'italic';
}

interface EditorFontSource {
	readonly family: string;
	readonly weight: string;
	readonly style: string;
	readonly source: string | Blob;
}

// SVG images cannot inherit the document FontFaceSet, so retain each loaded face's exact source.
const registeredSources = new WeakMap<FontFace, EditorFontSource>();

/** Fonts loaded from files: those of one family, or all of them. */
export function registeredEditorFontSources(family?: string): EditorFontSource[] {
	if (!globalThis.document?.fonts) return [];
	return [...document.fonts].flatMap((face) => {
		if (family !== undefined && normalizedFamily(face.family) !== normalizedFamily(family))
			return [];
		const source = registeredSources.get(face);
		return source ? [source] : [];
	});
}

interface EditorBrandFontKit {
	fonts: EditorBrandFont[];
}

interface RegisteredFontFace {
	family: string;
	style: string;
	weight: string;
}

function normalizedFamily(value: string): string {
	return value.trim().replace(/^(['"])(.*)\1$/, '$2');
}

export function hasRegisteredEditorBrandFont(
	font: EditorBrandFont,
	faces: Iterable<RegisteredFontFace>
): boolean {
	const family = normalizedFamily(font.css_family || font.family);
	return [...faces].some(
		(face) =>
			normalizedFamily(face.family) === family &&
			face.style === font.style &&
			face.weight === String(font.weight)
	);
}

const inFlightBrandFonts = new Map<string, Promise<void>>();

async function loadEditorBrandFont(font: EditorBrandFont): Promise<void> {
	if (hasRegisteredEditorBrandFont(font, document.fonts)) return;
	const family = font.css_family || font.family;
	const key = `${font.media_id}:${family}:${font.weight}:${font.style}`;
	const existing = inFlightBrandFonts.get(key);
	if (existing) return await existing;
	const pending = (async () => {
		const source = getAuthenticatedMediaURL(`/media/${font.media_id}`);
		const face = new FontFace(family, `url("${source}")`, {
			weight: String(font.weight),
			style: font.style
		});
		await face.load();
		registeredSources.set(face, { family, weight: face.weight, style: face.style, source });
		document.fonts.add(face);
	})().finally(() => {
		if (inFlightBrandFonts.get(key) === pending) inFlightBrandFonts.delete(key);
	});
	inFlightBrandFonts.set(key, pending);
	await pending;
}

export async function loadEditorFontAsset(input: {
	assetID: string;
	family: string;
	weight?: number;
	style?: 'normal' | 'italic';
	blob: Blob;
}): Promise<void> {
	if (!globalThis.document?.fonts) return;
	const registeredFamily = editorFontAssetFamily(input.family, input.assetID);
	const font = {
		id: input.assetID,
		media_id: input.assetID,
		family: registeredFamily,
		weight: input.weight ?? 400,
		style: input.style ?? 'normal'
	} satisfies EditorBrandFont;
	if (hasRegisteredEditorBrandFont(font, document.fonts)) return;
	const face = new FontFace(registeredFamily, await input.blob.arrayBuffer(), {
		weight: String(font.weight),
		style: font.style
	});
	await face.load();
	registeredSources.set(face, {
		family: registeredFamily,
		weight: face.weight,
		style: face.style,
		source: input.blob
	});
	document.fonts.add(face);
}

export async function loadEditorBrandFonts(brand: EditorBrandFontKit): Promise<void> {
	if (!globalThis.document?.fonts) return;
	await Promise.all(brand.fonts.map((font) => loadEditorBrandFont(font)));
	await document.fonts.ready;
}

export interface EditorBrandFontLoadReport {
	loaded: string[];
	failed: Array<{ mediaID: string; message: string }>;
}

export async function loadEditorBrandFontsWithReport(
	brand: EditorBrandFontKit
): Promise<EditorBrandFontLoadReport> {
	const report: EditorBrandFontLoadReport = { loaded: [], failed: [] };
	if (!globalThis.document?.fonts) return report;
	const results = await Promise.all(
		brand.fonts.map(async (font) => {
			try {
				await loadEditorBrandFont(font);
				return { ok: true as const, mediaID: font.media_id };
			} catch (cause) {
				return {
					ok: false as const,
					mediaID: font.media_id,
					message: cause instanceof Error ? cause.message : 'Font could not be loaded.'
				};
			}
		})
	);
	for (const result of results) {
		if (result.ok) report.loaded.push(result.mediaID);
		else report.failed.push({ mediaID: result.mediaID, message: result.message });
	}
	await document.fonts.ready;
	return report;
}
