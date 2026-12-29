import { loadBundledFontStylesheet } from '#lib/themes/bundled-fonts.ts';
import type { FabricModule } from './fabric-types';
import { imageEditorTextFontFamily, loadImageEditorTextFont } from './fonts';
import type { ImageEditorTextValue } from './types';

/**
 * Web fonts load only when something uses them. Fabric measures and caches glyph widths on first
 * use, so a text box measured before its font arrives wraps with fallback widths and then draws
 * wider than its box. Load the face first and drop widths cached without it.
 */
export class TextFontLoader {
	private readonly ready = new Set<string>();

	constructor(private readonly fabric: Pick<FabricModule, 'cache'>) {}

	/** False when the layer's own font file could not be loaded. */
	async load(text: ImageEditorTextValue, signal: AbortSignal): Promise<boolean> {
		let found = true;
		try {
			await loadImageEditorTextFont(text, undefined, signal);
		} catch {
			found = false;
		}
		if (!signal.aborted) await this.loadFace(text);
		return found;
	}

	private async loadFace(text: ImageEditorTextValue): Promise<void> {
		const { fonts } = document;
		if (!fonts) return;
		const family = imageEditorTextFontFamily(text);
		if (!text.font_asset_id) {
			await loadBundledFontStylesheet(family).catch(() => undefined);
		}
		const face = `${text.font_style ?? 'normal'} ${text.font_weight} 16px "${family}"`;
		if (this.ready.has(face)) return;
		try {
			if (!fonts.check(face)) {
				await fonts.load(face);
				this.fabric.cache.clearFontCache(family);
			}
			this.ready.add(face);
		} catch {
			// The browser draws its fallback font, as it would for any page.
		}
	}
}
