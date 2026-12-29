/**
 * Web fonts for canvas text. A canvas never asks the browser to load a CSS font, so a caption or
 * title drawn right after a project opens would use the fallback font, measure differently and
 * clip. Painters request their fonts here and repaint when `textFontRevision` changes; export
 * awaits `loadTextFonts` before its first frame, so preview and output match.
 */
import { registeredEditorFontSources } from '#lib/editor-fonts.ts';
import {
	isBundledFontStylesheetLoaded,
	loadBundledFontStylesheets
} from '#lib/themes/bundled-fonts.ts';
import type { Project, TimelineItem } from '../project/types';
import { resolveSpanStyles, TEXT_DEFAULTS, type TextStyleInput } from './text-style';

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

function itemBundledFontFamilies(item: TextStyleInput): string[] {
	const families = new Set<string>();
	const baseFamily = item.fontFamily ?? TEXT_DEFAULTS.fontFamily;
	if (!item.fontAssetId) families.add(baseFamily);
	for (const span of item.textSpans ?? []) {
		const hasAsset = Boolean(span.fontAssetId ?? (span.fontFamily ? undefined : item.fontAssetId));
		if (!hasAsset) families.add(span.fontFamily ?? baseFamily);
	}
	return [...families];
}

function projectTextItems(project: Pick<Project, 'timeline'>): TimelineItem[] {
	return [
		...(project.timeline?.items ?? []),
		...(project.timeline?.compositions ?? []).flatMap((composition) => composition.items)
	].filter((item) => item.type === 'text' || item.type === 'subtitle');
}

/** Ensure CSS `@font-face` rules exist on the main thread for every bundled font in `project`. */
export async function loadProjectBundledTextFonts(
	project: Pick<Project, 'timeline'>
): Promise<void> {
	if (!globalThis.document) return;
	const families = new Set<string>();
	for (const item of projectTextItems(project)) {
		for (const family of itemBundledFontFamilies(item)) families.add(family);
	}
	if (families.size === 0) return;
	await loadBundledFontStylesheets(families).catch(() => undefined);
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
	const pendingBundled = globalThis.document
		? itemBundledFontFamilies(item).filter((family) => !isBundledFontStylesheetLoaded(family))
		: [];
	const ensureStylesheets =
		pendingBundled.length > 0
			? loadBundledFontStylesheets(pendingBundled).catch(() => undefined)
			: null;
	for (const spec of fontSpecs(item)) {
		// One request per face; the size does not change which file loads.
		const key = spec.replace(/ [\d.]+px /, ' ');
		if (requested.has(key)) continue;
		requested.add(key);
		if (fonts.check(spec)) continue;
		const loadSpec = ensureStylesheets
			? ensureStylesheets.then(() => fonts.load(spec))
			: fonts.load(spec);
		void loadSpec.then(
			(faces) => {
				if (faces.length) revision++;
			},
			() => {}
		);
	}
}

/** Everything the item can draw. Font files are split by script, and only used ones load. */
function drawnText(item: TimelineItem): string {
	return [
		' ',
		item.text ?? '',
		...(item.textSpans ?? []).map((span) => span.text),
		...(item.cues ?? []).map((cue) => cue.text)
	].join('');
}

/**
 * Load every font the project draws with, inside nested sequences too. A font that fails to load
 * falls back, as in preview. Returns false when one did.
 */
export async function loadTextFonts(project: Pick<Project, 'timeline'>): Promise<boolean> {
	const fonts = fontSet();
	if (!fonts) return true;
	if (globalThis.document) await loadProjectBundledTextFonts(project);
	// Deduplicate by CSS font spec and unique characters so timelines with hundreds of captions
	// issue one FontFaceSet.load call per face instead of one per caption item.
	const charsBySpec = new Map<string, Set<string>>();
	for (const item of projectTextItems(project)) {
		const text = drawnText(item);
		for (const spec of fontSpecs(item)) {
			let chars = charsBySpec.get(spec);
			if (!chars) {
				chars = new Set<string>();
				charsBySpec.set(spec, chars);
			}
			for (const ch of text) chars.add(ch);
		}
	}
	const loaded = await Promise.allSettled(
		[...charsBySpec].map(([spec, chars]) => fonts.load(spec, [...chars].join('')))
	);
	return loaded.every(({ status }) => status === 'fulfilled');
}

/** A font face a worker can register for itself. */
export interface TextFontFace {
	family: string;
	/** A CSS `src` list with absolute addresses, or an uploaded font file. */
	source: string | Blob;
	descriptors: FontFaceDescriptors;
}

function familyName(value: string): string {
	return value.trim().replace(/^(['"])(.*)\1$/, '$2');
}

function faceFromRule(rule: CSSFontFaceRule, base: string): TextFontFace {
	const value = (name: string): string => rule.style.getPropertyValue(name).trim();
	const descriptors: FontFaceDescriptors = {
		style: value('font-style') || 'normal',
		weight: value('font-weight') || 'normal'
	};
	if (value('unicode-range')) descriptors.unicodeRange = value('unicode-range');
	if (value('font-stretch')) descriptors.stretch = value('font-stretch');
	return {
		family: familyName(value('font-family')),
		source: value('src').replace(
			/url\((['"]?)([^'")]+)\1\)/g,
			(_, _quote, url: string) => `url("${new URL(url, base).href}")`
		),
		descriptors
	};
}

function facesFromRules(rules: CSSRuleList, base: string): TextFontFace[] {
	return [...rules].flatMap((rule) => {
		if (rule instanceof CSSFontFaceRule) return [faceFromRule(rule, base)];
		if (rule instanceof CSSImportRule)
			return rule.styleSheet ? facesFromSheet(rule.styleSheet) : [];
		return rule instanceof CSSGroupingRule ? facesFromRules(rule.cssRules, base) : [];
	});
}

function facesFromSheet(sheet: CSSStyleSheet): TextFontFace[] {
	try {
		return facesFromRules(sheet.cssRules, sheet.href ?? document.baseURI);
	} catch {
		// Browsers hide the rules of styles another site serves; the editor's fonts are its own.
		return [];
	}
}

/** The page's font faces, for `registerFontFaces` in a worker, which starts without any. */
export function pageFontFaces(): TextFontFace[] {
	return [
		...[...document.styleSheets].flatMap(facesFromSheet),
		...registeredEditorFontSources().map(({ family, weight, style, source }) => ({
			family,
			source: source instanceof Blob ? source : `url("${new URL(source, document.baseURI).href}")`,
			descriptors: { weight, style }
		}))
	];
}

/** Add faces to this thread. A file loads only once `loadTextFonts` asks for its text. */
export function registerFontFaces(faces: readonly TextFontFace[]): void {
	const fonts = fontSet();
	if (!fonts) return;
	for (const { family, source, descriptors } of faces) {
		const src = source instanceof Blob ? `url("${URL.createObjectURL(source)}")` : source;
		fonts.add(new FontFace(family, src, descriptors));
	}
}
