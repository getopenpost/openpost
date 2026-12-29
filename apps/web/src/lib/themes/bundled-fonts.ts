import {
	BUNDLED_THEME_FONTS,
	BUNDLED_THEME_FONT_IDS,
	type BundledThemeFont
} from '@openpost/ui/themes/bundled-fonts';
import { WebThemeRuntime, createBrowserThemeRuntimeLoaders } from '@openpost/ui/themes/runtime';

export type BundledFontStylesheetImporter = () => Promise<void>;

export interface BundledFontStylesheetController {
	load(family: string): Promise<void>;
	loadMany(families: Iterable<string>): Promise<void>;
	loadAll(): Promise<void>;
	isLoaded(family: string): boolean;
}

/**
 * Non-default bundled `@fontsource` stylesheets loaded on demand instead of in
 * `apps/web/src/routes/layout.css`. Default startup families (`Geist Variable`,
 * `Geist Mono Variable`, `Manrope Variable`) stay statically imported there so
 * initial paint never flashes.
 */
const DYNAMIC_BUNDLED_FONT_IMPORTERS = {
	'DM Sans Variable': () => import('@fontsource-variable/dm-sans/wght.css').then(() => undefined),
	'Space Grotesk Variable': () =>
		import('@fontsource-variable/space-grotesk/wght.css').then(() => undefined),
	'Playfair Display Variable': () =>
		import('@fontsource-variable/playfair-display/wght.css').then(() => undefined),
	'Source Serif 4 Variable': () =>
		import('@fontsource-variable/source-serif-4/wght.css').then(() => undefined),
	'Inter Variable': () => import('@fontsource-variable/inter').then(() => undefined),
	'Inter Tight Variable': () => import('@fontsource-variable/inter-tight').then(() => undefined),
	'Orbitron Variable': () => import('@fontsource-variable/orbitron').then(() => undefined),
	Anton: () => import('@fontsource/anton/400.css').then(() => undefined),
	'Bebas Neue': () => import('@fontsource/bebas-neue/400.css').then(() => undefined),
	Roboto: () => import('./fonts/roboto.css').then(() => undefined),
	'Roboto Slab': () => import('./fonts/roboto-slab.css').then(() => undefined)
} satisfies Record<string, BundledFontStylesheetImporter>;

export const DYNAMIC_BUNDLED_FONT_FAMILIES: readonly string[] = Object.keys(
	DYNAMIC_BUNDLED_FONT_IMPORTERS
);

const FAMILY_ALIASES = new Map<string, string>(
	BUNDLED_THEME_FONT_IDS.flatMap((id) => {
		const font: BundledThemeFont = BUNDLED_THEME_FONTS[id];
		return [
			[font.family, font.family],
			[font.label, font.family]
		] as const;
	})
);

export function normalizeBundledFontFamily(family: string): string {
	const cleaned = family.trim().replace(/^(['"])(.*)\1$/, '$2');
	return FAMILY_ALIASES.get(cleaned) ?? cleaned;
}

export function createBundledFontStylesheetLoader(
	importers: Readonly<
		Record<string, BundledFontStylesheetImporter>
	> = DYNAMIC_BUNDLED_FONT_IMPORTERS
): BundledFontStylesheetController {
	const pending = new Map<string, Promise<void>>();
	const loaded = new Set<string>();

	function load(family: string): Promise<void> {
		const canonical = normalizeBundledFontFamily(family);
		if (loaded.has(canonical)) return Promise.resolve();
		const importer = importers[canonical];
		if (!importer) return Promise.resolve();
		const existing = pending.get(canonical);
		if (existing) return existing;
		const request = Promise.resolve()
			.then(() => importer())
			.then(
				() => {
					loaded.add(canonical);
				},
				(error) => {
					if (pending.get(canonical) === request) pending.delete(canonical);
					throw error;
				}
			);
		pending.set(canonical, request);
		return request;
	}

	async function loadMany(families: Iterable<string>): Promise<void> {
		const unique = new Set<string>();
		for (const family of families) {
			if (!family) continue;
			const canonical = normalizeBundledFontFamily(family);
			if (importers[canonical] && !loaded.has(canonical)) unique.add(canonical);
		}
		if (unique.size === 0) return;
		await Promise.all([...unique].map((family) => load(family)));
	}

	async function loadAll(): Promise<void> {
		await loadMany(Object.keys(importers));
	}

	function isLoaded(family: string): boolean {
		const canonical = normalizeBundledFontFamily(family);
		return !importers[canonical] || loaded.has(canonical);
	}

	return { load, loadMany, loadAll, isLoaded };
}

const defaultBundledFontLoader = createBundledFontStylesheetLoader();

export function loadBundledFontStylesheet(family: string): Promise<void> {
	return defaultBundledFontLoader.load(family);
}

export function loadBundledFontStylesheets(families: Iterable<string>): Promise<void> {
	return defaultBundledFontLoader.loadMany(families);
}

export function loadAllBundledFontStylesheets(): Promise<void> {
	return defaultBundledFontLoader.loadAll();
}

export function isBundledFontStylesheetLoaded(family: string): boolean {
	return defaultBundledFontLoader.isLoaded(family);
}

export function createWebThemeRuntime(
	targetDocument = 'document' in globalThis ? globalThis.document : undefined
): WebThemeRuntime {
	return new WebThemeRuntime(
		createBrowserThemeRuntimeLoaders(targetDocument, {
			loadBundledStylesheet: loadBundledFontStylesheet
		})
	);
}
