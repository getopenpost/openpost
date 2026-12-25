import { sequenceStore } from '../sequences/sequence-store.svelte';
import { removeItemsForMediaDeletion } from '../timeline/actions/items';
import { forgetCameraMedia, moveCamerasOffMedia } from '../multicam/multicam-actions';
import { timelineStore } from '../timeline/stores/timeline-store.svelte';
import { matchingItemIds, type MediaDeletionPlan } from './media-deletion';

export function removePlannedMediaReferences(plan: MediaDeletionPlan): number {
	if (plan.totalReferenceCount === 0) return 0;
	const originalSequenceId = sequenceStore.activeSequenceId;
	const mediaIds = new Set(plan.mediaIds);
	let removedCount = 0;

	try {
		for (const sequence of plan.sequences) {
			if (!sequenceStore.switchTo(sequence.sequenceId)) continue;
			// Another camera takes over first, so what still uses the file is read again.
			moveCamerasOffMedia(mediaIds);
			removedCount += removeItemsForMediaDeletion(
				matchingItemIds(timelineStore.items, mediaIds)
			).length;
		}
		forgetCameraMedia(mediaIds);
	} finally {
		sequenceStore.switchTo(originalSequenceId);
	}

	return removedCount;
}
