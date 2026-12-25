/**
 * Single-flight WebCodecs frame decoder for HDR video clips in live preview.
 * Decodes 10-bit HLG/PQ frames and runs the same shared HDR-to-SDR tone map as
 * thumbnails, stills and export, avoiding browser-varying <video> HDR rendering.
 */

import { ALL_FORMATS, Input, VideoSampleSink } from 'mediabunny';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import { blockSource } from './block-source';
import {
	isHdrColorSpace,
	toneMapHdrVideoFrameToCanvas,
	type HdrColorSpaceInit
} from './hdr-tone-map';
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
	private pendingRequest: {
		seconds: number;
		canvas: HTMLCanvasElement;
		maxEdge: number;
		onPainted: () => void;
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

	/** Request a tone-mapped frame at `seconds`, coalescing rapid scrubs to the latest request. */
	requestFrame(
		seconds: number,
		canvas: HTMLCanvasElement,
		onPainted: () => void,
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
		this.pendingRequest = { seconds: clamped, canvas, maxEdge, onPainted };
		if (!this.inFlight) void this.drain();
	}

	private async drain(): Promise<void> {
		this.inFlight = true;
		try {
			while (!this.disposed && this.pendingRequest) {
				const request = this.pendingRequest;
				this.pendingRequest = null;
				if (!(await this.ensureOpen())) return;
				if (this.disposed || !this.decoder) return;
				// ResilientVideoFrameDecoder already tone-maps HDR frames to SDR BT.709 VideoFrames.
				const rendered = await this.decoder.getFrame(request.seconds, () => [], false);
				if (this.disposed || !rendered) continue;
				const { source, width, height } = rendered;
				const scale = Math.min(1, request.maxEdge / Math.max(1, width, height));
				const outW = Math.max(2, Math.round(width * scale));
				const outH = Math.max(2, Math.round(height * scale));
				if (request.canvas.width !== outW) request.canvas.width = outW;
				if (request.canvas.height !== outH) request.canvas.height = outH;
				const context = request.canvas.getContext('2d');
				if (!context) continue;
				// Already SDR BT.709; if a decoder ever returns raw HDR directly, tone-map as fallback.
				if (isHdrColorSpace(source.colorSpace)) {
					const mapped = await toneMapHdrVideoFrameToCanvas(source, {
						colorSpace: this.colorSpace,
						width: outW,
						height: outH,
						rotation: this.rotation
					});
					context.drawImage(mapped, 0, 0, outW, outH);
				} else {
					context.drawImage(source, 0, 0, outW, outH);
				}
				this.lastRenderedSeconds = request.seconds;
				request.onPainted();
			}
		} catch {
			// Preview falls back cleanly if a seek aborts or the stream closes.
		} finally {
			this.inFlight = false;
			if (!this.disposed && this.pendingRequest) void this.drain();
		}
	}

	dispose(): void {
		this.disposed = true;
		this.pendingRequest = null;
		this.decoder?.dispose();
		this.decoder = null;
		this.input?.dispose();
		this.input = null;
	}
}
