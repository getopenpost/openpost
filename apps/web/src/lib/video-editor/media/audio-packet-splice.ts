/**
 * Pure planner and bitstream helpers for AAC packet splicing.
 *
 * Where the timeline plays a single unmodified stereo 48 kHz AAC-LC source at unity gain,
 * its encoded packets can be copied directly into the output stream and only the edges
 * (fades, cuts, beeps, overlaps) are decoded, mixed, and encoded.
 */

import { collectMixEntryDuckWindows } from '../audio/audio-ducking';
import { getAudioEffectTailSeconds, hasActiveAudioEffects } from '../audio/audio-effects';
import { isAudioEqStageActive } from '../audio/audio-eq';
import { isNoiseReductionActive } from '../audio/audio-noise-reduction';
import { MIX_CHANNELS, MIX_SAMPLE_RATE } from '../audio/bounded-audio-mixer';
import { samplePosition } from '../audio/mix-sources';
import { AAC_FRAME_SAMPLES, WINDOW_ONLY_LONG } from './aac-lc-encoder';
import type { GainPoint, MixEntry } from './mix-types';

const UNITY_EPS = 1e-5;
const ALIGN_TOLERANCE_SAMPLES = 1;
/** Shortest copied stretch worth splicing instead of encoding (~0.34 s). */
export const MIN_COPY_PACKETS = 16;

export interface AacFrameWindowInfo {
	windowSequence: number;
	windowShape: 0 | 1;
}

export interface SpliceableSourceInfo {
	mediaId: string;
	audioStreamIndex?: number;
	/** Source sample timestamp of packet 0 (e.g. -1024 for FFmpeg M4A, 0 without edit list). */
	firstPacketSample: number;
	/** Source sample timestamp past the last packet (exclusive). */
	endPacketSample: number;
	/** Total encoded packets in the source audio track. */
	packetCount: number;
}

export interface EncodeSplicePiece {
	kind: 'encode';
	firstPacket: number;
	endPacket: number;
	prevCopiedWindowShape?: 0 | 1;
	nextCopiedPrevWindowShape?: 0 | 1;
}

export interface CopySplicePiece {
	kind: 'copy';
	firstPacket: number;
	endPacket: number;
	entryIndex: number;
	mediaId: string;
	audioStreamIndex?: number;
	sourceFirstPacket: number;
	sourceFirstSample: number;
}

export type AudioSplicePiece = EncodeSplicePiece | CopySplicePiece;

/**
 * True when an AudioDecoderConfig describes plain stereo 48 kHz AAC-LC (1024 samples/frame)
 * without SBR or PS extensions, so its raw packets match our output stream.
 */
export function isSpliceableAacLcConfig(config: AudioDecoderConfig | null | undefined): boolean {
	if (!config) return false;
	if (config.sampleRate !== MIX_SAMPLE_RATE || config.numberOfChannels !== MIX_CHANNELS) {
		return false;
	}
	if (!config.description) return config.codec === 'mp4a.40.2';
	const desc = ArrayBuffer.isView(config.description)
		? new Uint8Array(
				config.description.buffer,
				config.description.byteOffset,
				config.description.byteLength
			)
		: new Uint8Array(config.description);
	if (desc.byteLength < 2) return false;
	const b0 = desc[0]!;
	const b1 = desc[1]!;
	const objectType = b0 >> 3;
	const srIdx = ((b0 & 7) << 1) | (b1 >> 7);
	const chCfg = (b1 >> 3) & 0xf;
	const frameLenFlag = (b1 >> 2) & 1;
	const dependsOnCore = (b1 >> 1) & 1;
	const extFlag = b1 & 1;
	// AAC-LC (2), 48 kHz (3), stereo (2), 1024-sample frame (0), standalone (0), no ext (0)
	if (
		objectType !== 2 ||
		srIdx !== 3 ||
		chCfg !== 2 ||
		frameLenFlag !== 0 ||
		dependsOnCore !== 0 ||
		extFlag !== 0
	) {
		return false;
	}
	if (desc.byteLength === 2) return true;
	// Allow FFmpeg's explicit SBR-absent signaling (0x2b7, extAot=5, sbrPresent=0), reject real SBR/PS.
	if (desc.byteLength >= 5) {
		const b2 = desc[2]!;
		const b3 = desc[3]!;
		const b4 = desc[4]!;
		const syncExt = (b2 << 3) | (b3 >> 5);
		const extAot = b3 & 0x1f;
		const sbrPresent = b4 >> 7;
		if (syncExt === 0x2b7 && extAot === 5 && sbrPresent === 0) return true;
	}
	return false;
}

/** Tiny MSB bit reader for inspecting AAC raw_data_block headers. */
class BitReader {
	private bitPos = 0;

	constructor(private readonly data: Uint8Array) {}

	get remaining(): number {
		return this.data.byteLength * 8 - this.bitPos;
	}

	read(count: number): number {
		let out = 0;
		for (let i = 0; i < count; i++) {
			const byteIdx = this.bitPos >> 3;
			const bitShift = 7 - (this.bitPos & 7);
			out = (out << 1) | ((this.data[byteIdx]! >> bitShift) & 1);
			this.bitPos++;
		}
		return out;
	}

	skip(count: number): void {
		this.bitPos += count;
	}

	alignToByte(): void {
		const rem = this.bitPos & 7;
		if (rem !== 0) this.bitPos += 8 - rem;
	}
}

/**
 * Parse window_sequence and window_shape from a stereo raw AAC-LC frame.
 * Skips leading ID_FIL / ID_DSE elements (such as FFmpeg's encoder tag on packet 0).
 * Returns null if the packet is not a common-window stereo CPE frame.
 */
export function parseAacFrameWindow(data: Uint8Array): AacFrameWindowInfo | null {
	const reader = new BitReader(data);
	for (let elem = 0; elem < 8; elem++) {
		if (reader.remaining < 3) return null;
		const id = reader.read(3);
		if (id === 6) {
			// ID_FIL: fill element
			if (reader.remaining < 4) return null;
			let count = reader.read(4);
			if (count === 15) {
				if (reader.remaining < 8) return null;
				count += reader.read(8) - 1;
			}
			if (reader.remaining < count * 8) return null;
			reader.skip(count * 8);
			continue;
		}
		if (id === 4) {
			// ID_DSE: data stream element
			if (reader.remaining < 13) return null;
			reader.skip(4);
			const byteAlign = reader.read(1);
			let count = reader.read(8);
			if (count === 255) {
				if (reader.remaining < 8) return null;
				count += reader.read(8);
			}
			if (byteAlign) reader.alignToByte();
			if (reader.remaining < count * 8) return null;
			reader.skip(count * 8);
			continue;
		}
		if (id === 1) {
			// ID_CPE: stereo channel pair element
			if (reader.remaining < 9) return null;
			reader.skip(4); // element_instance_tag
			const commonWindow = reader.read(1);
			if (commonWindow !== 1) return null;
			reader.skip(1); // ics_reserved_bit
			const windowSequence = reader.read(2);
			const windowShape: 0 | 1 = reader.read(1) === 1 ? 1 : 0;
			return { windowSequence, windowShape };
		}
		return null;
	}
	return null;
}

export function sourceKey(mediaId: string, audioStreamIndex?: number): string {
	return audioStreamIndex === undefined ? mediaId : `${mediaId}~a${audioStreamIndex}`;
}

interface SampleSpan {
	start: number;
	end: number;
}

/** Subtract sorted or unsorted exclusion spans from a list of intervals. */
function subtractSpans(spans: SampleSpan[], exclusions: readonly SampleSpan[]): SampleSpan[] {
	let current = spans;
	for (const ex of exclusions) {
		if (ex.end <= ex.start || current.length === 0) continue;
		const next: SampleSpan[] = [];
		for (const sp of current) {
			if (ex.end <= sp.start || ex.start >= sp.end) {
				next.push(sp);
				continue;
			}
			if (ex.start > sp.start) next.push({ start: sp.start, end: ex.start });
			if (ex.end < sp.end) next.push({ start: ex.end, end: sp.end });
		}
		current = next;
	}
	return current;
}

/** Intervals inside [clipStart, clipEnd) where `gainPoints` is constantly 1.0. */
function unityGainSpans(
	gainPoints: readonly GainPoint[],
	clipStart: number,
	clipEnd: number
): SampleSpan[] {
	if (gainPoints.length === 0) return [{ start: clipStart, end: clipEnd }];
	const sorted = gainPoints
		.map((point) => ({
			sample: Math.round(point.whenSeconds * MIX_SAMPLE_RATE),
			value: Math.max(0, point.value)
		}))
		.sort((left, right) => left.sample - right.sample);
	const isUnity = (v: number): boolean => Math.abs(v - 1) <= UNITY_EPS;
	const spans: SampleSpan[] = [];
	const push = (start: number, end: number): void => {
		const lo = Math.max(clipStart, start);
		const hi = Math.min(clipEnd, end);
		if (hi <= lo) return;
		const prev = spans.at(-1);
		if (prev && prev.end === lo) prev.end = hi;
		else spans.push({ start: lo, end: hi });
	};
	if (isUnity(sorted[0]!.value)) push(clipStart, sorted[0]!.sample);
	for (let i = 0; i < sorted.length - 1; i++) {
		const left = sorted[i]!;
		const right = sorted[i + 1]!;
		if (isUnity(left.value) && isUnity(right.value)) push(left.sample, right.sample);
	}
	const last = sorted.at(-1)!;
	if (isUnity(last.value)) push(last.sample, clipEnd);
	return spans;
}

function isEntryCopyEligible(entry: MixEntry): boolean {
	if (entry.tone || !entry.mediaId) return false;
	if (entry.reversed) return false;
	if (entry.playbackRate !== 1) return false;
	if ((entry.playbackRateCurve?.length ?? 0) > 0) return false;
	if (Math.abs(entry.pitchShiftSemitones) > UNITY_EPS) return false;
	if (entry.audioEqStages.some(isAudioEqStageActive)) return false;
	if (hasActiveAudioEffects(entry.audioEffects)) return false;
	if (isNoiseReductionActive(entry.noiseReduction)) return false;
	if (entry.voice) return false;
	if (entry.loudness) return false;
	return true;
}

/**
 * Pure pre-check before opening and scanning source AAC packet tables: returns true only when at
 * least one eligible entry has a long enough uncovered unity-gain span that could be packet-copied.
 */
export function hasSpliceableAudioCandidate(
	entries: readonly MixEntry[],
	durationSeconds: number
): boolean {
	const totalSamples = Math.ceil(samplePosition(durationSeconds, MIX_SAMPLE_RATE));
	const minSpanSamples = MIN_COPY_PACKETS * AAC_FRAME_SAMPLES;
	if (totalSamples < minSpanSamples || entries.length === 0) return false;

	const entryBounds = entries.map((entry) => {
		const start = Math.floor(samplePosition(entry.whenSeconds, MIX_SAMPLE_RATE));
		const tail = Math.ceil(
			samplePosition(getAudioEffectTailSeconds(entry.audioEffects), MIX_SAMPLE_RATE)
		);
		const end = Math.min(
			totalSamples,
			start + Math.ceil(samplePosition(entry.durationSeconds, MIX_SAMPLE_RATE)) + tail
		);
		return { start, end };
	});

	const duckWindows = collectMixEntryDuckWindows([...entries]);
	for (let index = 0; index < entries.length; index++) {
		const entry = entries[index]!;
		if (!isEntryCopyEligible(entry)) continue;
		const bounds = entryBounds[index]!;
		const clipStart = Math.max(0, bounds.start);
		const clipEnd = Math.min(totalSamples, bounds.end);
		if (clipEnd - clipStart < minSpanSamples) continue;

		const exclusions: SampleSpan[] = [];
		for (let other = 0; other < entries.length; other++) {
			if (other === index) continue;
			const ob = entryBounds[other]!;
			if (ob.end > clipStart && ob.start < clipEnd) exclusions.push(ob);
		}
		for (const span of entry.transitionGainSpans) {
			if (span.durationSeconds <= 0) continue;
			exclusions.push({
				start: Math.floor(span.startSeconds * MIX_SAMPLE_RATE),
				end: Math.ceil((span.startSeconds + span.durationSeconds) * MIX_SAMPLE_RATE)
			});
		}
		const aliases = entry.duckTrackAliases ?? (entry.trackId ? [entry.trackId] : []);
		for (const duck of duckWindows) {
			if (duck.itemId === entry.itemId) continue;
			if (
				duck.targetTrackIds &&
				!duck.targetTrackIds.includes(entry.trackId ?? '') &&
				!aliases.some((alias) => duck.targetTrackIds!.includes(alias))
			) {
				continue;
			}
			exclusions.push({
				start: Math.floor(duck.startSeconds * MIX_SAMPLE_RATE),
				end: Math.ceil((duck.endSeconds + duck.releaseSeconds) * MIX_SAMPLE_RATE)
			});
		}

		const unity = subtractSpans(unityGainSpans(entry.gainPoints, clipStart, clipEnd), exclusions);
		if (unity.some((span) => span.end - span.start >= minSpanSamples)) return true;
	}
	return false;
}

/**
 * Pure splice planner: partitions `[0, totalPackets)` into copied AAC stretches and encoded
 * segments. Always returns a contiguous partition covering `[0, totalPackets)`.
 */
export function planAudioSplice(
	entries: readonly MixEntry[],
	durationSeconds: number,
	sources: ReadonlyMap<string, SpliceableSourceInfo>
): AudioSplicePiece[] {
	const totalSamples = Math.ceil(samplePosition(durationSeconds, MIX_SAMPLE_RATE));
	if (totalSamples <= 0) return [];
	const totalPackets = Math.ceil(totalSamples / AAC_FRAME_SAMPLES) + 1;
	if (entries.length === 0 || sources.size === 0) {
		return [{ kind: 'encode', firstPacket: 0, endPacket: totalPackets }];
	}

	const entryBounds = entries.map((entry) => {
		const start = Math.floor(samplePosition(entry.whenSeconds, MIX_SAMPLE_RATE));
		const tail = Math.ceil(
			samplePosition(getAudioEffectTailSeconds(entry.audioEffects), MIX_SAMPLE_RATE)
		);
		const end = Math.min(
			totalSamples,
			start + Math.ceil(samplePosition(entry.durationSeconds, MIX_SAMPLE_RATE)) + tail
		);
		return { start, end };
	});

	const duckWindows = collectMixEntryDuckWindows([...entries]);
	const copies: CopySplicePiece[] = [];

	for (let index = 0; index < entries.length; index++) {
		const entry = entries[index]!;
		if (!isEntryCopyEligible(entry)) continue;
		const source = sources.get(sourceKey(entry.mediaId, entry.audioStreamIndex));
		if (!source || source.packetCount < MIN_COPY_PACKETS) continue;

		const bounds = entryBounds[index]!;
		const whenSample = bounds.start;
		const srcOffSample = Math.round(samplePosition(entry.sourceOffsetSeconds, MIX_SAMPLE_RATE));
		// Check 1024-sample grid alignment: source packet k at s_k maps to output packet p where
		// (p - 1) * 1024 == whenSample + s_k - srcOffSample.
		const shift = whenSample + source.firstPacketSample - srcOffSample;
		const shiftPackets = Math.round(shift / AAC_FRAME_SAMPLES);
		if (Math.abs(shift - shiftPackets * AAC_FRAME_SAMPLES) > ALIGN_TOLERANCE_SAMPLES) continue;
		// Output packet p corresponds to source packet k = p - packetDelta.
		const packetDelta = 1 + shiftPackets;

		// Clip valid timeline span to where source packets exist.
		const sourceTimelineStart = whenSample + Math.max(0, source.firstPacketSample) - srcOffSample;
		const sourceTimelineEnd = whenSample + source.endPacketSample - srcOffSample;
		const clipStart = Math.max(0, bounds.start, sourceTimelineStart);
		const clipEnd = Math.min(totalSamples, bounds.end, sourceTimelineEnd);
		if (clipEnd - clipStart < MIN_COPY_PACKETS * AAC_FRAME_SAMPLES) continue;

		// Build exclusions: other entries, transition gain spans, ducking windows.
		const exclusions: SampleSpan[] = [];
		for (let other = 0; other < entries.length; other++) {
			if (other === index) continue;
			const ob = entryBounds[other]!;
			if (ob.end > clipStart && ob.start < clipEnd) exclusions.push(ob);
		}
		for (const span of entry.transitionGainSpans) {
			if (span.durationSeconds <= 0) continue;
			exclusions.push({
				start: Math.floor(span.startSeconds * MIX_SAMPLE_RATE),
				end: Math.ceil((span.startSeconds + span.durationSeconds) * MIX_SAMPLE_RATE)
			});
		}
		const aliases = entry.duckTrackAliases ?? (entry.trackId ? [entry.trackId] : []);
		for (const duck of duckWindows) {
			if (duck.itemId === entry.itemId) continue;
			if (
				duck.targetTrackIds &&
				!duck.targetTrackIds.includes(entry.trackId ?? '') &&
				!aliases.some((alias) => duck.targetTrackIds!.includes(alias))
			) {
				continue;
			}
			exclusions.push({
				start: Math.floor(duck.startSeconds * MIX_SAMPLE_RATE),
				end: Math.ceil((duck.endSeconds + duck.releaseSeconds) * MIX_SAMPLE_RATE)
			});
		}

		const unity = subtractSpans(unityGainSpans(entry.gainPoints, clipStart, clipEnd), exclusions);
		for (const span of unity) {
			// Leave at least 2 full packets of unmodified source PCM inside [span.start, span.end)
			// on the splice-in side and 1 packet on the splice-out side so MDCT overlap-add matches.
			let firstPacket: number;
			if (span.start === 0 && packetDelta === 0) {
				firstPacket = 0;
			} else {
				firstPacket = Math.max(Math.ceil(span.start / AAC_FRAME_SAMPLES) + 2, packetDelta + 1);
			}
			// Keep at least 1 packet before source EOF and timeline EOF for clean splice-out / tail.
			const maxSourceEnd = packetDelta + source.packetCount - 1;
			const endPacket = Math.min(
				Math.floor(span.end / AAC_FRAME_SAMPLES) - 1,
				totalPackets - 1,
				maxSourceEnd
			);
			if (endPacket - firstPacket < MIN_COPY_PACKETS) continue;
			const sourceFirstPacket = firstPacket - packetDelta;
			copies.push({
				kind: 'copy',
				firstPacket,
				endPacket,
				entryIndex: index,
				mediaId: entry.mediaId,
				audioStreamIndex: entry.audioStreamIndex,
				sourceFirstPacket,
				sourceFirstSample: source.firstPacketSample + sourceFirstPacket * AAC_FRAME_SAMPLES
			});
		}
	}

	if (copies.length === 0) {
		return [{ kind: 'encode', firstPacket: 0, endPacket: totalPackets }];
	}

	copies.sort((left, right) => left.firstPacket - right.firstPacket);
	const pieces: AudioSplicePiece[] = [];
	let cursor = 0;
	for (const copy of copies) {
		if (copy.firstPacket < cursor) continue;
		if (copy.firstPacket > cursor) {
			pieces.push({ kind: 'encode', firstPacket: cursor, endPacket: copy.firstPacket });
		}
		pieces.push(copy);
		cursor = copy.endPacket;
	}
	if (cursor < totalPackets) {
		pieces.push({ kind: 'encode', firstPacket: cursor, endPacket: totalPackets });
	}
	return pieces;
}

/**
 * Adjust a copy piece's boundaries so every splice-in and splice-out falls between two
 * ONLY_LONG_SEQUENCE packets, and attach the adjacent copied packet's window_shape to the
 * neighboring encode pieces.
 */
export function refineSpliceBoundaries(
	pieces: AudioSplicePiece[],
	inspectWindow: (piece: CopySplicePiece, sourcePacketIndex: number) => AacFrameWindowInfo | null,
	maxShift = 16
): AudioSplicePiece[] {
	const totalPackets = pieces.at(-1)?.endPacket ?? 0;
	const validCopies: Array<{
		copy: CopySplicePiece;
		inShape?: 0 | 1;
		outShape?: 0 | 1;
	}> = [];

	for (const piece of pieces) {
		if (piece.kind !== 'copy') continue;
		let { firstPacket, endPacket, sourceFirstPacket } = piece;
		let inShape: 0 | 1 | undefined;
		let outShape: 0 | 1 | undefined;

		// Splice-in boundary: require S[k-1] and S[k] both ONLY_LONG
		if (firstPacket > 0) {
			let ok = false;
			for (
				let shift = 0;
				shift <= maxShift && endPacket - firstPacket >= MIN_COPY_PACKETS;
				shift++
			) {
				const prev = inspectWindow(piece, sourceFirstPacket - 1);
				const curr = inspectWindow(piece, sourceFirstPacket);
				if (
					prev &&
					curr &&
					prev.windowSequence === WINDOW_ONLY_LONG &&
					curr.windowSequence === WINDOW_ONLY_LONG
				) {
					inShape = prev.windowShape;
					ok = true;
					break;
				}
				firstPacket++;
				sourceFirstPacket++;
			}
			if (!ok) continue;
		}

		// Splice-out boundary: require S[kEnd-1] and S[kEnd] both ONLY_LONG
		if (endPacket < totalPackets) {
			let ok = false;
			for (
				let shift = 0;
				shift <= maxShift && endPacket - firstPacket >= MIN_COPY_PACKETS;
				shift++
			) {
				const sourceEndPacket = sourceFirstPacket + (endPacket - firstPacket);
				const prev = inspectWindow(piece, sourceEndPacket - 1);
				const next = inspectWindow(piece, sourceEndPacket);
				if (
					prev &&
					next &&
					prev.windowSequence === WINDOW_ONLY_LONG &&
					next.windowSequence === WINDOW_ONLY_LONG
				) {
					outShape = prev.windowShape;
					ok = true;
					break;
				}
				endPacket--;
			}
			if (!ok) continue;
		}

		if (endPacket - firstPacket < MIN_COPY_PACKETS) continue;
		validCopies.push({
			copy: {
				...piece,
				firstPacket,
				endPacket,
				sourceFirstPacket,
				sourceFirstSample:
					piece.sourceFirstSample +
					(sourceFirstPacket - piece.sourceFirstPacket) * AAC_FRAME_SAMPLES
			},
			inShape,
			outShape
		});
	}

	if (validCopies.length === 0) {
		return totalPackets > 0 ? [{ kind: 'encode', firstPacket: 0, endPacket: totalPackets }] : [];
	}

	const refined: AudioSplicePiece[] = [];
	let cursor = 0;
	let prevOutShape: 0 | 1 | undefined;
	for (const { copy, inShape, outShape } of validCopies) {
		if (copy.firstPacket > cursor) {
			refined.push({
				kind: 'encode',
				firstPacket: cursor,
				endPacket: copy.firstPacket,
				prevCopiedWindowShape: prevOutShape,
				nextCopiedPrevWindowShape: inShape
			});
		}
		refined.push(copy);
		cursor = copy.endPacket;
		prevOutShape = outShape;
	}
	if (cursor < totalPackets) {
		refined.push({
			kind: 'encode',
			firstPacket: cursor,
			endPacket: totalPackets,
			prevCopiedWindowShape: prevOutShape
		});
	}
	return refined;
}

function gainAtTime(points: readonly GainPoint[], time: number): number {
	if (points.length === 0) return 1;
	const sorted = points.toSorted((left, right) => left.whenSeconds - right.whenSeconds);
	if (time <= sorted[0]!.whenSeconds) return sorted[0]!.value;
	for (let i = 1; i < sorted.length; i++) {
		const left = sorted[i - 1]!;
		const right = sorted[i]!;
		if (time <= right.whenSeconds) {
			const span = right.whenSeconds - left.whenSeconds;
			return span <= 0
				? right.value
				: left.value + ((right.value - left.value) * (time - left.whenSeconds)) / span;
		}
	}
	return sorted.at(-1)!.value;
}

/**
 * Slice MixEntry list to a sub-window `[startSeconds, endSeconds)` shifted to start at 0,
 * so `mixAudioWindows` decodes only the small splice-edge range instead of the full timeline.
 */
export function sliceEntriesForWindow(
	entries: readonly MixEntry[],
	startSeconds: number,
	endSeconds: number
): MixEntry[] {
	const sliced: MixEntry[] = [];
	for (const entry of entries) {
		const tail = getAudioEffectTailSeconds(entry.audioEffects);
		const entryEnd = entry.whenSeconds + entry.durationSeconds;
		const overlapStart = Math.max(startSeconds, entry.whenSeconds);
		const overlapEnd = Math.min(endSeconds, entryEnd + tail);
		if (overlapEnd <= overlapStart) continue;
		const skipped = overlapStart - entry.whenSeconds;
		const clippedEnd = Math.min(endSeconds, entryEnd);
		const durationSeconds = Math.max(0, clippedEnd - overlapStart);
		if (durationSeconds <= 0 && tail <= 0) continue;
		const sourceOffsetSeconds =
			entry.sourceOffsetSeconds + (entry.reversed ? -1 : 1) * skipped * entry.playbackRate;
		const shiftPoints = (pts: readonly GainPoint[]): GainPoint[] => [
			{ whenSeconds: overlapStart - startSeconds, value: gainAtTime(pts, overlapStart) },
			...pts
				.filter((p) => p.whenSeconds > overlapStart && p.whenSeconds < overlapEnd)
				.map((p) => ({ whenSeconds: p.whenSeconds - startSeconds, value: p.value })),
			{ whenSeconds: overlapEnd - startSeconds, value: gainAtTime(pts, overlapEnd) }
		];
		const transitionGainSpans = entry.transitionGainSpans
			.filter(
				(s) => s.startSeconds + s.durationSeconds > startSeconds && s.startSeconds < endSeconds
			)
			.map((s) => ({
				...s,
				startSeconds: s.startSeconds - startSeconds,
				progressPoints: s.progressPoints?.map((p) => ({
					...p,
					whenSeconds: p.whenSeconds - startSeconds
				}))
			}));
		let ducking = entry.ducking;
		let duckStartSeconds = entry.duckStartSeconds;
		let duckEndSeconds = entry.duckEndSeconds;
		if (ducking && duckStartSeconds !== undefined && duckEndSeconds !== undefined) {
			const release = ducking.releaseSec ?? 0.25;
			if (duckEndSeconds + release <= startSeconds || duckStartSeconds >= endSeconds) {
				ducking = undefined;
				duckStartSeconds = undefined;
				duckEndSeconds = undefined;
			} else {
				duckStartSeconds -= startSeconds;
				duckEndSeconds -= startSeconds;
			}
		}
		sliced.push({
			...entry,
			whenSeconds: overlapStart - startSeconds,
			sourceOffsetSeconds,
			durationSeconds,
			gainPoints: shiftPoints(entry.gainPoints),
			previewGainPoints: shiftPoints(entry.previewGainPoints),
			transitionGainSpans,
			ducking,
			duckStartSeconds,
			duckEndSeconds
		});
	}
	return sliced;
}
