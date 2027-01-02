import '../../../routes/layout.css';
import { afterEach, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { cleanup, render } from 'vitest-browser-svelte';
import { client } from '#lib/api/client.ts';
import { queryClient } from '#lib/query/client.ts';
import Panel from './editor-chat-panel.svelte';
import { ChatError, readChatAnswer } from './stream';
import type { ChatEditor } from './types';
import type { ConversationOptions } from './conversation.svelte.ts';

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
	queryClient.clear();
});

function openPanel(ask: ConversationOptions['ask']) {
	const editor: ChatEditor = {
		projectID: 'project',
		kind: 'image',
		run: vi.fn(),
		place: vi.fn(),
		reveal: vi.fn(),
		capture: vi.fn(),
		measure: vi.fn(),
		undo: vi.fn(),
		standing: vi.fn(),
		attach: vi.fn(),
		selection: () => null,
		commands: async () => '',
		facts: async () => ''
	};
	// SAFETY: the panel reads only availability from this response.
	vi.spyOn(client, 'GET').mockResolvedValue({
		data: { available: true },
		response: new Response()
	} as never);
	const panel = render(Panel, {
		workspaceID: 'ws',
		projectID: 'project',
		sessionID: null,
		kind: 'image',
		open: true,
		ask,
		loadEditor: async () => editor
	});
	panel.container.style.cssText = 'width:320px;height:370px';
	return panel;
}

it('restores a failed prompt without overwriting words already typed for the next turn', async () => {
	const pending = Promise.withResolvers<never>();
	const ask = vi
		.fn<ConversationOptions['ask']>()
		.mockRejectedValueOnce(new ChatError('too_long'))
		.mockReturnValueOnce(pending.promise);
	openPanel(ask);
	const field = page.getByRole('textbox');
	await field.fill('Change the heading');
	await userEvent.keyboard('{Enter}');
	await expect.element(page.getByRole('alert')).toBeVisible();
	expect(field.element()).toHaveValue('Change the heading');
	await field.fill('A new request');
	await userEvent.keyboard('{Enter}');
	await field.fill('Next draft');
	pending.reject(new ChatError('offline'));
	await expect.poll(() => page.getByRole('alert').elements().length).toBe(2);
	expect(field.element()).toHaveValue('Next draft');
});

it('aborts a pending answer on close and contains long requests in the sidebar', async () => {
	const pending = Promise.withResolvers<never>();
	const ask = vi.fn<ConversationOptions['ask']>().mockReturnValue(pending.promise);
	const panel = openPanel(ask);
	panel.container.dir = 'rtl';
	const field = page.getByRole('textbox');
	await field.fill(
		'https://northwind-industries.example.com/design/feature-launch-assets-optimized-for-instagram-and-linkedin.png'
	);
	await userEvent.keyboard('{Enter}');
	await expect.poll(() => ask.mock.calls.length).toBe(1);
	const log = page.getByRole('log').element();
	expect(log.scrollWidth).toBeLessThanOrEqual(log.clientWidth);
	await panel.rerender({ open: false });
	expect(ask.mock.calls[0]?.[2].aborted).toBe(true);
	pending.reject(new DOMException('Stopped', 'AbortError'));
});

it.each([
	[
		402,
		'ai_allowance_used',
		'Your trial includes $3 of AI. You can use AI again when your paid plan starts.',
		0
	],
	[402, 'ai_allowance_busy', 'Other AI work is using the rest. Try again in a few minutes.', 1],
	[424, 'provider_access_refused', 'AI help is not working right now. Try again later.', 0]
])(
	'keeps the prompt and explains a %i %s stop from the answer stream',
	async (status, code, detail, retries) => {
		const event = JSON.stringify({ type: 'error', status, code, detail });
		openPanel(() => readChatAnswer(new Blob([event + '\n']).stream(), vi.fn()));
		const field = page.getByRole('textbox');
		await field.fill('Crop the picture to a square');
		await userEvent.keyboard('{Enter}');
		await expect.element(page.getByRole('alert')).toHaveTextContent(detail);
		expect(field.element()).toHaveValue('Crop the picture to a square');
		expect(page.getByRole('button', { name: 'Try again' }).elements()).toHaveLength(retries);
	}
);
