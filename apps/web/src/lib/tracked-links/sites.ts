/** Hosts that belong to a network we already have a mark for. */
const NETWORKS: readonly (readonly [host: string, platform: string])[] = [
	['instagram.com', 'instagram'],
	['x.com', 'x'],
	['twitter.com', 'x'],
	['threads.net', 'threads'],
	['threads.com', 'threads'],
	['bsky.app', 'bluesky'],
	['linkedin.com', 'linkedin'],
	['facebook.com', 'facebook'],
	['tiktok.com', 'tiktok'],
	['pinterest.com', 'pinterest'],
	['discord.com', 'discord'],
	['discord.gg', 'discord'],
	['t.me', 'telegram'],
	['whatsapp.com', 'whatsapp'],
	['wa.me', 'whatsapp']
];

export function siteNetwork(host: string): string | undefined {
	return NETWORKS.find(([owner]) => host === owner || host.endsWith(`.${owner}`))?.[1];
}

export const siteInitial = (host: string) =>
	(Array.from(host.replace(/^www\./, ''))[0] ?? '?').toUpperCase();

/** One of the theme's five chart colours, always the same for a site. */
export function siteTone(host: string): number {
	let sum = 0;
	for (const letter of host.replace(/^www\./, '')) sum = (sum * 31 + letter.charCodeAt(0)) % 9973;
	return (sum % 5) + 1;
}
