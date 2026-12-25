/**
 * Ranks the most useful moments across one source or a folder of files using
 * signals OpenPost already computes locally: transcripts (speech), detected
 * laughter and applause, movement, sharpness, darkness, camera stability, and
 * browser FaceDetector when already present. No new models, no uploads.
 */
import type { MediaMetadata } from '@openpost/editor-shared/media';
import { analysisJobKey, loadPersistedAnalysis, round } from '#lib/editor-agent/analysis-jobs.ts';
import { readCachedAudioAnalysis } from '#lib/editor-agent/audio-analysis-jobs.ts';
import type { SourceAudioAnalysis } from '../audio/source-analysis/source-audio';
import { probeMediaQuick, type MediaQuickProbe } from './media-quick-probe';
import type { SourceMotionAnalysis } from './source-motion/source-motion';
import {
	getSourceTranscript,
	sourceTranscriptMatchesMedia,
	type SourceTranscriptStorage
} from '../workspace-fs/source-transcripts';

export interface MomentSignals {
	speech: number;
	reaction: number;
	movement: number;
	sharpness: number;
	audio_level: number;
	stability: number;
	faces: number | null;
}

export interface RankedGoodMoment {
	rank: number;
	media_id: string;
	file_name: string;
	start_seconds: number;
	end_seconds: number;
	duration_seconds: number;
	score: number;
	reason: string;
	signals: MomentSignals;
	transcript_excerpt?: string;
}

export interface GoodMomentsResult {
	moments: RankedGoodMoment[];
	files_checked: number;
	measured: string[];
	unmeasured: string[];
}

export interface GoodMomentsOptions {
	limit?: number;
	minSeconds?: number;
	maxSeconds?: number;
	targetSeconds?: number;
	storage?: SourceTranscriptStorage;
	signal?: AbortSignal;
}

interface CandidateRange {
	mediaId: string;
	fileName: string;
	start: number;
	end: number;
	score: number;
	signals: MomentSignals;
	reasonParts: string[];
	transcriptExcerpt?: string;
}

const CONCURRENCY = 3;

function overlapSeconds(aStart: number, aEnd: number, bStart: number, bEnd: number): number {
	return Math.max(0, Math.min(aEnd, bEnd) - Math.max(aStart, bStart));
}

function clampWindow(
	start: number,
	end: number,
	duration: number,
	minSeconds: number,
	maxSeconds: number,
	targetSeconds?: number
): [number, number] | null {
	let s = Math.max(0, start);
	let e = Math.min(duration, end);
	const desired = targetSeconds ?? Math.min(maxSeconds, Math.max(minSeconds, e - s));
	if (e - s < minSeconds) {
		const center = (s + e) / 2;
		s = Math.max(0, center - desired / 2);
		e = Math.min(duration, s + desired);
		s = Math.max(0, e - desired);
	} else if (e - s > maxSeconds) {
		e = Math.min(duration, s + desired);
	}
	if (e - s < Math.min(minSeconds, duration)) return null;
	return [round(s, 2), round(e, 2)];
}

/** Pure scorer for one candidate range given already-collected signals for a media asset. */
export function scoreMomentCandidate(params: {
	mediaId: string;
	fileName: string;
	start: number;
	end: number;
	words: ReadonlyArray<{ text: string; startSeconds: number; endSeconds: number }>;
	audio: SourceAudioAnalysis | null;
	motion: SourceMotionAnalysis | null;
	probe: MediaQuickProbe | null;
}): CandidateRange {
	const { mediaId, fileName, start, end, words, audio, motion, probe } = params;
	const length = Math.max(0.1, end - start);
	const reasonParts: string[] = [];

	// 1. Speech density from transcript (0..35).
	const rangeWords = words.filter((w) => w.endSeconds > start && w.startSeconds < end);
	const wordsPerSecond = rangeWords.length / length;
	let speechScore = 0;
	let transcriptExcerpt: string | undefined;
	if (rangeWords.length > 0) {
		// Natural clear speech sits around 1.8 to 3.5 words/second.
		speechScore = Math.min(35, Math.round(Math.min(1, wordsPerSecond / 2.2) * 35));
		transcriptExcerpt = rangeWords
			.slice(0, 14)
			.map((w) => w.text)
			.join(' ');
		const shortQuote =
			transcriptExcerpt.length > 52 ? `${transcriptExcerpt.slice(0, 49)}...` : transcriptExcerpt;
		reasonParts.push(`clear speech ("${shortQuote}")`);
	} else if (probe?.speechLikely) {
		speechScore = 12;
		reasonParts.push('likely speech');
	}

	// 2. Audience reactions: laughter and applause from cached audio_analyze or probe (0..30).
	const events = audio?.events ?? probe?.audioEvents;
	let reactionScore = 0;
	const hasLaughter = Boolean(
		events?.laughter.some((r) => overlapSeconds(start, end, r.start, r.end) >= 0.3)
	);
	const hasApplause = Boolean(
		events?.applause.some((r) => overlapSeconds(start, end, r.start, r.end) >= 0.4)
	);
	if (hasLaughter) {
		reactionScore += 20;
		reasonParts.push('laughter');
	}
	if (hasApplause) {
		reactionScore += 18;
		reasonParts.push('applause');
	}
	reactionScore = Math.min(30, reactionScore);

	// 3. Movement (0..15): steady purposeful movement beats empty stillness.
	let movementScore = 0;
	if (motion) {
		const steadyOverlap = motion.parts
			.filter((part) => part.kind === 'steady')
			.reduce((sum, part) => sum + overlapSeconds(start, end, part.start, part.end), 0);
		const share = steadyOverlap / length;
		movementScore = Math.round(share * 15);
		if (share >= 0.6) reasonParts.push('steady movement');
	} else if (probe?.motionScore !== null && probe?.motionScore !== undefined) {
		movementScore = Math.round(Math.min(1, probe.motionScore * 1.6) * 12);
		if (probe.motionScore >= 0.2) reasonParts.push('active movement');
	}

	// 4. Visual sharpness & lighting (0..15).
	let sharpnessScore = 0;
	const framesInRange = (probe?.frameMetrics ?? []).filter(
		(frame) => frame.timeSeconds >= start - 1 && frame.timeSeconds <= end + 1
	);
	const activeFrames = framesInRange.length > 0 ? framesInRange : (probe?.frameMetrics ?? []);
	if (activeFrames.length > 0) {
		const avgSharp = activeFrames.reduce((sum, f) => sum + f.sharpness, 0) / activeFrames.length;
		const avgLuma = activeFrames.reduce((sum, f) => sum + f.meanLuma, 0) / activeFrames.length;
		const hasBlack = activeFrames.some((f) => f.isBlack);
		sharpnessScore = hasBlack ? 0 : Math.round(avgSharp * 15);
		if (!hasBlack && avgSharp >= 0.45 && avgLuma >= 45) reasonParts.push('sharp well-lit picture');
		else if (hasBlack) reasonParts.push('contains dark or black frame');
	}

	// 5. Audio level & absence of silence (0..10).
	let audioLevelScore = 0;
	const silences = audio?.silences ?? (probe?.silencesFullCoverage ? probe.silences : []);
	const silentOverlap = silences.reduce(
		(sum, s) => sum + overlapSeconds(start, end, s.start, s.end),
		0
	);
	const silentShare = silentOverlap / length;
	const lufs = audio?.integratedLufs ?? probe?.loudnessLufs ?? null;
	if (lufs !== null && lufs > -45) {
		audioLevelScore = Math.max(0, Math.round((1 - silentShare) * 10));
		if (silentShare < 0.15) reasonParts.push('clean audio');
	}

	// 6. Camera stability bonus / shake penalty (-6..+5).
	let stabilityScore = 0;
	if (probe?.cameraShake === 'low') {
		stabilityScore = 5;
		reasonParts.push('steady camera');
	} else if (probe?.cameraShake === 'high') {
		stabilityScore = -6;
		reasonParts.push('camera shake');
	}

	// 7. Faces (only when local browser FaceDetector actually ran).
	const facesBonus =
		probe?.facesDetected !== null && probe?.facesDetected !== undefined && probe.facesDetected > 0
			? 8
			: null;
	if (facesBonus !== null) reasonParts.push('face visible');

	const rawTotal =
		speechScore +
		reactionScore +
		movementScore +
		sharpnessScore +
		audioLevelScore +
		stabilityScore +
		(facesBonus ?? 0);
	const score = Math.max(0, Math.min(100, rawTotal));

	return {
		mediaId,
		fileName,
		start,
		end,
		score,
		signals: {
			speech: speechScore,
			reaction: reactionScore,
			movement: movementScore,
			sharpness: sharpnessScore,
			audio_level: audioLevelScore,
			stability: stabilityScore,
			faces: facesBonus
		},
		reasonParts,
		transcriptExcerpt
	};
}

/** Build candidate windows for one media file from its transcript, reactions, motion and probe. */
function proposeCandidatesForFile(
	media: MediaMetadata,
	words: ReadonlyArray<{ text: string; startSeconds: number; endSeconds: number }>,
	audio: SourceAudioAnalysis | null,
	motion: SourceMotionAnalysis | null,
	probe: MediaQuickProbe | null,
	minSeconds: number,
	maxSeconds: number,
	targetSeconds?: number
): Array<[number, number]> {
	const duration = media.duration;
	if (!Number.isFinite(duration) || duration <= 0.2) return [];
	const windows: Array<[number, number]> = [];
	const push = (start: number, end: number) => {
		const clamped = clampWindow(start, end, duration, minSeconds, maxSeconds, targetSeconds);
		if (clamped) windows.push(clamped);
	};

	// A. Reaction peaks (laughter / applause) with a small lead-in for context.
	const events = audio?.events ?? probe?.audioEvents;
	if (events) {
		for (const range of [...events.laughter, ...events.applause]) {
			push(Math.max(0, range.start - 2), range.end + 1.5);
		}
	}

	// B. Speech chunks grouped by pauses >= 1.2 s or maxSeconds.
	if (words.length > 0) {
		let chunkStart = words[0]!.startSeconds;
		let chunkEnd = words[0]!.endSeconds;
		for (let i = 1; i < words.length; i++) {
			const word = words[i]!;
			const gap = word.startSeconds - chunkEnd;
			const nextLength = word.endSeconds - chunkStart;
			if (gap >= 1.2 || nextLength > (targetSeconds ?? maxSeconds)) {
				push(chunkStart, chunkEnd);
				chunkStart = word.startSeconds;
			}
			chunkEnd = word.endSeconds;
		}
		push(chunkStart, chunkEnd);
	}

	// C. Settled motion parts from `media_parts`.
	if (motion) {
		for (const part of motion.parts) {
			if (part.kind !== 'still') {
				push(part.settled.start, part.settled.end);
			}
		}
	}

	// D. Active sound stretches from `audio_analyze`.
	if (audio && audio.sounds.length > 0) {
		for (const sound of audio.sounds.slice(0, 12)) {
			push(sound.start, sound.end);
		}
	}

	// E. Fallback: representative windows when no finer segments exist yet.
	if (windows.length === 0) {
		const step = targetSeconds ?? Math.min(maxSeconds, Math.max(minSeconds, duration / 3));
		if (duration <= maxSeconds) {
			push(0, duration);
		} else {
			for (let start = 0; start + minSeconds <= duration; start += step) {
				push(start, start + step);
				if (windows.length >= 8) break;
			}
		}
	}

	return windows;
}

/** Find and rank the best moments across one or more project media assets. */
export async function findGoodMoments(
	medias: readonly MediaMetadata[],
	options: GoodMomentsOptions = {}
): Promise<GoodMomentsResult> {
	const limit = Math.max(1, Math.min(50, options.limit ?? 15));
	const minSeconds = Math.max(1, options.minSeconds ?? 3);
	const maxSeconds = Math.max(minSeconds, options.maxSeconds ?? 30);
	const targetSeconds = options.targetSeconds;

	const measured = new Set<string>();
	const unmeasured = new Set<string>();
	let filesWithTranscript = 0;
	let filesWithAudioEvents = 0;
	let filesWithMotion = 0;
	let filesWithFaces = 0;

	const allCandidates: CandidateRange[] = [];
	let nextIndex = 0;

	const worker = async () => {
		while (nextIndex < medias.length) {
			options.signal?.throwIfAborted();
			const media = medias[nextIndex++]!;
			if (media.mimeType.startsWith('image/') || media.duration <= 0) continue;

			const [transcript, audio, motion, probe] = await Promise.all([
				getSourceTranscript(media.id, options.storage).catch(() => null),
				readCachedAudioAnalysis(media).catch(() => null),
				loadPersistedAnalysis<SourceMotionAnalysis>(
					'media_parts',
					media.id,
					analysisJobKey(media)
				).catch(() => null),
				probeMediaQuick(media, { signal: options.signal }).catch(() => null)
			]);

			const validTranscript =
				transcript && sourceTranscriptMatchesMedia(transcript, media) ? transcript : null;
			const words = validTranscript?.words ?? [];
			if (validTranscript) filesWithTranscript++;
			if (audio?.events) filesWithAudioEvents++;
			if (motion) filesWithMotion++;
			if (probe?.facesDetected !== null && probe?.facesDetected !== undefined) filesWithFaces++;

			if (probe) {
				for (const m of probe.measured) measured.add(m);
			}

			const windows = proposeCandidatesForFile(
				media,
				words,
				audio,
				motion,
				probe,
				minSeconds,
				maxSeconds,
				targetSeconds
			);

			const scored = windows
				.map(([start, end]) =>
					scoreMomentCandidate({
						mediaId: media.id,
						fileName: media.fileName,
						start,
						end,
						words,
						audio,
						motion,
						probe
					})
				)
				.sort((a, b) => b.score - a.score);

			// Keep distinct non-overlapping top windows per file.
			const kept: CandidateRange[] = [];
			for (const candidate of scored) {
				const overlaps = kept.some(
					(existing) =>
						overlapSeconds(existing.start, existing.end, candidate.start, candidate.end) >
						Math.min(existing.end - existing.start, candidate.end - candidate.start) * 0.4
				);
				if (!overlaps) {
					kept.push(candidate);
					if (kept.length >= 6) break;
				}
			}
			allCandidates.push(...kept);
		}
	};

	await Promise.all(Array.from({ length: Math.min(CONCURRENCY, medias.length) }, () => worker()));

	if (filesWithTranscript > 0)
		measured.add(`speech_transcript (${filesWithTranscript}/${medias.length})`);
	else unmeasured.add('speech_transcript (run media_analyze for spoken word ranking)');

	if (filesWithAudioEvents > 0)
		measured.add(`laughter_and_applause (${filesWithAudioEvents}/${medias.length})`);
	else unmeasured.add('laughter_and_applause (run audio_analyze for reaction detection)');

	if (filesWithMotion > 0) measured.add(`detailed_motion (${filesWithMotion}/${medias.length})`);
	if (filesWithFaces > 0) measured.add(`faces (${filesWithFaces}/${medias.length})`);
	else unmeasured.add('faces (no local face model)');

	allCandidates.sort((a, b) => b.score - a.score || a.start - b.start);
	const moments: RankedGoodMoment[] = allCandidates.slice(0, limit).map((candidate, index) => ({
		rank: index + 1,
		media_id: candidate.mediaId,
		file_name: candidate.fileName,
		start_seconds: candidate.start,
		end_seconds: candidate.end,
		duration_seconds: round(candidate.end - candidate.start, 2),
		score: candidate.score,
		reason:
			candidate.reasonParts.length > 0
				? candidate.reasonParts[0]!.charAt(0).toUpperCase() +
					candidate.reasonParts[0]!.slice(1) +
					(candidate.reasonParts.length > 1 ? `, ${candidate.reasonParts.slice(1).join(', ')}` : '')
				: 'Active range with available signals',
		signals: candidate.signals,
		...(candidate.transcriptExcerpt && { transcript_excerpt: candidate.transcriptExcerpt })
	}));

	return {
		moments,
		files_checked: medias.length,
		measured: [...measured],
		unmeasured: [...unmeasured]
	};
}
