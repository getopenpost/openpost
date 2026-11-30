import { expect, it } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { page } from 'vitest/browser';
import '../../routes/layout.css';
import type { SocialAccount } from '$lib/api/client';
import ComposerDestinationTabs from './composer-destination-tabs.svelte';

function account(id: string, platform: string, name: string): SocialAccount {
	return {
		id,
		platform,
		account_name: name,
		account_username: name,
		account_avatar_url: ''
	} as SocialAccount;
}

it('shows each destination account name beside its avatar on a desktop composer', async () => {
	await page.viewport(1280, 800);
	const screen = await render(ComposerDestinationTabs, {
		accounts: [account('threads', 'threads', 'Rodrigo Dias'), account('x', 'x', 'rodrgds')],
		activeAccountId: null,
		onActivate: () => {},
		accountLabel: (destination: SocialAccount) => destination.account_name,
		issuesFor: () => [],
		isCustomFor: () => false
	});

	for (const name of ['Rodrigo Dias', 'rodrgds']) {
		const text = screen.getByText(name, { exact: true });
		await expect.element(text).toBeVisible();
		expect(text.element().getBoundingClientRect().width).toBeGreaterThan(20);
	}
});
