/**
 * Proxy generation worker: decodes a video at reduced resolution and
 * re-encodes it with frequent keyframes for smooth scrubbing of large
 * footage. Mirrors waveform-worker's request/response shape.
 */

import {
	ALL_FORMATS,
	BlobSource,
	BufferTarget,
	CanvasSink,
	canEncodeVideo,
	getFirstEncodableVideoCodec,
	Input,
	Mp4OutputFormat,
	Output,
	VideoSample,
	VideoSampleSink,
	VideoSampleSource,
	WebMOutputFormat
} from 'mediabunny';
import {
	PROXY_BITRATE,
	PROXY_MAX_HEIGHT,
	proxyDimensions,
	type ProxyRequest,
	type ProxyWorkerMessage,
	type ProxyWorkerResponse
} from './proxy-protocol';
import { ensureProResDecoderForCodec } from './prores-decoder';
import { isHdrColorSpace } from './hdr-color-info';
import { toneMapHdrVideoFrameToSdr } from './hdr-tone-map';

export type { ProxyRequest, ProxyWorkerResponse };

const AVC_PROXY_BITRATE = 4_000_000;
const PROXY_KEYFRAME_SECONDS = 0.25;

/** Settled while the worker may go on. */
let mayContinue: Promise<void> = Promise.resolve();
let resume: (() => void) | null = null;

function setPaused(paused: boolean): void {
	if (paused && !resume) {
		mayContinue = new Promise((resolve) => (resume = resolve));
	} else if (!paused) {
		resume?.();
		resume = null;
	}
}

self.onmessage = (event: MessageEvent<ProxyWorkerMessage>): void => {
	if ('paused' in event.data) setPaused(event.data.paused);
	else void generate(event.data);
};

async function generate(request: ProxyRequest): Promise<void> {
	const maxHeight = request.maxHeight ?? PROXY_MAX_HEIGHT;
	let input: Input | undefined;
	let output: Output | undefined;
	try {
		input = new Input({ source: new BlobSource(request.file), formats: ALL_FORMATS });
		const track = await input.getPrimaryVideoTrack();
		if (!track) throw new Error('No video track found');
		await ensureProResDecoderForCodec(track.codec);
		const duration = await track.computeDuration();
		const size = proxyDimensions(track.displayWidth, track.displayHeight, maxHeight);
		const preserveAlpha = await track.canBeTransparent();
		const colorSpace = await track.getColorSpace().catch(() => null);
		const hdr = isHdrColorSpace(colorSpace, track.codec);
		const webmEncodingOptions = {
			...size,
			bitrate: PROXY_BITRATE,
			alpha: preserveAlpha ? 'keep' : 'discard'
		} satisfies Parameters<typeof canEncodeVideo>[1];
		// AVC can use the native encoder, but transparent sources require WebM alpha data.
		const codec =
			!preserveAlpha && (await canEncodeVideo('avc', { ...size, bitrate: AVC_PROXY_BITRATE }))
				? 'avc'
				: await getFirstEncodableVideoCodec(['vp9', 'vp8'], webmEncodingOptions);
		if (!codec) throw new Error('This browser cannot encode a preview proxy.');
		const format = codec === 'avc' ? new Mp4OutputFormat() : new WebMOutputFormat();

		const target = new BufferTarget();
		output = new Output({ format, target });
		const source = new VideoSampleSource({
			codec,
			alpha: preserveAlpha ? 'keep' : 'discard',
			bitrate: codec === 'avc' ? AVC_PROXY_BITRATE : PROXY_BITRATE,
			keyFrameInterval: PROXY_KEYFRAME_SECONDS,
			latencyMode: 'quality'
		});
		output.addVideoTrack(source);
		await output.start();

		let lastReported = 0;
		const reportProxyProgress = (timestamp: number) => {
			const progress = duration > 0 ? Math.min(timestamp / duration, 1) : 0;
			if (progress - lastReported >= 0.01 || progress === 1) {
				lastReported = progress;
				self.postMessage({ type: 'progress', progress } satisfies ProxyWorkerResponse);
			}
		};

		if (hdr) {
			const sampleSink = new VideoSampleSink(track);
			for await (const decoded of sampleSink.samples()) {
				const rawFrame = decoded.toVideoFrame();
				let sdrFrame: VideoFrame | null = null;
				let sample: VideoSample | null = null;
				try {
					sdrFrame = await toneMapHdrVideoFrameToSdr(rawFrame, {
						colorSpace,
						targetWidth: size.width,
						targetHeight: size.height,
						rotation: track.rotation
					});
					sample = new VideoSample(sdrFrame, {
						timestamp: decoded.timestamp,
						duration: decoded.duration
					});
					await source.add(sample);
				} finally {
					sample?.close();
					sdrFrame?.close();
					rawFrame.close();
					decoded.close();
				}
				reportProxyProgress(decoded.timestamp);
				await mayContinue;
			}
		} else {
			const sink = new CanvasSink(track, {
				width: size.width,
				height: size.height,
				fit: 'fill',
				alpha: preserveAlpha,
				poolSize: 1
			});
			for await (const wrapped of sink.canvases()) {
				const sample = new VideoSample(wrapped.canvas, {
					timestamp: wrapped.timestamp,
					duration: wrapped.duration
				});
				try {
					await source.add(sample);
				} finally {
					sample.close();
				}
				reportProxyProgress(wrapped.timestamp);
				await mayContinue;
			}
		}

		source.close();
		await output.finalize();
		if (!target.buffer) throw new Error('Proxy encoding produced no data.');
		self.postMessage({
			type: 'complete',
			blob: new Blob([target.buffer], { type: format.mimeType })
		} satisfies ProxyWorkerResponse);
	} catch (error) {
		if (output?.state === 'started') await output.cancel().catch(() => undefined);
		self.postMessage({
			type: 'error',
			message: error instanceof Error ? error.message : String(error)
		} satisfies ProxyWorkerResponse);
	} finally {
		input?.dispose();
	}
}
