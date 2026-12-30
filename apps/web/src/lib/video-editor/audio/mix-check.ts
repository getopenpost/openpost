/**
 * Read-only measurement of the finished sequence audio mix: integrated loudness
 * (BS.1770 LUFS), true peak (dBTP), clipping, sudden loudness jumps, silent
 * channels, and speech level against music level where both play. Produces exact
 * editor commands (one fix per problem, re-measuring before master volume) to
 * bring the mix to a target (social -14 LUFS or broadcast -23 LUFS).
 */
import { readCachedAudioAnalysis } from '#lib/editor-agent/audio-analysis-jobs.ts';
import { mediaPool } from '../media/pool.svelte';
import { readCachedMediaQuickProbe } from '../media/media-quick-probe';
import {
	applyMixEntryGain,
	masterBusGain,
	planNestedMixdown,
	projectOutputDurationFrames,
	sliceMixEntries,
	type MixEntry
} from '../media/render-plan';
import type { Project, TimelineItem, TimelineTrack } from '../project/types';
import { isTrackEffectivelyLocked } from '../timeline/utils/track-groups';
import {
	getSourceTranscript,
	sourceTranscriptMatchesMedia,
	type SourceTranscriptStorage
} from '../workspace-fs/source-transcripts';
import {
	applyResolvedRecordingLevels,
	MIX_CHANNELS,
	MIX_SAMPLE_RATE,
	mixAudioWindows,
	prepareVoiceMix
} from './bounded-audio-mixer';
import { integratedLoudnessFromSteps, levelsFromSteps, LoudnessMeter } from './loudness';
import {
	buildStretchCachePlans,
	getCachedStretchMetrics,
	scaleStretchMetrics,
	setCachedStretchMetrics,
	unscaleStretchMetrics,
	type MixStretchMetrics,
	type StretchBounds
} from './mix-check-cache';
import { measureStretchesParallel, resolveEntriesRecordingLevelsParallel } from './mix-check-pool';
import { freeIdleTranscriptionWorkers } from '../transcript/engine/lib/transcription-worker-pool';
import { samplePosition } from './mix-sources';
import { roomBelowVoiceDbFromBlocks } from './room-meter';
import { MIXER_MAX_DB, MIXER_MIN_DB, mixerDbToGain, mixerGainToDb } from './mixer-utils';
import {
	ENHANCE_VOICE_DEFAULT_STRENGTH,
	enhanceVoicePatch,
	voiceStageSettings
} from './voice-enhance';

export type MixTargetPreset = 'social' | 'broadcast';

export const MIX_TARGETS = {
	social: { targetLufs: -14, maxTruePeakDb: -1, label: 'Social (-14 LUFS)' },
	broadcast: { targetLufs: -23, maxTruePeakDb: -1, label: 'Broadcast (-23 LUFS)' }
} as const;

export interface MixClippingEvent {
	time_seconds: number;
	peak_db: number;
}

export interface MixLoudnessJump {
	time_seconds: number;
	from_lufs: number;
	to_lufs: number;
	delta_lu: number;
}

export interface SpeechVsMusicMeasure {
	status: 'balanced' | 'music_too_loud' | 'music_too_quiet' | 'no_overlap' | 'unmeasured';
	speech_lufs: number | null;
	music_lufs: number | null;
	difference_db: number | null;
	overlap_seconds: number;
	recommended_margin_db: number;
}

export type MixIssue =
	| { kind: 'clipping'; count: number; maxOverDb: number }
	| { kind: 'true_peak'; truePeakDb: number; ceilingDb: number }
	| { kind: 'loudness_below'; lufs: number; deltaLu: number; targetLufs: number }
	| { kind: 'loudness_above'; lufs: number; deltaLu: number; targetLufs: number }
	| { kind: 'silent_channel'; channel: 'left' | 'right' }
	| { kind: 'both_silent' }
	| { kind: 'sudden_jumps'; count: number; thresholdLu: number }
	| { kind: 'room_noise'; belowVoiceDb: number; recommendedDb: number }
	| {
			kind: 'music_too_loud';
			musicLufs: number;
			speechLufs: number;
			differenceDb: number;
			recommendedMarginDb: number;
	  };

export type MixFixCommand =
	| { kind: 'audio.masterVolume'; args: { volumeDb: number }; reason: string }
	| { kind: 'audio.trackVolume'; args: { trackId: string; volumeDb: number }; reason: string }
	| {
			kind: 'audio.ducking';
			args: { itemIds: string[]; enabled: boolean; amountDb: number; targetTrackIds: string[] };
			reason: string;
	  }
	| {
			kind: 'audio.enhanceVoice';
			args: { scope?: 'timeline'; itemIds?: string[]; enabled: boolean };
			reason: string;
	  };

export interface MixCheckResult {
	target: MixTargetPreset | 'custom';
	target_lufs: number;
	max_true_peak_dbtp: number;
	range_frames: [number, number];
	range_seconds: [number, number];
	duration_seconds: number;
	integrated_lufs: number | null;
	true_peak_dbtp: number | null;
	lufs_delta: number | null;
	within_target: boolean;
	clipping: {
		detected: boolean;
		count: number;
		max_over_db: number | null;
		events: MixClippingEvent[];
	};
	sudden_jumps: MixLoudnessJump[];
	silent_channels: Array<'left' | 'right'>;
	speech_vs_music: SpeechVsMusicMeasure;
	/** How far the pauses lie under the voice, where only a voice plays. */
	room_noise_db_below_voice: number | null;
	issues: string[];
	issue_details: MixIssue[];
	commands: MixFixCommand[];
	/** What to do now, also when that is nothing. */
	next_step: string;
	measured: string[];
	unmeasured: string[];
}

export interface MixCheckOptions {
	target?: MixTargetPreset;
	targetLufs?: number;
	startFrame?: number;
	endFrame?: number;
	speechItemIds?: readonly string[];
	musicItemIds?: readonly string[];
	transcriptStorage?: SourceTranscriptStorage;
	signal?: AbortSignal;
}

const JUMP_STEP_SECONDS = 0.5;
const JUMP_STEPS = 5; // 5 * 100 ms = 0.5 s windows
const JUMP_THRESHOLD_LU = 8;
/** Speech is judged by its loudest moments over this many windows, so a pause is not a jump. */
const JUMP_SIDE_WINDOWS = 6;
const MIN_JUMP_SIDE_WINDOWS = 4;
const ACTIVE_JUMP_FLOOR_LUFS = -48;
/** This far below the loudest passages is the room, not something people listen to. */
const ROOM_BELOW_LOUDEST_LU = 24;
const SILENT_CHANNEL_PEAK = 1e-3; // -60 dBFS
const CHANNEL_IMBALANCE_DB = 40;
const MAX_EVENTS = 25;
const RECOMMENDED_SPEECH_MARGIN_DB = 12;
const MIN_SPEECH_MARGIN_DB = 8;
const MAX_SPEECH_MARGIN_DB = 24;
const TARGET_TOLERANCE_LU = 1.0;
/** Room noise closer to the voice than this is plainly heard in the pauses. */
const MIN_ROOM_BELOW_VOICE_DB = 33;

const SPEECH_NAME_RE = /\b(voice|speech|dialog|dialogue|narrat|mic|host|vocal|interview|talk)\b/i;
const MUSIC_NAME_RE = /\b(music|bgm|bed|song|beat|score|soundtrack|theme|instrumental|ost)\b/i;

function round(value: number, digits = 1): number {
	const scale = 10 ** digits;
	return Math.round(value * scale) / scale;
}

function gainToDb(value: number): number {
	return value > 0 ? 20 * Math.log10(value) : Number.NEGATIVE_INFINITY;
}

function entriesWithAudioSources(entries: MixEntry[]): MixEntry[] {
	return entries.filter((entry) => {
		if (entry.tone) return true;
		const media = mediaPool.get(entry.mediaId);
		if (!media) return true;
		return (
			media.audioCodecSupported !== false &&
			(Boolean(media.audioCodec) || media.tags.includes('audio'))
		);
	});
}

/** Merge overlapping `[start, end]` intervals and sort ascending. */
function mergeIntervals(intervals: ReadonlyArray<[number, number]>): Array<[number, number]> {
	if (intervals.length === 0) return [];
	const sorted = [...intervals].sort((a, b) => a[0] - b[0]);
	const merged: Array<[number, number]> = [[sorted[0]![0], sorted[0]![1]]];
	for (let index = 1; index < sorted.length; index++) {
		const [start, end] = sorted[index]!;
		const last = merged.at(-1)!;
		if (start <= last[1] + 1e-3) last[1] = Math.max(last[1], end);
		else merged.push([start, end]);
	}
	return merged;
}

/** Intersect two sorted, merged interval lists. */
function intersectIntervals(
	left: ReadonlyArray<[number, number]>,
	right: ReadonlyArray<[number, number]>
): Array<[number, number]> {
	const result: Array<[number, number]> = [];
	let i = 0;
	let j = 0;
	while (i < left.length && j < right.length) {
		const start = Math.max(left[i]![0], right[j]![0]);
		const end = Math.min(left[i]![1], right[j]![1]);
		if (end > start + 0.05) result.push([start, end]);
		if (left[i]![1] < right[j]![1]) i++;
		else j++;
	}
	return result;
}

export interface ClassifiedEntries {
	speech: MixEntry[];
	music: MixEntry[];
	speechItemIds: string[];
	musicTrackIds: string[];
	/** Every speech clip has a transcript, so `scope: "timeline"` finds them all. */
	allTranscribed: boolean;
	hasUnclassifiedOverlap: boolean;
}

/**
 * Classify mix entries as speech or music with evidence first:
 * 1. Explicit caller override (`speechItemIds` / `musicItemIds`)
 * 2. Cached transcript words -> speech
 * 3. Cached audio analysis (`possibleMusic` or strong beat confidence) -> music
 * 4. Item/track role (`audioEnhanceVoice`, `audioDucking` source or target track)
 * 5. Track/item/file name only as the final hint.
 */
export async function classifySpeechAndMusic(
	entries: readonly MixEntry[],
	items: readonly TimelineItem[],
	tracks: readonly TimelineTrack[],
	options: {
		speechItemIds?: readonly string[];
		musicItemIds?: readonly string[];
		storage?: SourceTranscriptStorage;
	} = {}
): Promise<ClassifiedEntries> {
	const itemById = new Map(items.map((item) => [item.id, item]));
	const trackById = new Map(tracks.map((track) => [track.id, track]));
	const explicitSpeech = new Set(options.speechItemIds ?? []);
	const explicitMusic = new Set(options.musicItemIds ?? []);
	const duckTargetTracks = new Set<string>();
	for (const item of items) {
		if (item.audioDucking && item.audioDucking.duckOthersDb < 0) {
			for (const tid of item.audioDucking.targetTrackIds ?? []) duckTargetTracks.add(tid);
		}
	}

	const roles = new Map<MixEntry, 'speech' | 'music' | 'unknown'>();
	const transcriptCache = new Map<string, boolean>();
	const audioMusicCache = new Map<string, boolean>();

	for (const entry of entries) {
		if (entry.tone) {
			roles.set(entry, 'unknown');
			continue;
		}
		// 1. Caller-provided role override wins over everything.
		if (explicitSpeech.has(entry.itemId)) {
			roles.set(entry, 'speech');
			continue;
		}
		if (explicitMusic.has(entry.itemId)) {
			roles.set(entry, 'music');
			continue;
		}

		const item = itemById.get(entry.itemId);
		const track = entry.trackId ? trackById.get(entry.trackId) : undefined;
		const media = mediaPool.get(entry.mediaId);

		// 2. Evidence from cached transcript words.
		if (media) {
			if (!transcriptCache.has(media.id)) {
				const transcript = await getSourceTranscript(media.id, options.storage).catch(() => null);
				transcriptCache.set(
					media.id,
					Boolean(
						transcript &&
						sourceTranscriptMatchesMedia(transcript, media) &&
						transcript.words.length > 0
					)
				);
			}
			if (transcriptCache.get(media.id)) {
				roles.set(entry, 'speech');
				continue;
			}

			// 3. Evidence from cached audio analysis or quick probe music detection.
			if (!audioMusicCache.has(media.id)) {
				const [cachedAudio, cachedProbe] = await Promise.all([
					readCachedAudioAnalysis(media).catch(() => null),
					readCachedMediaQuickProbe(media).catch(() => null)
				]);
				const hasMusicEvent =
					(cachedAudio?.events?.possibleMusic.length ?? 0) > 0 ||
					(cachedProbe?.audioEvents?.possibleMusic.length ?? 0) > 0;
				const strongBeat = (cachedAudio?.tempo?.confidence ?? 0) >= 0.45;
				audioMusicCache.set(media.id, hasMusicEvent || strongBeat);
			}
			if (audioMusicCache.get(media.id)) {
				roles.set(entry, 'music');
				continue;
			}
		}

		// 4. Track / item authoring role.
		if (
			(item?.audioEnhanceVoice?.strength ?? 0) > 0 ||
			(item?.audioDucking && item.audioDucking.duckOthersDb < 0)
		) {
			roles.set(entry, 'speech');
			continue;
		}
		if (entry.trackId && duckTargetTracks.has(entry.trackId)) {
			roles.set(entry, 'music');
			continue;
		}

		// 5. Track/item/file name only as the final hint.
		const combinedName = `${track?.name ?? ''} ${item?.label ?? ''} ${media?.fileName ?? ''}`;
		if (SPEECH_NAME_RE.test(combinedName) && !MUSIC_NAME_RE.test(combinedName)) {
			roles.set(entry, 'speech');
			continue;
		}
		if (MUSIC_NAME_RE.test(combinedName) && !SPEECH_NAME_RE.test(combinedName)) {
			roles.set(entry, 'music');
			continue;
		}

		roles.set(entry, 'unknown');
	}

	const speech = entries.filter((entry) => roles.get(entry) === 'speech');
	const music = entries.filter((entry) => roles.get(entry) === 'music');
	const unknown = entries.filter((entry) => roles.get(entry) === 'unknown' && !entry.tone);
	const speechItemIds = [...new Set(speech.map((entry) => entry.itemId))];
	const musicTrackIds = [
		...new Set(music.map((entry) => entry.trackId).filter((id): id is string => Boolean(id)))
	];

	// Check if overlapping audio clips exist whose roles could not be proven.
	let hasUnclassifiedOverlap = false;
	if (unknown.length > 0 && entries.length >= 2) {
		for (let i = 0; i < entries.length && !hasUnclassifiedOverlap; i++) {
			const a = entries[i]!;
			for (let j = i + 1; j < entries.length; j++) {
				const b = entries[j]!;
				if (a.itemId === b.itemId) continue;
				const overlap =
					Math.min(a.whenSeconds + a.durationSeconds, b.whenSeconds + b.durationSeconds) -
					Math.max(a.whenSeconds, b.whenSeconds);
				if (overlap >= 0.5 && (roles.get(a) === 'unknown' || roles.get(b) === 'unknown')) {
					hasUnclassifiedOverlap = true;
					break;
				}
			}
		}
	}

	return {
		speech,
		music,
		speechItemIds,
		musicTrackIds,
		allTranscribed:
			speech.length > 0 && speech.every((entry) => transcriptCache.get(entry.mediaId)),
		hasUnclassifiedOverlap
	};
}

/**
 * Places where the sound turns at least 8 LU louder or quieter and stays there. Both sides are
 * the loudest half second within three seconds, both must be more than room sound.
 */
export function findSuddenLoudnessJumps(
	levels500ms: readonly number[],
	startSeconds: number
): MixLoudnessJump[] {
	const active = levels500ms.filter(Number.isFinite).toSorted((left, right) => left - right);
	const loudest = active[Math.floor(active.length * 0.95)] ?? -Infinity;
	const floor = Math.max(ACTIVE_JUMP_FLOOR_LUFS, loudest - ROOM_BELOW_LOUDEST_LU);
	const jumps: MixLoudnessJump[] = [];
	let previousIndex = -1;
	const last = levels500ms.length - MIN_JUMP_SIDE_WINDOWS;
	for (let index = MIN_JUMP_SIDE_WINDOWS; index <= last; index += 1) {
		const before = Math.max(...levels500ms.slice(Math.max(0, index - JUMP_SIDE_WINDOWS), index));
		const after = Math.max(...levels500ms.slice(index, index + JUMP_SIDE_WINDOWS));
		const delta = after - before;
		if (before < floor || after < floor || !(Math.abs(delta) >= JUMP_THRESHOLD_LU)) continue;
		const jump = {
			time_seconds: round(startSeconds + index * JUMP_STEP_SECONDS, 2),
			from_lufs: round(before, 1),
			to_lufs: round(after, 1),
			delta_lu: round(delta, 1)
		};
		// Neighbouring windows see the same change. It gets louder at the last of them, where the
		// loud sound begins, and quieter at the first, where the loud sound has ended.
		const same = previousIndex === index - 1 && jumps.at(-1)!.delta_lu * delta > 0;
		previousIndex = index;
		if (same && delta > 0) jumps[jumps.length - 1] = jump;
		if (same) continue;
		if (jumps.length >= MAX_EVENTS) break;
		jumps.push(jump);
	}
	return jumps;
}

export interface MixBufferMetrics {
	integratedLufs: number | null;
	truePeakDb: number | null;
	clippingCount: number;
	maxOverPeak: number;
	clippingEvents: MixClippingEvent[];
	suddenJumps: MixLoudnessJump[];
	silentChannels: Array<'left' | 'right'>;
}

/** Pure in-memory analyzer for unit tests and deterministic verification of mix metrics. */
export function analyzeMixBuffer(
	channels: Float32Array[],
	sampleRate: number,
	startSeconds = 0
): MixBufferMetrics {
	const left = channels[0] ?? new Float32Array(0);
	const right = channels[1] ?? left;
	const meter = new LoudnessMeter(sampleRate, channels.length, { truePeak: true });
	meter.push(channels);

	let clippingCount = 0;
	let maxOverPeak = 0;
	const clippingEvents: MixClippingEvent[] = [];
	let lastClipSecond = -1;
	let leftPeak = 0;
	let rightPeak = 0;

	for (let i = 0; i < left.length; i++) {
		const lv = Math.abs(left[i]!);
		const rv = Math.abs(right[i]!);
		if (lv > leftPeak) leftPeak = lv;
		if (rv > rightPeak) rightPeak = rv;
		const peak = Math.max(lv, rv);
		if (peak > 1.0) {
			clippingCount++;
			if (peak > maxOverPeak) maxOverPeak = peak;
			const sec = startSeconds + i / sampleRate;
			if (sec - lastClipSecond >= 0.25 && clippingEvents.length < MAX_EVENTS) {
				clippingEvents.push({ time_seconds: round(sec, 2), peak_db: round(gainToDb(peak), 1) });
				lastClipSecond = sec;
			}
		}
	}

	const integratedRaw = meter.integratedLoudness();
	const truePeakRaw = meter.truePeakDb();
	const integratedLufs = Number.isFinite(integratedRaw) ? round(integratedRaw, 1) : null;
	const truePeakDb = Number.isFinite(truePeakRaw) ? round(truePeakRaw, 1) : null;
	const suddenJumps = findSuddenLoudnessJumps(meter.levels(JUMP_STEPS), startSeconds);

	const silentChannels: Array<'left' | 'right'> = [];
	if (leftPeak < SILENT_CHANNEL_PEAK && rightPeak < SILENT_CHANNEL_PEAK) {
		silentChannels.push('left', 'right');
	} else {
		const leftDb = gainToDb(leftPeak);
		const rightDb = gainToDb(rightPeak);
		if (leftPeak < SILENT_CHANNEL_PEAK || rightDb - leftDb > CHANNEL_IMBALANCE_DB) {
			silentChannels.push('left');
		}
		if (rightPeak < SILENT_CHANNEL_PEAK || leftDb - rightDb > CHANNEL_IMBALANCE_DB) {
			silentChannels.push('right');
		}
	}

	return {
		integratedLufs,
		truePeakDb,
		clippingCount,
		maxOverPeak,
		clippingEvents,
		suddenJumps,
		silentChannels
	};
}

/**
 * Measure integrated loudness of a subset of mix entries over `[start, end]`
 * intervals while preserving ducking envelopes sourced by other entries in the
 * sequence (muted via `gain: 0` so only the subset contributes audio).
 */
async function measureSubsetOnIntervals(
	subset: readonly MixEntry[],
	allEntries: readonly MixEntry[],
	intervals: ReadonlyArray<[number, number]>,
	signal?: AbortSignal
): Promise<number | null> {
	if (subset.length === 0 || intervals.length === 0) return null;
	const subsetSet = new Set(subset);
	const silentDuckSources = applyMixEntryGain(
		allEntries.filter(
			(entry) => !subsetSet.has(entry) && entry.ducking && entry.ducking.duckOthersDb < 0
		),
		0
	).map((entry) => ({
		...entry,
		loudness: undefined
	}));
	const combined = [...subset, ...silentDuckSources];
	const meter = new LoudnessMeter(MIX_SAMPLE_RATE, MIX_CHANNELS, { truePeak: false });
	for (const [start, end] of intervals) {
		const duration = end - start;
		if (duration <= 0.05) continue;
		const sliced = sliceMixEntries(combined, start, end);
		if (sliced.length === 0) continue;
		for await (const { samples } of mixAudioWindows(sliced, duration, signal)) {
			meter.push(samples);
		}
	}
	const lufs = meter.integratedLoudness();
	return Number.isFinite(lufs) ? lufs : null;
}

interface RawMixMeasurement {
	entries: MixEntry[];
	integratedLufs: number | null;
	truePeakDb: number | null;
	clippingCount: number;
	maxOverPeak: number;
	clippingEvents: MixClippingEvent[];
	suddenJumps: MixLoudnessJump[];
	silentChannels: Array<'left' | 'right'>;
	roomBelowVoiceDb: number | null;
}

async function measureProjectRange(
	project: Project,
	startSeconds: number,
	endSeconds: number,
	signal?: AbortSignal
): Promise<RawMixMeasurement> {
	const fps = project.metadata.fps;
	const timeline = project.timeline;
	const items = timeline?.items ?? [];
	const tracks = timeline?.tracks ?? [];
	const durationSeconds = endSeconds - startSeconds;

	const rawEntries = planNestedMixdown(
		items,
		tracks,
		fps,
		timeline?.transitions ?? [],
		timeline?.compositions ?? [],
		new Set(),
		timeline?.busAudioEq
	);
	const masterGain = masterBusGain(timeline);
	const slicedPreMaster = entriesWithAudioSources(
		sliceMixEntries(rawEntries, startSeconds, endSeconds)
	);

	if (slicedPreMaster.length === 0) {
		return {
			entries: [],
			integratedLufs: null,
			truePeakDb: null,
			clippingCount: 0,
			maxOverPeak: 0,
			clippingEvents: [],
			suddenJumps: [],
			silentChannels: ['left', 'right'],
			roomBelowVoiceDb: null
		};
	}

	const { entries: joinedPreMaster, voiceProfiles } = await prepareVoiceMix(
		slicedPreMaster,
		signal
	);
	const resolvedJoinedPreMaster = await resolveEntriesRecordingLevelsParallel(
		joinedPreMaster,
		signal,
		voiceProfiles
	);
	const resolvedOriginalPreMaster = applyResolvedRecordingLevels(slicedPreMaster);
	const entries = applyMixEntryGain(resolvedOriginalPreMaster, masterGain);
	const joinedEntries = applyMixEntryGain(resolvedJoinedPreMaster, masterGain);
	const totalSamples = Math.ceil(samplePosition(durationSeconds, MIX_SAMPLE_RATE));

	if (masterGain <= 0 || totalSamples <= 0) {
		return {
			entries,
			integratedLufs: null,
			truePeakDb: null,
			clippingCount: 0,
			maxOverPeak: 0,
			clippingEvents: [],
			suddenJumps: [],
			silentChannels: ['left', 'right'],
			roomBelowVoiceDb: null
		};
	}

	const plans = buildStretchCachePlans(
		resolvedJoinedPreMaster,
		totalSamples,
		masterGain,
		voiceProfiles
	);
	const stretchResults = new Array<MixStretchMetrics | undefined>(plans.length);
	const missed: StretchBounds[] = [];

	for (let i = 0; i < plans.length; i++) {
		const plan = plans[i]!;
		if (plan.preMasterKey !== null) {
			const cachedPre = getCachedStretchMetrics(plan.preMasterKey);
			if (cachedPre && cachedPre.maxRawPeak * masterGain <= 1 - 1e-6) {
				stretchResults[i] = scaleStretchMetrics(cachedPre, masterGain);
				continue;
			}
		}
		const cachedPost = getCachedStretchMetrics(plan.postMasterKey);
		if (cachedPost) {
			stretchResults[i] = cachedPost;
			continue;
		}
		missed.push({ index: plan.index, startSample: plan.startSample, endSample: plan.endSample });
	}

	if (missed.length > 0) {
		const measured = await measureStretchesParallel(
			joinedEntries,
			totalSamples,
			missed,
			signal,
			voiceProfiles
		);
		for (const [index, metrics] of measured) {
			stretchResults[index] = metrics;
			const plan = plans[index]!;
			const preMaster =
				plan.preMasterKey !== null ? unscaleStretchMetrics(metrics, masterGain) : null;
			if (preMaster && plan.preMasterKey !== null) {
				setCachedStretchMetrics(plan.preMasterKey, preMaster);
			} else {
				setCachedStretchMetrics(plan.postMasterKey, metrics);
			}
		}
	}

	let totalSteps = 0;
	let totalRoomBlocks = 0;
	let stepSamples = Math.round(MIX_SAMPLE_RATE * 0.1);
	for (const metrics of stretchResults) {
		if (!metrics) continue;
		totalSteps += metrics.stepEnergy.length;
		totalRoomBlocks += metrics.roomBlocks.length;
		stepSamples = metrics.stepSamples;
	}
	const allStepEnergy = new Float64Array(totalSteps);
	const allRoomBlocks = new Float64Array(totalRoomBlocks);
	let stepOffset = 0;
	let roomOffset = 0;
	let truePeakLinear = 0;
	let leftPeak = 0;
	let rightPeak = 0;
	let clippingCount = 0;
	let maxOverPeak = 0;
	const clippingEvents: MixClippingEvent[] = [];
	let lastClipSecond = -1;

	for (let i = 0; i < plans.length; i++) {
		const metrics = stretchResults[i];
		if (!metrics) continue;
		allStepEnergy.set(metrics.stepEnergy, stepOffset);
		stepOffset += metrics.stepEnergy.length;
		allRoomBlocks.set(metrics.roomBlocks, roomOffset);
		roomOffset += metrics.roomBlocks.length;
		if (metrics.truePeak > truePeakLinear) truePeakLinear = metrics.truePeak;
		if (metrics.leftPeak > leftPeak) leftPeak = metrics.leftPeak;
		if (metrics.rightPeak > rightPeak) rightPeak = metrics.rightPeak;
		clippingCount += metrics.clippingCount;
		if (metrics.maxOverPeak > maxOverPeak) maxOverPeak = metrics.maxOverPeak;
		const stretchStartSec = startSeconds + plans[i]!.startSample / MIX_SAMPLE_RATE;
		for (const ev of metrics.clippingEvents) {
			const sec = stretchStartSec + ev.offsetSeconds;
			if (sec - lastClipSecond >= 0.25 && clippingEvents.length < MAX_EVENTS) {
				clippingEvents.push({
					time_seconds: round(sec, 2),
					peak_db: round(gainToDb(ev.peakValue), 1)
				});
				lastClipSecond = sec;
			}
		}
	}

	const integratedRaw = integratedLoudnessFromSteps(allStepEnergy, stepSamples);
	const truePeakRaw = gainToDb(truePeakLinear);
	const integratedLufs = Number.isFinite(integratedRaw) ? round(integratedRaw, 1) : null;
	const truePeakDb = Number.isFinite(truePeakRaw) ? round(truePeakRaw, 1) : null;
	const suddenJumps = findSuddenLoudnessJumps(
		levelsFromSteps(allStepEnergy, stepSamples, JUMP_STEPS),
		startSeconds
	);

	const silentChannels: Array<'left' | 'right'> = [];
	if (leftPeak < SILENT_CHANNEL_PEAK && rightPeak < SILENT_CHANNEL_PEAK) {
		silentChannels.push('left', 'right');
	} else {
		const leftDb = gainToDb(leftPeak);
		const rightDb = gainToDb(rightPeak);
		if (leftPeak < SILENT_CHANNEL_PEAK || rightDb - leftDb > CHANNEL_IMBALANCE_DB) {
			silentChannels.push('left');
		}
		if (rightPeak < SILENT_CHANNEL_PEAK || leftDb - rightDb > CHANNEL_IMBALANCE_DB) {
			silentChannels.push('right');
		}
	}

	return {
		entries,
		integratedLufs,
		truePeakDb,
		clippingCount,
		maxOverPeak,
		clippingEvents,
		suddenJumps,
		silentChannels,
		roomBelowVoiceDb: roomBelowVoiceDbFromBlocks(allRoomBlocks)
	};
}

/** Apply non-master fix commands to a shallow clone of `project` so master volume is computed from the post-fix mix. */
function simulatePreMasterFixes(
	project: Project,
	commands: readonly MixFixCommand[],
	voiceIds: readonly string[]
): Project {
	const timeline = project.timeline;
	if (!timeline) return project;
	let tracks = timeline.tracks.map((track) => ({ ...track }));
	let items = timeline.items.map((item) => ({ ...item }));

	for (const cmd of commands) {
		if (cmd.kind === 'audio.ducking') {
			const idSet = new Set(cmd.args.itemIds);
			items = items.map((item) =>
				idSet.has(item.id)
					? {
							...item,
							audioDucking: cmd.args.enabled
								? {
										duckOthersDb: cmd.args.amountDb,
										attackSec: 0.08,
										releaseSec: 0.25,
										targetTrackIds: cmd.args.targetTrackIds
									}
								: undefined
						}
					: item
			);
		} else if (cmd.kind === 'audio.trackVolume') {
			const gain = mixerDbToGain(cmd.args.volumeDb);
			tracks = tracks.map((track) =>
				track.id === cmd.args.trackId ? { ...track, volume: gain } : track
			);
		} else if (cmd.kind === 'audio.enhanceVoice' && cmd.args.enabled) {
			const idSet = new Set(cmd.args.itemIds ?? voiceIds);
			items = items.map((item) =>
				idSet.has(item.id)
					? {
							...item,
							...enhanceVoicePatch(
								item,
								item.audioEnhanceVoice?.strength ?? ENHANCE_VOICE_DEFAULT_STRENGTH
							)
						}
					: item
			);
		}
	}

	return {
		...project,
		timeline: {
			...timeline,
			tracks,
			items
		}
	};
}

export function formatMixIssueEnglish(issue: MixIssue): string {
	switch (issue.kind) {
		case 'clipping':
			return `Clipping detected (${issue.count} samples, peak +${issue.maxOverDb} dB).`;
		case 'true_peak':
			return `True peak (${issue.truePeakDb} dBTP) exceeds ${issue.ceilingDb} dBTP ceiling.`;
		case 'loudness_below':
			return `Integrated loudness is ${issue.lufs} LUFS (${issue.deltaLu} LU below ${issue.targetLufs} LUFS target).`;
		case 'loudness_above':
			return `Integrated loudness is ${issue.lufs} LUFS (${issue.deltaLu} LU above ${issue.targetLufs} LUFS target).`;
		case 'silent_channel':
			return `The ${issue.channel} channel is silent while the other channel carries audio.`;
		case 'both_silent':
			return 'Both stereo channels are silent in the checked range.';
		case 'sudden_jumps':
			return `${issue.count} sudden loudness jump(s) of ${issue.thresholdLu} LU or more.`;
		case 'room_noise':
			return `Room noise in the pauses is ${issue.belowVoiceDb} dB below the voice; aim for ${issue.recommendedDb} dB or more.`;
		case 'music_too_loud':
			return `Music (${issue.musicLufs} LUFS) is only ${issue.differenceDb} dB below speech (${issue.speechLufs} LUFS); aim for ${issue.recommendedMarginDb} dB.`;
	}
}

function nextStep(check: {
	commands: readonly MixFixCommand[];
	withinTarget: boolean;
	issues: readonly MixIssue[];
	expectedLufs: number | null;
	targetLufs: number;
	speechFound: boolean;
}): string {
	if (check.commands.length > 0) {
		const level =
			check.expectedLufs === null
				? ''
				: `, which brings the mix to about ${round(check.expectedLufs, 1)} LUFS`;
		const short =
			check.expectedLufs !== null &&
			check.expectedLufs < check.targetLufs - TARGET_TOLERANCE_LU &&
			!check.speechFound;
		return `Send commands in one video_edit${level}.${
			short
				? ' That is still too quiet. If someone speaks here, run speech.transcribe and check again instead: a known voice can reach the target.'
				: ''
		}`;
	}
	const has = (kind: MixIssue['kind']) => check.issues.some((issue) => issue.kind === kind);
	if (has('silent_channel') || has('both_silent'))
		return 'No command fixes a silent channel: look at the sound of the clips themselves.';
	if (has('loudness_below'))
		return check.speechFound
			? 'Its loudest moments leave no room for more volume. Lower those clips, or keep the level: the voice itself is fine.'
			: 'Its loudest moments leave no room for more volume. If someone speaks here, run speech.transcribe, then check again.';
	if (has('sudden_jumps'))
		return 'The level is right. Look at sudden_jumps: change the volume of a clip there only if the jump is not meant.';
	return check.withinTarget ? 'Nothing to do: this mix is ready.' : 'Look at issues.';
}

/** Measure the rendered audio mix of an entire sequence or frame range without modifying project state. */
export async function checkSequenceMix(
	project: Project,
	options: MixCheckOptions = {}
): Promise<MixCheckResult> {
	// Measuring takes a worker per two cores. A speech model that only waits would sit beside them.
	freeIdleTranscriptionWorkers();
	const fps = project.metadata.fps;
	const timeline = project.timeline;
	const items = timeline?.items ?? [];
	const tracks = timeline?.tracks ?? [];
	const totalFrames = Math.max(1, projectOutputDurationFrames(project));
	const startFrame = Math.max(0, Math.min(totalFrames - 1, Math.round(options.startFrame ?? 0)));
	const endFrame = Math.max(
		startFrame + 1,
		Math.min(totalFrames, Math.round(options.endFrame ?? totalFrames))
	);
	const startSeconds = startFrame / fps;
	const endSeconds = endFrame / fps;
	const durationSeconds = endSeconds - startSeconds;

	const preset: MixTargetPreset = options.target ?? 'social';
	const targetLufs = options.targetLufs ?? MIX_TARGETS[preset].targetLufs;
	const maxTruePeakDb = MIX_TARGETS[preset].maxTruePeakDb;
	const targetLabel: MixTargetPreset | 'custom' =
		options.targetLufs !== undefined ? 'custom' : preset;
	const currentMasterDb = timeline?.masterVolumeDb ?? 0;

	const initial = await measureProjectRange(project, startSeconds, endSeconds, options.signal);

	if (initial.entries.length === 0) {
		return {
			target: targetLabel,
			target_lufs: targetLufs,
			max_true_peak_dbtp: maxTruePeakDb,
			range_frames: [startFrame, endFrame],
			range_seconds: [round(startSeconds, 2), round(endSeconds, 2)],
			duration_seconds: round(durationSeconds, 2),
			integrated_lufs: null,
			true_peak_dbtp: null,
			lufs_delta: null,
			within_target: false,
			clipping: { detected: false, count: 0, max_over_db: null, events: [] },
			sudden_jumps: [],
			silent_channels: ['left', 'right'],
			speech_vs_music: {
				status: 'no_overlap',
				speech_lufs: null,
				music_lufs: null,
				difference_db: null,
				overlap_seconds: 0,
				recommended_margin_db: RECOMMENDED_SPEECH_MARGIN_DB
			},
			room_noise_db_below_voice: null,
			issues: ['No audible audio clips in the checked range.'],
			issue_details: [{ kind: 'both_silent' }],
			commands: [],
			next_step: 'Nothing plays here. Check for muted tracks, disabled clips or a wrong range.',
			measured: ['range_audio_presence'],
			unmeasured: [
				'integrated_lufs (no audio in range)',
				'true_peak_dbtp (no audio in range)',
				'speech_vs_music (no audio in range)'
			]
		};
	}

	const {
		entries,
		integratedLufs,
		truePeakDb,
		clippingCount,
		maxOverPeak,
		clippingEvents,
		suddenJumps,
		silentChannels,
		roomBelowVoiceDb
	} = initial;

	const peakClipping = truePeakDb !== null && truePeakDb > -0.1;
	const clippingDetected = clippingCount > 0 || peakClipping;

	// Speech vs music where both play simultaneously (evidence first).
	const classified = await classifySpeechAndMusic(entries, items, tracks, {
		speechItemIds: options.speechItemIds,
		musicItemIds: options.musicItemIds,
		storage: options.transcriptStorage
	});
	const speechIntervals = mergeIntervals(
		classified.speech.map((entry) => [entry.whenSeconds, entry.whenSeconds + entry.durationSeconds])
	);
	const musicIntervals = mergeIntervals(
		classified.music.map((entry) => [entry.whenSeconds, entry.whenSeconds + entry.durationSeconds])
	);
	const overlapIntervals = intersectIntervals(speechIntervals, musicIntervals);
	const overlapSeconds = overlapIntervals.reduce((sum, [from, to]) => sum + (to - from), 0);

	const measured = [
		'integrated_lufs',
		'true_peak_dbtp',
		'clipping',
		'sudden_jumps',
		'silent_channels'
	];
	const unmeasured: string[] = [];

	let speechVsMusic: SpeechVsMusicMeasure = {
		status: classified.hasUnclassifiedOverlap ? 'unmeasured' : 'no_overlap',
		speech_lufs: null,
		music_lufs: null,
		difference_db: null,
		overlap_seconds: 0,
		recommended_margin_db: RECOMMENDED_SPEECH_MARGIN_DB
	};

	if (overlapSeconds >= 0.5) {
		const [speechRaw, musicRaw] = await Promise.all([
			measureSubsetOnIntervals(classified.speech, entries, overlapIntervals, options.signal),
			measureSubsetOnIntervals(classified.music, entries, overlapIntervals, options.signal)
		]);
		if (speechRaw !== null && musicRaw !== null) {
			measured.push('speech_vs_music');
			const diff = round(speechRaw - musicRaw, 1);
			speechVsMusic = {
				status:
					diff < MIN_SPEECH_MARGIN_DB
						? 'music_too_loud'
						: diff > MAX_SPEECH_MARGIN_DB
							? 'music_too_quiet'
							: 'balanced',
				speech_lufs: round(speechRaw, 1),
				music_lufs: round(musicRaw, 1),
				difference_db: diff,
				overlap_seconds: round(overlapSeconds, 1),
				recommended_margin_db: RECOMMENDED_SPEECH_MARGIN_DB
			};
		} else {
			speechVsMusic.status = 'unmeasured';
			unmeasured.push('speech_vs_music (one of speech or music was silent during overlap)');
		}
	} else if (classified.hasUnclassifiedOverlap) {
		unmeasured.push(
			'speech_vs_music (speech and music roles not proven; transcribe speech, run audio_analyze, or pass speechItemIds and musicItemIds)'
		);
	} else {
		unmeasured.push('speech_vs_music (no simultaneous speech and music tracks detected)');
	}

	// With anything else playing, or no voice at all, the quiet moments say nothing about the room.
	const roomNoiseDb =
		roomBelowVoiceDb !== null &&
		integratedLufs !== null &&
		classified.speech.length === entries.length
			? round(roomBelowVoiceDb, 1)
			: null;
	if (roomNoiseDb !== null) measured.push('room_noise');

	const issueDetails: MixIssue[] = [];
	const preMasterCommands: MixFixCommand[] = [];
	const lufsDelta = integratedLufs === null ? null : round(targetLufs - integratedLufs, 1);

	if (clippingDetected) {
		if (maxOverPeak > 1) {
			issueDetails.push({
				kind: 'clipping',
				count: clippingCount,
				maxOverDb: round(gainToDb(maxOverPeak), 1)
			});
		} else if (truePeakDb !== null) {
			issueDetails.push({ kind: 'true_peak', truePeakDb, ceilingDb: maxTruePeakDb });
		}
	} else if (truePeakDb !== null && truePeakDb > maxTruePeakDb) {
		issueDetails.push({ kind: 'true_peak', truePeakDb, ceilingDb: maxTruePeakDb });
	}

	if (integratedLufs !== null && lufsDelta !== null && Math.abs(lufsDelta) > TARGET_TOLERANCE_LU) {
		issueDetails.push(
			lufsDelta > 0
				? { kind: 'loudness_below', lufs: integratedLufs, deltaLu: Math.abs(lufsDelta), targetLufs }
				: { kind: 'loudness_above', lufs: integratedLufs, deltaLu: Math.abs(lufsDelta), targetLufs }
		);
	}

	if (silentChannels.length === 1) {
		issueDetails.push({ kind: 'silent_channel', channel: silentChannels[0]! });
	} else if (silentChannels.length === 2) {
		issueDetails.push({ kind: 'both_silent' });
	}

	if (suddenJumps.length > 0) {
		issueDetails.push({
			kind: 'sudden_jumps',
			count: suddenJumps.length,
			thresholdLu: JUMP_THRESHOLD_LU
		});
	}

	// Fix 1 (speech vs music): emit ONE fix (prefer audio.ducking; fall back to trackVolume only if ducking cannot be added).
	if (speechVsMusic.status === 'music_too_loud' && speechVsMusic.difference_db !== null) {
		issueDetails.push({
			kind: 'music_too_loud',
			musicLufs: speechVsMusic.music_lufs!,
			speechLufs: speechVsMusic.speech_lufs!,
			differenceDb: speechVsMusic.difference_db,
			recommendedMarginDb: RECOMMENDED_SPEECH_MARGIN_DB
		});
		const neededDropDb = RECOMMENDED_SPEECH_MARGIN_DB - speechVsMusic.difference_db;
		// Add 1 dB margin for ducking attack/release ramps when clips overlap briefly.
		const neededDuckDb = Math.max(-24, Math.min(-6, -Math.ceil(neededDropDb + 1)));
		const existingDuckMin = Math.min(
			0,
			...classified.speechItemIds.map(
				(id) => items.find((item) => item.id === id)?.audioDucking?.duckOthersDb ?? 0
			)
		);
		const canDuck =
			classified.speechItemIds.length > 0 &&
			classified.musicTrackIds.length > 0 &&
			existingDuckMin > neededDuckDb;

		if (canDuck) {
			preMasterCommands.push({
				kind: 'audio.ducking',
				args: {
					itemIds: classified.speechItemIds,
					enabled: true,
					amountDb: neededDuckDb,
					targetTrackIds: classified.musicTrackIds
				},
				reason: `Duck music by ${Math.abs(neededDuckDb)} dB while speech plays`
			});
		} else {
			for (const trackId of classified.musicTrackIds) {
				const track = tracks.find((candidate) => candidate.id === trackId);
				if (!track || track.locked) continue;
				const currentDb = mixerGainToDb(track.volume ?? 1);
				const nextDb = round(
					Math.max(MIXER_MIN_DB, Math.min(MIXER_MAX_DB, currentDb - neededDropDb)),
					1
				);
				if (Math.abs(nextDb - currentDb) >= 0.5) {
					preMasterCommands.push({
						kind: 'audio.trackVolume',
						args: { trackId, volumeDb: nextDb },
						reason: `Lower track "${track.name}" to ${nextDb} dB so speech stays clear`
					});
				}
			}
		}
	}

	// Fix 2: Enhance voice, where only it can reach the target or quieten the room.
	const voiceItems = classified.speechItemIds.flatMap((id) => {
		const item = items.find((candidate) => candidate.id === id);
		return item ? [item] : [];
	});
	const locked = (item: TimelineItem) => isTrackEffectivelyLocked(item.trackId, tracks);
	const enhanceable = voiceItems.filter((item) => !voiceStageSettings(item) && !locked(item));
	const noisyRoom = roomNoiseDb !== null && roomNoiseDb < MIN_ROOM_BELOW_VOICE_DB;
	if (enhanceable.length > 0) {
		const effectivePeakDb =
			maxOverPeak > 1 ? Math.max(truePeakDb ?? 0, gainToDb(maxOverPeak)) : (truePeakDb ?? -90);
		const boostDb = Math.min(maxTruePeakDb - effectivePeakDb, MIXER_MAX_DB - currentMasterDb);
		const tooQuiet =
			lufsDelta !== null &&
			lufsDelta > TARGET_TOLERANCE_LU &&
			lufsDelta > boostDb + TARGET_TOLERANCE_LU;
		if (noisyRoom) {
			issueDetails.push({
				kind: 'room_noise',
				belowVoiceDb: roomNoiseDb,
				recommendedDb: MIN_ROOM_BELOW_VOICE_DB
			});
		}
		if (tooQuiet || noisyRoom) {
			const everyVoice = classified.allTranscribed && !voiceItems.some(locked);
			preMasterCommands.push({
				kind: 'audio.enhanceVoice',
				args: {
					...(everyVoice
						? { scope: 'timeline' as const }
						: { itemIds: enhanceable.map((item) => item.id) }),
					enabled: true
				},
				reason: noisyRoom
					? 'Lower the room noise and bring the voice to an even level'
					: `Bring the voice to an even level, so the mix can reach ${targetLufs} LUFS without clipping`
			});
		}
	}

	// Re-measure after simulating pre-master fixes so masterVolume reflects the changed mix.
	const preMasterProject =
		preMasterCommands.length > 0
			? simulatePreMasterFixes(project, preMasterCommands, classified.speechItemIds)
			: project;
	let postFix =
		preMasterCommands.length > 0
			? await measureProjectRange(preMasterProject, startSeconds, endSeconds, options.signal)
			: initial;

	// Hard clipping compresses the measured integrated LUFS; if the post-fix mix still clips,
	// pull master down just enough to unclip and re-measure so the final master target converges in one pass.
	let referenceMasterDb = currentMasterDb;
	if (postFix.maxOverPeak > 1 && preMasterProject.timeline) {
		const unclipDropDb = Math.ceil(gainToDb(postFix.maxOverPeak) + 1);
		const probeMasterDb = round(
			Math.max(MIXER_MIN_DB, Math.min(MIXER_MAX_DB, currentMasterDb - unclipDropDb)),
			1
		);
		if (probeMasterDb < currentMasterDb) {
			postFix = await measureProjectRange(
				{
					...preMasterProject,
					timeline: {
						...preMasterProject.timeline,
						masterVolumeDb: probeMasterDb
					}
				},
				startSeconds,
				endSeconds,
				options.signal
			);
			referenceMasterDb = probeMasterDb;
		}
	}

	const commands: MixFixCommand[] = [...preMasterCommands];
	const postLufs = postFix.integratedLufs;
	const postTruePeak = postFix.truePeakDb;
	const postMaxOver = postFix.maxOverPeak;
	const postDelta = postLufs === null ? null : round(targetLufs - postLufs, 1);
	let expectedLufs = postLufs;

	if (postLufs !== null && postDelta !== null) {
		const effectivePeakDb =
			postMaxOver > 1 ? Math.max(postTruePeak ?? 0, gainToDb(postMaxOver)) : (postTruePeak ?? -90);
		const maxSafeBoostDb = maxTruePeakDb - effectivePeakDb;
		let desiredDeltaDb =
			Math.abs(postDelta) > TARGET_TOLERANCE_LU
				? postDelta
				: effectivePeakDb > maxTruePeakDb
					? maxTruePeakDb - effectivePeakDb
					: 0;
		// When clipping/peaks exceed ceiling AND loudness is above target, lower enough to satisfy both.
		if (effectivePeakDb > maxTruePeakDb) {
			desiredDeltaDb = Math.min(desiredDeltaDb, maxTruePeakDb - effectivePeakDb);
		}

		// If the remaining boost exceeds master fader ceiling (+12 dB) on a quiet unlocked track,
		// split gain across that track fader first, then re-measure master volume.
		const masterHeadroom = MIXER_MAX_DB - referenceMasterDb;
		if (
			desiredDeltaDb > masterHeadroom + 0.5 &&
			desiredDeltaDb <= maxSafeBoostDb &&
			preMasterCommands.every((cmd) => cmd.kind !== 'audio.trackVolume')
		) {
			const activeTrackIds = [
				...new Set(entries.map((e) => e.trackId).filter((id): id is string => Boolean(id)))
			];
			const musicSet = new Set(classified.musicTrackIds);
			const boostTracks = activeTrackIds
				.filter((id) => !musicSet.has(id))
				.map((id) => tracks.find((t) => t.id === id))
				.filter((track): track is TimelineTrack => Boolean(track && !track.locked));
			if (boostTracks.length === 1) {
				const track = boostTracks[0]!;
				const currentTrackDb = mixerGainToDb(track.volume ?? 1);
				const extraNeeded = desiredDeltaDb - masterHeadroom;
				const nextTrackDb = round(
					Math.min(MIXER_MAX_DB, currentTrackDb + Math.min(extraNeeded, maxSafeBoostDb)),
					1
				);
				if (nextTrackDb - currentTrackDb >= 0.5) {
					const trackCmd: MixFixCommand = {
						kind: 'audio.trackVolume',
						args: { trackId: track.id, volumeDb: nextTrackDb },
						reason: `Raise track "${track.name}" to ${nextTrackDb} dB so the mix can reach ${targetLufs} LUFS`
					};
					commands.push(trackCmd);
					const afterTrack = await measureProjectRange(
						simulatePreMasterFixes(project, commands, classified.speechItemIds),
						startSeconds,
						endSeconds,
						options.signal
					);
					if (afterTrack.integratedLufs !== null) {
						const afterPeak =
							afterTrack.maxOverPeak > 1
								? Math.max(afterTrack.truePeakDb ?? 0, gainToDb(afterTrack.maxOverPeak))
								: (afterTrack.truePeakDb ?? -90);
						const remaining = round(targetLufs - afterTrack.integratedLufs, 1);
						const safeRemaining = Math.min(remaining, maxTruePeakDb - afterPeak);
						const nextMaster = round(
							Math.max(MIXER_MIN_DB, Math.min(MIXER_MAX_DB, currentMasterDb + safeRemaining)),
							1
						);
						expectedLufs = afterTrack.integratedLufs + (nextMaster - currentMasterDb);
						if (Math.abs(nextMaster - currentMasterDb) >= 0.5) {
							commands.push({
								kind: 'audio.masterVolume',
								args: { volumeDb: nextMaster },
								reason: `Set master volume to ${nextMaster} dB to reach ${targetLufs} LUFS`
							});
						}
						desiredDeltaDb = 0;
					}
				}
			}
		}

		const safeDeltaDb = Math.min(desiredDeltaDb, maxSafeBoostDb);
		const targetMasterDb = round(
			Math.max(MIXER_MIN_DB, Math.min(MIXER_MAX_DB, referenceMasterDb + safeDeltaDb)),
			1
		);
		if (
			!commands.some((c) => c.kind === 'audio.masterVolume') &&
			(Math.abs(desiredDeltaDb) >= 0.5 || referenceMasterDb !== currentMasterDb) &&
			Math.abs(targetMasterDb - currentMasterDb) >= 0.5
		) {
			expectedLufs = postLufs + (targetMasterDb - referenceMasterDb);
			commands.push({
				kind: 'audio.masterVolume',
				args: { volumeDb: targetMasterDb },
				reason:
					safeDeltaDb < desiredDeltaDb - 0.5
						? `Set master volume to ${targetMasterDb} dB (capped to keep true peak under ${maxTruePeakDb} dBTP)`
						: `Set master volume to ${targetMasterDb} dB to reach ${targetLufs} LUFS`
			});
		}
	}

	const issues = issueDetails.map(formatMixIssueEnglish);
	const withinTarget =
		integratedLufs !== null &&
		lufsDelta !== null &&
		Math.abs(lufsDelta) <= TARGET_TOLERANCE_LU &&
		!clippingDetected &&
		(truePeakDb === null || truePeakDb <= maxTruePeakDb) &&
		silentChannels.length === 0 &&
		speechVsMusic.status !== 'music_too_loud';

	return {
		target: targetLabel,
		target_lufs: round(targetLufs, 1),
		max_true_peak_dbtp: maxTruePeakDb,
		range_frames: [startFrame, endFrame],
		range_seconds: [round(startSeconds, 2), round(endSeconds, 2)],
		duration_seconds: round(durationSeconds, 2),
		integrated_lufs: integratedLufs,
		true_peak_dbtp: truePeakDb,
		lufs_delta: lufsDelta,
		within_target: withinTarget,
		clipping: {
			detected: clippingDetected,
			count: clippingCount,
			max_over_db: maxOverPeak > 1 ? round(gainToDb(maxOverPeak), 1) : null,
			events: clippingEvents
		},
		sudden_jumps: suddenJumps,
		silent_channels: silentChannels,
		speech_vs_music: speechVsMusic,
		room_noise_db_below_voice: roomNoiseDb,
		issues,
		issue_details: issueDetails,
		commands,
		next_step: nextStep({
			commands,
			withinTarget,
			issues: issueDetails,
			expectedLufs,
			targetLufs,
			speechFound: classified.speech.length > 0
		}),
		measured,
		unmeasured
	};
}
