/**
 * Dedicated worker that decodes a video source range at small working size
 * (max edge 320px) and tracks one or more drawn boxes forward and backward
 * from their anchor timestamps.
 */
import { ALL_FORMATS, BlobSource, Input, VideoSampleSink, type InputVideoTrack } from 'mediabunny';
import type { AnalysisWorkerResponse } from '../analysis-worker-client';
import { ensureProResDecoderForCodec } from '../prores-decoder';
import type { NormalizedBox } from '../../motion/types';
import { greyLevels } from './source-motion';
import {
	trackBoxAcrossFrames,
	type GreyFrameSample,
	type ObjectTrackResult
} from './object-tracker';

export interface ObjectTrackJobItem {
	id: string;
	box: NormalizedBox;
	anchorTime: number;
}

export interface ObjectTrackRequest {
	blob: Blob;
	videoStreamIndex?: number;
	startSeconds: number;
	endSeconds: number;
	targets: ObjectTrackJobItem[];
	/** Maximum sampling rate in Hz (default 15, enough for smooth tracking). */
	sampleFps?: number;
}

export interface ObjectTrackWorkerResult {
	results: Record<string, ObjectTrackResult>;
}

const WORK_EDGE = 320;
const DEFAULT_SAMPLE_FPS = 15;
/** Bound stored grayscale frames so long clips stay within modest worker RAM. */
const MAX_TRACK_FRAMES = 900;

function reply(message: AnalysisWorkerResponse<ObjectTrackWorkerResult>): void {
	self.postMessage(message);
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

async function trackInVideo(
	track: InputVideoTrack,
	request: ObjectTrackRequest
): Promise<ObjectTrackWorkerResult> {
	await ensureProResDecoderForCodec(track.codec);
	if (!(await track.canDecode())) {
		throw new Error(`This browser cannot decode the video (${track.codec ?? 'unknown codec'})`);
	}

	const duration = await track.computeDuration();
	const start = Math.max(0, Math.min(request.startSeconds, duration));
	const end = Math.max(start, Math.min(request.endSeconds, duration));
	const span = Math.max(0.01, end - start);
	const requestedFps = Math.max(2, Math.min(30, request.sampleFps ?? DEFAULT_SAMPLE_FPS));
	const count = Math.max(2, Math.min(MAX_TRACK_FRAMES, Math.ceil(span * requestedFps) + 1));
	const step = span / (count - 1);

	const times: number[] = [];
	for (let i = 0; i < count; i++) times.push(Math.min(end, start + i * step));
	// Ensure exact anchor timestamps are sampled so the drawn box aligns cleanly.
	for (const target of request.targets) {
		const clamped = Math.max(start, Math.min(end, target.anchorTime));
		if (!times.some((t) => Math.abs(t - clamped) < 1e-3)) times.push(clamped);
	}
	times.sort((a, b) => a - b);

	const rotation = track.rotation ?? 0;
	const displayWidth = track.displayWidth || track.codedWidth;
	const displayHeight = track.displayHeight || track.codedHeight;
	const scale = Math.min(1, WORK_EDGE / Math.max(displayWidth, displayHeight));
	const workWidth = Math.max(24, Math.round(displayWidth * scale));
	const workHeight = Math.max(18, Math.round(displayHeight * scale));

	const canvas = new OffscreenCanvas(workWidth, workHeight);
	const ctx = canvas.getContext('2d', { alpha: false, willReadFrequently: true });
	if (!ctx) throw new Error('Unable to read video frames');
	ctx.imageSmoothingEnabled = true;
	ctx.imageSmoothingQuality = 'low';

	const frames: GreyFrameSample[] = [];
	const sink = new VideoSampleSink(track);
	let index = 0;
	for await (const sample of sink.samplesAtTimestamps(times)) {
		const time = times[index++]!;
		if (sample) {
			const frame = sample.toVideoFrame();
			sample.close();
			try {
				drawOriented(ctx, frame, workWidth, workHeight, rotation);
				const rgba = ctx.getImageData(0, 0, workWidth, workHeight).data;
				const grey = new Uint8Array(workWidth * workHeight);
				greyLevels(rgba, grey);
				frames.push({ time, grey });
			} finally {
				frame.close();
			}
		}
		reply({ type: 'progress', progress: Math.min(0.7, (index / times.length) * 0.7) });
	}

	if (frames.length === 0) throw new Error('No video frames could be decoded in this range');

	const results: Record<string, ObjectTrackResult> = {};
	for (let tIdx = 0; tIdx < request.targets.length; tIdx++) {
		const target = request.targets[tIdx]!;
		let anchorIndex = 0;
		let bestDiff = Number.POSITIVE_INFINITY;
		for (let i = 0; i < frames.length; i++) {
			const diff = Math.abs(frames[i]!.time - target.anchorTime);
			if (diff < bestDiff) {
				bestDiff = diff;
				anchorIndex = i;
			}
		}
		results[target.id] = trackBoxAcrossFrames(
			frames,
			workWidth,
			workHeight,
			anchorIndex,
			target.box
		);
		reply({
			type: 'progress',
			progress: 0.7 + ((tIdx + 1) / Math.max(1, request.targets.length)) * 0.29
		});
	}

	return { results };
}

self.onmessage = async (event: MessageEvent<ObjectTrackRequest>) => {
	const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(event.data.blob) });
	try {
		const track =
			event.data.videoStreamIndex === undefined
				? await input.getPrimaryVideoTrack()
				: ((await input.getVideoTracks())[event.data.videoStreamIndex] ?? null);
		if (!track) throw new Error('This source has no video track');
		const analysis = await trackInVideo(track, event.data);
		reply({ type: 'result', analysis });
	} catch (error) {
		reply({ type: 'error', message: error instanceof Error ? error.message : String(error) });
	} finally {
		input.dispose();
	}
};
