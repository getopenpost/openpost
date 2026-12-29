import { afterEach, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import { personNotes } from './person-notes.svelte.ts';
import PersonNote from './person-note.svelte';
import '../../layout.css';

const person = {
	id: 'maria',
	name: 'Maria',
	platform: 'mastodon',
	messages: 2,
	reviews: 0,
	comments: 0,
	mentions: 0
};

afterEach(() => vi.restoreAllMocks());

it('keeps unsaved words on Escape while a save is pending and after a refusal', async () => {
	await page.viewport(320, 680);
	const notes = personNotes('workspace');
	notes.begin(person);
	const response = Promise.withResolvers<Response>();
	const send = vi.spyOn(globalThis, 'fetch').mockReturnValue(response.promise);
	await render(PersonNote, { person, notes, canEdit: true });
	const field = page.getByRole('textbox');
	await field.fill('Reach out Friday');
	await userEvent.keyboard('{Enter}{Escape}');
	await expect.poll(() => send.mock.calls.length).toBe(1);
	response.resolve(Response.json({ detail: 'Refused' }, { status: 403 }));
	await expect.poll(() => notes.saving(person.id)).toBe(false);
	expect(notes.draft(person.id)).toBe('Reach out Friday');
	await expect.element(field).toHaveFocus();
});

it('does not use a different person’s note or revision when resolving a save conflict', async () => {
	const notes = personNotes('workspace');
	notes.begin(person);
	notes.write(person.id, 'Reach out Friday');
	const other = {
		...person,
		id: 'ines',
		note: { revision: 7, text: 'Private context', updated_at: '2026-12-20T08:00:00Z' }
	};
	const send = vi
		.spyOn(globalThis, 'fetch')
		.mockResolvedValue(Response.json({ detail: 'Conflict' }, { status: 409 }));
	await notes.save(person, () => other);
	expect(send).toHaveBeenCalledOnce();
	expect(notes.draft(person.id)).toBe('Reach out Friday');
	expect(notes.problem(person.id)).not.toContain('Private context');
});
