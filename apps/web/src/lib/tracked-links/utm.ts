export const UTM_FIELDS = ['source', 'medium', 'campaign', 'term', 'content'] as const;
export type UTMField = (typeof UTM_FIELDS)[number];
export interface UTMValues {
	source: string;
	medium: string;
	campaign: string;
	term: string;
	content: string;
}

export const emptyUTM = (): UTMValues => ({
	source: '',
	medium: '',
	campaign: '',
	term: '',
	content: ''
});

/** A public web address the API can accept, or undefined. */
export function parseDestination(value: string): URL | undefined {
	const trimmed = value.trim();
	if (!trimmed || /\s/.test(trimmed)) return undefined;
	const candidate = /^[a-z][a-z\d+.-]*:/i.test(trimmed) ? trimmed : `https://${trimmed}`;
	if (!URL.canParse(candidate)) return undefined;
	const url = new URL(candidate);
	if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined;
	if (url.username || url.password || !url.hostname.includes('.')) return undefined;
	return url;
}

export function readUTM(value: string): UTMValues {
	const params = parseDestination(value)?.searchParams;
	const values = emptyUTM();
	for (const field of UTM_FIELDS) values[field] = params?.get(`utm_${field}`) ?? '';
	return values;
}

/**
 * Writes the UTM fields into a destination. The rest of the query keeps its
 * exact bytes and order, because some sites sign their query strings.
 */
export function applyUTM(value: string, utm: UTMValues): string {
	const url = parseDestination(value);
	if (!url) return value.trim();
	const current = readUTM(value);
	if (UTM_FIELDS.every((field) => current[field] === utm[field].trim())) return url.href;
	const kept = url.search
		.slice(1)
		.split('&')
		.filter(
			(pair) => pair && !UTM_FIELDS.some((field) => pair.split('=', 1)[0] === `utm_${field}`)
		);
	const added = UTM_FIELDS.filter((field) => utm[field].trim()).map(
		(field) => `utm_${field}=${encodeURIComponent(utm[field].trim())}`
	);
	url.search = [...kept, ...added].join('&');
	return url.href;
}

/** Host and path without the query, which can carry private values. */
export function destinationLabel(value: string): string {
	const url = parseDestination(value);
	if (!url) return value;
	return `${url.hostname.replace(/^www\./, '')}${url.pathname === '/' ? '' : url.pathname}`;
}
