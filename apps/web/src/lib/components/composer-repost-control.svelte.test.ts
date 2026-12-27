import { QueryClient, QueryClientProvider } from '@tanstack/svelte-query';
import { schedulingQueryKeys } from '@openpost/query-catalog';
import { expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import ComposerRepostControl from './composer-repost-control.svelte';

it('keeps a cleared target list empty when an account becomes available', async () => {
	const client = new QueryClient();
	const key = schedulingQueryKeys.repostAutomation('studio');
	const account = { platform: 'x', supports_repost: true, grant_required: false };
	client.setQueryData(key, { accounts: [{ ...account, id: 'alice', username: 'alice' }] });
	const onChange = vi.fn();
	await render(
		ComposerRepostControl,
		{
			workspaceID: 'studio',
			onChange
		},
		{ wrapper: QueryClientProvider, wrapperProps: { client } }
	);
	await page.getByRole('radio', { name: 'Set a schedule for this post only' }).click();
	const alice = page.getByRole('checkbox', { name: /alice/ });
	await expect.element(alice).toBeChecked();
	await alice.click();
	await expect.element(alice).not.toBeChecked();
	onChange.mockClear();
	client.setQueryData(key, {
		accounts: [
			{ ...account, id: 'alice', username: 'alice' },
			{ ...account, id: 'bob', username: 'bob' }
		]
	});
	await expect.element(page.getByRole('checkbox', { name: /bob/ })).not.toBeChecked();
	await expect.element(alice).not.toBeChecked();

	expect(onChange).not.toHaveBeenCalled();
});
