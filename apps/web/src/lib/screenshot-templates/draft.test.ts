import { expect, it } from 'vitest';
import { newDocument } from './document';
import { ScreenshotDraft } from './draft.svelte';

it('restores saved snapshots and their previews without reusing keys after branching', () => {
	const draft = new ScreenshotDraft(newDocument('messages'));
	const initial = draft.current;
	draft.update({ ...initial.document, title: 'Release' }, 'title');
	draft.update({ ...initial.document, title: 'Release notes' }, 'title');
	const submitted = draft.current;
	draft.update({ ...submitted.document, appearance: 'dark' });
	const dark = draft.current;
	// The first request resolves while a newer edit is on screen.
	draft.saved = submitted;
	expect(draft.dirty).toBe(true);
	draft.undo();
	expect(draft.dirty).toBe(false);
	expect(draft.current.key).toBe(submitted.key);
	draft.undo();
	expect(draft.current.document.title).toBe(initial.document.title);
	expect(draft.canUndo).toBe(false);
	draft.redo();
	expect(draft.dirty).toBe(false);
	draft.update({ ...draft.current.document, title: 'New branch' }, 'title');
	expect(draft.canRedo).toBe(false);
	expect(draft.current.key).not.toBe(dark.key);
	expect(draft.dirty).toBe(true);
});
