import { getPlatformKey } from '#lib/utils.ts';
import { destinationUrl, type Destination } from './destination-state.ts';

export type NetworkDestination = Pick<Destination, 'platform'> &
	Partial<Pick<Destination, 'account' | 'delivery' | 'external_url' | 'remote_unavailable_at'>>;

/** Networks whose account name is also its address. */
const PROFILES = new Map<string, (name: string) => string>([
	['instagram', (name) => `https://www.instagram.com/${name}/`],
	['x', (name) => `https://x.com/${name}`],
	['threads', (name) => `https://www.threads.com/@${name}`],
	['tiktok', (name) => `https://www.tiktok.com/@${name}`],
	['bluesky', (name) => `https://bsky.app/profile/${name}`],
	['pinterest', (name) => `https://www.pinterest.com/${name}/`]
]);

const HOMES = new Map([
	['instagram', 'https://www.instagram.com/'],
	['x', 'https://x.com/'],
	['threads', 'https://www.threads.com/'],
	['tiktok', 'https://www.tiktok.com/'],
	['bluesky', 'https://bsky.app/'],
	['pinterest', 'https://www.pinterest.com/'],
	['linkedin', 'https://www.linkedin.com/'],
	['facebook', 'https://www.facebook.com/'],
	['youtube', 'https://studio.youtube.com/'],
	['googlebusiness', 'https://business.google.com/'],
	['discord', 'https://discord.com/channels/@me']
]);

/**
 * Where a person can see whether a post is there: the post, else the account, else the
 * network. Empty when OpenPost does not know the address, as with a self-run server.
 */
export function networkUrl(destination: NetworkDestination): string {
	const post = destinationUrl(destination);
	if (post.startsWith('https://')) return post;
	const name = destination.account?.username?.replace(/^@/, '') ?? '';
	const [, local, host] = /^([\w.-]+)@([\w-]+(?:\.[\w-]+)+)$/.exec(name) ?? [];
	if (host) return `https://${host}/@${local}`;
	const key = getPlatformKey(destination.platform);
	const profile = /^[\w.-]+$/.test(name) && PROFILES.get(key)?.(name);
	return profile || (HOMES.get(key) ?? '');
}
