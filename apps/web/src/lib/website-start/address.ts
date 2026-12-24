/** The address as typed, or '' when it cannot be a public site. The server decides the rest. */
export function websiteAddress(value: string): string {
	const typed = value.trim();
	if (!typed || /\s/.test(typed)) return '';
	try {
		const url = new URL(/^[a-z][a-z\d+.-]*:\/\//i.test(typed) ? typed : `https://${typed}`);
		if (!/^https?:$/.test(url.protocol) || url.username) return '';
		return url.hostname.includes('.') && !url.hostname.endsWith('.') ? typed : '';
	} catch {
		return '';
	}
}

/** What to call the site before its page has answered. */
export function websiteHost(address: string): string {
	try {
		const url = new URL(address.includes('://') ? address : `https://${address}`);
		return url.hostname.replace(/^www\./, '');
	} catch {
		return address;
	}
}

/** An address without its protocol, for showing where words come from. */
export function shownAddress(address: string): string {
	const host = websiteHost(address);
	try {
		return `${host}${decodeURI(new URL(address).pathname).replace(/\/$/, '')}`;
	} catch {
		return host;
	}
}

/** Where a finished or skipped reading continues. */
export function websiteStartPath(
	address = '',
	from: 'onboarding' | 'brand' = 'onboarding'
): string {
	const params = new URLSearchParams();
	if (address) params.set('site', address);
	if (from === 'brand') params.set('from', from);
	const query = params.toString();
	return `/onboarding/website${query ? `?${query}` : ''}`;
}
