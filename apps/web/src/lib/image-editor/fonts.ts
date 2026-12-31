import { SvelteMap } from 'svelte/reactivity';
import { abortable } from '#lib/abortable.ts';
import { openPostDesignFonts, type OpenPostDesignFont } from '#lib/design-fonts.ts';
import { editorFontAssetFamily } from '#lib/editor-font-identity.ts';
import {
	hasRegisteredEditorBrandFont,
	loadEditorFontAsset,
	type EditorBrandFont
} from '#lib/editor-fonts.ts';
import { getAuthenticatedMediaURL } from '#lib/media-url.ts';
import { m } from '#lib/paraglide/messages.js';
import type { ImageEditorTextValue } from './types';

export type ImageEditorFontCategory = 'sans' | 'serif' | 'mono' | 'brand';

function shortFontCategory(category: OpenPostDesignFont['category']): 'sans' | 'serif' | 'mono' {
	if (category === 'Serif') return 'serif';
	if (category === 'Monospace') return 'mono';
	return 'sans';
}

/**
 * Lists the fonts usable in the Image Editor from the same sources as the font
 * picker: the Workspace brand kit fonts plus the bundled openPostDesignFonts.
 */
/** Font names an agent can use, brand fonts first. */
export interface AvailableFonts {
	brand: string[];
	bundled: string[];
}

export function availableImageEditorFonts(
	brandFonts: readonly EditorBrandFont[],
	filter: { query?: string; category?: ImageEditorFontCategory } = {}
): AvailableFonts {
	const needle = filter.query?.trim().toLowerCase() ?? '';
	const category = filter.category;

	const groupedBrand = new Map<string, Set<string>>();
	if (!category || category === 'brand') {
		for (const font of brandFonts) {
			const faces = groupedBrand.get(font.family) ?? new Set<string>();
			faces.add(font.style === 'italic' ? `${font.weight} italic` : String(font.weight));
			groupedBrand.set(font.family, faces);
		}
	}
	const brand = [...groupedBrand.entries()]
		.filter(
			([family]) => !needle || family.toLowerCase().includes(needle) || 'brand'.includes(needle)
		)
		.map(([family, faces]) => {
			const sorted = [...faces].sort((a, b) => Number.parseInt(a, 10) - Number.parseInt(b, 10));
			return `${family} (${sorted.join(', ')})`;
		});

	const bundled =
		category === 'brand'
			? []
			: openPostDesignFonts
					.filter((font) => {
						const kind = shortFontCategory(font.category);
						if (category && kind !== category) return false;
						if (!needle) return true;
						if (needle === 'sans serif' || needle === 'sans-serif') return kind === 'sans';
						return (
							font.label.toLowerCase().includes(needle) ||
							font.family.toLowerCase().includes(needle) ||
							kind.includes(needle)
						);
					})
					.map((font) => `${font.label} (${shortFontCategory(font.category)})`);

	return { brand, bundled };
}

export {
	loadEditorBrandFonts as loadImageEditorBrandFonts,
	loadEditorBrandFontsWithReport as loadImageEditorBrandFontsWithReport
} from '#lib/editor-fonts.ts';

// Notify inspectors when asynchronous registration changes the browser's FontFaceSet.
const registrations = new SvelteMap<string, number>();
const inFlightFontLoads = new Map<string, Promise<void>>();

export function imageEditorTextFontFamily(
	text: Pick<ImageEditorTextValue, 'font_family' | 'font_asset_id'>
): string {
	return text.font_asset_id
		? editorFontAssetFamily(text.font_family, text.font_asset_id)
		: text.font_family;
}

export function hasRegisteredImageEditorTextFont(text: ImageEditorTextValue): boolean {
	const family = imageEditorTextFontFamily(text);
	void registrations.get(family);
	return hasRegisteredEditorBrandFont(
		{
			id: text.font_asset_id ?? '',
			media_id: text.font_asset_id ?? '',
			family,
			weight: text.font_weight,
			style: text.font_style ?? 'normal'
		},
		globalThis.document?.fonts ?? []
	);
}

export async function loadImageEditorTextFont(
	text: ImageEditorTextValue,
	blob?: Blob,
	signal?: AbortSignal
): Promise<void> {
	signal?.throwIfAborted();
	if (!text.font_asset_id || hasRegisteredImageEditorTextFont(text)) return;
	const assetID = text.font_asset_id;
	const style = text.font_style ?? 'normal';
	const key = `${assetID}:${text.font_family}:${text.font_weight}:${style}`;
	let pending = blob ? undefined : inFlightFontLoads.get(key);
	if (!pending) {
		pending = (async () => {
			let fontBlob = blob;
			if (!fontBlob) {
				const response = await fetch(
					getAuthenticatedMediaURL(`/media/${encodeURIComponent(assetID)}`),
					{ credentials: 'include' }
				);
				if (!response.ok) throw new Error(m.image_editor_project_media_failed());
				fontBlob = await response.blob();
			}
			await loadEditorFontAsset({
				assetID,
				family: text.font_family,
				weight: text.font_weight,
				style,
				blob: fontBlob
			});
			const family = imageEditorTextFontFamily(text);
			registrations.set(family, (registrations.get(family) ?? 0) + 1);
		})().finally(() => {
			if (inFlightFontLoads.get(key) === pending) inFlightFontLoads.delete(key);
		});
		if (!blob) inFlightFontLoads.set(key, pending);
	}
	if (!signal) {
		await pending;
		return;
	}
	await abortable(pending, signal, () => new DOMException('Font load aborted.', 'AbortError'));
}
