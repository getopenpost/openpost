/**
 * Read-only measurement of the finished sequence audio mix: integrated loudness
 * (BS.1770 LUFS), true peak (dBTP), clipping, sudden loudness jumps, silent
 * channels, and speech level against music level where both play. Produces exact
 * editor commands to bring the mix to a target (social -14 LUFS or broadcast -23 LUFS).
 */
import { readCachedAudioAnalysis } from '#lib/editor-agent/audio-analysis-jobs.ts';
import { mediaPool } from '../media/pool.svelte';
import {
	applyMixEntryGain,
	masterBusGain,
	planNestedMixdown,
	projectOutputDurationFrames,
	sliceMixEntries,
	type MixEntry
} from '../media/render-plan';
import type { Project, TimelineItem, TimelineTrack } from '../project/types';
import {
	getSourceTranscript,
	sourceTranscriptMatchesMedia,
	type SourceTranscriptStorage
} from '../workspace-fs/source-transcripts';
import { MIX_CHANNELS, MIX_SAMPLE_RATE, mixAudioWindows } from './bounded-audio-mixer';
import { LoudnessMeter } from './loudness';
import { MIXER_MAX_DB, MIXER_MIN_DB, mixerGainToDb } from './mixer-utils';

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
	status: 'balanced' | 'music_too_loud' | 'music_too_quiet' | 'no_overlap';
	speech_lufs: number | null;
	music_lufs: number | null;
	difference_db: number | null;
	overlap_seconds: number;
	recommended_margin_db: number;
}

export type MixFixCommand =
	| { kind: 'audio.masterVolume'; args: { volumeDb: number }; reason: string }
	| { kind: 'audio.trackVolume'; args: { trackId: string; volumeDb: number }; reason: string }
	| {
			kind: 'audio.ducking';
			args: { itemIds: string[]; enabled: boolean; duckDb: number; targetTrackIds: string[] };
			reason: string;
	  }
	| {
			kind: 'audio.enhanceVoice';
			args: { itemIds: string[]; enabled: boolean };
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
	issues: string[];
	commands: MixFixCommand[];
	measured: string[];
	unmeasured: string[];
}

export interface MixCheckOptions {
	target?: MixTargetPreset;
	targetLufs?: number;
	startFrame?: number;
	endFrame?: number;
	transcriptStorage?: SourceTranscriptStorage;
	signal?: AbortSignal;
}

const JUMP_STEP_SECONDS = 0.5;
const JUMP_STEPS = 5; // 5 * 100 ms = 0.5 s windows
const JUMP_THRESHOLD_LU = 8;
const ACTIVE_JUMP_FLOOR_LUFS = -48;
const SILENT_CHANNEL_PEAK = 1e-3; // -60 dBFS
const CHANNEL_IMBALANCE_DB = 40;
const MAX_EVENTS = 25;
const RECOMMENDED_SPEECH_MARGIN_DB = 12;
const MIN_SPEECH_MARGIN_DB = 8;
const MAX_SPEECH_MARGIN_DB = 24;
const TARGET_TOLERANCE_LU = 1.0;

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

interface ClassifiedEntries {
	speech: MixEntry[];
	music: MixEntry[];
	speechItemIds: string[];
	musicTrackIds: string[];
}

async function classifySpeechAndMusic(
	entries: readonly MixEntry[],
	items: readonly TimelineItem[],
	tracks: readonly TimelineTrack[],
	storage?: SourceTranscriptStorage
): Promise<ClassifiedEntries> {
	const itemById = new Map(items.map((item) => [item.id, item]));
	const trackById = new Map(tracks.map((track) => [track.id, track]));
	const roles = new Map<MixEntry, 'speech' | 'music' | 'unknown'>();
	const transcriptCache = new Map<string, boolean>();
	const audioMusicCache = new Map<string, boolean>();

	for (const entry of entries) {
		if (entry.tone) {
			roles.set(entry, 'unknown');
			continue;
		}
		const item = itemById.get(entry.itemId);
		const track = entry.trackId ? trackById.get(entry.trackId) : undefined;
		const media = mediaPool.get(entry.mediaId);
		const combinedName = `${track?.name ?? ''} ${item?.label ?? ''} ${media?.fileName ?? ''}`;

		if (MUSIC_NAME_RE.test(combinedName)) {
			roles.set(entry, 'music');
			continue;
		}
		if ((item?.audioEnhanceVoice?.strength ?? 0) > 0 || SPEECH_NAME_RE.test(combinedName)) {
			roles.set(entry, 'speech');
			continue;
		}
		if (media) {
			if (!transcriptCache.has(media.id)) {
				const transcript = await getSourceTranscript(media.id, storage).catch(() => null);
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
			if (!audioMusicCache.has(media.id)) {
				const cachedAudio = await readCachedAudioAnalysis(media).catch(() => null);
				const hasMusicEvent = (cachedAudio?.events?.music.length ?? 0) > 0;
				const strongBeat = (cachedAudio?.tempo?.confidence ?? 0) >= 0.45;
				audioMusicCache.set(media.id, hasMusicEvent || strongBeat);
			}
			if (audioMusicCache.get(media.id)) {
				roles.set(entry, 'music');
				continue;
			}
		}
		roles.set(entry, 'unknown');
	}

	// Fallback heuristic when tracks overlap without names/transcripts: video clips with audio
	// playing alongside audio-only clips are typically speech + music bed.
	const hasExplicitSpeech = [...roles.values()].includes('speech');
	const hasExplicitMusic = [...roles.values()].includes('music');
	for (const entry of entries) {
		if (roles.get(entry) !== 'unknown' || entry.tone) continue;
		const item = itemById.get(entry.itemId);
		const media = mediaPool.get(entry.mediaId);
		const isAudioOnly =
			item?.type === 'audio' && !item.linkedGroupId && media?.mimeType.startsWith('audio/');
		const isVideoSpeech = item?.type === 'video' || Boolean(item?.linkedGroupId);
		if (isAudioOnly && hasExplicitSpeech && !hasExplicitMusic) roles.set(entry, 'music');
		else if (isVideoSpeech && hasExplicitMusic && !hasExplicitSpeech) roles.set(entry, 'speech');
	}

	const speech = entries.filter((entry) => roles.get(entry) === 'speech');
	const music = entries.filter((entry) => roles.get(entry) === 'music');
	const speechItemIds = [...new Set(speech.map((entry) => entry.itemId))];
	const musicTrackIds = [
		...new Set(music.map((entry) => entry.trackId).filter((id): id is string => Boolean(id)))
	];
	return { speech, music, speechItemIds, musicTrackIds };
}

async function measureSubsetOnIntervals(
	entries: MixEntry[],
	intervals: ReadonlyArray<[number, number]>,
	signal?: AbortSignal
): Promise<number | null> {
	const meter = new LoudnessMeter(MIX_SAMPLE_RATE, MIX_CHANNELS, { truePeak: false });
	for (const [start, end] of intervals) {
		const sliced = sliceMixEntries(entries, start, end);
		if (sliced.length === 0) continue;
		for await (const { samples } of mixAudioWindows(sliced, end - start, signal)) {
			meter.push(samples);
		}
	}
	const lufs = meter.integratedLoudness();
	return Number.isFinite(lufs) ? lufs : null;
}

/** Detect sudden loudness jumps from 0.5 s short-term loudness steps. */
export function findSuddenLoudnessJumps(
	levelsHalfSec: readonly number[],
	startSeconds: number
): MixLoudnessJump[] {
	const jumps: MixLoudnessJump[] = [];
	for (let index = 1; index < levelsHalfSec.length; index++) {
		const previous = levelsHalfSec[index - 1]!;
		const current = levelsHalfSec[index]!;
		if (!Number.isFinite(previous) || !Number.isFinite(current)) continue;
		if (previous < ACTIVE_JUMP_FLOOR_LUFS || current < ACTIVE_JUMP_FLOOR_LUFS) continue;
		const delta = current - previous;
		if (Math.abs(delta) >= JUMP_THRESHOLD_LU) {
			jumps.push({
				time_seconds: round(startSeconds + index * JUMP_STEP_SECONDS, 2),
				from_lufs: round(previous, 1),
				to_lufs: round(current, 1),
				delta_lu: round(delta, 1)
			});
			if (jumps.length >= MAX_EVENTS) break;
		}
	}
	return jumps;
}

export interface MixBufferAnalysis {
	integratedLufs: number | null;
	truePeakDb: number | null;
	clippingEvents: MixClippingEvent[];
	clippingCount: number;
	maxOverDb: number | null;
	suddenJumps: MixLoudnessJump[];
	silentChannels: Array<'left' | 'right'>;
}

/** Pure measurement of already-rendered stereo PCM windows (useful for unit tests and streaming). */
export function analyzeMixBuffer(
	channels: readonly Float32Array[],
	sampleRate: number,
	startSeconds = 0
): MixBufferAnalysis {
	const channelCount = Math.max(1, channels.length);
	const meter = new LoudnessMeter(sampleRate, channelCount, { truePeak: true });
	meter.push(channels);

	const peaks = channels.map((channel) => {
		let max = 0;
		for (let i = 0; i < channel.length; i++) {
			const v = Math.abs(channel[i]!);
			if (v > max) max = v;
		}
		return max;
	});

	const clippingEvents: MixClippingEvent[] = [];
	let clippingCount = 0;
	let maxOverPeak = 0;
	let lastClipSecond = -1;
	const length = channels[0]?.length ?? 0;
	for (let frame = 0; frame < length; frame++) {
		let framePeak = 0;
		for (let ch = 0; ch < channelCount; ch++) {
			const abs = Math.abs(channels[ch]![frame]!);
			if (abs > framePeak) framePeak = abs;
		}
		if (framePeak >= 0.999) {
			clippingCount++;
			if (framePeak > maxOverPeak) maxOverPeak = framePeak;
			const second = Math.floor(frame / sampleRate);
			if (second !== lastClipSecond && clippingEvents.length < MAX_EVENTS) {
				lastClipSecond = second;
				clippingEvents.push({
					time_seconds: round(startSeconds + frame / sampleRate, 2),
					peak_db: round(gainToDb(framePeak), 1)
				});
			}
		}
	}

	const integrated = meter.integratedLoudness();
	const truePeak = meter.truePeakDb();
	const leftPeak = peaks[0] ?? 0;
	const rightPeak = peaks[1] ?? leftPeak;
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
		integratedLufs: Number.isFinite(integrated) ? integrated : null,
		truePeakDb: Number.isFinite(truePeak) ? truePeak : null,
		clippingEvents,
		clippingCount,
		maxOverDb: maxOverPeak > 0 ? round(gainToDb(maxOverPeak), 1) : null,
		suddenJumps: findSuddenLoudnessJumps(meter.levels(JUMP_STEPS), startSeconds),
		silentChannels
	};
}

/** Measure the composed audio mix of a project sequence or range and propose exact fix commands. */
export async function checkSequenceMix(
	project: Project,
	options: MixCheckOptions = {}
): Promise<MixCheckResult> {
	const preset = options.target ?? 'social';
	const presetSpec = MIX_TARGETS[preset];
	const targetLufs = options.targetLufs ?? presetSpec.targetLufs;
	const maxTruePeakDb = presetSpec.maxTruePeakDb;
	const targetLabel: MixTargetPreset | 'custom' =
		options.targetLufs !== undefined ? 'custom' : preset;

	const fps = project.metadata.fps;
	const fullDuration = projectOutputDurationFrames(project);
	const startFrame = Math.max(0, Math.floor(options.startFrame ?? 0));
	const endFrame = Math.min(fullDuration, Math.ceil(options.endFrame ?? fullDuration));
	const startSeconds = startFrame / fps;
	const endSeconds = endFrame / fps;
	const durationSeconds = Math.max(0, endSeconds - startSeconds);

	const timeline = project.timeline;
	const items = timeline?.items ?? [];
	const tracks = timeline?.tracks ?? [];
	const currentMasterDb = timeline?.masterVolumeDb ?? 0;

	const entries =
		durationSeconds > 0
			? entriesWithAudioSources(
					sliceMixEntries(
						applyMixEntryGain(
							planNestedMixdown(
								items,
								tracks,
								fps,
								timeline?.transitions ?? [],
								timeline?.compositions ?? [],
								new Set(),
								timeline?.busAudioEq
							),
							masterBusGain(timeline)
						),
						startSeconds,
						endSeconds
					)
				)
			: [];

	if (entries.length === 0 || durationSeconds <= 0) {
		return {
			target: targetLabel,
			target_lufs: round(targetLufs, 1),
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
			issues: ['The requested range has no audible mix.'],
			commands: [],
			measured: ['range_audio_presence'],
			unmeasured: [
				'integrated_lufs (no audible clips in range)',
				'true_peak_dbtp (no audible clips in range)',
				'speech_vs_music (no audible clips in range)'
			]
		};
	}

	const meter = new LoudnessMeter(MIX_SAMPLE_RATE, MIX_CHANNELS, { truePeak: true });
	const clippingEvents: MixClippingEvent[] = [];
	let clippingCount = 0;
	let maxOverPeak = 0;
	let lastClipBucket = -1;
	let leftPeak = 0;
	let rightPeak = 0;

	for await (const { samples } of mixAudioWindows(entries, durationSeconds, options.signal, {
		onClip: (sampleOffset, _channel, peakValue) => {
			clippingCount++;
			if (peakValue > maxOverPeak) maxOverPeak = peakValue;
			const bucket = Math.floor(sampleOffset / (MIX_SAMPLE_RATE * 0.5));
			if (bucket !== lastClipBucket && clippingEvents.length < MAX_EVENTS) {
				lastClipBucket = bucket;
				clippingEvents.push({
					time_seconds: round(startSeconds + sampleOffset / MIX_SAMPLE_RATE, 2),
					peak_db: round(gainToDb(peakValue), 1)
				});
			}
		}
	})) {
		meter.push(samples);
		const left = samples[0]!;
		const right = samples[1] ?? left;
		for (let i = 0; i < left.length; i++) {
			const lv = Math.abs(left[i]!);
			const rv = Math.abs(right[i]!);
			if (lv > leftPeak) leftPeak = lv;
			if (rv > rightPeak) rightPeak = rv;
		}
	}

	const integratedRaw = meter.integratedLoudness();
	const truePeakRaw = meter.truePeakDb();
	const integratedLufs = Number.isFinite(integratedRaw) ? round(integratedRaw, 1) : null;
	const truePeakDb = Number.isFinite(truePeakRaw) ? round(truePeakRaw, 1) : null;
	const suddenJumps = findSuddenLoudnessJumps(meter.levels(JUMP_STEPS), startSeconds);

	// True peak above -0.1 dBTP also indicates clipping even if sample values barely stayed under 1.0.
	const peakClipping = truePeakDb !== null && truePeakDb > -0.1;
	const clippingDetected = clippingCount > 0 || peakClipping;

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

	// Speech vs music where both play simultaneously.
	const classified = await classifySpeechAndMusic(
		entries,
		items,
		tracks,
		options.transcriptStorage
	);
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
		status: 'no_overlap',
		speech_lufs: null,
		music_lufs: null,
		difference_db: null,
		overlap_seconds: 0,
		recommended_margin_db: RECOMMENDED_SPEECH_MARGIN_DB
	};

	if (overlapSeconds >= 0.5) {
		const [speechRaw, musicRaw] = await Promise.all([
			measureSubsetOnIntervals(classified.speech, overlapIntervals, options.signal),
			measureSubsetOnIntervals(classified.music, overlapIntervals, options.signal)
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
			unmeasured.push('speech_vs_music (one of speech or music was silent during overlap)');
		}
	} else {
		unmeasured.push('speech_vs_music (no simultaneous speech and music tracks detected)');
	}

	const issues: string[] = [];
	const commands: MixFixCommand[] = [];
	const lufsDelta = integratedLufs === null ? null : round(targetLufs - integratedLufs, 1);

	if (clippingDetected) {
		issues.push(
			maxOverPeak > 1
				? `Clipping detected (${clippingCount} samples, peak +${round(gainToDb(maxOverPeak), 1)} dB).`
				: `True peak (${truePeakDb} dBTP) exceeds ${maxTruePeakDb} dBTP ceiling.`
		);
	} else if (truePeakDb !== null && truePeakDb > maxTruePeakDb) {
		issues.push(`True peak (${truePeakDb} dBTP) exceeds ${maxTruePeakDb} dBTP ceiling.`);
	}

	if (integratedLufs !== null && lufsDelta !== null && Math.abs(lufsDelta) > TARGET_TOLERANCE_LU) {
		issues.push(
			`Integrated loudness is ${integratedLufs} LUFS (${lufsDelta > 0 ? `${Math.abs(lufsDelta)} LU below` : `${Math.abs(lufsDelta)} LU above`} ${targetLufs} LUFS target).`
		);
	}

	if (silentChannels.length === 1) {
		issues.push(
			`The ${silentChannels[0]} channel is silent while the other channel carries audio.`
		);
	} else if (silentChannels.length === 2) {
		issues.push('Both stereo channels are silent in the checked range.');
	}

	if (suddenJumps.length > 0) {
		issues.push(
			`${suddenJumps.length} sudden loudness jump(s) of ${JUMP_THRESHOLD_LU} LU or more.`
		);
	}

	if (speechVsMusic.status === 'music_too_loud' && speechVsMusic.difference_db !== null) {
		issues.push(
			`Music (${speechVsMusic.music_lufs} LUFS) is only ${speechVsMusic.difference_db} dB below speech (${speechVsMusic.speech_lufs} LUFS); aim for ${RECOMMENDED_SPEECH_MARGIN_DB} dB.`
		);
		const neededDuckDb = Math.max(
			-24,
			Math.min(-6, -Math.round(RECOMMENDED_SPEECH_MARGIN_DB - speechVsMusic.difference_db))
		);
		if (classified.speechItemIds.length > 0 && classified.musicTrackIds.length > 0) {
			commands.push({
				kind: 'audio.ducking',
				args: {
					itemIds: classified.speechItemIds,
					enabled: true,
					duckDb: neededDuckDb,
					targetTrackIds: classified.musicTrackIds
				},
				reason: `Duck music by ${Math.abs(neededDuckDb)} dB while speech plays`
			});
		}
		for (const trackId of classified.musicTrackIds) {
			const track = tracks.find((candidate) => candidate.id === trackId);
			if (!track || track.locked) continue;
			const currentDb = mixerGainToDb(track.volume ?? 1);
			const nextDb = round(
				Math.max(
					MIXER_MIN_DB,
					Math.min(
						MIXER_MAX_DB,
						currentDb - (RECOMMENDED_SPEECH_MARGIN_DB - speechVsMusic.difference_db)
					)
				),
				1
			);
			if (Math.abs(nextDb - currentDb) >= 0.5) {
				commands.push({
					kind: 'audio.trackVolume',
					args: { trackId, volumeDb: nextDb },
					reason: `Lower track "${track.name}" to ${nextDb} dB so speech stays clear`
				});
			}
		}
	}

	// Exact master volume / normalization command to hit the loudness target safely.
	if (integratedLufs !== null && lufsDelta !== null) {
		const effectivePeakDb =
			maxOverPeak > 1 ? Math.max(truePeakDb ?? 0, gainToDb(maxOverPeak)) : (truePeakDb ?? -90);
		const maxSafeBoostDb = maxTruePeakDb - effectivePeakDb;
		const desiredDeltaDb =
			Math.abs(lufsDelta) > TARGET_TOLERANCE_LU
				? lufsDelta
				: effectivePeakDb > maxTruePeakDb
					? maxTruePeakDb - effectivePeakDb
					: 0;

		if (Math.abs(desiredDeltaDb) >= 0.5) {
			const safeDeltaDb = Math.min(desiredDeltaDb, maxSafeBoostDb);
			const targetMasterDb = round(
				Math.max(MIXER_MIN_DB, Math.min(MIXER_MAX_DB, currentMasterDb + safeDeltaDb)),
				1
			);
			if (Math.abs(targetMasterDb - currentMasterDb) >= 0.5) {
				commands.push({
					kind: 'audio.masterVolume',
					args: { volumeDb: targetMasterDb },
					reason:
						safeDeltaDb < desiredDeltaDb - 0.5
							? `Set master volume to ${targetMasterDb} dB (capped to keep true peak under ${maxTruePeakDb} dBTP)`
							: `Set master volume to ${targetMasterDb} dB to reach ${targetLufs} LUFS`
				});
			}
			// If peaks limit how far master gain can rise, suggest Enhance voice (which includes loudness limiting).
			if (desiredDeltaDb > maxSafeBoostDb + 1.5) {
				const unenhanced = [...new Set(entries.map((entry) => entry.itemId))].filter((id) => {
					const item = items.find((candidate) => candidate.id === id);
					return item && (item.audioEnhanceVoice?.strength ?? 0) <= 0;
				});
				if (unenhanced.length > 0) {
					commands.push({
						kind: 'audio.enhanceVoice',
						args: { itemIds: unenhanced, enabled: true },
						reason: `Enable loudness normalization with true-peak limiting so the mix can reach ${targetLufs} LUFS without clipping`
					});
				}
			}
		}
	}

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
		issues,
		commands,
		measured,
		unmeasured
	};
}
