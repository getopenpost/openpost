import {
	readThemeManifest,
	writeThemeCode,
	writeThemeFile,
	type ThemeFileFont,
	type ThemeManifest
} from '@openpost/ui/themes/index';
import { themeResourceURL } from './theme-actions';

/** Where themes are made, beside every component they change. */
export const UI_SITE = 'https://ui.openpo.st';

/** Opens a workspace theme there. Its own `id` comes back with it, so it can be replaced here. */
export async function editThemeURL(manifest: ThemeManifest, themeID: string): Promise<string> {
	const sent = new URLSearchParams({
		theme: await writeThemeCode(readThemeManifest(manifest)),
		from: location.origin,
		id: themeID
	});
	return `${UI_SITE}/#${sent}`;
}

async function fontFile(organizationID: string, id: string): Promise<ThemeFileFont> {
	const response = await fetch(themeResourceURL(organizationID, id));
	if (!response.ok) throw new Error(`Theme font answered ${response.status}`);
	const bytes = new Uint8Array(await response.arrayBuffer());
	let binary = '';
	for (let at = 0; at < bytes.length; at += 0x8000)
		binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
	return { id, data: btoa(binary) };
}

/** Saves a theme as a file that another organization, or the same one later, can import. */
export async function downloadTheme(
	manifest: ThemeManifest,
	organizationID: string
): Promise<void> {
	const theme = readThemeManifest(manifest);
	const fonts = await Promise.all(theme.fonts.map(({ id }) => fontFile(organizationID, id)));
	const anchor = document.createElement('a');
	anchor.href = URL.createObjectURL(
		new Blob([writeThemeFile({ theme, fonts })], { type: 'application/json' })
	);
	const name = theme.name
		.toLowerCase()
		.replace(/[^\p{L}\p{N}]+/gu, '-')
		.replace(/^-|-$/g, '');
	anchor.download = `${name || 'theme'}.openpost-theme.json`;
	anchor.click();
	setTimeout(() => URL.revokeObjectURL(anchor.href), 10_000);
}
