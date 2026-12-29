import { afterEach, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import { QueryClientProvider } from '@tanstack/svelte-query';
import { inboxQueryKeys, type Person } from '@openpost/query-catalog';
import type { Workspace } from '#lib/api/client.ts';
import { queryAPI } from '#lib/query/api.ts';
import { queryClient } from '#lib/query/client.ts';
import { featureQueryAPI } from '#lib/query/features.ts';
import { inboxQueryAPI } from '#lib/query/inbox.ts';
import { peopleQueryAPI } from '#lib/query/people.ts';
import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
import { auth } from '#lib/stores/auth.ts';
import MessagesInbox from './messages-inbox.svelte';
import '../../layout.css';

const at = '2026-12-21T11:00:00Z';
const key = 'openpost:inbox:reader:inbox-test:messages:drafts';
const first = {
	id: 'maria',
	name: 'Maria',
	platform: 'mastodon',
	messages: 2,
	reviews: 0,
	comments: 0,
	mentions: 0
};

afterEach(() => {
	workspaceCtx.currentWorkspace = null;
	queryClient.clear();
	vi.restoreAllMocks();
	sessionStorage.removeItem(key);
});

function show() {
	// SAFETY: only id and edit permission are read by this inbox.
	workspaceCtx.currentWorkspace = { id: 'inbox-test', can_edit: true } as Workspace;
	queryClient.setQueryData(inboxQueryKeys.summary('inbox-test'), {
		unread_comments: 0,
		unread_conversations: 2
	});
	vi.spyOn(auth, 'captureIdentity').mockReturnValue({ userID: 'reader', epoch: 1 });
	vi.spyOn(queryAPI, 'listAccounts').mockResolvedValue([
		{
			id: 'acc',
			platform: 'mastodon',
			account_id: 'our-id',
			account_username: 'studio',
			account_avatar_url: '',
			slug: 'studio',
			publishing_backend: 'native',
			instance_url: '',
			is_active: true,
			grant_destination_count: 1,
			shared_grant: false,
			messages_enabled: true,
			messaging_supported: true,
			thread_replies_supported: true
		}
	]);
	vi.spyOn(featureQueryAPI, 'listAccountFeatures').mockResolvedValue([]);
	const items = ['maria', 'ines'].map((id) => ({
		id,
		workspace_id: 'inbox-test',
		social_account_id: 'acc',
		platform: 'mastodon',
		remote_conversation_id: id,
		counterpart_remote_id: id,
		counterpart_name: id,
		counterpart_handle: id,
		counterpart_avatar_url: '',
		created_at: at,
		updated_at: at,
		unread_count: 1,
		last_message_preview: 'Hello',
		last_remote_message_id: id
	}));
	vi.spyOn(inboxQueryAPI, 'listConversations').mockResolvedValue({
		items,
		total: items.length,
		sync_states: []
	});
	vi.spyOn(inboxQueryAPI, 'listMessages').mockResolvedValue({ items: [] });
	return render(
		MessagesInbox,
		{},
		{ wrapper: QueryClientProvider, wrapperProps: { client: queryClient } }
	);
}

it('does not expose the previous history while resolving the next person', async () => {
	await page.viewport(1480, 900);
	const pending = Promise.withResolvers<Person>();
	const read = vi
		.spyOn(peopleQueryAPI, 'person')
		.mockResolvedValueOnce(first)
		.mockReturnValue(pending.promise);
	vi.spyOn(peopleQueryAPI, 'history').mockImplementation(async (_, id) => ({
		items: [{ id, text: `Earlier message from ${id}`, at, kind: 'message', conversation_id: id }]
	}));
	await show();
	await page.getByRole('button', { name: /2 messages/ }).click();
	await expect.element(page.getByText('Earlier message from maria')).toBeVisible();
	await page.getByRole('button', { name: /ines.*Hello/i }).click();
	await expect.poll(() => read.mock.calls.at(-1)?.[1]).toEqual({ conversationId: 'ines' });
	expect(page.getByText('Earlier message from maria').elements()).toHaveLength(0);
	pending.resolve({ ...first, id: 'ines', name: 'Ines' });
	await expect.element(page.getByText('Earlier message from ines')).toBeVisible();
});

it('keeps an in-flight reply through a remount and never overwrites newer words on failure', async () => {
	await page.viewport(1150, 800);
	vi.spyOn(peopleQueryAPI, 'person').mockResolvedValue(null);
	const screen = await show();
	const field = page.getByTestId('conversation-reply-composer').getByRole('textbox');
	await field.fill('First draft');
	const pending = Promise.withResolvers<Response>();
	const send = vi.spyOn(globalThis, 'fetch').mockReturnValue(pending.promise);
	await userEvent.keyboard('{Control>}{Enter}{Enter}{/Control}');
	await expect.poll(() => send.mock.calls.length).toBe(1);
	await screen.unmount();
	await show();
	await expect.element(field).toBeVisible();
	expect(field.element()).toHaveAttribute('readonly');
	expect(JSON.parse(sessionStorage.getItem(key) ?? '{}')).toEqual({ maria: 'First draft' });
	pending.resolve(Response.json({ detail: 'Rejected' }, { status: 400 }));
	await expect.element(field).toHaveValue('First draft');
	await field.fill('Revised draft');
	expect(JSON.parse(sessionStorage.getItem(key) ?? '{}')).toEqual({ maria: 'Revised draft' });
	expect(send).toHaveBeenCalledOnce();
});
