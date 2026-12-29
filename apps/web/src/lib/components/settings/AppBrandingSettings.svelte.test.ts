import { QueryClientProvider } from '@tanstack/svelte-query';
import { appBrandingQueryKey } from '@openpost/query-catalog';
import { afterEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { cleanup, render } from 'vitest-browser-svelte';
import { client } from '#lib/api/client.ts';
import { m } from '#lib/paraglide/messages.js';
import { queryClient } from '#lib/query/client.ts';
import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
import AppBrandingSettings from './AppBrandingSettings.svelte';

afterEach(() => {
	cleanup();
	workspaceCtx.reset();
	queryClient.clear();
	vi.restoreAllMocks();
});

const branding = (revision: number, display_name: string) => ({
	organization_id: 'org',
	revision,
	enabled: true,
	can_manage: true,
	organization: { display_name },
	effective: { display_name }
});

it('keeps the draft through a failed refresh and never overwrites a newer change', async () => {
	const get = vi
		.fn()
		.mockResolvedValueOnce({ data: branding(1, 'Northwind'), response: new Response() })
		.mockResolvedValueOnce({
			error: { status: 400, detail: 'bad request' },
			response: new Response(null, { status: 400 })
		})
		.mockResolvedValue({ data: branding(2, 'Changed elsewhere'), response: new Response() });
	vi.spyOn(client, 'GET').mockImplementation(get);
	const put = vi.fn().mockResolvedValue({
		error: { status: 409, detail: 'branding changed' },
		response: new Response(null, { status: 409 })
	});
	vi.spyOn(client, 'PUT').mockImplementation(put);
	vi.spyOn(console, 'error').mockImplementation(() => {});
	workspaceCtx.currentWorkspace = {
		id: 'studio',
		name: 'Studio',
		avatar_url: '',
		color: '#f97316',
		created_at: '2026-01-01T00:00:00Z',
		organization_id: 'org',
		organization_name: 'Northwind',
		organization_role: 'owner',
		role: 'admin',
		can_edit: true,
		can_connect: true,
		can_approve: true,
		sso_required: false,
		sso_authenticated: true,
		sso_identity_linked: true,
		review_only_access: false
	};
	render(
		AppBrandingSettings,
		{},
		{ wrapper: QueryClientProvider, wrapperProps: { client: queryClient } }
	);
	const name = page.getByRole('textbox', { name: m.app_branding_name() });
	await name.fill('Northwind Labs');

	const refresh = () => queryClient.refetchQueries({ queryKey: appBrandingQueryKey('studio') });
	await refresh();
	await expect.element(page.getByText(m.app_branding_load_error())).toBeVisible();
	await expect.element(name).toHaveValue('Northwind Labs');

	await refresh();
	await expect.element(name).toHaveValue('Northwind Labs');
	await page.getByRole('button', { name: m.common_save_changes() }).click();
	await expect.poll(() => put.mock.calls.length).toBe(1);
	expect(put.mock.calls[0][1].body).toMatchObject({
		expected_revision: 1,
		profile: { display_name: 'Northwind Labs' }
	});
	await expect.element(name).toHaveValue('Northwind Labs');
});
