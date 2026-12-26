import {
	readThemeCode,
	readThemeFile,
	writeThemeCode,
	type ThemeFile
} from '@openpost/ui/themes/transfer';
import type { ThemeManifest } from '@openpost/ui/themes/contracts';
import type { ThemeHome } from './draft.svelte.ts';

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
	if (!trimmed) return undefined;
	const local = /^(localhost|127\.|\[::1\])/.test(trimmed);
	const full = /^[a-z][a-z\d+.-]*:\/\//i.test(trimmed)
		? trimmed
		: `${local ? 'http' : 'https'}://${trimmed}`;
	try {
		const { origin, protocol } = new URL(full);
		return protocol === 'https:' || protocol === 'http:' ? origin : undefined;
	} catch {
		return undefined;
	}
}

/** Opens Settings, Theme in OpenPost with this theme ready to be added. */
export async function openPostLink(
	theme: ThemeManifest,
	origin: string,
	themeID?: string
): Promise<string> {
	const sent = new URLSearchParams({ theme: await writeThemeCode(theme) });
	if (themeID) sent.set('id', themeID);
	return `${origin}/settings?tab=theme#${sent}`;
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
	const origin = webOrigin(sent.get('from') ?? '');
	const themeID = sent.get('id') ?? '';
	return { file, home: origin && themeName.test(themeID) ? { origin, themeID } : undefined };
}

/** A theme however someone has it: a link, the code out of one, or the text of a file. */
export async function readAnything(text: string): Promise<ThemeFile> {
	const trimmed = text.trim();
	if (trimmed.startsWith('{')) return readThemeFile(trimmed);
	const code = /[#&?]theme=([A-Za-z0-9_-]+)/.exec(trimmed)?.[1] ?? trimmed;
	return readThemeCode(code);
}
