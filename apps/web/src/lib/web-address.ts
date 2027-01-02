/**
 * The check an address passes before a browser opens it. The public site uses
 * it too and has no translations, so nothing here may need one. The rest of
 * leaving the app is in `leave-app.ts`.
 */

/** The address when a browser may open it: a whole http or https one without credentials. */
export function externalHref(address: string | null | undefined): string | undefined {
	const whole = address?.trim();
	// Without the slashes a browser reads the rest as a path on this server.
	if (!whole || !/^https?:\/\//i.test(whole) || !URL.canParse(whole)) return undefined;
	const { hostname, username, password } = new URL(whole);
	return hostname && !username && !password ? whole : undefined;
}

/** Opens one of our own pages in a tab this page keeps talking to. Null when the browser blocks it. */
export function openConnectedTab(address: URL): Window | null {
	const target = externalHref(address.href);
	return target ? window.open(target, '_blank') : null;
}
