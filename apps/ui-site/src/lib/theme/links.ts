import { readThemeCode, writeThemeCode, type ThemeFile } from '@openpost/ui/themes/transfer';
import type { ThemeManifest } from '@openpost/ui/themes/contracts';

/** The workspace theme being edited, when OpenPost sent it here. */
export interface ThemeHome {
	origin: string;
	themeID: string;
}

export const HOSTED = 'https://app.openpo.st';
const SERVER = 'openpost-ui-server';
const themeName = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/;

/** The OpenPost this person uses. Theirs may run on their own server. */
export function ownServer(): string {
	try {
		return webOrigin(localStorage.getItem(SERVER) ?? '') ?? HOSTED;
	} catch {
		return HOSTED;
	}
}

export function rememberServer(origin: string): void {
	try {
		localStorage.setItem(SERVER, origin);
	} catch {
		// Asked again next time.
	}
}

/** `openpost.example.com/settings` as the origin of a web page, or nothing when it is not one. */
export function webOrigin(address: string): string | undefined {
	const trimmed = address.trim();
	if (!trimmed || /[\\\r\n\t]/.test(trimmed)) return undefined;
	const explicit = /^[a-z][a-z\d+.-]*:\/\//i.test(trimmed);
	const full = explicit ? trimmed : `https://${trimmed}`;
	if (!/^https?:\/\/[^/]/i.test(full)) return undefined;
	try {
		const url = new URL(full);
		if (url.username || url.password || (!explicit && /^[a-z]+:\//i.test(trimmed)))
			return undefined;
		if (!explicit && /^(localhost|127\.\d+\.\d+\.\d+|\[::1\])$/.test(url.hostname))
			url.protocol = 'http:';
		return url.origin;
	} catch {
		return undefined;
	}
}

export function themeHome(address: string | null, themeID: string | null): ThemeHome | undefined {
	const origin = address && webOrigin(address);
	return origin && themeID && themeName.test(themeID) ? { origin, themeID } : undefined;
}

/** Opens Settings, Theme in OpenPost with this theme ready to be added. */
export async function openPostLink(
	theme: ThemeManifest,
	origin: string,
	themeID?: string
): Promise<string> {
	const sent = new URLSearchParams({ theme: await writeThemeCode(theme) });
	if (themeID) sent.set('id', themeID);
	return `${origin}/settings?tab=appearance#${sent}`;
}

export async function shareLink(theme: ThemeManifest): Promise<string> {
	return `${location.origin}/#theme=${await writeThemeCode(theme)}`;
}

/** The theme a link carries after its `#`, and the workspace theme it is a copy of. */
export async function readHash(
	hash: string
): Promise<{ file: ThemeFile; home?: ThemeHome } | undefined> {
	const sent = new URLSearchParams(hash.replace(/^#/, ''));
	const code = sent.get('theme');
	if (!code) return undefined;
	const file = await readThemeCode(code);
	return { file, home: themeHome(sent.get('from'), sent.get('id')) };
}
