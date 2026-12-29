import { promptQueryKeys } from '@openpost/query-catalog';
import { QueryClientProvider } from '@tanstack/svelte-query';
import { afterEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { cleanup, render } from 'vitest-browser-svelte';
import { client } from '#lib/api/client.ts';
import { queryClient } from '#lib/query/client.ts';
import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
import Prompts from './+page.svelte';
import '../layout.css';

afterEach(() => {
	cleanup();
	queryClient.clear();
	workspaceCtx.currentWorkspace = null;
	vi.restoreAllMocks();
});

it('keeps the submitted prompt intact and reports a failed save inside its editor', async () => {
	await page.viewport(320, 800);
	workspaceCtx.currentWorkspace = {
		id: 'studio',
		name: 'Studio',
		organization_id: 'owner',
		organization_name: 'Team',
		organization_role: 'owner',
		avatar_url: '',
		color: '',
		role: 'editor',
		can_edit: true,
		can_connect: true,
		can_approve: true,
		created_at: '2026-09-01T10:00:00Z',
		sso_required: false,
		sso_authenticated: true,
		sso_identity_linked: true,
		review_only_access: false
	};
	queryClient.setQueryData(promptQueryKeys.categories(), ['Developer']);
	queryClient.setQueryData(promptQueryKeys.list('studio'), []);
	const pending = Promise.withResolvers<never>();
	const save = vi.spyOn(client, 'POST').mockReturnValueOnce(pending.promise);
	const screen = await render(
		Prompts,
		{},
		{ wrapper: QueryClientProvider, wrapperProps: { client: queryClient } }
	);
	await screen.getByRole('button', { name: 'Add prompt' }).first().click();
	const dialog = page.getByRole('dialog');
	const field = dialog.getByLabelText('Prompt text');
	const text = 'What surprised you about shipping the first version?';
	await field.fill(text);
	await dialog.getByRole('button', { name: 'Add prompt' }).click();
	expect(save).toHaveBeenCalledOnce();
	await expect.element(field).toBeDisabled();
	pending.reject(new TypeError('Failed to fetch'));
	await expect.element(dialog.getByRole('alert')).toHaveTextContent('Could not create this prompt');
	await expect.element(field).toBeEnabled();
	await expect.element(field).toHaveValue(text);
});
