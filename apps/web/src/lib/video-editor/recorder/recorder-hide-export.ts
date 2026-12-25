/**
 * Local video redaction export for standalone Recorder captures.
 * Applies `HideArea[]` over their time ranges using the exact same
 * `applyHideAreasToCanvas` renderer as Video Editor preview and export,
 * preserving audio tracks when present.
 */
import {
	ALL_FORMATS,
	BlobSource,
	BufferTarget,
	EncodedAudioPacketSource,
	EncodedPacketSink,
	getFirstEncodableVideoCodec,
	Input,
	Mp4OutputFormat,
	Output,
	VideoSample,
	VideoSampleSink,
	VideoSampleSource,
	WebMOutputFormat
} from 'mediabunny';
import type { HideArea } from '../motion/types';
import { applyHideAreasToCanvas, resolveHideAreasAtTime } from '../motion/hide-render';

export async function renderHiddenRecordingBlob(
	sourceBlob: Blob,
	areas: readonly HideArea[],
	options: {
		signal?: AbortSignal;
		onProgress?: (progress: number) => void;
	} = {}
): Promise<{ blob: Blob; extension: 'mp4' | 'webm'; mimeType: string }> {
	const enabled = areas.filter((area) => area.enabled !== false);
	if (enabled.length === 0) {
		const isMp4 = sourceBlob.type.includes('mp4');
		return {
			blob: sourceBlob,
			extension: isMp4 ? 'mp4' : 'webm',
			mimeType: sourceBlob.type || (isMp4 ? 'video/mp4' : 'video/webm')
		};
	}

	const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(sourceBlob) });
	try {
		const videoTrack = await input.getPrimaryVideoTrack();
		if (!videoTrack) throw new Error('Recording has no video track');
		const audioTrack = await input.getPrimaryAudioTrack();
		const duration = await videoTrack.computeDuration();
		const stats = await videoTrack.computePacketStats(120);
		const fps =
			stats.averagePacketRate > 0 ? Math.min(60, Math.round(stats.averagePacketRate)) : 30;
		const width = Math.max(2, (videoTrack.displayWidth || videoTrack.codedWidth) & ~1);
		const height = Math.max(2, (videoTrack.displayHeight || videoTrack.codedHeight) & ~1);
		const bitrate = Math.max(1_500_000, Math.round(width * height * fps * 0.12));

		const wantMp4 = sourceBlob.type.includes('mp4');
		const mp4Codec = wantMp4
			? await getFirstEncodableVideoCodec(['avc', 'hevc'], { width, height, bitrate })
			: null;
		const webmCodec = mp4Codec
			? null
			: await getFirstEncodableVideoCodec(['vp9', 'vp8', 'av1'], { width, height, bitrate });
		const codec = mp4Codec ?? webmCodec;
		if (!codec) throw new Error('No supported video encoder is available');

		const useMp4 = Boolean(mp4Codec);
		const target = new BufferTarget();
		const output = new Output({
			format: useMp4 ? new Mp4OutputFormat() : new WebMOutputFormat(),
			target
		});

		const videoSource = new VideoSampleSource({
			codec,
			bitrate,
			latencyMode: 'quality'
		});
		output.addVideoTrack(videoSource, { frameRate: fps });

		let audioSource: EncodedAudioPacketSource | null = null;
		let audioCodec: Awaited<ReturnType<NonNullable<typeof audioTrack>['getDecoderConfig']>> | null =
			null;
		if (audioTrack?.codec) {
			const compatible = useMp4
				? audioTrack.codec === 'aac' || audioTrack.codec === 'opus'
				: audioTrack.codec === 'opus' || audioTrack.codec === 'vorbis';
			if (compatible) {
				audioCodec = await audioTrack.getDecoderConfig();
				audioSource = new EncodedAudioPacketSource(audioTrack.codec);
				output.addAudioTrack(audioSource);
			}
		}

		await output.start();

		const canvas = new OffscreenCanvas(width, height);
		const ctx = canvas.getContext('2d', { alpha: false, willReadFrequently: true });
		if (!ctx) throw new Error('Could not create canvas context');

		const sink = new VideoSampleSink(videoTrack);
		for await (const sample of sink.samples()) {
			if (options.signal?.aborted) {
				sample.close();
				await output.cancel();
				throw new DOMException('Export cancelled', 'AbortError');
			}
			const time = sample.timestamp;
			const sampleDuration = sample.duration > 0 ? sample.duration : 1 / fps;
			const frame = sample.toVideoFrame();
			sample.close();
			try {
				ctx.drawImage(frame, 0, 0, width, height);
			} finally {
				frame.close();
			}
			const active = resolveHideAreasAtTime(enabled, time);
			if (active.length > 0) {
				applyHideAreasToCanvas(ctx, width, height, active);
			}
			const outSample = new VideoSample(canvas, { timestamp: time, duration: sampleDuration });
			try {
				await videoSource.add(outSample);
			} finally {
				outSample.close();
			}
			if (duration > 0) {
				options.onProgress?.(Math.min(0.92, (time / duration) * 0.92));
			}
		}

		if (audioTrack && audioSource) {
			const audioPackets = new EncodedPacketSink(audioTrack);
			let first = true;
			for await (const packet of audioPackets.packets()) {
				if (options.signal?.aborted) {
					await output.cancel();
					throw new DOMException('Export cancelled', 'AbortError');
				}
				await audioSource.add(
					packet,
					first && audioCodec ? { decoderConfig: audioCodec } : undefined
				);
				first = false;
			}
		}

		await output.finalize();
		options.onProgress?.(1);
		const mimeType = useMp4 ? 'video/mp4' : 'video/webm';
		return {
			blob: new Blob([target.buffer!], { type: mimeType }),
			extension: useMp4 ? 'mp4' : 'webm',
			mimeType
		};
	} finally {
		input.dispose();
	}
}
