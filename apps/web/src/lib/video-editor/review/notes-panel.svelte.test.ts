import { Toaster } from '@openpost/ui/components/sonner';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import { m } from '#lib/paraglide/messages.js';
import { editorSession } from '../editor.svelte';
import { createBlankProject } from '../project/defaults';
import { EditorLayout } from '../shell/editor-layout.svelte';
import { timelineStore } from '../timeline/stores/timeline-store.svelte';
import { reviewStore } from './review-store.svelte';
import NotesPanel from './notes-panel.svelte';
import '../../../routes/layout.css';

const button = (name: string) => page.getByRole('button', { name, exact: true });
beforeEach(() => {
	editorSession.project = createBlankProject('Launch');
	timelineStore.setAll({ fps: 30, currentFrame: 45, items: [], tracks: [] });
});

afterEach(() => {
	editorSession.stopAutosaveTimers();
	reviewStore.reset();
	editorSession.project = null;
	timelineStore.__resetForTesting();
});

it('keeps the first moment across panel changes and handles replies, completion, undo and approval', async () => {
	const layout = new EditorLayout();
	layout.restoreLeftPanel('notes');
	expect(layout.leftGroupPanel.notes).toBe('notes');
	await render(Toaster);
	const panel = await render(NotesPanel, { layout });
	const composer = page.getByRole('textbox', { name: m.people_note_add() });
	await composer.fill('Bigger');
	timelineStore._setCurrentFrame(90);
	await panel.unmount();
	await render(NotesPanel, { layout });
	await expect.element(composer).toHaveValue('Bigger');
	await composer.click();
	await userEvent.keyboard('{Shift>}{Enter}{/Shift}please{Enter}');
	const first = reviewStore.openNotes[0]!.note;
	expect(first).toMatchObject({ text: 'Bigger\nplease', frame: 45 });
	reviewStore.reply(first.id, 'agent', 'Is this large enough?');
	await expect.element(page.getByText('Is this large enough?')).toBeVisible();
	await button(m.engagement_reply()).click();
	await page.getByRole('textbox', { name: m.engagement_reply() }).fill('Yes');
	await button(m.engagement_send_reply()).click();
	expect(reviewStore.openNotes[0]!.note.replies.at(-1)).toMatchObject({
		author: 'person',
		text: 'Yes'
	});
	await button(m.common_done()).click();
	await button(m.video_editor_notes_done({ count: 1 })).click();
	await button(m.video_editor_note_reopen()).click();
	await button(m.common_more_actions()).click();
	await page.getByRole('menuitem', { name: m.scratchpad_delete() }).click();
	await expect.element(page.getByText(m.video_editor_notes_empty())).toBeVisible();
	await button(m.common_undo()).click();
	await expect.element(page.getByText('Is this large enough?')).toBeVisible();
	reviewStore.request('storyboard', 'Check the stills.');
	await button(m.cli_authorize_approve()).click();
	expect(reviewStore.data.requests[0]?.answer).toBe('approved');
	reviewStore.request('final');
	await button(m.video_editor_review_changes()).click();
	await page
		.getByRole('textbox', { name: m.video_editor_review_optional() })
		.fill('Shorten the intro');
	await button(m.messages_send()).click();
	expect(reviewStore.data.requests.at(-1)?.answer).toBe('changes');
	expect(reviewStore.openNotes.at(-1)?.note.text).toBe('Shorten the intro');
});
