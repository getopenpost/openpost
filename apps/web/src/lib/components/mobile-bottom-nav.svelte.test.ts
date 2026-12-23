import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import { QueryClient, QueryClientProvider } from '@tanstack/svelte-query';
import { inboxQueryKeys, workflowQueryKeys } from '@openpost/query-catalog';
import type { Workspace } from '#lib/api/client.ts';
import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
import MobileBottomNav from './mobile-bottom-nav.svelte';
import '../../routes/layout.css';

const { goto } = vi.hoisted(() => ({ goto: vi.fn() }));
// oxlint-disable-next-line anti-slop/no-module-mocking
vi.mock('$app/navigation', () => ({ goto }));
// oxlint-disable-next-line anti-slop/no-module-mocking
vi.mock('$app/state', () => ({ page: { url: new URL('https://app.example/today') } }));

// SAFETY: The bar reads only the fields listed here.
const workspace = {
	id: 'workspace-counts',
	name: 'Tejo',
	role: 'admin',
	can_edit: true,
	can_approve: true
} as Workspace;

async function show(states: string[], unread: number) {
	const client = new QueryClient({
		defaultOptions: { queries: { retry: false, staleTime: Infinity } }
	});
	client.setQueryData(inboxQueryKeys.summary(workspace.id), {
		unread_conversations: unread,
		unread_comments: 0
	});
	client.setQueryData(
		workflowQueryKeys.runSummaries(workspace.id),
		states.map((state, index) => ({ id: String(index), state }))
	);
	return render(MobileBottomNav, {}, { wrapper: QueryClientProvider, wrapperProps: { client } });
}

beforeEach(async () => {
	await page.viewport(390, 780);
	workspaceCtx.currentWorkspace = workspace;
});
afterEach(() => {
	workspaceCtx.currentWorkspace = null;
	goto.mockReset();
});

it('counts unread and waiting work, and opens the runs that wait', async () => {
	const screen = await show(['awaiting_approval', 'succeeded', 'awaiting_approval'], 120);
	const inbox = screen.getByRole('link', { name: 'Inbox, 120 unread' });
	await expect.element(inbox).toHaveTextContent('99+');

	await screen.getByRole('button', { name: 'More, 2 waiting' }).click();
	await page.getByRole('menuitem', { name: 'Automations, 2 waiting' }).click();
	expect(goto).toHaveBeenCalledWith('/workflows?tab=runs');
});

it('stays plain when nothing waits', async () => {
	const screen = await show(['succeeded'], 0);
	await expect.element(screen.getByRole('link', { name: 'Inbox', exact: true })).toBeVisible();
	await screen.getByRole('button', { name: 'More', exact: true }).click();
	await page.getByRole('menuitem', { name: 'Automations', exact: true }).click();
	expect(goto).toHaveBeenCalledWith('/workflows');
});
