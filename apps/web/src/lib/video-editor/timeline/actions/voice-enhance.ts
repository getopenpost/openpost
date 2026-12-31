/**
 * Enhance voice on clips: one undoable edit over every target, with a typed
 * result for the inspector and agent operations.
 */
import type { TimelineItem } from '../../project/types';
import {
	ENHANCE_VOICE_DEFAULT_STRENGTH,
	enhanceVoicePatch,
	removeEnhanceVoicePatch
} from '../../audio/voice-enhance';
import { loudnessAnalysis } from '../../audio/loudness-analysis.svelte';
import { execute } from '../commands/command-store.svelte';
import { timelineStore } from '../stores/timeline-store.svelte';
import { isTrackEffectivelyLocked } from '../utils/track-groups';

export type EnhanceVoiceResult =
	| { status: 'applied' | 'removed'; itemIds: string[] }
	| { status: 'unchanged' | 'locked' | 'no-audio'; itemIds: [] };

export interface EnhanceVoiceOptions {
	enabled: boolean;
	/** 0 to 1; defaults to the clip's current strength, then 0.6. */
	strength?: number;
}

function audioTargets(ids: readonly string[]): TimelineItem[] {
	return [...new Set(ids)]
		.map((id) => timelineStore.itemById.get(id))
		.filter(
			(item): item is TimelineItem =>
				item !== undefined && (item.type === 'audio' || item.type === 'video')
		);
}

/** Patches that set Enhance voice on `items`, for live previews and commits alike. */
export function enhanceVoiceUpdates(
	items: readonly TimelineItem[],
	options: EnhanceVoiceOptions
): Array<{ id: string; patch: Partial<TimelineItem> }> {
	return items.flatMap((item) => {
		if (!options.enabled) {
			return item.audioEnhanceVoice ? [{ id: item.id, patch: removeEnhanceVoicePatch(item) }] : [];
		}
		const strength =
			options.strength ?? item.audioEnhanceVoice?.strength ?? ENHANCE_VOICE_DEFAULT_STRENGTH;
		if (item.audioEnhanceVoice?.version === 2 && item.audioEnhanceVoice.strength === strength)
			return [];
		return [{ id: item.id, patch: enhanceVoicePatch(item, strength) }];
	});
}

/** Measures changed clips again so preview normalization follows the new chain. */
export function refreshEnhanceVoiceLoudness(ids: readonly string[], onmeasured?: () => void): void {
	for (const id of ids) loudnessAnalysis.request(id, onmeasured);
}

/**
 * Turns Enhance voice on (at `strength`) or off for the audio of every clip
 * in `ids`. Pass audio targets: a video whose audio is a linked companion is
 * enhanced through that companion.
 */
export function setEnhanceVoice(
	ids: readonly string[],
	options: EnhanceVoiceOptions
): EnhanceVoiceResult {
	const items = audioTargets(ids);
	if (items.length === 0) return { status: 'no-audio', itemIds: [] };
	if (items.some((item) => isTrackEffectivelyLocked(item.trackId, timelineStore.tracks))) {
		return { status: 'locked', itemIds: [] };
	}
	const updates = enhanceVoiceUpdates(items, options);
	if (updates.length === 0) return { status: 'unchanged', itemIds: [] };
	execute(
		options.enabled ? 'ENHANCE_VOICE' : 'REMOVE_ENHANCE_VOICE',
		() => timelineStore._updateItems(updates),
		{ ids: updates.map((update) => update.id) }
	);
	const itemIds = updates.map((update) => update.id);
	if (options.enabled) refreshEnhanceVoiceLoudness(itemIds);
	return { status: options.enabled ? 'applied' : 'removed', itemIds };
}
