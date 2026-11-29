import { findAudioTail } from '../audio-tail';
import { executeAtomicBoolean } from '../commands/command-store.svelte';
import { timelineStore } from '../stores/timeline-store.svelte';
import { removeItems } from './items';
import { trimItemToFrame } from './trim-playhead';

/**
 * Ends every audio clip that plays past the picture at the last frame of
 * picture, removing clips that start after it. One undo entry.
 */
export function trimAudioToPicture(): boolean {
	const tail = findAudioTail(timelineStore.items, timelineStore.tracks, timelineStore.fps);
	if (!tail) return false;
	return executeAtomicBoolean('TRIM_AUDIO_TO_PICTURE', () => {
		const after = tail.itemIds.filter(
			(id) => (timelineStore.itemById.get(id)?.from ?? 0) >= tail.pictureEnd
		);
		let changed = after.length > 0 && removeItems(after, false).length > 0;
		for (const id of tail.itemIds) {
			if (!after.includes(id) && trimItemToFrame(id, 'end', tail.pictureEnd)) changed = true;
		}
		return changed;
	});
}
