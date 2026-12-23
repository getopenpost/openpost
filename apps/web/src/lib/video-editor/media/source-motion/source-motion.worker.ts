import {
	ALL_FORMATS,
	BlobSource,
	EncodedPacketSink,
	Input,
	VideoSampleSink,
	type EncodedPacket,
	type InputVideoTrack,
	type PacketRetrievalOptions
} from 'mediabunny';
import type { AnalysisWorkerResponse } from '../analysis-worker-client';
import { ensureProResDecoderForCodec } from '../prores-decoder';
import { median } from './motion-statistics';
import { MotionMeter, SPARSE_SAMPLE_SECONDS, type SourceMotionAnalysis } from './source-motion';

export interface SourceMotionRequest {
	blob: Blob;
	startSeconds?: number;
	endSeconds?: number;
	/** Longest range that decodes exact frames when keyframes are far apart. */
	maxExactSeconds: number;
}

const STEP_SECONDS = 1;
const FRAME_EDGE = 96;
/** Keyframes decoded between flushes: enough to use the decoder's threads, few enough to stay small. */
const KEYFRAME_BATCH = 16;
const GAPS_TO_CHECK = 30;

type Look = (seconds: number, frame: VideoFrame) => void;

function reply(message: AnalysisWorkerResponse<SourceMotionAnalysis>): void {
	self.postMessage(message);
}

/** The next keyframe about a second later, or the first one after a longer gap. */
async function nextKeyframe(
	packets: EncodedPacketSink,
	key: EncodedPacket,
	options: PacketRetrievalOptions
): Promise<EncodedPacket | null> {
	const near = await packets.getKeyPacket(key.timestamp + STEP_SECONDS * 1.05, options);
	return near && near.timestamp > key.timestamp ? near : packets.getNextKeyPacket(key, options);
}

async function firstKeyframe(
	packets: EncodedPacketSink,
	start: number,
	options: PacketRetrievalOptions
): Promise<EncodedPacket | null> {
	return (await packets.getKeyPacket(start, options)) ?? packets.getFirstKeyPacket(options);
}

async function hasDistantKeyframes(
	packets: EncodedPacketSink,
	start: number,
	end: number
): Promise<boolean> {
	const options = { metadataOnly: true };
	let key = await firstKeyframe(packets, start, options);
	const gaps: number[] = [];
	while (key && key.timestamp < end && gaps.length < GAPS_TO_CHECK) {
		const next = await nextKeyframe(packets, key, options);
		gaps.push((next?.timestamp ?? end) - key.timestamp);
		key = next;
	}
	return median(gaps) > SPARSE_SAMPLE_SECONDS;
}

/**
 * Looks at about one keyframe per second. They go to the decoder back to back:
 * Mediabunny's sinks flush between keyframes, which is three times slower.
 */
async function lookAtKeyframes(
	packets: EncodedPacketSink,
	config: VideoDecoderConfig,
	start: number,
	end: number,
	look: Look
): Promise<void> {
	const options = { verifyKeyPackets: true };
	let failure: DOMException | null = null;
	const decoder = new VideoDecoder({
		output: (frame) => {
			try {
				look(frame.timestamp / 1e6, frame);
			} finally {
				frame.close();
			}
		},
		error: (error) => (failure = error)
	});
	try {
		decoder.configure(config);
		let key = await firstKeyframe(packets, start, options);
		while (key && key.timestamp < end) {
			for (let count = 0; key && key.timestamp < end && count < KEYFRAME_BATCH; count++) {
				decoder.decode(key.toEncodedVideoChunk());
				key = await nextKeyframe(packets, key, options);
			}
			await decoder.flush();
		}
	} catch (error) {
		// Later calls on a failed decoder only say that it is closed.
		throw failure ?? error;
	} finally {
		if (decoder.state !== 'closed') decoder.close();
	}
}

/** Looks at the exact frame of every second. */
async function lookEverySecond(
	track: InputVideoTrack,
	start: number,
	end: number,
	look: Look
): Promise<void> {
	const times = Array.from(
		{ length: Math.ceil((end - start) / STEP_SECONDS) },
		(_, step) => start + step * STEP_SECONDS
	);
	let index = 0;
	for await (const sample of new VideoSampleSink(track).samplesAtTimestamps(times)) {
		// The requested time: a frame that stays on screen is a sample without motion.
		const time = times[index++]!;
		if (!sample) continue;
		const frame = sample.toVideoFrame();
		sample.close();
		try {
			look(time, frame);
		} finally {
			frame.close();
		}
	}
}

async function analyze(track: InputVideoTrack, request: SourceMotionRequest) {
	await ensureProResDecoderForCodec(track.codec);
	const config = await track.getDecoderConfig();
	if (!config || !(await track.canDecode()))
		throw new Error(`This browser cannot decode the video (${track.codec ?? 'unknown codec'})`);
	const duration = await track.computeDuration();
	const start = Math.min(request.startSeconds ?? 0, duration);
	const end = Math.min(request.endSeconds ?? duration, duration);

	const scale = FRAME_EDGE / Math.max(track.codedWidth, track.codedHeight);
	const width = Math.max(4, Math.round(track.codedWidth * scale));
	const height = Math.max(4, Math.round(track.codedHeight * scale));
	const context = new OffscreenCanvas(width, height).getContext('2d', {
		alpha: false,
		willReadFrequently: true
	});
	if (!context) throw new Error('Unable to read video frames');
	context.imageSmoothingQuality = 'high';
	const meter = new MotionMeter(width, height, { start, end });
	let reported = 0;
	const look: Look = (seconds, frame) => {
		context.drawImage(frame, 0, 0, width, height);
		meter.push(seconds, context.getImageData(0, 0, width, height).data);
		const progress = Math.floor(((seconds - start) / (end - start)) * 100);
		if (progress > reported) {
			reported = progress;
			reply({ type: 'progress', progress: Math.min(0.99, progress / 100) });
		}
	};

	const packets = new EncodedPacketSink(track);
	// Codecs that Mediabunny decodes itself, such as ProRes, have only keyframes, so exact times are as cheap.
	const native = (await VideoDecoder.isConfigSupported(config)).supported === true;
	const exact =
		end - start <= request.maxExactSeconds && (await hasDistantKeyframes(packets, start, end));
	if (exact || !native) await lookEverySecond(track, start, end, look);
	else await lookAtKeyframes(packets, config, start, end, look);
	return meter.finish();
}

self.onmessage = async (event: MessageEvent<SourceMotionRequest>) => {
	const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(event.data.blob) });
	try {
		const track = await input.getPrimaryVideoTrack();
		if (!track) throw new Error('This source has no video track');
		reply({ type: 'result', analysis: await analyze(track, event.data) });
	} catch (error) {
		reply({ type: 'error', message: error instanceof Error ? error.message : String(error) });
	} finally {
		input.dispose();
	}
};
