import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import { QueryClient, QueryClientProvider } from '@tanstack/svelte-query';
import { client, type Workspace } from '#lib/api/client.ts';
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
	vi.spyOn(workflowQueryAPI, 'runSummaries').mockResolvedValue([]);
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

it('retries a lost connection create until the secret changes or the dialog resets', async () => {
	const post = vi.fn().mockRejectedValue(new Error('Response lost'));
	vi.spyOn(client, 'POST').mockImplementation(post);
	const secret = page.getByLabelText('Personal access token');
	const save = page.getByRole('button', { name: 'Save connection' });
	await secret.fill('first-secret');
	await save.click();
	await expect.element(page.getByText('The workflow operation failed.')).toBeVisible();
	await save.click();
	await secret.fill('second-secret');
	await save.click();
	await page.getByRole('button', { name: 'Cancel' }).click();
	await page.getByRole('button', { name: 'Add connection' }).click();
	await page.getByLabelText('Connection name').fill('Releases');
	await secret.fill('second-secret');
	await save.click();

	expect(post).toHaveBeenCalledTimes(4);
	const keys = post.mock.calls.map(([, request]) => request.params.header['Idempotency-Key']);
	for (const key of keys) expect(key).toMatch(/^[a-f0-9-]{36}$/);
	expect(keys[1]).toBe(keys[0]);
	expect(keys[2]).not.toBe(keys[1]);
	expect(keys[3]).not.toBe(keys[2]);
});
