import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render } from 'vitest-browser-svelte';
import {
	draftTransferOrigin,
	draftTransferTimeoutMS,
	type ToolDraft
} from '@openpost/draft-transfer';
import DraftImportPage from './+page.svelte';

const { token, readToolDraft, storeToolDraft, goto } = vi.hoisted(() => ({
	token: crypto.randomUUID(),
	readToolDraft: vi.fn(),
	storeToolDraft: vi.fn(),
	goto: vi.fn()
}));
// oxlint-disable-next-line anti-slop/no-module-mocking
vi.mock('$app/state', () => ({
	page: { url: new URL(`https://app.example/draft-import?token=${token}`) }
}));
// oxlint-disable-next-line anti-slop/no-module-mocking
vi.mock('$app/navigation', () => ({ goto }));
// oxlint-disable-next-line anti-slop/no-module-mocking
vi.mock('#lib/composer/tool-draft-storage.ts', () => ({
	readToolDraft,
	storeToolDraft
}));

afterEach(() => {
	cleanup();
	vi.useRealTimers();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
	vi.clearAllMocks();
});

async function receiveDraft() {
	const read = Promise.withResolvers<ToolDraft | null>();
	const save = Promise.withResolvers<void>();
	readToolDraft.mockReturnValue(read.promise);
	storeToolDraft.mockReturnValue(save.promise);
	vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] });
	vi.stubGlobal('opener', window);
	const send = vi.spyOn(window, 'postMessage').mockImplementation(() => {});
	const screen = await render(DraftImportPage);

	await vi.advanceTimersByTimeAsync(2000);
	expect(send).not.toHaveBeenCalled();
	read.resolve(null);
	await vi.advanceTimersByTimeAsync(0);
	expect(send).toHaveBeenCalledWith({ type: 'openpost:tool-ready', token }, draftTransferOrigin);

	const draft = { version: 1, parts: ['My draft'], files: [], link: '' };
	window.dispatchEvent(
		new MessageEvent('message', {
			source: window,
			origin: draftTransferOrigin,
			data: { type: 'openpost:tool-draft', token, draft }
		})
	);
	expect(storeToolDraft).toHaveBeenCalledWith(token, draft);
	send.mockClear();
	return { send, save, screen };
}

it('waits for recovery and stops requesting copies once the draft arrives', async () => {
	const { send, save } = await receiveDraft();
	await vi.advanceTimersByTimeAsync(2000);
	expect(send).not.toHaveBeenCalled();
	save.resolve();
	await vi.advanceTimersByTimeAsync(0);
	expect(send).toHaveBeenCalledWith({ type: 'openpost:tool-saved', token }, draftTransferOrigin);
	expect(goto).toHaveBeenCalledTimes(1);
});

it('does not open a stale draft when a save completes after the retry notice', async () => {
	const { send, save, screen } = await receiveDraft();
	await vi.advanceTimersByTimeAsync(draftTransferTimeoutMS);
	expect(screen.container.textContent).toContain('Return to the tool');
	save.resolve();
	await vi.advanceTimersByTimeAsync(0);
	expect(send).not.toHaveBeenCalled();
	expect(goto).not.toHaveBeenCalled();
});
