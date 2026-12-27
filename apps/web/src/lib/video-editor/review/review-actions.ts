import { m } from '#lib/paraglide/messages.js';
import { editorSession } from '../editor.svelte';
import { setCurrentFrame } from '../timeline/actions/items';
import { timelinePreviewScrub } from '../preview/timeline-preview-scrub';
import { reviewStore, type PlacedNote } from './review-store.svelte';
import type { ReviewStage } from './types';

export function stageLabel(stage: ReviewStage): string {
	switch (stage) {
		case 'cut':
			return m.video_editor_review_cut();
		case 'storyboard':
			return m.video_editor_review_storyboard();
		case 'final':
			return m.video_editor_review_final();
	}
}

export function selectNote({ note, place }: PlacedNote): void {
	reviewStore.drawing = false;
	reviewStore.selectedId = note.id;
	if (!place.present) return;
	editorSession.pausePlayback();
	timelinePreviewScrub.clear();
	setCurrentFrame(place.frame);
}
