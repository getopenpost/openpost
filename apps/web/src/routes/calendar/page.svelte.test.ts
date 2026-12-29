import { afterEach, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import { SvelteURL } from 'svelte/reactivity';
import { page as route } from '$app/state';
import { QueryClientProvider } from '@tanstack/svelte-query';
import { client, type Workspace } from '#lib/api/client.ts';
import { queryClient } from '#lib/query/client.ts';
import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
import Calendar from './+page.svelte';
import '../layout.css';

afterEach(() => {
	document.documentElement.removeAttribute('dir');
	workspaceCtx.currentWorkspace = null;
	workspaceCtx.workspaces = [];
	workspaceCtx.settingsWorkspaceID = '';
	queryClient.clear();
	vi.restoreAllMocks();
});

it('selects linked dates on the compact calendar and follows the visual arrows in RTL', async () => {
	await page.viewport(320, 680);
	document.documentElement.dir = 'rtl';
	const url = new SvelteURL('https://example.com/calendar?date=2030-07-12');
	vi.spyOn(route, 'url', 'get').mockReturnValue(url);
	vi.spyOn(workspaceCtx, 'initialize').mockResolvedValue();
	// SAFETY: this read-only calendar has no posting settings or drafts.
	const workspace = { id: 'ws', name: 'Studio', role: 'viewer', can_edit: false } as Workspace;
	workspaceCtx.currentWorkspace = workspace;
	workspaceCtx.workspaces = [workspace];
	workspaceCtx.settingsWorkspaceID = workspace.id;
	vi.spyOn(client, 'GET').mockImplementation(
		vi.fn().mockResolvedValue({
			data: [],
			response: new Response(null, { headers: { 'X-Has-More': 'false' } })
		})
	);
	await render(
		Calendar,
		{},
		{ wrapper: QueryClientProvider, wrapperProps: { client: queryClient } }
	);
	const date = (key: string) =>
		document.querySelector<HTMLButtonElement>(`[data-calendar-date="${key}"]`);
	await expect.poll(() => date('2030-07-12')).toBeTruthy();
	expect.soft(date('2030-07-12')).toHaveAttribute('aria-pressed', 'true');
	date('2030-07-12')?.focus();
	await userEvent.keyboard('{ArrowLeft}');
	expect.soft(date('2030-07-13')).toHaveFocus();
	url.searchParams.set('date', '2030-09-10');
	await expect.poll(() => date('2030-09-10')?.getAttribute('aria-pressed')).toBe('true');
});
