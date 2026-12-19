import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import { QueryClient, QueryClientProvider } from '@tanstack/svelte-query';
import type { Workspace } from '#lib/api/client.ts';
import { workflowQueryAPI } from '#lib/query/workflows.ts';
import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
import Connections from './+page.svelte';
import '../../layout.css';

const workspace: Workspace = {
	id: 'workspace-a',
	name: 'Studio',
	avatar_url: '',
	color: '#f97316',
	created_at: '2026-09-01T10:00:00Z',
	organization_id: '',
	organization_name: '',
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

beforeEach(async () => {
	vi.spyOn(workflowQueryAPI, 'connections').mockResolvedValue([]);
	workspaceCtx.currentWorkspace = workspace;
	render(
		Connections,
		{},
		{
			wrapper: QueryClientProvider,
			wrapperProps: { client: new QueryClient() }
		}
	);
	await page.getByRole('button', { name: 'Add connection' }).click();
	await page.getByLabelText('Connection name').fill('Releases');
});

afterEach(() => {
	workspaceCtx.currentWorkspace = null;
	vi.restoreAllMocks();
});

it('starts with a clean connection after cancelling a custom header', async () => {
	await page.getByLabelText('Authentication', { exact: true }).click();
	await page.getByRole('option', { name: 'API key header' }).click();
	await page.getByLabelText('Allowed host').fill('api.example.com');
	await page.getByLabelText('Header name').fill('X-Test');
	await page.getByRole('button', { name: 'Cancel' }).click();
	await page.getByRole('button', { name: 'Add connection' }).click();
	await expect.element(page.getByLabelText('Connection name')).toHaveValue('');
	await expect.element(page.getByLabelText('Personal access token')).toHaveValue('');
	await page.getByLabelText('Authentication', { exact: true }).click();
	await page.getByRole('option', { name: 'API key header' }).click();
	await expect.element(page.getByLabelText('Allowed host')).toHaveValue('');
	await expect.element(page.getByLabelText('Header name')).toHaveValue('X-API-Key');
});

it('discards an unsaved secret when switching workspaces', async () => {
	await page.getByLabelText('Personal access token').fill('test-only');
	workspaceCtx.currentWorkspace = { ...workspace, id: 'workspace-b' };
	await expect.element(page.getByRole('dialog')).not.toBeInTheDocument();
});
