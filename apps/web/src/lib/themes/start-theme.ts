import type { ThemeScheme } from '@openpost/ui/themes/contracts';

// The inline script in app.html paints the first frame, before any module can run. It reads what
// is kept here, so a reload opens in the workspace's own theme instead of the default one.
// Keep the key, the style id and the stored shape aligned with that script.
const KEY = 'openpost-start-theme';
const STYLE_ID = 'openpost-start-theme';

interface StartScheme {
	attributes: Record<string, string>;
	variables: Record<string, string>;
}
interface StartTheme {
	workspace: string;
	schemes: Partial<Record<ThemeScheme, StartScheme>>;
}

/** The first frame is wearing a remembered theme that nothing has replaced yet. */
export function startThemeShown(): boolean {
	return Boolean(document.getElementById(STYLE_ID));
}

/** The runtime now owns the page's theme, so the first frame's copy goes. */
export function releaseStartTheme(): void {
	document.getElementById(STYLE_ID)?.remove();
}

export function rememberStartTheme(
	root: HTMLElement,
	workspace: string,
	scheme: ThemeScheme
): void {
	const attributes: Record<string, string> = {};
	for (const { name, value } of root.attributes)
		if (name.startsWith('data-theme-')) attributes[name] = value;
	const variables: Record<string, string> = {};
	for (const name of root.style) {
		// Artwork is not downloaded yet on the first frame.
		if (!name.startsWith('--') || name.startsWith('--theme-asset-')) continue;
		variables[name] = root.style.getPropertyValue(name);
	}
	try {
		const kept = readStartTheme();
		const schemes = kept?.workspace === workspace ? kept.schemes : {};
		const next: StartTheme = {
			workspace,
			schemes: { ...schemes, [scheme]: { attributes, variables } }
		};
		localStorage.setItem(KEY, JSON.stringify(next));
	} catch {
		// Without storage the next load starts in the default theme.
	}
}

export function forgetStartTheme(): void {
	try {
		localStorage.removeItem(KEY);
	} catch {
		// Nothing was kept.
	}
}

function readStartTheme(): StartTheme | undefined {
	const stored = localStorage.getItem(KEY);
	// SAFETY: only rememberStartTheme writes this key.
	return stored ? (JSON.parse(stored) as StartTheme) : undefined;
}
