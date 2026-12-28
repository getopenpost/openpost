import { untrack } from 'svelte';
import { m } from '#lib/paraglide/messages.js';
import { showToast } from '#lib/toast.ts';
import type { EditorShell } from '../shell/editor-shell.svelte';
import { sequenceStore } from '../sequences/sequence-store.svelte';
import { reviewStore } from './review-store.svelte';
import { stageLabel } from './review-actions';
import type { ProjectReview } from './types';

/** Starts notes afresh for each project. Compares saved snapshots so opening a project or undoing a deletion never announces old replies. */
export function watchReview(shell: EditorShell): void {
	let previous: ProjectReview | undefined;
	let project: string | undefined;
	let opened: string | undefined;
	$effect(() => {
		const id = shell.env.project?.id;
		const review = reviewStore.data;
		const before = previous;
		previous = review;
		const changedProject = project !== id;
		project = id;
		if (id && id !== opened) {
			opened = id;
			untrack(() => reviewStore.reset());
		}
		if (!id || changedProject || !before || before === review) return;
		untrack(() => {
			const request = reviewStore.openRequest;
			const asked = request && !before.requests.some((entry) => entry.id === request.id);
			const prior = new Map(before.notes.map((note) => [note.id, note.replies.length]));
			const reply = review.notes.find(
				(note) =>
					note.sequenceId === sequenceStore.activeSequenceId &&
					note.replies.length > (prior.get(note.id) ?? note.replies.length) &&
					note.replies.at(-1)?.author === 'agent'
			);
			if ((!asked && !reply) || shell.layout.notesVisible) return;
			const sequence = sequenceStore.activeSequenceId;
			showToast(asked ? stageLabel(request.stage) : m.video_editor_review_replied(), 'neutral', {
				id: 'video-review',
				actionLabel: m.video_editor_review_open(),
				onAction: () => {
					if (shell.env.project?.id !== id) return;
					shell.changeWorkspace('edit');
					if (sequenceStore.activeSequenceId !== sequence && !shell.switchSequence(sequence))
						return;
					reviewStore.selectedId = asked ? null : (reply?.id ?? null);
					shell.layout.showLeftPanel('notes');
				}
			});
		});
	});
}
