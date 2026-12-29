import { afterEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import { QueryClientProvider } from '@tanstack/svelte-query';
import { client, type Workspace } from '#lib/api/client.ts';
import { queryClient } from '#lib/query/client.ts';
import { inboxQueryAPI } from '#lib/query/inbox.ts';
import { auth } from '#lib/stores/auth.ts';
import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
import { PostCommands } from '../publications/post-commands.svelte.ts';
import type { WaitingPerson } from './needs-you.ts';
import NeedsYou from './needs-you.svelte';
import '../layout.css';

afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
	workspaceCtx.currentWorkspace = null;
	queryClient.clear();
	sessionStorage.removeItem('openpost:inbox:reader:ws:engagement:replies');
});

it('keeps a rejected reply editable even after its sent confirmation would expire', async () => {
	await page.viewport(320, 640);
	const at = '2026-12-29T10:00:00Z';
	// SAFETY: the reply row reads only the displayed fields and the destination.
	const person = {
		id: 'one',
		workspace_id: 'ws',
		author_name: 'Aleksandra Wiśniewska-Kowalczyk',
		body: 'https://northwind.example.com/release-notes/platform-integrations/december',
		platform: 'mastodon',
		created_at: at,
		can_reply: true,
		follow_up_at: at
	} as WaitingPerson;
	// SAFETY: PostCommands only needs the active workspace and edit permission here.
	workspaceCtx.currentWorkspace = { id: 'ws', can_edit: true } as Workspace;
	vi.spyOn(auth, 'captureIdentity').mockReturnValue({ userID: 'reader', epoch: 1 });
	vi.spyOn(auth, 'isIdentityCurrent').mockReturnValue(true);
	const pending = Promise.withResolvers<void>();
	const post = vi
		.fn()
		.mockResolvedValue({})
		.mockImplementationOnce(async () => {
			await pending.promise;
			return { data: { job_id: 'job' } };
		});
	vi.spyOn(client, 'POST').mockImplementation(post);
	vi.spyOn(inboxQueryAPI, 'getJob').mockResolvedValue({
		id: 'job',
		status: 'failed',
		attempts: 1,
		max_attempts: 1,
		created_at: at,
		run_at: at,
		type: 'reply'
	});
	const screen = await render(
		NeedsYou,
		{
			workspaceId: 'ws',
			accounts: [],
			reviews: [],
			commands: new PostCommands(() => {}),
			canManageAccounts: true,
			requiresReview: false,
			now: Date.parse(at) + 3600000,
			today: {
				timezone: 'UTC',
				days: [],
				failed: { posts: [], total: 0 },
				week: { sent: { value: 0, daily: [] } },
				waiting: { items: [person], total: 1 }
			}
		},
		{ wrapper: QueryClientProvider, wrapperProps: { client: queryClient } }
	);
	const reply = screen.getByRole('button', { name: /Reply to/ });

	await reply.click();
	const field = screen.getByRole('textbox');
	await field.fill('Thanks for the update!');
	await screen.getByRole('button', { name: 'Send' }).click();
	expect(post).toHaveBeenCalledOnce();
	expect.soft(field.element()).toHaveProperty('readOnly', true);
	vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
	pending.resolve();
	await vi.advanceTimersByTimeAsync(50);
	await expect.element(screen.getByRole('alert')).toBeVisible();
	await vi.advanceTimersByTimeAsync(1200);
	vi.useRealTimers();
	await expect.element(field).toHaveValue('Thanks for the update!');
	await expect.element(field).not.toHaveAttribute('readonly');
});
