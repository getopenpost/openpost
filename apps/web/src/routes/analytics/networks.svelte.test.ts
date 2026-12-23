import { expect, it } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import Networks from './networks.svelte';
import '../layout.css';

const account = (platform: string, followers: number | undefined, status = 'ok') => ({
	account_id: platform,
	platform,
	username: `${platform}User`,
	status,
	published: 1,
	publication_count: 1,
	followers,
	visibility: { value: 0, measured: 0 },
	engagement: { value: 0, measured: 0 }
});

it('ranks only comparable accounts and explains the rest on a phone', async () => {
	await page.viewport(320, 900);
	const screen = await render(Networks, {
		performance: [
			account('youtube', 1050),
			account('mastodon', undefined, 'permission_required'),
			account('bluesky', 24),
			account('threads', 310)
		],
		accounts: [],
		values: new Map([
			['bluesky', [20, 24]],
			['threads', [300, 310]]
		]),
		measure: 'followers',
		measureLabel: 'Followers',
		onselect: () => {},
		formatValue: String
	});
	const rows = screen.getByTestId('analytics-account-performance').elements();
	expect(rows).toHaveLength(4);
	expect(rows[0].textContent).toContain('310');
	expect(rows[1].textContent).toContain('24');
	// A YouTube count stays visible but never ranks against the other networks.
	const youtube = rows.findIndex((row) => row.textContent?.includes('1050'));
	expect(youtube).toBeGreaterThan(1);
	const reconnect = rows.find((row) => row.textContent?.includes('mastodonUser'));
	expect(reconnect?.querySelector('a')?.getAttribute('href')).toBe('/settings?tab=accounts');
	expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(320);
});
