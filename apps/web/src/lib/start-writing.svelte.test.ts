import { afterEach, expect, it, vi } from 'vitest';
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
	window.openPostBootstrap = undefined;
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

it('answers the first read with the request the page already made, for that workspace only', async () => {
	const answer = (name: string) => Response.json({ authenticated: true, user: { id: name } });
	const network = vi.fn(async () => answer('network'));
	const api = createAppBootstrapQueryAPI(createSettlingApiClient(network));
	const read = async (workspace: string) =>
		(await api.getAppBootstrap(workspace, new AbortController().signal)).user?.id;

	window.openPostBootstrap = { workspace: 'a', response: Promise.resolve(answer('early')) };
	expect(await read('a')).toBe('early');
	expect(network).not.toHaveBeenCalled();
	expect(await read('a')).toBe('network');

	window.openPostBootstrap = { workspace: 'a', response: Promise.resolve(answer('early')) };
	expect(await read('b')).toBe('network');
	expect(network).toHaveBeenCalledTimes(2);
});
