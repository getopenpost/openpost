import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import {
	BUNDLED_THEME_FONT_FAMILIES,
	DEFAULT_BUNDLED_THEME_FONT_FAMILIES
} from '@openpost/ui/themes/bundled-fonts';
import { resolveBuiltInTheme } from '@openpost/ui/themes/builtins';
import {
	WebThemeRuntime,
	createBrowserThemeRuntimeLoaders,
	type ThemeScope
} from '@openpost/ui/themes/runtime';
import {
	DYNAMIC_BUNDLED_FONT_FAMILIES,
	createBundledFontStylesheetLoader,
	normalizeBundledFontFamily
} from './bundled-fonts';

class FakeFontFace {
	constructor(
		readonly family: string,
		readonly source: string,
		readonly descriptors?: FontFaceDescriptors
	) {}
	async load() {
		return this;
	}
}

function fakeScope(): ThemeScope & { attributes: Map<string, string> } {
	const attributes = new Map<string, string>();
	return {
		attributes,
		style: {
			setProperty: () => undefined,
			removeProperty: () => undefined
		},
		setAttribute: (name, value) => attributes.set(name, value),
		removeAttribute: (name) => attributes.delete(name),
		getAttribute: (name) => attributes.get(name) ?? null
	};
}

describe('bundled theme font stylesheet loading', () => {
	it('keeps only the three default startup font packages static in layout.css', () => {
		const layoutCss = readFileSync(new URL('../../routes/layout.css', import.meta.url), 'utf8');
		const staticFontImports = [...layoutCss.matchAll(/@import\s+['"](@fontsource[^'"]+)['"]/g)].map(
			(match) => match[1]
		);

		expect(staticFontImports).toEqual([
			'@fontsource-variable/geist',
			'@fontsource-variable/geist-mono',
			'@fontsource-variable/manrope/wght'
		]);
	});

	it('covers every non-default bundled theme font with a dynamic stylesheet importer', () => {
		const defaultSet = new Set(DEFAULT_BUNDLED_THEME_FONT_FAMILIES);
		const expectedDynamic = BUNDLED_THEME_FONT_FAMILIES.filter((family) => !defaultSet.has(family));

		expect([...DYNAMIC_BUNDLED_FONT_FAMILIES].sort()).toEqual([...expectedDynamic].sort());
	});

	it('normalizes display aliases and caches stylesheet loads across repeated requests', async () => {
		expect(normalizeBundledFontFamily('Inter')).toBe('Inter Variable');
		expect(normalizeBundledFontFamily('"Playfair Display"')).toBe('Playfair Display Variable');
		expect(normalizeBundledFontFamily('Anton')).toBe('Anton');

		const interImporter = vi.fn(async () => undefined);
		const loader = createBundledFontStylesheetLoader({
			'Inter Variable': interImporter
		});

		expect(loader.isLoaded('Geist Variable')).toBe(true);
		expect(loader.isLoaded('Inter Variable')).toBe(false);

		await Promise.all([
			loader.load('Inter'),
			loader.load('Inter Variable'),
			loader.load('"Inter Variable"'),
			loader.load('Geist Variable'),
			loader.load('Unknown System Font')
		]);

		expect(interImporter).toHaveBeenCalledTimes(1);
		expect(loader.isLoaded('Inter Variable')).toBe(true);
		expect(loader.isLoaded('Inter')).toBe(true);
	});

	it('retries after a failed dynamic stylesheet import', async () => {
		let attempts = 0;
		const antonImporter = vi.fn(async () => {
			attempts += 1;
			if (attempts === 1) throw new Error('chunk fetch failed');
		});
		const loader = createBundledFontStylesheetLoader({ Anton: antonImporter });

		await expect(loader.load('Anton')).rejects.toThrow('chunk fetch failed');
		expect(loader.isLoaded('Anton')).toBe(false);

		await expect(loader.load('Anton')).resolves.toBeUndefined();
		expect(loader.isLoaded('Anton')).toBe(true);
		expect(antonImporter).toHaveBeenCalledTimes(2);
	});

	it('loads non-default theme stylesheets before document.fonts.load when staging via WebThemeRuntime', async () => {
		const events: string[] = [];
		const registeredFamilies = new Set<string>(['Geist Variable', 'Geist Mono Variable']);
		const interImporter = vi.fn(async () => {
			events.push('import:Inter Variable');
			registeredFamilies.add('Inter Variable');
		});
		const serifImporter = vi.fn(async () => {
			events.push('import:Source Serif 4 Variable');
			registeredFamilies.add('Source Serif 4 Variable');
		});
		const loader = createBundledFontStylesheetLoader({
			'Inter Variable': interImporter,
			'Source Serif 4 Variable': serifImporter
		});

		// SAFETY: createBrowserThemeRuntimeLoaders only reads defaultView.FontFace, fonts, querySelector, createElement, and head.append.
		const fakeDoc: Document = {
			defaultView: { FontFace: FakeFontFace },
			fonts: {
				load: async (spec: string) => {
					events.push(`fonts.load:${spec}`);
					const match = spec.match(/"([^"]+)"$/);
					const family = match?.[1] ?? '';
					// SAFETY: themeFontEnvironmentForDocument only checks whether fonts.load returns a non-empty list.
					return registeredFamilies.has(family) ? [{ family } as FontFace] : [];
				},
				add: () => undefined,
				delete: () => true
			},
			querySelector: () => null,
			createElement: () => ({ name: '', content: '', remove: () => undefined }),
			head: { append: () => undefined }
		} as never;

		const loaders = createBrowserThemeRuntimeLoaders(fakeDoc, {
			loadBundledStylesheet: (family) => loader.load(family)
		});
		const runtime = new WebThemeRuntime({
			...loaders,
			loadAssets: async () => undefined,
			loadIconPack: async () => undefined
		});
		const scope = fakeScope();

		expect(await runtime.apply(resolveBuiltInTheme('editorial-orange', 'light'), scope)).toBe(true);
		expect(scope.getAttribute('data-theme-id')).toBe('editorial-orange');
		expect(scope.getAttribute('data-theme-fallback')).toBeNull();
		expect(interImporter).toHaveBeenCalledTimes(1);
		expect(serifImporter).toHaveBeenCalledTimes(1);

		const serifImportIndex = events.indexOf('import:Source Serif 4 Variable');
		const firstSerifLoadIndex = events.findIndex(
			(entry) => entry.includes('fonts.load:') && entry.includes('"Source Serif 4 Variable"')
		);
		expect(serifImportIndex).toBeGreaterThanOrEqual(0);
		expect(firstSerifLoadIndex).toBeGreaterThan(serifImportIndex);

		const interImportIndex = events.indexOf('import:Inter Variable');
		const firstInterLoadIndex = events.findIndex(
			(entry) => entry.includes('fonts.load:') && entry.includes('"Inter Variable"')
		);
		expect(interImportIndex).toBeGreaterThanOrEqual(0);
		expect(firstInterLoadIndex).toBeGreaterThan(interImportIndex);
	});
});
