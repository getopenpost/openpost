import { afterEach, expect, it } from 'vitest';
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

function renderTabs() {
	return render(ComposerDestinationTabs, {
		accounts: destinations,
		activeAccountId: null,
		onActivate: () => {},
		accountLabel: (destination: SocialAccount) => `@${destination.account_username}`,
		issuesFor: () => [],
		isCustomFor: () => false
	});
}

afterEach(() => composerPreferences.setCompactDestinationTabs(false));

it('shows each destination account name beside its avatar by default', async () => {
	await page.viewport(1280, 800);
	const screen = await renderTabs();

	// Both accounts share a handle, so each name carries its network.
	for (const name of ['@rodrgds · Threads', '@rodrgds · X']) {
		const text = screen.getByText(name, { exact: true });
		await expect.element(text).toBeVisible();
		expect(text.element().getBoundingClientRect().width).toBeGreaterThan(20);
	}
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

it('marks the selected account with the theme underline, not a filled background', async () => {
	// The default style's tab recipe, as the theme scope sets it on the app.
	document.documentElement.setAttribute('data-theme-tabs', 'underline');
	const screen = await render(ComposerDestinationTabs, {
		accounts: destinations,
		activeAccountId: 'threads',
		onActivate: () => {},
		accountLabel: (destination: SocialAccount) => `@${destination.account_username}`,
		issuesFor: () => [],
		isCustomFor: () => false
	});

	// Each account tab also carries a tooltip; the tab must still be styled as a tab.
	const tab = screen.getByRole('tab', { name: /^@rodrgds, Threads/ });
	await expect.element(tab).toHaveAttribute('aria-selected', 'true');
	expect(getComputedStyle(tab.element()).backgroundColor).toBe('rgba(0, 0, 0, 0)');
	expect(getComputedStyle(tab.element(), '::after').opacity).toBe('1');
	document.documentElement.removeAttribute('data-theme-tabs');
});
