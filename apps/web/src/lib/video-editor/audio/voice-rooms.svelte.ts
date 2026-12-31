/**
 * The room sound export plays in the gaps of an enhanced voice, as mix entries for preview. Both
 * come from the same plan. Call while a component starts.
 */
import type { MixEntry } from '../media/mix-types';
import { planNestedMixdown } from '../media/render-plan';
import { sequenceStore } from '../sequences/sequence-store.svelte';
import { timelineStore } from '../timeline/stores/timeline-store.svelte';
import { transitionsStore } from '../timeline/actions/transitions.svelte';
import { voiceStageSettings } from './voice-enhance';

/** Edits often come in bursts, and a gap can wait for the last of them. */
const SETTLE_MS = 250;
const NONE: MixEntry[] = [];

interface VoiceRooms {
	readonly entries: MixEntry[];
}

export function previewVoiceRooms(): VoiceRooms {
	let entries = $state.raw(NONE);
	$effect(() => {
		const { items, tracks, fps, busAudioEq } = timelineStore;
		const transitions = transitionsStore.list;
		const compositions = sequenceStore.compositions;
		if (!items.some((item) => voiceStageSettings(item))) {
			entries = NONE;
			return;
		}
		const controller = new AbortController();
		const timer = setTimeout(() => {
			const plan = planNestedMixdown(
				items,
				tracks,
				fps,
				transitions,
				compositions,
				new Set(),
				busAudioEq
			);
			void import('./voice-preview')
				.then(({ voiceRoomEntries }) => voiceRoomEntries(plan, controller.signal))
				.then((rooms) => {
					if (!controller.signal.aborted) entries = rooms;
				})
				.catch((error) => {
					if (!controller.signal.aborted) console.warn('Room sound is not ready.', error);
				});
		}, SETTLE_MS);
		return () => {
			clearTimeout(timer);
			controller.abort();
		};
	});
	return {
		get entries() {
			return entries;
		}
	};
}
