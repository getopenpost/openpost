/**
 * The one way out of the app. Networks, identity providers, other servers and
 * imports choose many of the addresses we show, and a browser runs some of them
 * as code on our page. Everything that leaves goes through here, and
 * `check -- ui-consistency` rejects raw navigation anywhere else.
 */
import { UserFacingError } from '#lib/errors.ts';
import { m } from '#lib/paraglide/messages.js';

/** The address when a browser may open it: a whole http or https one without credentials. */
export function externalHref(address: string | null | undefined): string | undefined {
	const whole = address?.trim();
	// Without the slashes a browser reads the rest as a path on this server.
	if (!whole || !/^https?:\/\//i.test(whole) || !URL.canParse(whole)) return undefined;
	const { hostname, username, password } = new URL(whole);
	return hostname && !username && !password ? whole : undefined;
}

/** The address of a file made in this browser, for a download link. */
export function fileHref(address: string): string | undefined {
	return address.startsWith('blob:') ? address : undefined;
}

/**
 * An address of this server for `goto`, which leaves the app for any other one.
 * `//host` and `/\host` name another server, whatever the browser strips first.
 * Throws a message people can read.
 */
export function ownPath(address: string | URL): string {
	const { origin } = window.location;
	const text = String(address);
	const whole = externalHref(text) ?? (text.startsWith('/') ? text : '');
	if (!whole || !URL.canParse(whole, origin) || new URL(whole, origin).origin !== origin)
		throw new UserFacingError(m.common_address_not_opened());
	return whole;
}

/** Sends this tab to a web address or one of our own paths. Throws a message people can read. */
export function navigateTo(address: string, { replace = false } = {}): void {
	const target = externalHref(address) ?? ownPath(address);
	if (replace) window.location.replace(target);
	else window.location.assign(target);
}

/** Opens a web address in a new tab, and says so when it cannot. */
export function openExternal(address: string | null | undefined): void {
	const target = externalHref(address);
	if (target) {
		window.open(target, '_blank', 'noopener,noreferrer');
		return;
	}
	void import('#lib/toast.ts').then(({ showToast }) =>
		showToast(m.common_address_not_opened(), 'error')
	);
}

/** Opens one of our own pages in a tab this page keeps talking to. Null when the browser blocks it. */
export function openConnectedTab(address: URL): Window | null {
	const target = externalHref(address.href);
	return target ? window.open(target, '_blank') : null;
}

/**
 * Opens a tab during the press, because a browser blocks one that opens after a
 * wait, then sends it to the address once that is known. Uses this tab when the
 * browser opened none.
 */
export async function openExternalWhenReady(address: Promise<string>): Promise<void> {
	await fillTab(async () => {
		const target = externalHref(await address);
		if (!target) throw new UserFacingError(m.common_address_not_opened());
		return target;
	});
}

/** Opens a file made in this browser in a new tab. */
export async function openFile(file: Promise<Blob>): Promise<void> {
	await fillTab(async () => {
		const url = URL.createObjectURL(await file);
		setTimeout(() => URL.revokeObjectURL(url), 60_000);
		return url;
	});
}

async function fillTab(address: () => Promise<string>): Promise<void> {
	const tab = window.open('about:blank', '_blank');
	try {
		const target = await address();
		if (!tab) return window.location.assign(target);
		tab.opener = null;
		tab.location.replace(target);
	} catch (error) {
		tab?.close();
		throw error;
	}
}
