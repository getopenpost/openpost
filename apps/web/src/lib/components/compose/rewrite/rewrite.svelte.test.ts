import { expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import '../../../../routes/layout.css';
import type { PostTextValue } from '@openpost/platform-text/mentions';
import type { RewriteRequest, RewriteResult } from '#lib/post-builder/client.ts';
import type { PlatformLimit } from '#lib/platform-limits.ts';
import type { ComposerRewrite } from './composer-rewrite.svelte';
import Fixture from './rewrite.fixture.svelte';

const ana = { provider: 'bluesky', kind: 'person', id: 'did:plc:ana' } as const;
const first = 'Olá 🎉 everyone';
const body = `${first}\n\nThe mugs that I made with @ana are out now`;
const start = new TextEncoder().encode(body.slice(0, body.indexOf('@ana'))).length;
const initial: PostTextValue = {
	body,
	mentions: [{ start, end: start + 4, text: '@ana', target: ana }]
};

async function setup(answer: (request: RewriteRequest) => string[], limits?: PlatformLimit[]) {
	const requests: RewriteRequest[] = [];
	const signals: AbortSignal[] = [];
	const values: PostTextValue[] = [];
	let rewrite!: ComposerRewrite;
	let release = () => {};
	const request = vi.fn(async (input: RewriteRequest, signal: AbortSignal) => {
		requests.push(input);
		signals.push(signal);
		await new Promise<void>((resolve) => (release = resolve));
		return {
			versions: answer(input).map((text) => ({ text, fits: true })),
			model: 'fake'
		} satisfies RewriteResult;
	});
	await render(Fixture, {
		initial,
		request,
		limits,
		onvalue: (value: PostTextValue) => values.push(value),
		onready: (value: ComposerRewrite) => (rewrite = value)
	});
	const editor = page.getByRole('textbox', { name: 'Post text' });
	const bar = page.getByRole('toolbar', { name: 'Rewrite' });
	await editor.click();
	getSelection()?.selectAllChildren(editor.element());
	getSelection()?.collapseToEnd();
	return { editor, bar, requests, signals, values, rewrite, release: () => release() };
}
const mac = navigator.platform.startsWith('Mac');
const undo = () => userEvent.keyboard(mac ? '{Meta>}z{/Meta}' : '{Control>}z{/Control}');

it('draws a change without editing, then keeps it as one undo step with its mention', async () => {
	const t = await setup(() => ['My mugs with @ana are out', '@ana and I made mugs']);
	await userEvent.keyboard('{Control>}j{/Control}');
	await t.bar.getByRole('button', { name: 'Shorter' }).click();
	await expect.element(t.bar).toHaveAttribute('data-phase', 'writing');
	t.release();
	await expect.element(t.bar).toHaveAttribute('data-phase', 'review');
	expect(t.requests[0]).toMatchObject({
		intent: 'shorter',
		before: `${first}\n\n`,
		selection: 'The mugs that I made with @ana are out now',
		mentions: ['@ana']
	});
	expect(t.values).toEqual([]);
	expect(document.querySelector('.post-change-old')).not.toBeNull();

	await userEvent.keyboard('{ArrowRight}{Tab}');
	const kept = `${first}\n\n@ana and I made mugs`;
	const at = new TextEncoder().encode(`${first}\n\n`).length;
	expect(t.values).toEqual([
		{ body: kept, mentions: [{ start: at, end: at + 4, text: '@ana', target: ana }] }
	]);
	await userEvent.keyboard('!');
	expect(t.values.at(-1)?.body).toBe(`${kept}!`);
	await undo();
	expect(t.values.at(-1)?.body).toBe(kept);
	await undo();
	expect(t.values.at(-1)).toEqual(initial);
});

it('puts the old words back on Escape and leaves the text untouched', async () => {
	const t = await setup(() => ['My mugs with @ana are out']);
	await userEvent.keyboard('{Control>}j{/Control}');
	await expect.element(t.bar.getByRole('button', { name: 'Shorter' })).toHaveFocus();
	await userEvent.keyboard('{ArrowRight}{Enter}');
	await vi.waitFor(() => expect(t.requests).toMatchObject([{ intent: 'clearer' }]));
	t.release();
	await expect.element(t.bar).toHaveAttribute('data-phase', 'review');
	await userEvent.keyboard('{Escape}');
	await expect.element(t.bar).not.toBeInTheDocument();
	expect(document.querySelector('.post-change-old, .post-change-new')).toBeNull();
	expect(t.values).toEqual([]);
	await expect.element(t.editor).toHaveFocus();
});

it('stops when someone types while it writes', async () => {
	const t = await setup(() => ['My mugs with @ana are out']);
	await userEvent.keyboard('{Control>}j{/Control}');
	await t.bar.getByRole('button', { name: 'Clearer' }).click();
	await userEvent.keyboard('!');
	await expect.element(t.bar).not.toBeInTheDocument();
	expect(t.signals[0].aborted).toBe(true);
	t.release();
	await expect.element(t.editor).toHaveTextContent('are out now!');
	expect(document.querySelector('.post-change-new')).toBeNull();
});

it('waits a beat after a selection and leaves when it is typed over', async () => {
	const t = await setup(() => []);
	await userEvent.keyboard('{Shift>}{ArrowLeft>7/}{/Shift}');
	await expect.element(t.bar, { timeout: 200 }).not.toBeInTheDocument();
	await expect.element(t.bar).toBeVisible();
	const words = document.querySelector('#post')!.getBoundingClientRect();
	expect(t.bar.element().getBoundingClientRect().bottom).toBeLessThan(words.bottom);
	await userEvent.keyboard('today');
	await expect.element(t.bar).not.toBeInTheDocument();
	expect(t.values.at(-1)?.body).toBe(`${body.slice(0, -7)}today`);
});

it('offers another try after a failure and says how far a post is still over', async () => {
	let failed = false;
	const t = await setup(() => {
		if (failed) return ['The mugs with @ana are out'];
		failed = true;
		throw new Error('offline');
	}, [{ platform: 'Bluesky', key: 'bluesky', limit: 24 }]);
	t.rewrite.fit('post');
	await vi.waitFor(() => expect(t.requests).toHaveLength(1));
	t.release();
	await expect.element(t.bar).toHaveAttribute('data-phase', 'message');
	await userEvent.keyboard('{Control>}j{/Control}{Enter}');
	await vi.waitFor(() => expect(t.requests).toHaveLength(2));
	expect(t.requests[1]).toMatchObject({
		intent: 'fit',
		selection: body,
		limits: [{ platform: 'bluesky', max_characters: 24 }]
	});
	t.release();
	await expect.element(t.bar).toHaveTextContent('Still 2 over for Bluesky');
});
