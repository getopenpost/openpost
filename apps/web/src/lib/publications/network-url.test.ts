import { describe, expect, it } from 'vitest';
import { networkUrl } from './network-url.ts';

const on = (platform: string, username = 'tejo.clay') => ({
	platform,
	account: { platform, username, display_name: 'Tejo' }
});

describe('where to look for a post on its network', () => {
	it.each([
		['instagram', 'https://www.instagram.com/tejo.clay/'],
		['x', 'https://x.com/tejo.clay'],
		['threads', 'https://www.threads.com/@tejo.clay'],
		['tiktok', 'https://www.tiktok.com/@tejo.clay'],
		['bluesky', 'https://bsky.app/profile/tejo.clay'],
		['pinterest', 'https://www.pinterest.com/tejo.clay/']
	])('opens the account on %s', (platform, url) => {
		expect(networkUrl(on(platform))).toBe(url);
	});

	it('opens the network itself when its name for the account is not an address', () => {
		expect(networkUrl(on('linkedin', 'Tejo Clay'))).toBe('https://www.linkedin.com/');
		expect(networkUrl(on('instagram', 'Tejo Clay'))).toBe('https://www.instagram.com/');
		expect(networkUrl(on('instagram', '../accounts/login?next=x'))).toBe(
			'https://www.instagram.com/'
		);
		expect(networkUrl({ platform: 'x' })).toBe('https://x.com/');
	});

	it('opens the post when its address is known', () => {
		const post = 'https://www.instagram.com/p/cups/';
		expect(networkUrl({ ...on('instagram'), external_url: post })).toBe(post);
	});

	it('never opens anything but a secure page', () => {
		expect(networkUrl({ ...on('instagram'), external_url: 'javascript:alert(1)' })).toBe(
			'https://www.instagram.com/tejo.clay/'
		);
	});

	it('finds the server in a full Fediverse address, and offers nothing without one', () => {
		expect(networkUrl(on('mastodon', 'tejo@clay.example'))).toBe('https://clay.example/@tejo');
		expect(networkUrl(on('mastodon', 'tejo'))).toBe('');
	});
});
