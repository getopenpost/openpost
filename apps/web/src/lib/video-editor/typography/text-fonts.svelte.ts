/**
 * Web fonts for canvas text. A canvas never asks the browser to load a CSS font, so a caption or
 * title drawn right after a project opens would use the fallback font, measure differently and
 * clip. Painters request their fonts here and repaint when `textFontRevision` changes; export
 * awaits `loadTextFonts` before its first frame, so preview and output match.
 */
import type { TimelineItem } from '../project/types';
import { resolveSpanStyles, type TextStyleInput } from './text-style';

let revision = $state(0);
const requested = new Set<string>();
let listening = false;

function fontSet(): FontFaceSet | undefined {
	// SAFETY: WorkerGlobalScope exposes fonts as FontFaceSet; windows use document.fonts.
	return globalThis.document?.fonts ?? (globalThis as { fonts?: FontFaceSet }).fonts;
}

/** Every CSS font a text or caption item draws with. */
function fontSpecs(item: TextStyleInput): string[] {
	const base = resolveSpanStyles({ ...item, text: 'A', textSpans: undefined });
	const spans = item.textSpans?.length ? resolveSpanStyles(item) : [];
	return [...new Set([...base, ...spans].map((style) => style.cssFont))];
}

/** Changes when a font a painter may use finishes loading. Reactive. */
export function textFontRevision(): number {
	return revision;
}

/** Start loading the item's fonts; `textFontRevision` changes once they are ready. */
export function requestTextFonts(item: TextStyleInput): void {
	const fonts = fontSet();
	if (!fonts) return;
	if (!listening) {
		listening = true;
		fonts.addEventListener('loadingdone', () => revision++);
	}
	for (const spec of fontSpecs(item)) {
		// One request per face; the size does not change which file loads.
		const key = spec.replace(/ [\d.]+px /, ' ');
		if (requested.has(key)) continue;
		requested.add(key);
		if (fonts.check(spec)) continue;
		void fonts.load(spec).then(
			(faces) => {
				if (faces.length) revision++;
			},
			() => {}
		);
	}
}

/** Load every font the items draw with. A font that fails to load falls back, as in preview. */
export async function loadTextFonts(items: readonly TimelineItem[]): Promise<void> {
	const fonts = fontSet();
	if (!fonts) return;
	const specs = new Set(
		items
			.filter((item) => item.type === 'text' || item.type === 'subtitle')
			.flatMap((item) => fontSpecs(item))
	);
	await Promise.all([...specs].map((spec) => fonts.load(spec).catch(() => [])));
}
