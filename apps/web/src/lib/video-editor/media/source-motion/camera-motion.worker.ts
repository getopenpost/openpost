/**
 * Dedicated worker that measures camera motion (translation, rotation, scale,
 * and scene cuts) once per video source.
 *
 * Decodes directly via WebCodecs VideoDecoder in batches (faster than flushing
 * per frame), downscales to a small 160px working edge, and caps sampling at
 * ~30 Hz so 1080p sources measure faster than real time on CPU alone.
 */
import {
	ALL_FORMATS,
	BlobSource,
	EncodedPacketSink,
	Input,
	VideoSampleSink,
	type InputVideoTrack
} from 'mediabunny';
import type { AnalysisWorkerResponse } from '../analysis-worker-client';
import { ensureProResDecoderForCodec } from '../prores-decoder';
import type { CameraMotionTrack } from '../../motion/types';
import { CameraMotionMeter } from './camera-motion';
import { greyLevels } from './source-motion';

export interface CameraMotionRequest {
	blob: Blob;
	videoStreamIndex?: number;
	/** Optional working max edge (default 160). */
	workEdge?: number;
}

const DEFAULT_WORK_EDGE = 160;
/** Cap motion sampling around 30 Hz; higher frame rates skip excess frames. */
const MIN_STEP_SECONDS = 1 / 31;
const DECODE_QUEUE_MAX = 12;

function reply(message: AnalysisWorkerResponse<CameraMotionTrack>): void {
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

async function analyzeTrack(
	track: InputVideoTrack,
	request: CameraMotionRequest
): Promise<CameraMotionTrack> {
	await ensureProResDecoderForCodec(track.codec);
	const config = await track.getDecoderConfig();
	if (!config || !(await track.canDecode())) {
		throw new Error(`This browser cannot decode the video (${track.codec ?? 'unknown codec'})`);
	}

	const duration = await track.computeDuration();
	const stats = await track.computePacketStats(120);
	const sourceFps = stats.averagePacketRate > 0 ? stats.averagePacketRate : 30;
	const rotation = track.rotation ?? 0;
	const displayWidth = track.displayWidth || track.codedWidth;
	const displayHeight = track.displayHeight || track.codedHeight;
	const edge = request.workEdge ?? DEFAULT_WORK_EDGE;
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

	const processFrame = (seconds: number, frame: VideoFrame): void => {
		if (seconds - lastSampleTime < MIN_STEP_SECONDS) return;
		lastSampleTime = seconds;
		drawOriented(ctx, frame, workWidth, workHeight, rotation);
		const rgba = ctx.getImageData(0, 0, workWidth, workHeight).data;
		greyLevels(rgba, grey);
		meter.pushGrey(seconds, grey);
		if (duration > 0) {
			const pct = Math.min(99, Math.floor((seconds / duration) * 100));
			if (pct > reportedPercent) {
				reportedPercent = pct;
				reply({ type: 'progress', progress: pct / 100 });
			}
		}
	};

	const native =
		'VideoDecoder' in globalThis &&
		(await VideoDecoder.isConfigSupported(config)).supported === true;

	if (native) {
		const packets = new EncodedPacketSink(track);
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
			for await (const packet of packets.packets()) {
				if (failure) throw failure;
				while (decoder.decodeQueueSize >= DECODE_QUEUE_MAX) {
					await new Promise((resolve) => setTimeout(resolve, 0));
					if (failure) throw failure;
				}
				decoder.decode(packet.toEncodedVideoChunk());
			}
			await decoder.flush();
			if (failure) throw failure;
		} catch (error) {
			throw failure ?? error;
		} finally {
			if (decoder.state !== 'closed') decoder.close();
		}
	} else {
		// Fallback for codecs Mediabunny decodes itself (e.g. ProRes).
		const sink = new VideoSampleSink(track);
		for await (const sample of sink.samples()) {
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

	return meter.finish();
}

self.onmessage = async (event: MessageEvent<CameraMotionRequest>) => {
	const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(event.data.blob) });
	try {
		const track =
			event.data.videoStreamIndex === undefined
				? await input.getPrimaryVideoTrack()
				: ((await input.getVideoTracks())[event.data.videoStreamIndex] ?? null);
		if (!track) throw new Error('This source has no video track');
		const analysis = await analyzeTrack(track, event.data);
		reply({ type: 'result', analysis });
	} catch (error) {
		reply({ type: 'error', message: error instanceof Error ? error.message : String(error) });
	} finally {
		input.dispose();
	}
};
