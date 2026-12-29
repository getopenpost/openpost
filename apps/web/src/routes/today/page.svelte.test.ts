import { afterEach, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import { QueryClientProvider } from '@tanstack/svelte-query';
import { client, type Workspace } from '#lib/api/client.ts';
import { queryClient } from '#lib/query/client.ts';
import { todayQueryAPI } from '#lib/query/today.ts';
import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
import type { Publication } from '../publications/post-item.ts';
import TodayPage from './+page.svelte';
import '../layout.css';

afterEach(() => {
	workspaceCtx.currentWorkspace = null;
	workspaceCtx.settingsWorkspaceID = '';
	queryClient.clear();
	vi.restoreAllMocks();
});

it('saves a move once and restores the original time on refusal while refresh is pending', async () => {
	await page.viewport(1100, 780);
	// SAFETY: this day only needs the workspace id and edit permission.
	workspaceCtx.currentWorkspace = { id: 'ws', can_edit: true } as Workspace;
	workspaceCtx.settingsWorkspaceID = 'ws';
	const at = '2035-09-11T12:00:00Z';
	const post: Publication = {
		id: 'launch',
		workspace_id: 'ws',
		revision: 1,
		title: 'Launch',
		source_text: 'Launch',
		scheduled_at: at,
		status: 'scheduled',
		created_at: at,
		updated_at: at,
		created_by: 'user-1',
		content_profile: 'text',
		creation_preset: '',
		creation_source: 'web',
		intent: '',
		media: [],
		metadata: {},
		random_delay_inherited: false,
		random_delay_minutes: 0,
		repost_override: { mode: 'inherit' },
		segments: [],
		renditions: []
	};
	const read = vi
		.spyOn(todayQueryAPI, 'today')
		.mockResolvedValueOnce({
			timezone: 'UTC',
			days: [
				{
					date: '2035-09-11',
					starts_at: '2035-09-11T00:00:00Z',
					ends_at: '2035-09-12T00:00:00Z',
					posts: [post],
					free_times: []
				}
			],
			failed: { posts: [], total: 0 },
			week: { sent: { value: 0, daily: [] } }
		})
		.mockReturnValue(new Promise(() => {}));
	vi.spyOn(client, 'GET').mockImplementation(
		vi.fn().mockResolvedValue({ data: [], response: new Response() })
	);
	const refusal = Promise.withResolvers<never>();
	const save = vi.spyOn(client, 'PUT').mockReturnValue(refusal.promise);
	const screen = await render(
		TodayPage,
		{},
		{ wrapper: QueryClientProvider, wrapperProps: { client: queryClient } }
	);
	const card = screen.getByRole('link', { name: /Launch/ });
	await expect.element(card).toBeVisible();
	card.element().focus();
	await userEvent.keyboard('{Alt>}{ArrowRight}{/Alt}{Enter}');
	await expect.poll(() => save.mock.calls.length).toBe(1);
	const time = () => document.querySelector('[data-today-card] time')?.getAttribute('datetime');
	await expect.poll(time).toBe('2035-09-11T12:15:00.000Z');
	await userEvent.keyboard('{Alt>}{ArrowRight}{/Alt}');
	expect.soft(document.querySelector('[data-today-card].moving')).toBeNull();
	await userEvent.keyboard('{Escape}');
	refusal.reject(new Error('Refused'));
	await expect.poll(() => read.mock.calls.length).toBeGreaterThan(1);
	await expect.poll(time).toBe(at);
	expect(save).toHaveBeenCalledOnce();
});
