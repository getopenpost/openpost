import type { MediaGenerationConnection } from '@openpost/query-catalog';
import { QueryClientProvider } from '@tanstack/svelte-query';
import { afterEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { cleanup, render } from 'vitest-browser-svelte';
import { client } from '#lib/api/client.ts';
import { queryClient } from '#lib/query/client.ts';
import MediaGenerationSettings from './MediaGenerationSettings.svelte';

afterEach(() => {
	cleanup();
	queryClient.clear();
	vi.restoreAllMocks();
});

const first = { id: 'first', name: 'First', keys_url: 'https://first.test/keys' };
const second = { id: 'second', name: 'Second', keys_url: 'https://second.test/keys' };
const button = (name: string) => page.getByRole('button', { name, exact: true });

function setup(state: Partial<MediaGenerationConnection>) {
	vi.spyOn(client, 'GET').mockResolvedValue({
		data: {
			configured: false,
			workspace_key: false,
			server_key: false,
			provider: '',
			providers: [first],
			can_manage: true,
			...state
		},
		response: new Response()
	});
	const put = vi
		.spyOn(client, 'PUT')
		.mockResolvedValue({ data: undefined, response: new Response(null, { status: 204 }) });
	render(
		MediaGenerationSettings,
		{ workspaceId: 'studio' },
		{ wrapper: QueryClientProvider, wrapperProps: { client: queryClient } }
	);
	return put;
}

it('asks which provider a key is for only when there is a choice', async () => {
	const put = setup({ providers: [first, second] });
	await button('Add key').click();
	const dialog = page.getByRole('dialog');
	await expect.element(dialog.getByLabelText('First API key')).toBeVisible();
	await dialog.getByLabelText('Provider').click();
	await page.getByRole('option', { name: 'Second' }).click();
	await expect
		.element(dialog.getByRole('link', { name: 'Get a key' }))
		.toHaveAttribute('href', second.keys_url);
	await dialog.getByLabelText('Second API key').fill(' secret ');
	await dialog.getByRole('button', { name: 'Save' }).click();
	await expect.element(dialog).not.toBeInTheDocument();
	expect(put).toHaveBeenCalledWith(
		'/media-generation/connection',
		expect.objectContaining({
			body: { workspace_id: 'studio', provider: 'second', api_key: 'secret' }
		})
	);

	cleanup();
	queryClient.clear();
	setup({});
	await button('Add key').click();
	await expect.element(page.getByLabelText('First API key')).toBeVisible();
	await expect.element(page.getByLabelText('Provider')).not.toBeInTheDocument();
});

it('offers an own key beside the server key and says what removing it does', async () => {
	setup({ configured: true, server_key: true, provider: 'first' });
	await expect.element(page.getByText("This workspace uses the server's key.")).toBeVisible();
	await expect.element(button('Remove key')).not.toBeInTheDocument();
	await expect.element(button('Add key')).toBeEnabled();

	cleanup();
	queryClient.clear();
	setup({ configured: true, workspace_key: true, server_key: true, provider: 'first' });
	await expect.element(page.getByText('This workspace uses a saved key.')).toBeVisible();
	await button('Remove key').click();
	await expect
		.element(page.getByRole('dialog'))
		.toHaveTextContent("This workspace will use the server's key instead.");
});
