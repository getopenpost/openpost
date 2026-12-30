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

interface PendingMeasurement {
	key: string;
	timer: ReturnType<typeof setTimeout> | null;
	controller: AbortController;
}

const pending = new Map<string, PendingMeasurement>();
/** What was measured of each enhanced recording, by key. All its clips take the one result. */
const voices = new Map<string, Promise<EnhancedVoiceMeasure | null>>();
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

async function measure(itemId: string, key: string, signal: AbortSignal): Promise<number | null> {
	const entry = measuredEntry(itemId, key);
	if (!entry) return null;
	const { measureMixEntryLoudness } = await import('./bounded-audio-mixer');
	return measureMixEntryLoudness(entry, signal);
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
		if (!measured) voices.delete(key);
	});
	return voice;
}

/** Gives every clip of the recording the measured level. */
function storeVoiceLevel(key: string, lufs: number): void {
	const updates = timelineStore.items.flatMap((item) =>
		item.audioLoudness &&
		item.audioLoudness.measuredKey !== key &&
		voiceStageSettings(item) &&
		currentKey(item.id) === key
			? [
					{
						id: item.id,
						patch: {
							audioLoudness: { ...item.audioLoudness, measuredLufs: lufs, measuredKey: key }
						}
					}
				]
			: []
	);
	if (updates.length > 0) timelineStore._updateItems(updates);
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
	 * chain. Calls for the same clip and key coalesce; a newer key cancels an
	 * older measurement.
	 */
	request(itemId: string, onmeasured?: () => void): void {
		const key = currentKey(itemId);
		const item = timelineStore.itemById.get(itemId);
		const existing = pending.get(itemId);
		if (key && item && voiceStageSettings(item) && item.audioLoudness?.measuredKey !== key) {
			existing?.controller.abort();
			if (existing?.timer) clearTimeout(existing.timer);
			pending.delete(itemId);
			void measureVoice(itemId, key).then((voice) => {
				if (!voice) return;
				storeVoiceLevel(key, voice.lufs);
				onmeasured?.();
			});
			return;
		}
		if (!key || !item || item.audioLoudness?.measuredKey === key) {
			if (existing && existing.key !== key) {
				existing.controller.abort();
				if (existing.timer) clearTimeout(existing.timer);
				pending.delete(itemId);
			}
			return;
		}
		if (existing?.key === key) return;
		if (existing) {
			existing.controller.abort();
			if (existing.timer) clearTimeout(existing.timer);
		}
		const controller = new AbortController();
		const entry: PendingMeasurement = { key, controller, timer: null };
		entry.timer = setTimeout(() => {
			entry.timer = null;
			measuring++;
			void measure(itemId, key, controller.signal)
				.then((lufs) => {
					if (lufs === null || controller.signal.aborted || currentKey(itemId) !== key) return;
					const latest = timelineStore.itemById.get(itemId);
					if (!latest?.audioLoudness) return;
					timelineStore._updateItems([
						{
							id: itemId,
							patch: {
								audioLoudness: {
									...latest.audioLoudness,
									measuredLufs: lufs,
									measuredKey: key
								}
							}
						}
					]);
					onmeasured?.();
				})
				.catch((error) => {
					if (!isAbortError(error)) console.warn('Clip loudness could not be measured.', error);
				})
				.finally(() => {
					measuring--;
					if (pending.get(itemId) === entry) pending.delete(itemId);
				});
		}, DEBOUNCE_MS);
		pending.set(itemId, entry);
	}
};
