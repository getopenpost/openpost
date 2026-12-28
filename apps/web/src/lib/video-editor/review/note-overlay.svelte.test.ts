import { expect, it, vi } from 'vitest';
import { commands, page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import { tick } from 'svelte';
import { editorSession } from '../editor.svelte';
import { createBlankProject } from '../project/defaults';
import { timelineStore } from '../timeline/stores/timeline-store.svelte';
import { reviewStore } from './review-store.svelte';
import NoteOverlay from './note-overlay.svelte';
import '../../../routes/layout.css';

declare module 'vitest/browser' {
	interface BrowserCommands {
		dragPointer(
			selector: string,
			dx: number,
			dy: number,
			options?: { cancel?: boolean }
		): Promise<void>;
	}
}

it('draws on a zoomed and panned picture, cancels and leaves the picture clickable around pins', async () => {
	await page.viewport(900, 600);
	editorSession.project = createBlankProject('Launch');
	const target = document.createElement('div');
	target.style.cssText =
		'position:relative;width:300px;height:160px;transform-origin:top left;transform:translate(80px,50px) scale(2)';
	document.body.append(target);
	const openNotes = vi.fn();
	try {
		reviewStore.drawing = true;
		await render(NoteOverlay, { target, props: { openNotes } });
		await commands.dragPointer('[data-note-drawing]', 150, -80, { cancel: true });
		expect(reviewStore.draftArea).toBeNull();
		expect(reviewStore.drawing).toBe(false);
		reviewStore.drawing = true;
		await tick();
		await commands.dragPointer('[data-note-drawing]', 150, -80);
		expect(reviewStore.draftArea).toEqual({ x: 0.5, y: 0.25, width: 0.25, height: 0.25 });
		const note = reviewStore.addNote({
			text: 'Move this title',
			frame: 0,
			author: 'person',
			area: reviewStore.draftArea!
		});
		reviewStore.clearDraft();
		await tick();
		const box = target.getBoundingClientRect();
		expect(document.elementFromPoint(box.x + 390, box.y + 120)).toBe(target);
		await page.getByRole('button', { name: note.text }).click();
		expect(reviewStore.selectedId).toBe(note.id);
		expect(openNotes).toHaveBeenCalledTimes(3);
		timelineStore._setCurrentFrame(60);
		await expect.element(page.getByRole('button', { name: note.text })).not.toBeInTheDocument();
	} finally {
		target.remove();
		editorSession.stopAutosaveTimers();
		reviewStore.reset();
		editorSession.project = null;
		timelineStore.__resetForTesting();
	}
});
