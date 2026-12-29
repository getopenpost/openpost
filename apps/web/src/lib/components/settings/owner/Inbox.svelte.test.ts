import { QueryClientProvider } from '@tanstack/svelte-query';
import { afterEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { cleanup, render } from 'vitest-browser-svelte';
import { client } from '#lib/api/client.ts';
import { queryClient } from '#lib/query/client.ts';
import { auth } from '#lib/stores/auth.ts';
import { m } from '#lib/paraglide/messages.js';
import Inbox from './Inbox.svelte';
import '../../../../routes/layout.css';

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
	queryClient.clear();
	sessionStorage.clear();
	document.documentElement.style.removeProperty('font-size');
	document.documentElement.removeAttribute('dir');
});

it('keeps a private note separate from a first message and retries the same send after a lost response', async () => {
	await page.viewport(320, 800);
	document.documentElement.style.fontSize = '24px';
	document.documentElement.dir = 'rtl';
	const person = {
		user_id: 'ana',
		test: true,
		name: 'Aleksandra Wiśniewska-Kowalczyk',
		email: 'bartholomew.fitzgerald@northwind-industries-holdings.example.com',
		can_message: true,
		last_message_id: '',
		status: 'none',
		priority: 'normal'
	};
	const get = vi.fn().mockImplementation(async (path: string) => ({
		response: new Response(),
		data: path.endsWith('inbox')
			? { people: [person], has_more: false }
			: {
					person,
					messages: [],
					notes: [],
					has_older: false,
					has_older_notes: false
				}
	}));
	vi.spyOn(client, 'GET').mockImplementation(get);
	const post = vi
		.fn()
		.mockResolvedValueOnce({ response: new Response(null, { status: 204 }) })
		.mockRejectedValueOnce(new TypeError('offline'))
		.mockResolvedValue({ response: new Response(null, { status: 204 }) });
	vi.spyOn(client, 'POST').mockImplementation(post);
	const { container } = render(
		Inbox,
		{ onCustomer: vi.fn(), onFeedback: vi.fn() },
		{ wrapper: QueryClientProvider, wrapperProps: { client: queryClient } }
	);
	container.style.padding = '16px';
	await page.getByRole('button', { name: m.notifications_event_new_message() }).click();
	await page.getByRole('button', { name: person.name + ' ' + person.email }).click();
	await expect.element(page.getByText(m.owner_active_test())).toBeVisible();
	expect(post).not.toHaveBeenCalled();
	const field = page.getByRole('textbox', { name: m.owner_inbox_write() });
	await field.fill('Hi Ana');
	await page.getByRole('tab', { name: m.owner_inbox_note() }).click();
	await page.getByRole('textbox', { name: m.owner_inbox_note() }).fill('Private reminder');
	await page.getByRole('button', { name: m.scratchpad_save_note() }).click();
	await page.getByRole('tab', { name: m.engagement_reply() }).click();
	await expect.element(field).toHaveValue('Hi Ana');
	expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(320);
	const send = page.getByRole('button', { name: m.founder_send() });
	await send.click();
	await expect.element(page.getByText(m.owner_inbox_send_failed())).toBeVisible();
	await send.click();
	await expect.element(field).toHaveValue('');
	expect(post).toHaveBeenCalledTimes(3);
	expect(post.mock.calls[0][0]).toBe('/admin/owner/inbox/{user_id}/notes');
	expect(post.mock.calls[0][1].body.text).toBe('Private reminder');
	expect(post.mock.calls[1][0]).toBe('/admin/owner/inbox/{user_id}/messages');
	expect(post.mock.calls[1][1].params.path.user_id).toBe('ana');
	expect(post.mock.calls[1][1].body.text).toBe('Hi Ana');
	expect(post.mock.calls[2]).toEqual(post.mock.calls[1]);
});

it('keeps an unsent reply for its customer, adds a prepared one, and forgets it once sent', async () => {
	vi.spyOn(auth, 'captureIdentity').mockReturnValue({ userID: 'owner', epoch: 1 });
	const person = (user_id: string, name: string) => ({
		user_id,
		test: false,
		name,
		email: `${user_id}@example.com`,
		can_message: true,
		last_message_id: '',
		status: 'none',
		priority: 'normal'
	});
	const people = [person('ana', 'Ana'), person('rui', 'Rui')];
	const get = vi
		.fn()
		.mockImplementation(
			async (path: string, options: { params: { path?: { user_id: string } } }) => ({
				response: new Response(),
				data: path.endsWith('inbox')
					? { people, has_more: false }
					: {
							person: people.find((p) => p.user_id === options.params.path?.user_id),
							messages: [],
							notes: [],
							has_older: false,
							has_older_notes: false
						}
			})
		);
	vi.spyOn(client, 'GET').mockImplementation(get);
	const post = vi.fn().mockResolvedValue({ response: new Response(null, { status: 204 }) });
	vi.spyOn(client, 'POST').mockImplementation(post);
	const open = (props: { userId?: string; draft?: string }) =>
		render(
			Inbox,
			{ onCustomer: vi.fn(), onFeedback: vi.fn(), ...props },
			{ wrapper: QueryClientProvider, wrapperProps: { client: queryClient } }
		);
	const field = page.getByRole('textbox', { name: m.owner_inbox_write() });
	const back = page.getByRole('button', { name: m.common_back(), exact: true });

	const first = open({});
	await page.getByRole('button', { name: 'Ana ana@example.com' }).click();
	await field.fill('Half a thought');
	await back.click();
	await page.getByRole('button', { name: 'Rui rui@example.com' }).click();
	await expect.element(field).toHaveValue('');
	await first.unmount();

	const second = open({ userId: 'ana', draft: 'Your payment failed.' });
	await expect.element(field).toHaveValue('Half a thought\n\nYour payment failed.');
	await page.getByRole('button', { name: m.founder_send() }).click();
	await expect.element(field).toHaveValue('');
	await second.unmount();

	open({ userId: 'ana' });
	await expect.element(field).toHaveValue('');
	expect(post).toHaveBeenCalledTimes(1);
});
