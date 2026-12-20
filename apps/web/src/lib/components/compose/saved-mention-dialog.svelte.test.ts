import { afterEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { cleanup, render } from 'vitest-browser-svelte';
import { client, type SocialAccount } from '#lib/api/client.ts';
import { queryClient } from '#lib/query/client.ts';
import SavedMentionDialog from './saved-mention-dialog.svelte';

const account: SocialAccount = {
	id: 'one',
	slug: 'prints',
	platform: 'bluesky',
	account_id: 'did:plc:prints',
	account_username: 'acorn.example',
	account_avatar_url: '',
	instance_url: '',
	is_active: true,
	grant_destination_count: 1,
	shared_grant: false,
	messaging_supported: false,
	messages_enabled: false,
	thread_replies_supported: true
};

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
	queryClient.clear();
});

it('shows connected networks first and reveals all saved handles when switching names', async () => {
	vi.spyOn(client, 'GET').mockImplementation(async (path) => {
		const data =
			path === '/workspaces/{workspace_id}/mentions'
				? [
						{
							id: 'bea',
							name: '@bea',
							profiles: [
								{ provider: 'bluesky', text: '@bea.example' },
								{ provider: 'instagram', text: '@bea.prints' }
							]
						}
					]
				: {
						mode: 'accounts' as const,
						candidates: [
							{
								label: '@alex.example',
								target: { id: 'did:plc:alex', provider: 'bluesky', kind: 'person' }
							}
						]
					};
		return { data, response: Response.json(data) };
	});
	await render(SavedMentionDialog, {
		dialogId: 1,
		workspaceId: 'studio',
		accounts: [account],
		initialName: 'alex',
		onclose: vi.fn(),
		oninsert: vi.fn()
	});
	const field = page.getByRole('textbox', { name: 'Bluesky' });
	await expect.element(field).toBeVisible();
	await expect.element(page.getByRole('textbox', { name: 'Instagram' })).not.toBeInTheDocument();
	await field.fill('alex');
	const suggestion = page.getByRole('button', { name: '@alex.example' });
	await expect.element(suggestion).toBeVisible();
	await page.getByRole('button', { name: '@bea', exact: true }).click();
	await expect.element(page.getByRole('textbox', { name: 'Bluesky' })).toHaveValue('@bea.example');
	await expect.element(suggestion).not.toBeInTheDocument();
	await expect.element(page.getByRole('textbox', { name: 'Instagram' })).toHaveValue('@bea.prints');
});
