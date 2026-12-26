/**
 * Encodes damage-tracked video segments inside a segment worker:
 * - `static`: renders only unique cut frames, encodes IDRs in WASM SIMD, and emits tiny all-P_SKIP
 *   packets for every statically identical frame.
 * - `partial`: uses incremental planar compositing and `PartialAvcEncoder` so unchanged macroblocks
 *   are neither drawn nor encoded.
 * - `probe`: checks the first frames via incremental SIMD diff before allocating `PartialAvcEncoder`;
 *   full-motion clips bail out in 2 frames and fall back seamlessly to WebCodecs.
 * - `repeat`: encodes only unique frames through WebCodecs and inserts all-P_SKIP packets via
 *   `StreamJoiner` for repeated frames (such as 30 fps footage in a 60 fps project).
 */
import { throwIfAborted } from '@openpost/editor-shared/abort';
import { NullTarget, Output, VideoSample, VideoSampleSource } from 'mediabunny';
import { nalType, packetNals } from '../export/avc/bits';
import type { PartialAvcEncoder, PartialEncodeResult } from '../export/avc/partial-encoder';
import { createJoinState, type JoinState, type StreamJoiner } from '../export/avc/stream-joiner';
import { createOutputFormat } from '../export/container-formats';
import type { DamageMode } from '../export/static-plan';
import type { DemoFrame } from '../demo/demo-frame';
import type { EvaluatedMotionFrame } from '../motion/frame-state';
import type { Project, TimelineItem } from '../project/types';
import { mediaPool } from './pool.svelte';
import { DirectPacketEncoder } from './direct-video-encoder';
import { emptySegmentTimingStats } from './export-timing-report';
import { planarByteLength, VIDEO_COLOR_SPACE } from './planar-picture';
import {
	KEY_FRAME_SECONDS,
	SPLICE_FAILED,
	type EncodedVideoSegment,
	type VideoSegment,
	type VideoSegmentSettings
} from './render-segments';
import { ENCODER_INPUT, joinedDecoderConfig } from './splice-job';
import type {
	IncrementalComposeOptions,
	IncrementalPicture,
	PictureLayer
} from './video-picture-composer';

const NAL_IDR = 5;
const DEFAULT_PARTIAL_KEYFRAME_INTERVAL = 300;
/** Above this fraction of changed 8x8 luma strips, bail out before allocating diff buffers. */
const PROBE_FAST_CHANGED_RATIO = 0.24;
/** Above this fraction of dirty MBs on the probe frame, WebCodecs full-frame encoding is cheaper. */
const PROBE_MAX_CHANGED_RATIO = 0.3;
/** Above this fraction on a single frame (e.g. page scroll), force a fresh IDR to keep motion sharp. */
const SCROLL_KEY_RATIO = 0.75;
/** If a probed segment stays heavily active for this many consecutive frames, fall back to WebCodecs. */
const PROBE_HEAVY_BAIL_STREAK = 8;
const PROBE_HEAVY_RATIO = 0.4;
const PROBE_GRID_STRIPS = 64;
const PROBE_STRIP_BYTES = 16;

function changedFingerprintStrips(a: Uint8Array, b: Uint8Array, threshold = 2): number {
	let changed = 0;
	for (let s = 0; s < PROBE_GRID_STRIPS; s++) {
		const base = s * PROBE_STRIP_BYTES;
		for (let i = 0; i < PROBE_STRIP_BYTES; i++) {
			if (Math.abs(a[base + i]! - b[base + i]!) > threshold) {
				changed++;
				break;
			}
		}
	}
	return changed;
}

/**
 * Mark each 16x16 macroblock whose Y, U, and V samples stay within `threshold` between `a` and `b`.
 * Matches `diffPlanes`'s default threshold (2) so VP9 +-1..2 codec flicker does not trigger a false
 * probe bailout on screen recordings.
 */
function unchangedMask(a: Uint8Array, b: Uint8Array, width: number, height: number, threshold = 2) {
	const mbWidth = Math.ceil(width / 16);
	const mbHeight = Math.ceil(height / 16);
	const unchanged = new Uint8Array(mbWidth * mbHeight);
	const cw = width >> 1;
	const ch = height >> 1;
	const uOff = width * height;
	const vOff = uOff + cw * ch;
	let changedCount = 0;

	for (let mbY = 0; mbY < mbHeight; mbY++) {
		const y0 = mbY * 16;
		const y1 = Math.min(height, y0 + 16);
		const cy0 = mbY * 8;
		const cy1 = Math.min(ch, cy0 + 8);
		const rowBase = mbY * mbWidth;
		for (let mbX = 0; mbX < mbWidth; mbX++) {
			const x0 = mbX * 16;
			const x1 = Math.min(width, x0 + 16);
			let same = true;
			for (let y = y0; y < y1 && same; y++) {
				const off = y * width + x0;
				for (let x = 0; x < x1 - x0; x++) {
					if (Math.abs(a[off + x]! - b[off + x]!) > threshold) {
						same = false;
						break;
					}
				}
			}
			if (same) {
				const cx0 = mbX * 8;
				const cx1 = Math.min(cw, cx0 + 8);
				for (let y = cy0; y < cy1 && same; y++) {
					const offU = uOff + y * cw + cx0;
					const offV = vOff + y * cw + cx0;
					for (let x = 0; x < cx1 - cx0; x++) {
						if (
							Math.abs(a[offU + x]! - b[offU + x]!) > threshold ||
							Math.abs(a[offV + x]! - b[offV + x]!) > threshold
						) {
							same = false;
							break;
						}
					}
				}
			}
			if (same) unchanged[rowBase + mbX] = 1;
			else changedCount++;
		}
	}
	return { unchanged, changedCount };
}

/** Minimal interface implemented by `TimelineFrameRenderer` for damage-tracked segment encoding. */
export interface DamageFrameSource {
	expectUntil(frame: number): void;
	resetIncremental(): void;
	probeFingerprint?(): Uint8Array | 'untouched' | null;
	render(frame: number): Promise<OffscreenCanvas>;
	renderPicture(frame: number): Promise<VideoFrame>;
	renderIncremental(
		frame: number,
		options?: IncrementalComposeOptions
	): Promise<IncrementalPicture | null>;
	renderStaticPlanes(frame: number): Promise<Uint8Array<ArrayBuffer>>;
	renderIfChanged(
		frame: number,
		prevKey: FrameStepKey | null,
		fromMemory: boolean
	): Promise<
		| { repeated: true; key: FrameStepKey }
		| { repeated: false; key: FrameStepKey | null; picture: VideoFrame | OffscreenCanvas }
	>;
}

/** Opaque frame-equality snapshot returned by `TimelineFrameRenderer.renderIfChanged`. */
export interface FrameStepKey {
	background: string | null;
	outputEffects: TimelineItem['effects'];
	layers: Array<{
		id: string;
		source: CanvasImageSource | null;
		revision: number | undefined;
		alpha: number;
		item: TimelineItem;
		demoFrame: DemoFrame | undefined;
		motionFrame: EvaluatedMotionFrame | undefined;
		turns: number | undefined;
		solidColor: string | undefined;
		width: number | undefined;
		height: number | undefined;
		masks: PictureLayer['masks'];
	}>;
}

function isIdrPacket(packet: Uint8Array, lengthSize: number): boolean {
	for (const nal of packetNals(packet, lengthSize)) {
		const type = nalType(nal);
		if (type >= 1 && type <= NAL_IDR) return type === NAL_IDR;
	}
	return false;
}

function descriptionBytes({ description }: VideoDecoderConfig): Uint8Array | null {
	if (!description) return null;
	return ArrayBuffer.isView(description)
		? new Uint8Array(description.buffer, description.byteOffset, description.byteLength).slice()
		: new Uint8Array(description).slice();
}

function sameBytes(left: Uint8Array | null, right: Uint8Array): boolean {
	return left?.length === right.length && left.every((byte, index) => byte === right[index]);
}

export interface DamageEncoderPool {
	acquire: () => DirectPacketEncoder;
	invalidate: (encoder: DirectPacketEncoder) => void;
}

export class DamageSegmentEncoder {
	private encoder: PartialAvcEncoder | null = null;
	private encoderKeyInterval = 0;

	constructor(
		private readonly project: Project,
		private readonly settings: VideoSegmentSettings,
		private readonly joiner: StreamJoiner,
		private readonly renderer: DamageFrameSource,
		private readonly fps: number,
		private readonly encoderPool?: DamageEncoderPool
	) {}

	/**
	 * Encode `segment` using `mode`. Returns `null` when this segment should fall back cleanly to
	 * regular WebCodecs encoding (e.g. a failed runtime probe or an unsupported canvas step).
	 */
	async encode(
		segment: VideoSegment,
		mode: DamageMode,
		fromMemory: boolean,
		onFrame: () => void,
		signal?: AbortSignal
	): Promise<EncodedVideoSegment | null> {
		throwIfAborted(signal, 'Render cancelled');
		if (mode === 'repeat') {
			return this.encodeRepeat(segment, fromMemory, onFrame, signal);
		}
		if (this.settings.partialInput === undefined) return null;
		if (mode === 'static') {
			return this.encodeStatic(segment, onFrame, signal);
		}
		if (!fromMemory || this.settings.composition === 'gpu') return null;
		return this.encodePartialOrProbe(segment, mode, fromMemory, onFrame, signal);
	}

	release(): void {
		this.encoder?.release();
		this.encoder = null;
		this.encoderKeyInterval = 0;
	}

	private async ensurePartialEncoder(keyFrameIntervalFrames: number): Promise<PartialAvcEncoder> {
		if (this.encoder && this.encoderKeyInterval === keyFrameIntervalFrames) return this.encoder;
		this.release();
		const [{ loadAvcKernel }, { PartialAvcEncoder: PartialEncoder }] = await Promise.all([
			import('../export/avc/kernel/kernel'),
			import('../export/avc/partial-encoder')
		]);
		await loadAvcKernel();
		this.encoder = new PartialEncoder(
			this.joiner,
			this.settings.partialInput!,
			this.settings.width,
			this.settings.height,
			{
				bitrate: this.settings.bitrate,
				fps: this.fps,
				quality: this.settings.quality ?? 'high',
				keyFrameIntervalFrames
			}
		);
		this.encoderKeyInterval = keyFrameIntervalFrames;
		return this.encoder;
	}

	/** Static-hold encoding: render only cut/unique frames, emit all-P_SKIP for every repeat. */
	private async encodeStatic(
		segment: VideoSegment,
		onFrame: () => void,
		signal?: AbortSignal
	): Promise<EncodedVideoSegment> {
		const { firstFrame, frameCount } = segment;
		const { startFrame, width, height, burnSubtitles } = this.settings;
		const media = new Map(mediaPool.mediaList.map((entry) => [entry.id, entry]));
		const { analyzeTimelineStatics } = await import('../export/static-plan');
		const analysis = analyzeTimelineStatics({
			project: this.project,
			media,
			startFrame: startFrame + firstFrame,
			totalFrames: frameCount,
			width,
			height,
			burnSubtitles
		});
		const keyInterval = Math.max(Math.round(this.fps * 5), 150);
		const encoder = await this.ensurePartialEncoder(keyInterval);
		const state = createJoinState(segment.joinIndex ?? segment.index);
		const packets: EncodedVideoSegment['packets'] = [];
		const { repeats } = analysis;

		this.renderer.resetIncremental();
		this.renderer.expectUntil(startFrame + firstFrame + frameCount - 1);

		let codedFrames = 0;
		let composeMs = 0;
		let encodeMs = 0;
		for (let offset = 0; offset < frameCount; offset++) {
			throwIfAborted(signal, 'Render cancelled');
			let res: PartialEncodeResult;
			if (offset > 0 && repeats[offset] === 1) {
				const tEnc = performance.now();
				res = encoder.encodeSkipFrame(state);
				encodeMs += performance.now() - tEnc;
			} else {
				const tCompose = performance.now();
				const planes = await this.renderer.renderStaticPlanes(startFrame + firstFrame + offset);
				composeMs += performance.now() - tCompose;
				const tEnc = performance.now();
				res = encoder.encodeKeyFrame(planes, state);
				encodeMs += performance.now() - tEnc;
				codedFrames++;
			}
			packets.push({
				data: new Uint8Array(res.packet),
				type: res.type,
				timestamp: (firstFrame + offset) / this.fps,
				duration: 1 / this.fps
			});
			onFrame();
		}

		const timing = emptySegmentTimingStats();
		timing.staticFrames = frameCount;
		timing.decodeAndComposeMs = composeMs;
		timing.encodeSubmitMs = encodeMs;

		return {
			index: segment.index,
			encodedFrames: codedFrames,
			joined: true,
			decoderConfig: joinedDecoderConfig(this.joiner),
			packets,
			timing
		};
	}

	/** Partial-frame or runtime-probed damage encoding via incremental planar compositing. */
	private async encodePartialOrProbe(
		segment: VideoSegment,
		mode: 'partial' | 'probe',
		fromMemory: boolean,
		onFrame: () => void,
		signal?: AbortSignal
	): Promise<EncodedVideoSegment | null> {
		const { firstFrame, frameCount } = segment;
		const { startFrame } = this.settings;
		this.renderer.resetIncremental();
		this.renderer.expectUntil(startFrame + firstFrame + frameCount - 1);

		const keyInterval = Math.max(DEFAULT_PARTIAL_KEYFRAME_INTERVAL, Math.round(this.fps * 10));
		const packets: EncodedVideoSegment['packets'] = [];
		const state = createJoinState(segment.joinIndex ?? segment.index);
		const canHandOff = typeof VideoFrame !== 'undefined' && typeof VideoEncoder !== 'undefined';
		let startOffset = 0;
		let codedFrames = 0;
		let partialFrames = 0;
		let composeMs = 0;
		let encodeMs = 0;
		let encoder!: PartialAvcEncoder;

		if (mode === 'probe') {
			let fastProbed = false;
			if (fromMemory && canHandOff && frameCount >= 2 && this.renderer.probeFingerprint) {
				throwIfAborted(signal, 'Render cancelled');
				const t0 = performance.now();
				const vf0 = await this.renderer.renderPicture(startFrame + firstFrame);
				composeMs += performance.now() - t0;
				const fp0 = this.renderer.probeFingerprint();
				if (fp0 === null) {
					return this.finishWithWebCodecs(
						segment,
						packets,
						0,
						0,
						composeMs,
						encodeMs,
						state,
						0,
						[vf0],
						fromMemory,
						onFrame,
						signal
					);
				}
				if (fp0 === 'untouched') {
					vf0.close();
				} else {
					if (signal?.aborted) {
						vf0.close();
						throwIfAborted(signal, 'Render cancelled');
					}
					const t1 = performance.now();
					const vf1 = await this.renderer.renderPicture(startFrame + firstFrame + 1);
					composeMs += performance.now() - t1;
					const fp1 = this.renderer.probeFingerprint();
					if (
						!(fp1 instanceof Uint8Array) ||
						changedFingerprintStrips(fp0, fp1) > PROBE_GRID_STRIPS * PROBE_FAST_CHANGED_RATIO
					) {
						return this.finishWithWebCodecs(
							segment,
							packets,
							0,
							0,
							composeMs,
							encodeMs,
							state,
							0,
							[vf0, vf1],
							fromMemory,
							onFrame,
							signal
						);
					}
					const expectedBytes = planarByteLength(this.settings.width, this.settings.height);
					if (vf0.format !== 'I420' || vf0.allocationSize() !== expectedBytes) {
						return this.finishWithWebCodecs(
							segment,
							packets,
							0,
							0,
							composeMs,
							encodeMs,
							state,
							0,
							[vf0, vf1],
							fromMemory,
							onFrame,
							signal
						);
					}
					const frame0Bytes = new Uint8Array(expectedBytes);
					try {
						await vf0.copyTo(frame0Bytes);
					} finally {
						vf0.close();
						vf1.close();
					}
					throwIfAborted(signal, 'Render cancelled');
					const tInc = performance.now();
					const inc1 = await this.renderer.renderIncremental(startFrame + firstFrame + 1);
					composeMs += performance.now() - tInc;
					if (!inc1) {
						return this.finishWithWebCodecs(
							segment,
							packets,
							0,
							0,
							composeMs,
							encodeMs,
							state,
							0,
							[frame0Bytes],
							fromMemory,
							onFrame,
							signal
						);
					}
					const { unchanged, changedCount } = unchangedMask(
						frame0Bytes,
						inc1.planes,
						this.settings.width,
						this.settings.height
					);
					if (changedCount > inc1.mbCount * PROBE_MAX_CHANGED_RATIO) {
						return this.finishWithWebCodecs(
							segment,
							packets,
							0,
							0,
							composeMs,
							encodeMs,
							state,
							0,
							[frame0Bytes, inc1.planes],
							fromMemory,
							onFrame,
							signal
						);
					}
					encoder = await this.ensurePartialEncoder(keyInterval);
					const tEnc = performance.now();
					const res0 = encoder.encodeKeyFrame(frame0Bytes, state);
					packets.push({
						data: new Uint8Array(res0.packet),
						type: res0.type,
						timestamp: firstFrame / this.fps,
						duration: 1 / this.fps
					});
					codedFrames++;
					partialFrames++;
					onFrame();

					const res1 =
						changedCount === 0
							? encoder.encodeSkipFrame(state)
							: encoder.encodeDeltaFrame(inc1.planes, { unchanged }, state);
					encodeMs += performance.now() - tEnc;
					if (res1.codedMacroblocks > 0) codedFrames++;
					partialFrames++;
					packets.push({
						data: new Uint8Array(res1.packet),
						type: res1.type,
						timestamp: (firstFrame + 1) / this.fps,
						duration: 1 / this.fps
					});
					onFrame();
					startOffset = 2;
					fastProbed = true;
				}
			}

			if (!fastProbed) {
				throwIfAborted(signal, 'Render cancelled');
				const t0 = performance.now();
				const inc0 = await this.renderer.renderIncremental(startFrame + firstFrame);
				composeMs += performance.now() - t0;
				if (!inc0) return null;
				if (frameCount === 1) {
					encoder = await this.ensurePartialEncoder(keyInterval);
					const tEnc = performance.now();
					const res0 = encoder.encodeKeyFrame(inc0.planes, state);
					encodeMs += performance.now() - tEnc;
					packets.push({
						data: new Uint8Array(res0.packet),
						type: res0.type,
						timestamp: firstFrame / this.fps,
						duration: 1 / this.fps
					});
					onFrame();
					const timing = emptySegmentTimingStats();
					timing.partialFrames = 1;
					timing.decodeAndComposeMs = composeMs;
					timing.encodeSubmitMs = encodeMs;
					return {
						index: segment.index,
						encodedFrames: 1,
						joined: true,
						decoderConfig: joinedDecoderConfig(this.joiner),
						packets,
						timing
					};
				}
				// Hold frame 0 bytes while probing frame 1 so passing probes avoid re-composing frame 0.
				const frame0Copy = inc0.planes.slice();
				throwIfAborted(signal, 'Render cancelled');
				const t1 = performance.now();
				const inc1 = await this.renderer.renderIncremental(startFrame + firstFrame + 1);
				composeMs += performance.now() - t1;
				if (!inc1) {
					if (canHandOff) {
						return this.finishWithWebCodecs(
							segment,
							packets,
							0,
							0,
							composeMs,
							encodeMs,
							state,
							0,
							[frame0Copy],
							fromMemory,
							onFrame,
							signal
						);
					}
					return null;
				}
				if (inc1.changedCount > inc1.mbCount * PROBE_MAX_CHANGED_RATIO) {
					if (canHandOff) {
						return this.finishWithWebCodecs(
							segment,
							packets,
							0,
							0,
							composeMs,
							encodeMs,
							state,
							0,
							[frame0Copy, inc1.planes],
							fromMemory,
							onFrame,
							signal
						);
					}
					return null;
				}
				encoder = await this.ensurePartialEncoder(keyInterval);
				const tEnc = performance.now();
				const res0 = encoder.encodeKeyFrame(frame0Copy, state);
				packets.push({
					data: new Uint8Array(res0.packet),
					type: res0.type,
					timestamp: firstFrame / this.fps,
					duration: 1 / this.fps
				});
				codedFrames++;
				partialFrames++;
				onFrame();

				const res1 =
					inc1.changedCount === 0
						? encoder.encodeSkipFrame(state)
						: encoder.encodeDeltaFrame(inc1.planes, { unchanged: inc1.unchanged }, state);
				encodeMs += performance.now() - tEnc;
				if (res1.codedMacroblocks > 0) codedFrames++;
				partialFrames++;
				packets.push({
					data: new Uint8Array(res1.packet),
					type: res1.type,
					timestamp: (firstFrame + 1) / this.fps,
					duration: 1 / this.fps
				});
				onFrame();
				startOffset = 2;
			}
		} else {
			encoder = await this.ensurePartialEncoder(keyInterval);
		}

		let heavyStreak = 0;
		for (let offset = startOffset; offset < frameCount; offset++) {
			throwIfAborted(signal, 'Render cancelled');
			const tCompose = performance.now();
			const inc = await this.renderer.renderIncremental(startFrame + firstFrame + offset);
			composeMs += performance.now() - tCompose;
			if (!inc) {
				if (offset > 0 && canHandOff) {
					return this.finishWithWebCodecs(
						segment,
						packets,
						codedFrames,
						partialFrames,
						composeMs,
						encodeMs,
						state,
						offset,
						[],
						fromMemory,
						onFrame,
						signal
					);
				}
				return null;
			}

			let res: PartialEncodeResult;
			const tEnc = performance.now();
			if (offset === 0) {
				res = encoder.encodeKeyFrame(inc.planes, state);
				codedFrames++;
			} else if (inc.changedCount === 0) {
				heavyStreak = 0;
				if (!encoder.hasCachedKey && encoder.gopPosition >= encoder.keyFrameIntervalFrames) {
					res = encoder.encodeKeyFrame(inc.planes, state);
					codedFrames++;
				} else {
					res = encoder.encodeSkipFrame(state);
				}
			} else {
				const ratio = inc.changedCount / inc.mbCount;
				if (ratio > PROBE_HEAVY_RATIO) {
					heavyStreak++;
					if (mode === 'probe' && heavyStreak >= PROBE_HEAVY_BAIL_STREAK) {
						if (canHandOff) {
							return this.finishWithWebCodecs(
								segment,
								packets,
								codedFrames,
								partialFrames,
								composeMs,
								encodeMs,
								state,
								offset,
								[inc.planes],
								fromMemory,
								onFrame,
								signal
							);
						}
						return null;
					}
				} else {
					heavyStreak = 0;
				}
				const forceKey =
					ratio > SCROLL_KEY_RATIO && encoder.gopPosition >= Math.round(this.fps * 2);
				res = encoder.encodeDeltaFrame(inc.planes, { unchanged: inc.unchanged }, state, forceKey);
				if (res.codedMacroblocks > 0) codedFrames++;
			}
			encodeMs += performance.now() - tEnc;
			partialFrames++;
			packets.push({
				data: new Uint8Array(res.packet),
				type: res.type,
				timestamp: (firstFrame + offset) / this.fps,
				duration: 1 / this.fps
			});
			onFrame();
		}

		const timing = emptySegmentTimingStats();
		timing.partialFrames = partialFrames;
		timing.decodeAndComposeMs = composeMs;
		timing.encodeSubmitMs = encodeMs;

		return {
			index: segment.index,
			encodedFrames: codedFrames,
			joined: true,
			decoderConfig: joinedDecoderConfig(this.joiner),
			packets,
			timing
		};
	}

	/**
	 * Hand off the remainder of a probed segment to WebCodecs without discarding already-decoded
	 * frames or forcing decoders to seek backward.
	 */
	private async finishWithWebCodecs(
		segment: VideoSegment,
		prefixPackets: EncodedVideoSegment['packets'],
		prefixCodedFrames: number,
		prefixPartialFrames: number,
		prefixComposeMs: number,
		prefixEncodeMs: number,
		state: JoinState,
		resumeOffset: number,
		prefetched: readonly (VideoFrame | Uint8Array<ArrayBuffer>)[],
		fromMemory: boolean,
		onFrame: () => void,
		signal?: AbortSignal
	): Promise<EncodedVideoSegment | null> {
		this.release();
		this.renderer.resetIncremental();
		const { fps, settings } = this;
		const { firstFrame, frameCount } = segment;
		const { width, height, startFrame } = settings;
		const start = KEY_FRAME_SECONDS;
		let webPackets: EncodedVideoSegment['packets'] = [];
		let decoderConfig: VideoDecoderConfig | undefined;
		let timing = emptySegmentTimingStats();
		let consumedPrefetched = 0;

		const closeRemainingPrefetched = (): void => {
			for (let i = consumedPrefetched; i < prefetched.length; i++) {
				const item = prefetched[i]!;
				if (item instanceof VideoFrame) item.close();
			}
		};

		if (settings.encoderConfig && typeof VideoEncoder !== 'undefined') {
			const pooled = this.encoderPool !== undefined;
			const isHardware =
				settings.hardwareEncode === true ||
				settings.encoderConfig.hardwareAcceleration === 'prefer-hardware';
			const encoder = this.encoderPool
				? this.encoderPool.acquire()
				: new DirectPacketEncoder(settings.encoderConfig, {
						fps,
						keyFrameSeconds: KEY_FRAME_SECONDS,
						maxInFlight: settings.maxInFlight,
						isHardware
					});
			try {
				this.renderer.expectUntil(startFrame + firstFrame + frameCount - 1);
				encoder.beginSegment(firstFrame + resumeOffset);
				let composeMs = 0;
				const frameKind = fromMemory ? 'memory' : 'gpu';
				for (let i = 0; i < prefetched.length; i++) {
					throwIfAborted(signal, 'Render cancelled');
					const item = prefetched[i]!;
					const frame =
						item instanceof VideoFrame
							? item
							: new VideoFrame(item, {
									format: 'I420',
									codedWidth: width,
									codedHeight: height,
									timestamp: 0,
									colorSpace: VIDEO_COLOR_SPACE
								});
					consumedPrefetched = i + 1;
					try {
						await encoder.addSegmentFrame(frame, i, i === 0, frameKind);
					} finally {
						frame.close();
					}
					onFrame();
				}
				for (let offset = resumeOffset + prefetched.length; offset < frameCount; offset++) {
					throwIfAborted(signal, 'Render cancelled');
					const tCompose = performance.now();
					const picture = fromMemory
						? await this.renderer.renderPicture(startFrame + firstFrame + offset)
						: await this.renderer.render(startFrame + firstFrame + offset);
					composeMs += performance.now() - tCompose;
					try {
						await encoder.addSegmentFrame(
							picture,
							offset - resumeOffset,
							offset === resumeOffset,
							frameKind
						);
					} finally {
						if (picture instanceof VideoFrame) picture.close();
					}
					onFrame();
				}
				throwIfAborted(signal, 'Render cancelled');
				const finished = await encoder.flushSegment(composeMs);
				decoderConfig = finished.decoderConfig;
				webPackets = finished.packets;
				timing = finished.stats;
				if (!pooled) encoder.close();
			} catch (error) {
				closeRemainingPrefetched();
				if (this.encoderPool) this.encoderPool.invalidate(encoder);
				else encoder.close();
				throw error;
			}
		} else {
			let composeMs = 0;
			const output = new Output({
				format: createOutputFormat(settings.format),
				target: new NullTarget()
			});
			const source = new VideoSampleSource({
				codec: settings.codec,
				bitrate: settings.bitrate,
				keyFrameInterval: KEY_FRAME_SECONDS,
				latencyMode: 'quality',
				onEncodedPacket: (packet, meta) => {
					decoderConfig ??= meta?.decoderConfig;
					const frame = Math.round((packet.timestamp - start) * fps);
					if (frame < 0) return;
					webPackets.push({
						data: packet.data.slice(),
						type: packet.type,
						timestamp: (firstFrame + resumeOffset + frame) / fps,
						duration: packet.duration
					});
				}
			});
			output.addVideoTrack(source, { frameRate: fps });
			await output.start();

			try {
				this.renderer.expectUntil(startFrame + firstFrame + frameCount - 1);
				for (let i = 0; i < prefetched.length; i++) {
					throwIfAborted(signal, 'Render cancelled');
					const item = prefetched[i]!;
					const frame =
						item instanceof VideoFrame
							? item
							: new VideoFrame(item, {
									format: 'I420',
									codedWidth: width,
									codedHeight: height,
									timestamp: 0,
									colorSpace: VIDEO_COLOR_SPACE
								});
					consumedPrefetched = i + 1;
					const sample = new VideoSample(frame, {
						timestamp: start + i / fps,
						duration: 1 / fps
					});
					try {
						await source.add(sample);
					} finally {
						sample.close();
					}
					onFrame();
				}
				for (let offset = resumeOffset + prefetched.length; offset < frameCount; offset++) {
					throwIfAborted(signal, 'Render cancelled');
					const tCompose = performance.now();
					const picture = fromMemory
						? await this.renderer.renderPicture(startFrame + firstFrame + offset)
						: await this.renderer.render(startFrame + firstFrame + offset);
					composeMs += performance.now() - tCompose;
					const sample = new VideoSample(picture, {
						timestamp: start + (offset - resumeOffset) / fps,
						duration: 1 / fps
					});
					try {
						await source.add(sample);
					} finally {
						sample.close();
					}
					onFrame();
				}
				throwIfAborted(signal, 'Render cancelled');
				await output.finalize();
			} catch (error) {
				closeRemainingPrefetched();
				await output.cancel().catch(() => undefined);
				throw error;
			}
			timing.decodeAndComposeMs = composeMs;
			if (settings.hardwareEncode) timing.hwEncodedFrames = webPackets.length;
			else timing.swEncodedFrames = webPackets.length;
		}

		timing.partialFrames += prefixPartialFrames;
		timing.decodeAndComposeMs += prefixComposeMs;
		timing.encodeSubmitMs += prefixEncodeMs;

		if (!decoderConfig) return null;
		// When the entire segment went through WebCodecs and the caller defers joining for caching,
		// return the raw packets untouched so the piece store can cache and join them once.
		if (settings.deferJoin && resumeOffset === 0 && prefixPackets.length === 0) {
			return {
				index: segment.index,
				encodedFrames: webPackets.length,
				decoderConfig,
				packets: webPackets,
				timing
			};
		}
		if (!sameBytes(descriptionBytes(decoderConfig), settings.join![ENCODER_INPUT]!)) {
			throw new Error(`${SPLICE_FAILED}encoder-settings-differ`);
		}
		for (const packet of webPackets) {
			prefixPackets.push({
				...packet,
				data: new Uint8Array(this.joiner.rewritePacket(packet.data, ENCODER_INPUT, state))
			});
		}
		return {
			index: segment.index,
			encodedFrames: prefixCodedFrames + webPackets.length,
			joined: true,
			decoderConfig: joinedDecoderConfig(this.joiner),
			packets: prefixPackets,
			timing
		};
	}

	/**
	 * Sub-fps repeat skipping (`fps30in60`, slow motion, hardware-encoder repeats): encodes only
	 * unique frames through WebCodecs and inserts all-P_SKIP pictures for repeated frames.
	 */
	private async encodeRepeat(
		segment: VideoSegment,
		fromMemory: boolean,
		onFrame: () => void,
		signal?: AbortSignal
	): Promise<EncodedVideoSegment | null> {
		this.release();
		const encoderInput = this.joiner.inputs[ENCODER_INPUT];
		if (!encoderInput) return null;
		for (const sps of encoderInput.sps.values()) {
			if ((sps.maxReorderFrames ?? 0) > 0) return null;
		}
		const encPpsId = encoderInput.pps.keys().next().value;
		if (encPpsId === undefined) return null;

		const { fps, settings } = this;
		const { firstFrame, frameCount } = segment;
		const start = KEY_FRAME_SECONDS;
		let webPackets: Array<{
			data: Uint8Array<ArrayBuffer>;
			type: 'key' | 'delta';
			timestamp: number;
		}> = [];
		let decoderConfig: VideoDecoderConfig | undefined;
		let timing = emptySegmentTimingStats();

		const isSkip = new Uint8Array(frameCount);
		const uniqueOffsets: number[] = [];
		let repeatedFrames = 0;
		let prevKey: FrameStepKey | null = null;
		if (settings.encoderConfig && typeof VideoEncoder !== 'undefined') {
			const pooled = this.encoderPool !== undefined;
			const isHardware =
				settings.hardwareEncode === true ||
				settings.encoderConfig.hardwareAcceleration === 'prefer-hardware';
			const encoder = this.encoderPool
				? this.encoderPool.acquire()
				: new DirectPacketEncoder(settings.encoderConfig, {
						fps,
						keyFrameSeconds: KEY_FRAME_SECONDS,
						maxInFlight: settings.maxInFlight,
						isHardware
					});
			try {
				this.renderer.expectUntil(settings.startFrame + firstFrame + frameCount - 1);
				encoder.beginSegment(firstFrame);
				let composeMs = 0;
				let submittedAny = false;
				const frameKind = fromMemory ? 'memory' : 'gpu';
				for (let offset = -(segment.warmUpFrames ?? 0); offset < frameCount; offset++) {
					throwIfAborted(signal, 'Render cancelled');
					// Output frame 0 must never be skipped so the segment always starts on a fresh IDR.
					const tCompose = performance.now();
					const step = await this.renderer.renderIfChanged(
						settings.startFrame + firstFrame + offset,
						offset === 0 ? null : prevKey,
						fromMemory
					);
					composeMs += performance.now() - tCompose;
					if (step.repeated) {
						if (offset >= 0) {
							isSkip[offset] = 1;
							repeatedFrames++;
							onFrame();
						}
						continue;
					}
					prevKey = step.key;
					try {
						await encoder.addSegmentFrame(step.picture, offset, !submittedAny, frameKind);
						submittedAny = true;
					} finally {
						if (step.picture instanceof VideoFrame) step.picture.close();
					}
					if (offset >= 0) {
						uniqueOffsets.push(offset);
						onFrame();
					}
				}
				throwIfAborted(signal, 'Render cancelled');
				const finished = await encoder.flushSegment(composeMs);
				decoderConfig = finished.decoderConfig;
				webPackets = finished.packets;
				timing = finished.stats;
				if (!pooled) encoder.close();
			} catch (error) {
				if (this.encoderPool) this.encoderPool.invalidate(encoder);
				else encoder.close();
				throw error;
			}
		} else {
			let composeMs = 0;
			const output = new Output({
				format: createOutputFormat(settings.format),
				target: new NullTarget()
			});
			const source = new VideoSampleSource({
				codec: settings.codec,
				bitrate: settings.bitrate,
				keyFrameInterval: KEY_FRAME_SECONDS,
				latencyMode: 'quality',
				onEncodedPacket: (packet, meta) => {
					decoderConfig ??= meta?.decoderConfig;
					const frame = Math.round((packet.timestamp - start) * fps);
					if (frame < 0) return;
					webPackets.push({
						data: packet.data.slice(),
						type: packet.type,
						timestamp: packet.timestamp
					});
				}
			});
			output.addVideoTrack(source, { frameRate: fps });
			await output.start();

			try {
				this.renderer.expectUntil(settings.startFrame + firstFrame + frameCount - 1);
				for (let offset = -(segment.warmUpFrames ?? 0); offset < frameCount; offset++) {
					throwIfAborted(signal, 'Render cancelled');
					// Output frame 0 must never be skipped so the segment always starts on a fresh IDR.
					const tCompose = performance.now();
					const step = await this.renderer.renderIfChanged(
						settings.startFrame + firstFrame + offset,
						offset === 0 ? null : prevKey,
						fromMemory
					);
					composeMs += performance.now() - tCompose;
					if (step.repeated) {
						if (offset >= 0) {
							isSkip[offset] = 1;
							repeatedFrames++;
							onFrame();
						}
						continue;
					}
					prevKey = step.key;
					const sample = new VideoSample(step.picture, {
						timestamp: start + offset / fps,
						duration: 1 / fps
					});
					try {
						await source.add(sample);
					} finally {
						sample.close();
					}
					if (offset >= 0) {
						uniqueOffsets.push(offset);
						onFrame();
					}
				}
				throwIfAborted(signal, 'Render cancelled');
				await output.finalize();
			} catch (error) {
				await output.cancel().catch(() => undefined);
				throw error;
			}
			timing.decodeAndComposeMs = composeMs;
			if (settings.hardwareEncode) timing.hwEncodedFrames = uniqueOffsets.length;
			else timing.swEncodedFrames = uniqueOffsets.length;
		}

		timing.repeatedFrames = repeatedFrames;

		if (!decoderConfig) return null;
		if (!sameBytes(descriptionBytes(decoderConfig), settings.join![ENCODER_INPUT]!)) {
			throw new Error(`${SPLICE_FAILED}encoder-settings-differ`);
		}
		if (webPackets.length !== uniqueOffsets.length || webPackets.length === 0) return null;
		if (!isIdrPacket(webPackets[0]!.data, encoderInput.lengthSize)) return null;
		for (let i = 1; i < webPackets.length; i++) {
			if (webPackets[i]!.timestamp < webPackets[i - 1]!.timestamp) return null;
		}

		const state = createJoinState(segment.joinIndex ?? segment.index);
		const packets: EncodedVideoSegment['packets'] = [];
		let w = 0;
		let pocBase = 0;
		try {
			for (let offset = 0; offset < frameCount; offset++) {
				if (isSkip[offset] === 0) {
					const pkt = webPackets[w++]!;
					if (isIdrPacket(pkt.data, encoderInput.lengthSize)) pocBase = offset;
					const rewritten = this.joiner.rewritePacket(
						pkt.data,
						ENCODER_INPUT,
						state,
						(offset - pocBase) * 2
					);
					packets.push({
						data: new Uint8Array(rewritten),
						type: pkt.type,
						timestamp: (firstFrame + offset) / fps,
						duration: 1 / fps
					});
				} else {
					const skipData = this.joiner.writeSkipPicture(
						ENCODER_INPUT,
						state,
						encPpsId,
						(offset - pocBase) * 2,
						[],
						0
					);
					packets.push({
						data: new Uint8Array(skipData),
						type: 'delta',
						timestamp: (firstFrame + offset) / fps,
						duration: 1 / fps
					});
				}
			}
		} catch {
			return null;
		}

		return {
			index: segment.index,
			encodedFrames: uniqueOffsets.length,
			joined: true,
			decoderConfig: joinedDecoderConfig(this.joiner),
			packets,
			timing
		};
	}
}
