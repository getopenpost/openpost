import { afterEach, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { SvelteURL } from 'svelte/reactivity';
import { page as route } from '$app/state';
import { page } from 'vitest/browser';
import { QueryClientProvider } from '@tanstack/svelte-query';
import { workflowQueryKeys } from '@openpost/query-catalog';
import { client, type Workspace } from '#lib/api/client.ts';
import { queryClient } from '#lib/query/client.ts';
import Workflows from './+page.svelte';
import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
import '../layout.css';

afterEach(() => {
	workspaceCtx.currentWorkspace = null;
	queryClient.clear();
	vi.restoreAllMocks();
});

it('keeps a pending retry and its error on the run that started it', async () => {
	await page.viewport(320, 680);
	const url = new SvelteURL('https://example.com/workflows?run=one');
	vi.spyOn(route, 'url', 'get').mockReturnValue(url);
	// SAFETY: the preview needs only the current workspace id and role.
	workspaceCtx.currentWorkspace = { id: 'ws', role: 'admin' } as Workspace;
	vi.spyOn(client, 'GET').mockImplementation(
		vi.fn().mockResolvedValue({ data: [], response: new Response() })
	);
	for (const id of ['one', 'two']) {
		queryClient.setQueryData(workflowQueryKeys.run('ws', id), {
			id,
			workspace_id: 'ws',
			workflow_name: 'ContinuousDeploymentNotificationWorkflowForProduction-' + id,
			workflow_id: 'wf',
			mode: 'preview',
			state: 'succeeded',
			workflow_revision: 1,
			revision: 1,
			created_at: '2026-09-10T12:00:00Z',
			steps: [],
			definition: { source: { kind: 'manual' }, steps: [] }
		});
	}
	const pending = Promise.withResolvers<never>();
	const retry = vi.spyOn(client, 'POST').mockReturnValue(pending.promise);
	const screen = await render(
		Workflows,
		{},
		{ wrapper: QueryClientProvider, wrapperProps: { client: queryClient } }
	);
	const again = screen.getByRole('button', { name: 'Run again' });
	await again.click();
	expect(retry).toHaveBeenCalledOnce();
	url.searchParams.set('run', 'two');
	await expect.element(screen.getByRole('link', { name: /Production-two/ })).toBeVisible();
	expect.soft(again.element()).toBeEnabled();
	expect.soft(document.documentElement.scrollWidth).toBeLessThanOrEqual(window.innerWidth);
	pending.reject(new Error('Retry of first run failed.'));
	await new Promise((resolve) => setTimeout(resolve, 0));
	expect(screen.getByText('Retry of first run failed.').query()).toBeNull();
});
