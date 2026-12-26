import { afterEach, expect, it, vi } from 'vitest';
import type { PostTextValue } from '@openpost/platform-text/mentions';
import { render } from 'vitest-browser-svelte';
// The source component, so the editor contract is tested without a package build.
import PostEditor from '../../../../packages/ui/src/lib/components/post-editor.svelte';
import { createAppBootstrapQueryAPI } from '#lib/query/bootstrap.ts';
import { createSettlingApiClient } from '#lib/api/client.ts';
import { dropStartWriting, handOverStartWriting, type StartWriting } from './start-writing.ts';

function startWith(text: string) {
	const field = document.createElement('textarea');
	field.id = 'openpost-start-writing';
	document.body.append(field);
	window.openPostStart = { composing: false, files: [] };
	field.focus();
	field.value = text;
	return field;
}

afterEach(() => {
	dropStartWriting();
	window.openPostStartReads = undefined;
});

it('hands the words over once, with the caret where it was', async () => {
	const field = startWith('One two');
	field.setSelectionRange(3, 3);
	const accept = vi.fn<(writing: StartWriting) => boolean>(() => true);
	await handOverStartWriting(accept);
	await handOverStartWriting(accept);
	expect(accept).toHaveBeenCalledExactlyOnceWith({
		text: 'One two',
		caret: 3,
		files: [],
		focused: true
	});
	expect(field.isConnected).toBe(false);
});

it('puts the very next key after the words, not in front of them', async () => {
	let body = '';
	const { component: editor } = await render(PostEditor, {
		id: 'post',
		label: 'Post text',
		value: { body: '' },
		onchange: (next: PostTextValue) => (body = next.body)
	});
	const field = startWith('We shipped it');
	field.setSelectionRange(13, 13);
	await handOverStartWriting(({ text, caret }) => {
		editor.insertText(text);
		editor.focusAt(caret);
		return true;
	});
	// No frame has passed since the text box went away.
	document.execCommand('insertText', false, '!');
	await vi.waitFor(() => expect(body).toBe('We shipped it!'));
});

it('keeps the words until an editor is there to take them', async () => {
	const field = startWith('Not yet');
	await handOverStartWriting(() => false);
	expect(field.isConnected).toBe(true);
	expect(field.value).toBe('Not yet');
});

it('waits for an unfinished composition before moving the words', async () => {
	const field = startWith('に');
	window.openPostStart!.composing = true;
	let taken = '';
	const handedOver = handOverStartWriting(({ text }) => {
		taken = text;
		return true;
	});
	await new Promise((resolve) => setTimeout(resolve, 20));
	expect(taken).toBe('');
	field.value = '日本';
	window.openPostStart!.composing = false;
	field.dispatchEvent(new CompositionEvent('compositionend'));
	await handedOver;
	expect(taken).toBe('日本');
});

it('leaves the focus with whoever moved on', async () => {
	startWith('Draft');
	const button = document.createElement('button');
	document.body.append(button);
	button.focus();
	let focused = true;
	await handOverStartWriting((writing) => {
		focused = writing.focused;
		return true;
	});
	button.remove();
	expect(focused).toBe(false);
});

const answer = (name: string) => Response.json({ authenticated: true, user: { id: name } });
const early = (workspace: string) => ({
	[`/api/v1/app/bootstrap?preferred_workspace_id=${workspace}`]: Promise.resolve(answer('early'))
});

it('answers a read with the request the page already made, once and for that address only', async () => {
	const network = vi.fn(async () => answer('network'));
	const api = createAppBootstrapQueryAPI(createSettlingApiClient(network));
	const read = async (workspace: string) =>
		(await api.getAppBootstrap(workspace, new AbortController().signal)).user?.id;

	window.openPostStartReads = early('a');
	expect(await read('b')).toBe('network');
	expect(await read('a')).toBe('early');
	expect(await read('a')).toBe('network');
	expect(network).toHaveBeenCalledTimes(2);
});

it('drops the early answers once something changed on the server', async () => {
	const network = vi.fn(async () => answer('network'));
	const client = createSettlingApiClient(network);
	window.openPostStartReads = early('a');
	await client.POST('/auth/logout', {});
	const read = createAppBootstrapQueryAPI(client).getAppBootstrap(
		'a',
		new AbortController().signal
	);
	expect((await read).user?.id).toBe('network');
});
