import type { ThemeManifest, ThemeScheme, WebResolvedTheme } from '@openpost/ui/themes/contracts';
import { withThemeFonts } from '@openpost/ui/themes/transfer';
import { mode } from 'mode-watcher';
import { draft } from './draft.svelte.ts';

const files = new Map<string, string>();

/** An address for a font's file that this page and its frames can both load. */
function fontAddress(id: string): string | undefined {
	const known = files.get(id);
	if (known) return known;
	const font = draft.fonts.find((candidate) => candidate.id === id);
	if (!font) return undefined;
	const bytes = Uint8Array.from(atob(font.data), (character) => character.charCodeAt(0));
	const address = URL.createObjectURL(new Blob([bytes], { type: 'font/woff2' }));
	files.set(id, address);
	return address;
}

/** Fonts and pictures a workspace kept to itself have no file here. */
function showable(theme: ThemeManifest): ThemeManifest {
	if (theme.fonts.length === 0 && theme.assets.length === 0) return theme;
	const addresses = new Map(theme.fonts.map(({ id }) => [id, fontAddress(id)]));
	const shown = withThemeFonts(theme, ({ id }) => addresses.get(id) !== undefined);
	return {
		...shown,
		assets: [],
		fonts: shown.fonts.map((font) => ({ ...font, sourceUrl: addresses.get(font.id)! }))
	};
}

class Worn {
	theme = $derived(showable(draft.theme));
	/** Light or dark, as far as the theme has it. */
	scheme = $derived.by<ThemeScheme>(() => {
		const wanted = mode.current ?? 'light';
		const { supportedSchemes } = this.theme;
		return supportedSchemes.includes(wanted) ? wanted : (supportedSchemes[0] ?? 'light');
	});

	resolved(scheme: ThemeScheme): WebResolvedTheme {
		const { id, revision, name, iconPack, schemes, fonts, assets } = this.theme;
		return {
			id,
			revision,
			name,
			iconPack,
			source: 'organization',
			requestedScheme: scheme,
			scheme,
			manifest: schemes[scheme]!,
			fonts: fonts as WebResolvedTheme['fonts'],
			assets
		};
	}
}

export const worn = new Worn();
