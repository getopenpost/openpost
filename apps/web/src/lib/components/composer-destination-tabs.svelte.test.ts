import { afterEach, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { page } from 'vitest/browser';
import '../../routes/layout.css';
import type { SocialAccount } from '#lib/api/client.ts';
import { composerPreferences } from '#lib/stores/composer-preferences.svelte.ts';
import ComposerDestinationTabs from './composer-destination-tabs.fixture.svelte';

function account(id: string, platform: string, account_username: string): SocialAccount {
	return {
		id,
		slug: id,
		platform,
		account_id: id,
		account_username,
		account_avatar_url: '',
		instance_url: '',
		is_active: true,
		thread_replies_supported: true,
		messaging_supported: false,
		messages_enabled: false,
		grant_destination_count: 1,
		shared_grant: false
	};
}

const destinations = [account('threads', 'threads', 'rodrgds'), account('x', 'x', 'rodrgds')];

function renderTabs(accounts: SocialAccount[] = destinations) {
	return render(ComposerDestinationTabs, {
		accounts,
		activeAccountId: null,
		onActivate: () => {},
		accountLabel: (destination: SocialAccount) => `@${destination.account_username}`,
		issuesFor: () => [],
		isCustomFor: () => false
	});
}

afterEach(() => composerPreferences.setCompactDestinationTabs(false));

it('names every account, with its network for assistive technology', async () => {
	await page.viewport(1280, 800);
	const screen = await renderTabs();

	for (const [index, network] of ['Threads', 'X'].entries()) {
		await expect
			.element(screen.getByRole('tab', { name: `@rodrgds, ${network}`, exact: true }))
			.toBeVisible();
		const text = screen.getByText('@rodrgds', { exact: true }).nth(index);
		await expect.element(text).toBeVisible();
		expect(text.element().getBoundingClientRect().width).toBeGreaterThan(20);
	}
});

it('keeps every name when the row is too narrow, scrolling to the open account', async () => {
	await page.viewport(320, 700);
	const accounts = ['threads', 'x', 'bluesky', 'linkedin', 'instagram'].map((platform) =>
		account(platform, platform, `long-studio-name-${platform}`)
	);
	const screen = await renderTabs(accounts);
	const list = screen.getByRole('tablist').element();
	for (const { account_username } of accounts) {
		const name = screen.getByText(`@${account_username}`, { exact: true }).element();
		expect(name.getBoundingClientRect().width).toBeGreaterThan(80);
	}
	expect(list.scrollWidth).toBeGreaterThan(list.clientWidth);
	expect(list.scrollLeft).toBe(0);

	await screen.rerender({ activeAccountId: 'instagram' });
	const open = screen.getByRole('tab', { selected: true }).element();
	expect(open.id).toBe('composer-destination-instagram');
	await vi.waitFor(() => {
		const row = list.getBoundingClientRect();
		const tab = open.getBoundingClientRect();
		expect(tab.right).toBeLessThanOrEqual(row.right + 1);
		expect(tab.left).toBeGreaterThanOrEqual(row.left);
	});
});

it('names the network once, without how the account is connected', async () => {
	await page.viewport(1280, 800);
	const screen = await renderTabs([
		{ ...account('video', 'youtube', 'orchard'), publishing_backend: 'zernio' }
	]);
	const tab = screen.getByRole('tab', { name: '@orchard, YouTube', exact: true });
	await expect.element(tab).toBeVisible();
	expect(tab.element().textContent?.match(/YouTube/g)).toHaveLength(1);
	await expect.element(tab).not.toHaveTextContent('Zernio');
});

it('shows only pictures when compact tabs are chosen, naming the network once on hover', async () => {
	await page.viewport(1280, 800);
	composerPreferences.setCompactDestinationTabs(true);
	const screen = await renderTabs();

	const tab = screen.getByRole('tab', { name: '@rodrgds, Threads', exact: true });
	await expect.element(tab).toBeVisible();
	expect(screen.getByText('@rodrgds · Threads', { exact: true }).elements()).toHaveLength(0);
	// The tab wraps its picture instead of collapsing beneath it.
	const picture = tab.element().querySelector('[data-slot], span')!.getBoundingClientRect();
	expect(tab.element().getBoundingClientRect().width).toBeGreaterThanOrEqual(picture.width);

	await tab.hover();
	// In compact mode the name appears only in the tooltip, and names its network once.
	await expect.element(page.getByText('@rodrgds · Threads', { exact: true })).toBeVisible();
});
