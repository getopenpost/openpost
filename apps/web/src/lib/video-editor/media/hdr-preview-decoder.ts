/**
 * Single-flight WebCodecs frame decoder for paused/scrubbed HDR video clips in
 * preview. During playback the browser's native `<video>` plays smoothly without
 * waiting on WebCodecs; when paused, this decodes and tone-maps with the shared
 * WASM SIMD 3D-LUT curve so paused preview, scopes and pickers match export.
 */

import { ALL_FORMATS, Input, VideoSampleSink } from 'mediabunny';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import { blockSource } from './block-source';
import { isHdrColorSpace, type HdrColorSpaceInit } from './hdr-color-info';
import { toneMapHdrVideoFrameToCanvas } from './hdr-tone-map';
import { ResilientVideoFrameDecoder } from './render-video-decoder';
import { resolveMediaBlob } from './resolve-media-blob';

const SAME_SOURCE_TIME = 1 / 240;

export class HdrPreviewFrameProvider {
	private input: Input | null = null;
	private decoder: ResilientVideoFrameDecoder | null = null;
	private colorSpace: HdrColorSpaceInit | null = null;
	private rotation = 0;
	private opening: Promise<void> | null = null;
	private disposed = false;
	private inFlight = false;
	private generation = 0;
	private pendingRequest: {
		generation: number;
		seconds: number;
		canvas: HTMLCanvasElement;
		maxEdge: number;
		onPainted: () => void;
		onError: (error: Error) => void;
	} | null = null;
	private lastRenderedSeconds = Number.NaN;

	constructor(
		private readonly media: MediaMetadata,
		private readonly videoStreamIndex?: number
	) {}

	private async ensureOpen(): Promise<boolean> {
		if (this.disposed) return false;
		if (this.decoder) return true;
		if (!this.opening) {
			this.opening = (async () => {
				const blob = await resolveMediaBlob(this.media);
				if (this.disposed) return;
				const input = new Input({ formats: ALL_FORMATS, source: blockSource(blob) });
				if (this.disposed) {
					input.dispose();
					return;
				}
				this.input = input;
				const track =
					this.videoStreamIndex === undefined
						? await input.getPrimaryVideoTrack()
						: ((await input.getVideoTracks())[this.videoStreamIndex] ?? null);
				if (!track || this.disposed) return;
				this.rotation = track.rotation;
				this.colorSpace =
					(await track.getColorSpace().catch(() => null)) ?? this.media.color ?? null;
				const maxEdge = Math.min(1920, Math.max(track.displayWidth, track.displayHeight));
				const scale = Math.min(1, maxEdge / Math.max(1, track.displayWidth, track.displayHeight));
				this.decoder = new ResilientVideoFrameDecoder(
					(hardwareAcceleration) => new VideoSampleSink(track, { hardwareAcceleration }),
					{
						width: Math.max(2, Math.round(track.displayWidth * scale)),
						height: Math.max(2, Math.round(track.displayHeight * scale)),
						sourceColorSpace: this.colorSpace,
						sourceCodec: track.codec ?? this.media.codec
					}
				);
			})();
		}
		await this.opening;
		return !this.disposed && this.decoder !== null;
	}

	/** Cancel pending or in-flight work immediately (for playback start or leaving a clip). */
	cancel(): void {
		this.generation += 1;
		this.pendingRequest = null;
		// The canvas is hidden until the next request paints it, even at the same time.
		this.lastRenderedSeconds = Number.NaN;
	}

	/** Request a tone-mapped frame at `seconds`, coalescing rapid scrubs to the latest request. */
	requestFrame(
		seconds: number,
		canvas: HTMLCanvasElement,
		onPainted: () => void,
		onError: (error: Error) => void,
		maxEdge = 1920
	): void {
		if (this.disposed) return;
		const clamped = Math.max(0, seconds);
		if (
			!this.inFlight &&
			Math.abs(clamped - this.lastRenderedSeconds) <= SAME_SOURCE_TIME &&
			canvas.width > 0 &&
			canvas.height > 0
		) {
			return;
		}
		const generation = ++this.generation;
		this.pendingRequest = { generation, seconds: clamped, canvas, maxEdge, onPainted, onError };
		if (!this.inFlight) void this.drain();
	}

	private async drain(): Promise<void> {
		this.inFlight = true;
		try {
			while (!this.disposed && this.pendingRequest) {
				const request = this.pendingRequest;
				this.pendingRequest = null;
				try {
					if (!(await this.ensureOpen())) {
						if (!this.disposed && request.generation === this.generation) {
							request.onError(new Error('HDR preview decoder unavailable.'));
						}
						return;
					}
					if (this.disposed || !this.decoder || request.generation !== this.generation) continue;
					const rendered = await this.decoder.getFrame(request.seconds, () => [], false);
					if (this.disposed || request.generation !== this.generation) continue;
					if (!rendered) {
						request.onError(new Error('HDR preview frame unavailable.'));
						continue;
					}
					const { source, width, height } = rendered;
					const scale = Math.min(1, request.maxEdge / Math.max(1, width, height));
					const outW = Math.max(2, Math.round(width * scale));
					const outH = Math.max(2, Math.round(height * scale));
					if (request.canvas.width !== outW) request.canvas.width = outW;
					if (request.canvas.height !== outH) request.canvas.height = outH;
					const context = request.canvas.getContext('2d');
					if (!context) {
						request.onError(new Error('HDR preview canvas context unavailable.'));
						continue;
					}
					if (isHdrColorSpace(source.colorSpace)) {
						const mapped = await toneMapHdrVideoFrameToCanvas(source, {
							colorSpace: this.colorSpace,
							width: outW,
							height: outH,
							rotation: this.rotation
						});
						if (this.disposed || request.generation !== this.generation) continue;
						context.drawImage(mapped, 0, 0, outW, outH);
					} else {
						context.drawImage(source, 0, 0, outW, outH);
					}
					this.lastRenderedSeconds = request.seconds;
					request.onPainted();
				} catch (error) {
					// Surface failures to the caller so preview visibly falls back to <video>.
					if (!this.disposed && request.generation === this.generation) {
						this.lastRenderedSeconds = Number.NaN;
						console.warn('[video-editor] HDR paused preview fell back to <video>:', error);
						request.onError(error instanceof Error ? error : new Error(String(error)));
					}
				}
			}
		} finally {
			this.inFlight = false;
			if (!this.disposed && this.pendingRequest) void this.drain();
		}
	}

	dispose(): void {
		this.disposed = true;
		this.generation += 1;
		this.pendingRequest = null;
		this.decoder?.dispose();
		this.decoder = null;
		this.input?.dispose();
		this.input = null;
	}
}
