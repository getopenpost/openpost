/**
 * Keeps clips' stored loudness measurements current for preview.
 *
 * A clip with `audioLoudness` carries the integrated loudness of its own
 * processed chain and the key of that chain. When the key changes (an EQ,
 * rack, noise reduction, speed or trim edit), this measures the clip again
 * through the export chain and stores the result without a history entry:
 * the measurement is derived data, and export measures any stale clip itself.
 */
import { planMixdown } from '../media/render-plan';
import { timelineStore } from '../timeline/stores/timeline-store.svelte';
import type { MixEntry } from '../media/mix-types';
import type { TimelineItem } from '../project/types';
import type { EnhancedVoiceMeasure } from './bounded-audio-mixer';
import { itemLoudnessKey } from './loudness-key';
import { recordingLoudness } from './recording-loudness';
import { voiceStageSettings } from './voice-enhance';
import { isAbortError } from '#lib/errors.ts';

const DEBOUNCE_MS = 600;

interface PendingItem {
	key: string;
	onmeasured?: () => void;
}

const queued = new Map<string, PendingItem>();
const inFlightKeys = new Map<string, string>();
let debounceTimer: ReturnType<typeof setTimeout> | null = null;
let activeController: AbortController | null = null;
/** What was measured of each enhanced recording, by key. All its clips take the one result. */
const voices = new Map<string, Promise<EnhancedVoiceMeasure | null>>();
const voiceCallbacks = new Map<string, Set<() => void>>();
let measuring = $state(0);

function currentKey(itemId: string): string | null {
	const item = timelineStore.itemById.get(itemId);
	if (!item?.audioLoudness || !item.mediaId) return null;
	const track = timelineStore.tracks.find((candidate) => candidate.id === item.trackId);
	return itemLoudnessKey(item, track?.audioEq, timelineStore.busAudioEq);
}

function measuredEntry(itemId: string, key: string): MixEntry | null {
	const item = timelineStore.itemById.get(itemId);
	const track = timelineStore.tracks.find((candidate) => candidate.id === item?.trackId);
	if (!item || !track) return null;
	// Measure the clip on its own, audible, without transitions or the master fader.
	const [entry] = planMixdown(
		[item],
		[{ ...track, muted: false, solo: false, parentTrackId: undefined }],
		timelineStore.fps,
		[],
		timelineStore.busAudioEq
	);
	return entry && entry.loudness?.key === key ? entry : null;
}

/** One measurement for every clip of an enhanced recording, stored on all of them at once. */
function measureVoice(itemId: string, key: string): Promise<EnhancedVoiceMeasure | null> {
	const known = voices.get(key);
	if (known) return known;
	measuring++;
	const voice = (async () => {
		const entry = measuredEntry(itemId, key);
		if (!entry) return null;
		const { measureEnhancedVoice } = await import('./bounded-audio-mixer');
		return measureEnhancedVoice(entry);
	})()
		.catch((error) => {
			console.warn('Voice loudness could not be measured.', error);
			return null;
		})
		.finally(() => measuring--);
	voices.set(key, voice);
	void voice.then((measured) => {
		if (!measured) {
			voices.delete(key);
			voiceCallbacks.delete(key);
			return;
		}
		storeVoiceLevel(key, measured.lufs);
		const callbacks = voiceCallbacks.get(key);
		voiceCallbacks.delete(key);
		if (callbacks) {
			for (const cb of callbacks) cb();
		}
	});
	return voice;
}

/** Gives every clip of the recording the measured level in one batched store update. */
function storeVoiceLevel(key: string, lufs: number): void {
	const trackById = new Map(timelineStore.tracks.map((track) => [track.id, track]));
	const updates: Array<{ id: string; patch: Partial<TimelineItem> }> = [];
	for (const item of timelineStore.items) {
		if (
			!item.audioLoudness ||
			item.audioLoudness.measuredKey === key ||
			!item.mediaId ||
			!voiceStageSettings(item)
		) {
			continue;
		}
		const track = trackById.get(item.trackId);
		if (itemLoudnessKey(item, track?.audioEq, timelineStore.busAudioEq) !== key) continue;
		updates.push({
			id: item.id,
			patch: {
				audioLoudness: { ...item.audioLoudness, measuredLufs: lufs, measuredKey: key }
			}
		});
	}
	if (updates.length > 0) timelineStore._updateItems(updates);
}

/** Coalesced parallel worker batch for legacy non-voice `audioLoudness` clips. */
async function flushQueued(): Promise<void> {
	if (queued.size === 0) return;
	const batch = [...queued.entries()];
	queued.clear();

	const trackById = new Map(timelineStore.tracks.map((track) => [track.id, track]));
	const itemsToPlan: TimelineItem[] = [];
	const usedTracks = new Map<string, (typeof timelineStore.tracks)[number]>();
	const metaByItemId = new Map<string, PendingItem>();

	for (const [itemId, pending] of batch) {
		const item = timelineStore.itemById.get(itemId);
		const track = item ? trackById.get(item.trackId) : undefined;
		if (!item || !track || currentKey(itemId) !== pending.key) continue;
		itemsToPlan.push(item);
		if (!usedTracks.has(track.id)) {
			usedTracks.set(track.id, { ...track, muted: false, solo: false, parentTrackId: undefined });
		}
		metaByItemId.set(itemId, pending);
	}
	if (itemsToPlan.length === 0) return;

	const entries = planMixdown(
		itemsToPlan,
		[...usedTracks.values()],
		timelineStore.fps,
		[],
		timelineStore.busAudioEq
	);
	const [{ clipLoudnessCacheKey }, { measureClipLoudnessItemsParallel }] = await Promise.all([
		import('./bounded-audio-mixer'),
		import('./mix-check-pool')
	]);

	const targets: Array<{
		itemId: string;
		key: string;
		cacheKey: string;
		entry: MixEntry;
		onmeasured?: () => void;
	}> = [];
	for (const entry of entries) {
		const pending = metaByItemId.get(entry.itemId);
		if (!pending || entry.loudness?.key !== pending.key) continue;
		targets.push({
			itemId: entry.itemId,
			key: pending.key,
			cacheKey: clipLoudnessCacheKey(entry),
			entry,
			onmeasured: pending.onmeasured
		});
		inFlightKeys.set(entry.itemId, pending.key);
	}
	if (targets.length === 0) return;

	const controller = new AbortController();
	activeController = controller;
	measuring += targets.length;
	try {
		const measured = await measureClipLoudnessItemsParallel(
			targets.map((target) => ({ key: target.cacheKey, entry: target.entry })),
			controller.signal
		);
		if (controller.signal.aborted) return;

		const patches: Array<{ id: string; patch: Partial<TimelineItem> }> = [];
		const callbacks = new Set<() => void>();
		for (const target of targets) {
			const lufs = measured.get(target.cacheKey);
			if (lufs === undefined || currentKey(target.itemId) !== target.key) continue;
			const latest = timelineStore.itemById.get(target.itemId);
			if (!latest?.audioLoudness) continue;
			patches.push({
				id: target.itemId,
				patch: {
					audioLoudness: {
						...latest.audioLoudness,
						measuredLufs: lufs,
						measuredKey: target.key
					}
				}
			});
			if (target.onmeasured) callbacks.add(target.onmeasured);
		}
		if (patches.length > 0) timelineStore._updateItems(patches);
		for (const cb of callbacks) cb();
	} catch (error) {
		if (!isAbortError(error)) console.warn('Clip loudness could not be measured.', error);
	} finally {
		measuring = Math.max(0, measuring - targets.length);
		for (const target of targets) {
			if (inFlightKeys.get(target.itemId) === target.key) inFlightKeys.delete(target.itemId);
		}
		if (activeController === controller) activeController = null;
		if (queued.size > 0 && debounceTimer === null) scheduleFlush();
	}
}

function scheduleFlush(): void {
	if (debounceTimer !== null) clearTimeout(debounceTimer);
	debounceTimer = setTimeout(() => {
		debounceTimer = null;
		void flushQueued();
	}, DEBOUNCE_MS);
}

let levels: { items: readonly TimelineItem[]; byId: Map<string, number> } | null = null;

export const loudnessAnalysis = {
	/**
	 * Loudness preview brings a clip up or down from. The last measurements keep preview close
	 * while a changed chain is measured again.
	 */
	levelOf(item: TimelineItem): number {
		const items = timelineStore.items;
		if (levels?.items !== items) levels = { items, byId: recordingLoudness(items) };
		return levels.byId.get(item.id) ?? item.audioLoudness?.measuredLufs ?? Number.NaN;
	},

	/** True while any clip is being measured. */
	get busy(): boolean {
		return measuring > 0;
	},

	/** What Enhance voice does to the recordings of these clips, once it is measured. */
	async enhancedVoices(itemIds: readonly string[]): Promise<EnhancedVoiceMeasure[]> {
		const byKey = new Map<string, string>();
		for (const id of itemIds) {
			const key = currentKey(id);
			if (key && !byKey.has(key)) byKey.set(key, id);
		}
		const measured = await Promise.all([...byKey].map(([key, id]) => measureVoice(id, key)));
		return measured.filter((voice) => voice !== null);
	},

	/**
	 * Measures the clip again when its stored measurement belongs to another
	 * chain. Calls coalesce per recording (voice v2) or into one bounded worker batch.
	 */
	request(itemId: string, onmeasured?: () => void): void {
		const key = currentKey(itemId);
		const item = timelineStore.itemById.get(itemId);
		if (key && item && voiceStageSettings(item) && item.audioLoudness?.measuredKey !== key) {
			queued.delete(itemId);
			if (onmeasured) {
				let cbs = voiceCallbacks.get(key);
				if (!cbs) {
					cbs = new Set();
					voiceCallbacks.set(key, cbs);
				}
				cbs.add(onmeasured);
			}
			const existing = voices.get(key);
			if (existing) {
				void existing.then((voice) => {
					if (!voice) return;
					storeVoiceLevel(key, voice.lufs);
					onmeasured?.();
				});
			} else {
				void measureVoice(itemId, key);
			}
			return;
		}
		if (!key || !item || item.audioLoudness?.measuredKey === key) {
			queued.delete(itemId);
			return;
		}
		if (queued.get(itemId)?.key === key || inFlightKeys.get(itemId) === key) return;
		if (inFlightKeys.has(itemId) && activeController) {
			activeController.abort();
		}
		queued.set(itemId, { key, onmeasured });
		scheduleFlush();
	}
};
