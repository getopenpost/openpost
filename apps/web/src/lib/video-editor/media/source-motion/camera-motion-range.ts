/**
 * Range planning, keyframe splitting, sample merging, and range-bounded
 * decoding for camera motion measurement.
 *
 * Key invariant: measuring a clip decodes ONLY from the keyframe at or before
 * its padded range through its padded end, never the whole file. Long ranges
 * split at keyframes across 2-4 workers with an exact 1-sample overlap so the
 * frame pair across every join is measured cleanly.
 */
import type { InputVideoTrack } from 'mediabunny';
import type { CameraMotionSample, CameraMotionTrack } from '../../motion/types';
import { ensureProResDecoderForCodec } from '../prores-decoder';
import { CameraMotionMeter } from './camera-motion';
import { greyLevels } from './source-motion';

export interface MotionSourceRange {
	start: number;
	end: number;
}

export interface CameraMotionRangeResult {
	track: CameraMotionTrack;
	measuredRange: MotionSourceRange;
	decodedFrames: number;
}

export const DEFAULT_WORK_EDGE = 160;
/** Cap motion sampling around 30 Hz; higher frame rates skip excess frames. */
export const MIN_MOTION_STEP_SECONDS = 1 / 31;
const DECODE_QUEUE_MAX = 12;
const RANGE_EDGE_EPS = 0.12;
const SEAM_OVERLAP_SECONDS = 0.08;
/** Split any single missing range longer than this across parallel workers at keyframes. */
export const LONG_RANGE_SPLIT_SECONDS = 20;

/** Merge overlapping or nearby ranges (within `mergeGap` seconds). */
export function mergeMotionRanges(
	ranges: readonly MotionSourceRange[],
	mergeGap = 2.0,
	duration = Infinity
): MotionSourceRange[] {
	const cleaned = ranges
		.map((r) => ({
			start: Math.max(0, Math.min(duration, Math.min(r.start, r.end))),
			end: Math.max(0, Math.min(duration, Math.max(r.start, r.end)))
		}))
		.filter((r) => r.end > r.start + 1e-4)
		.sort((a, b) => a.start - b.start);
	if (cleaned.length <= 1) return cleaned;
	const merged: MotionSourceRange[] = [{ ...cleaned[0]! }];
	for (let i = 1; i < cleaned.length; i++) {
		const next = cleaned[i]!;
		const prev = merged.at(-1)!;
		if (next.start <= prev.end + mergeGap) {
			prev.end = Math.max(prev.end, next.end);
		} else {
			merged.push({ ...next });
		}
	}
	return merged;
}

/**
 * Subtract already-covered ranges from wanted ranges, returning only the
 * unmeasured sub-ranges (with a small seam overlap so joins measure the
 * exact boundary frame pair).
 */
export function missingMotionRanges(
	covered: readonly MotionSourceRange[],
	wanted: readonly MotionSourceRange[],
	duration = Infinity,
	mergeGap = 2.0
): MotionSourceRange[] {
	const mergedWanted = mergeMotionRanges(wanted, mergeGap, duration);
	const mergedCovered = mergeMotionRanges(covered, RANGE_EDGE_EPS, duration);
	if (mergedCovered.length === 0) return mergedWanted;

	const missing: MotionSourceRange[] = [];
	for (const target of mergedWanted) {
		let cursor = target.start;
		for (const cov of mergedCovered) {
			if (cov.end <= cursor + RANGE_EDGE_EPS) continue;
			if (cov.start >= target.end - RANGE_EDGE_EPS) break;
			if (cov.start > cursor + RANGE_EDGE_EPS) {
				// Overlap slightly into the covered neighbor so the join pair is measured.
				missing.push({
					start: Math.max(0, cursor - (cursor > target.start ? SEAM_OVERLAP_SECONDS : 0)),
					end: Math.min(duration, cov.start + SEAM_OVERLAP_SECONDS)
				});
			}
			cursor = Math.max(cursor, cov.end);
			if (cursor >= target.end - RANGE_EDGE_EPS) break;
		}
		if (cursor < target.end - RANGE_EDGE_EPS) {
			missing.push({
				start: Math.max(0, cursor - (cursor > 0 ? SEAM_OVERLAP_SECONDS : 0)),
				end: target.end
			});
		}
	}
	return mergeMotionRanges(missing, mergeGap * 0.5, duration);
}

/**
 * Split a long range into 2..maxChunks sub-ranges snapped to `keyframeTimes`.
 * Each earlier chunk extends slightly past the split keyframe `T_k` so it
 * measures `(frame_before_Tk, frame_at_Tk)`, while the next chunk starts right
 * at `T_k` (zero pre-roll waste!) and measures `(frame_at_Tk, frame_after_Tk)`.
 */
export function splitRangeAtKeyframes(
	range: MotionSourceRange,
	keyframeTimes: readonly number[],
	maxChunks: number,
	minChunkSeconds = LONG_RANGE_SPLIT_SECONDS * 0.5
): MotionSourceRange[] {
	const span = range.end - range.start;
	const desired = Math.min(maxChunks, Math.floor(span / Math.max(4, minChunkSeconds)));
	if (desired < 2 || keyframeTimes.length === 0) return [range];

	const splits: number[] = [];
	for (let k = 1; k < desired; k++) {
		const target = range.start + (span * k) / desired;
		// Choose the closest keyframe strictly inside (range.start + 1, range.end - 1).
		let best = -1;
		let bestDist = Infinity;
		for (const kf of keyframeTimes) {
			if (kf <= range.start + 1 || kf >= range.end - 1) continue;
			const dist = Math.abs(kf - target);
			if (dist < bestDist) {
				bestDist = dist;
				best = kf;
			}
		}
		if (best > 0 && (splits.length === 0 || best > splits.at(-1)! + 1)) {
			splits.push(best);
		}
	}
	if (splits.length === 0) return [range];

	const chunks: MotionSourceRange[] = [];
	let start = range.start;
	for (const split of splits) {
		// Extend just past `split` so this chunk measures the pair landing on `split`.
		chunks.push({ start, end: Math.min(range.end, split + SEAM_OVERLAP_SECONDS) });
		start = split;
	}
	chunks.push({ start, end: range.end });
	return chunks;
}

/**
 * Merge two sorted sample arrays from overlapping or adjacent ranges.
 * When two samples share a timestamp (within half a frame), keep the one with
 * a real measured delta (i.e. non-zero inliers / not the synthetic first-frame zero)
 * so worker joins stay exact with zero seam hiccup.
 */
export function mergeCameraMotionSamples(
	existing: readonly CameraMotionSample[],
	incoming: readonly CameraMotionSample[]
): CameraMotionSample[] {
	if (existing.length === 0) return [...incoming];
	if (incoming.length === 0) return [...existing];

	const combined = [
		...existing.map((sample, idx) => ({ sample, isChunkStart: idx === 0 })),
		...incoming.map((sample, idx) => ({ sample, isChunkStart: idx === 0 }))
	].sort((a, b) => a.sample.time - b.sample.time);

	const tol = MIN_MOTION_STEP_SECONDS * 0.55;
	const merged: Array<{ sample: CameraMotionSample; isChunkStart: boolean }> = [];
	for (const entry of combined) {
		const prev = merged.at(-1);
		if (prev && Math.abs(entry.sample.time - prev.sample.time) <= tol) {
			// Prefer a real measured transition over a chunk's synthetic first-frame sample.
			const prevMeasured = !prev.isChunkStart || prev.sample.inliers > 0;
			const curMeasured = !entry.isChunkStart || entry.sample.inliers > 0;
			if (!prevMeasured && curMeasured) {
				merged[merged.length - 1] = entry;
			} else if (prevMeasured && curMeasured && entry.sample.inliers > prev.sample.inliers) {
				merged[merged.length - 1] = entry;
			}
			continue;
		}
		merged.push(entry);
	}
	return merged.map((entry) => entry.sample);
}

function drawOriented(
	ctx: OffscreenCanvasRenderingContext2D,
	frame: VideoFrame,
	width: number,
	height: number,
	rotation: number
): void {
	if (rotation === 0) {
		ctx.drawImage(frame, 0, 0, width, height);
		return;
	}
	ctx.save();
	ctx.translate(width * 0.5, height * 0.5);
	ctx.rotate((rotation * Math.PI) / 180);
	if (rotation === 90 || rotation === 270) {
		ctx.drawImage(frame, -height * 0.5, -width * 0.5, height, width);
	} else {
		ctx.drawImage(frame, -width * 0.5, -height * 0.5, width, height);
	}
	ctx.restore();
}

/**
 * Decode ONLY `[startSeconds, endSeconds]` (starting at the keyframe at or before
 * `startSeconds`) of `track` and measure camera motion across those frames.
 */
export async function analyzeVideoTrackRange(
	track: InputVideoTrack,
	options: {
		startSeconds?: number;
		endSeconds?: number;
		workEdge?: number;
		onProgress?: (progress: number) => void;
	} = {}
): Promise<CameraMotionRangeResult> {
	const { EncodedPacketSink, VideoSampleSink } = await import('mediabunny');
	await ensureProResDecoderForCodec(track.codec);
	const config = await track.getDecoderConfig();
	if (!config || !(await track.canDecode())) {
		throw new Error(`This browser cannot decode the video (${track.codec ?? 'unknown codec'})`);
	}

	const duration = await track.computeDuration();
	const rangeStart = Math.max(0, Math.min(duration, options.startSeconds ?? 0));
	const rangeEnd = Math.max(rangeStart, Math.min(duration, options.endSeconds ?? duration));
	const span = Math.max(0.001, rangeEnd - rangeStart);

	const stats = await track.computePacketStats(120);
	const sourceFps = stats.averagePacketRate > 0 ? stats.averagePacketRate : 30;
	const rotation = track.rotation ?? 0;
	const displayWidth = track.displayWidth || track.codedWidth;
	const displayHeight = track.displayHeight || track.codedHeight;
	const edge = options.workEdge ?? DEFAULT_WORK_EDGE;
	const scale = Math.min(1, edge / Math.max(displayWidth, displayHeight));
	const workWidth = Math.max(16, Math.round(displayWidth * scale));
	const workHeight = Math.max(12, Math.round(displayHeight * scale));

	const canvas = new OffscreenCanvas(workWidth, workHeight);
	const ctx = canvas.getContext('2d', { alpha: false, willReadFrequently: true });
	if (!ctx) throw new Error('Unable to read video frames');
	ctx.imageSmoothingEnabled = true;
	ctx.imageSmoothingQuality = 'low';

	const grey = new Uint8Array(workWidth * workHeight);
	const meter = new CameraMotionMeter(
		workWidth,
		workHeight,
		displayWidth,
		displayHeight,
		Math.min(30, sourceFps),
		duration
	);

	let lastSampleTime = Number.NEGATIVE_INFINITY;
	let reportedPercent = 0;
	let decodedFrames = 0;
	const sampleWindowStart = Math.max(0, rangeStart - MIN_MOTION_STEP_SECONDS);
	const sampleWindowEnd = rangeEnd + 0.02;

	const processFrame = (seconds: number, frame: VideoFrame): void => {
		if (seconds < sampleWindowStart || seconds > sampleWindowEnd) return;
		if (seconds - lastSampleTime < MIN_MOTION_STEP_SECONDS) return;
		lastSampleTime = seconds;
		drawOriented(ctx, frame, workWidth, workHeight, rotation);
		const rgba = ctx.getImageData(0, 0, workWidth, workHeight).data;
		greyLevels(rgba, grey);
		meter.pushGrey(seconds, grey);
		const pct = Math.min(99, Math.floor(((seconds - rangeStart) / span) * 100));
		if (pct > reportedPercent) {
			reportedPercent = pct;
			options.onProgress?.(pct / 100);
		}
	};

	const native =
		'VideoDecoder' in globalThis &&
		(await VideoDecoder.isConfigSupported(config)).supported === true;

	if (native) {
		const packets = new EncodedPacketSink(track);
		const startPacket =
			rangeStart > 0
				? ((await packets.getKeyPacket(rangeStart)) ?? (await packets.getFirstPacket()))
				: ((await packets.getFirstKeyPacket()) ?? (await packets.getFirstPacket()));

		if (startPacket) {
			let failure: DOMException | null = null;
			const decoder = new VideoDecoder({
				output: (frame) => {
					try {
						processFrame(frame.timestamp / 1e6, frame);
					} finally {
						frame.close();
					}
				},
				error: (err) => {
					failure = err;
				}
			});
			try {
				decoder.configure(config);
				// Allow slight B-frame reorder margin past rangeEnd, then stop at next keyframe or +0.35s.
				const decodeStopTime = rangeEnd + 0.35;
				for await (const packet of packets.packets(startPacket)) {
					if (failure) throw failure;
					if (packet.timestamp > rangeEnd + 0.05 && packet.type === 'key') break;
					if (packet.timestamp > decodeStopTime) break;
					while (decoder.decodeQueueSize >= DECODE_QUEUE_MAX) {
						await new Promise((resolve) => setTimeout(resolve, 0));
						if (failure) throw failure;
					}
					decoder.decode(packet.toEncodedVideoChunk());
					decodedFrames++;
				}
				await decoder.flush();
				if (failure) throw failure;
			} catch (error) {
				throw failure ?? error;
			} finally {
				if (decoder.state !== 'closed') decoder.close();
			}
		}
	} else {
		const sink = new VideoSampleSink(track);
		for await (const sample of sink.samples(rangeStart, rangeEnd)) {
			decodedFrames++;
			const frame = sample.toVideoFrame();
			const seconds = sample.timestamp;
			sample.close();
			try {
				processFrame(seconds, frame);
			} finally {
				frame.close();
			}
		}
	}

	return {
		track: meter.finish(),
		measuredRange: { start: rangeStart, end: rangeEnd },
		decodedFrames
	};
}
