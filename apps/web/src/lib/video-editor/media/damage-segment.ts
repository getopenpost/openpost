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
import { NullTarget, Output, VideoSample, VideoSampleSource } from 'mediabunny';
import { nalType, packetNals } from '../export/avc/bits';
import { loadAvcKernel } from '../export/avc/kernel/kernel';
import {
	PARTIAL_KEYFRAME_INTERVAL,
	PartialAvcEncoder,
	type PartialEncodeResult
} from '../export/avc/partial-encoder';
import { createJoinState, type JoinState, type StreamJoiner } from '../export/avc/stream-joiner';
import { createOutputFormat } from '../export/container-formats';
import { analyzeTimelineStatics, type DamageMode } from '../export/static-plan';
import type { Project } from '../project/types';
import { mediaPool } from './pool.svelte';
import { DirectPacketEncoder } from './direct-video-encoder';
import { VIDEO_COLOR_SPACE } from './planar-picture';
import {
	KEY_FRAME_SECONDS,
	SPLICE_FAILED,
	type EncodedVideoSegment,
	type VideoSegment,
	type VideoSegmentSettings
} from './render-segments';
import { ENCODER_INPUT, joinedDecoderConfig } from './splice-job';
import type { IncrementalComposeOptions, IncrementalPicture } from './video-picture-composer';

const NAL_IDR = 5;
/** Above this fraction of dirty MBs on the probe frame, WebCodecs full-frame encoding is cheaper. */
const PROBE_MAX_CHANGED_RATIO = 0.45;
/** Above this fraction on a single frame (e.g. page scroll), force a fresh IDR to keep motion sharp. */
const SCROLL_KEY_RATIO = 0.75;
/** If a probed segment stays heavily active for this many consecutive frames, fall back to WebCodecs. */
const PROBE_HEAVY_BAIL_STREAK = 15;
const PROBE_HEAVY_RATIO = 0.55;

/** Minimal interface implemented by `TimelineFrameRenderer` for damage-tracked segment encoding. */
export interface DamageFrameSource {
	expectUntil(frame: number): void;
	resetIncremental(): void;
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
	outputEffectsKey: string;
	layers: Array<{
		id: string;
		source: CanvasImageSource | null;
		revision: number | undefined;
		alpha: number;
		propsKey: string;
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

export class DamageSegmentEncoder {
	private encoder: PartialAvcEncoder | null = null;
	private encoderKeyInterval = 0;

	constructor(
		private readonly project: Project,
		private readonly settings: VideoSegmentSettings,
		private readonly joiner: StreamJoiner,
		private readonly renderer: DamageFrameSource,
		private readonly fps: number
	) {}

	/**
	 * Encode `segment` using `mode`. Returns `null` when this segment should fall back cleanly to
	 * regular WebCodecs encoding (e.g. a failed runtime probe or an unsupported canvas step).
	 */
	async encode(
		segment: VideoSegment,
		mode: DamageMode,
		fromMemory: boolean,
		onFrame: () => void
	): Promise<EncodedVideoSegment | null> {
		if (mode === 'repeat') {
			return this.encodeRepeat(segment, fromMemory, onFrame);
		}
		if (this.settings.partialInput === undefined) return null;
		if (mode === 'static') {
			return this.encodeStatic(segment, onFrame);
		}
		return this.encodePartialOrProbe(segment, mode, fromMemory, onFrame);
	}

	release(): void {
		this.encoder?.release();
		this.encoder = null;
		this.encoderKeyInterval = 0;
	}

	private async ensurePartialEncoder(keyFrameIntervalFrames: number): Promise<PartialAvcEncoder> {
		if (this.encoder && this.encoderKeyInterval === keyFrameIntervalFrames) return this.encoder;
		this.release();
		await loadAvcKernel();
		this.encoder = new PartialAvcEncoder(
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
		onFrame: () => void
	): Promise<EncodedVideoSegment> {
		const { firstFrame, frameCount } = segment;
		const { startFrame, width, height, burnSubtitles } = this.settings;
		const media = new Map(mediaPool.mediaList.map((entry) => [entry.id, entry]));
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
		const state = createJoinState(segment.index);
		const packets: EncodedVideoSegment['packets'] = [];
		const { repeats } = analysis;

		this.renderer.resetIncremental();
		this.renderer.expectUntil(startFrame + firstFrame + frameCount - 1);

		let codedFrames = 0;
		for (let offset = 0; offset < frameCount; offset++) {
			let res: PartialEncodeResult;
			if (offset > 0 && repeats[offset] === 1) {
				res = encoder.encodeSkipFrame(state);
			} else {
				const planes = await this.renderer.renderStaticPlanes(startFrame + firstFrame + offset);
				res = encoder.encodeKeyFrame(planes, state);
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

		return {
			index: segment.index,
			encodedFrames: codedFrames,
			decoderConfig: joinedDecoderConfig(this.joiner),
			packets
		};
	}

	/** Partial-frame or runtime-probed damage encoding via incremental planar compositing. */
	private async encodePartialOrProbe(
		segment: VideoSegment,
		mode: 'partial' | 'probe',
		fromMemory: boolean,
		onFrame: () => void
	): Promise<EncodedVideoSegment | null> {
		const { firstFrame, frameCount } = segment;
		const { startFrame } = this.settings;
		this.renderer.resetIncremental();
		this.renderer.expectUntil(startFrame + firstFrame + frameCount - 1);

		const keyInterval = Math.max(PARTIAL_KEYFRAME_INTERVAL, Math.round(this.fps * 10));
		const packets: EncodedVideoSegment['packets'] = [];
		const state = createJoinState(segment.index);
		const canHandOff = typeof VideoFrame !== 'undefined' && typeof VideoEncoder !== 'undefined';
		let startOffset = 0;
		let codedFrames = 0;
		let encoder: PartialAvcEncoder;

		if (mode === 'probe') {
			const inc0 = await this.renderer.renderIncremental(startFrame + firstFrame);
			if (!inc0) return null;
			if (frameCount === 1) {
				encoder = await this.ensurePartialEncoder(keyInterval);
				const res0 = encoder.encodeKeyFrame(inc0.planes, state);
				packets.push({
					data: new Uint8Array(res0.packet),
					type: res0.type,
					timestamp: firstFrame / this.fps,
					duration: 1 / this.fps
				});
				onFrame();
				return {
					index: segment.index,
					encodedFrames: 1,
					decoderConfig: joinedDecoderConfig(this.joiner),
					packets
				};
			}
			// Hold frame 0 bytes while probing frame 1 so passing probes avoid re-composing frame 0.
			const frame0Copy = inc0.planes.slice();
			const inc1 = await this.renderer.renderIncremental(startFrame + firstFrame + 1);
			if (!inc1) {
				if (canHandOff) {
					return this.finishWithWebCodecs(
						segment,
						packets,
						0,
						state,
						0,
						[frame0Copy],
						fromMemory,
						onFrame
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
						state,
						0,
						[frame0Copy, inc1.planes.slice()],
						fromMemory,
						onFrame
					);
				}
				return null;
			}
			encoder = await this.ensurePartialEncoder(keyInterval);
			const res0 = encoder.encodeKeyFrame(frame0Copy, state);
			packets.push({
				data: new Uint8Array(res0.packet),
				type: res0.type,
				timestamp: firstFrame / this.fps,
				duration: 1 / this.fps
			});
			codedFrames++;
			onFrame();

			const res1 =
				inc1.changedCount === 0
					? encoder.encodeSkipFrame(state)
					: encoder.encodeDeltaFrame(inc1.planes, { unchanged: inc1.unchanged }, state);
			if (res1.codedMacroblocks > 0) codedFrames++;
			packets.push({
				data: new Uint8Array(res1.packet),
				type: res1.type,
				timestamp: (firstFrame + 1) / this.fps,
				duration: 1 / this.fps
			});
			onFrame();
			startOffset = 2;
		} else {
			encoder = await this.ensurePartialEncoder(keyInterval);
		}

		let heavyStreak = 0;
		for (let offset = startOffset; offset < frameCount; offset++) {
			const inc = await this.renderer.renderIncremental(startFrame + firstFrame + offset);
			if (!inc) {
				if (offset > 0 && canHandOff) {
					return this.finishWithWebCodecs(
						segment,
						packets,
						codedFrames,
						state,
						offset,
						[],
						fromMemory,
						onFrame
					);
				}
				return null;
			}

			let res: PartialEncodeResult;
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
								state,
								offset,
								[inc.planes.slice()],
								fromMemory,
								onFrame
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
			packets.push({
				data: new Uint8Array(res.packet),
				type: res.type,
				timestamp: (firstFrame + offset) / this.fps,
				duration: 1 / this.fps
			});
			onFrame();
		}

		return {
			index: segment.index,
			encodedFrames: codedFrames,
			decoderConfig: joinedDecoderConfig(this.joiner),
			packets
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
		state: JoinState,
		resumeOffset: number,
		prefetchedPlanes: readonly Uint8Array<ArrayBuffer>[],
		fromMemory: boolean,
		onFrame: () => void
	): Promise<EncodedVideoSegment | null> {
		this.release();
		this.renderer.resetIncremental();
		const { fps, settings } = this;
		const { firstFrame, frameCount } = segment;
		const { width, height, startFrame } = settings;
		const start = KEY_FRAME_SECONDS;
		let webPackets: EncodedVideoSegment['packets'] = [];
		let decoderConfig: VideoDecoderConfig | undefined;

		if (settings.encoderConfig && typeof VideoEncoder !== 'undefined') {
			const encoder = new DirectPacketEncoder(settings.encoderConfig, {
				fps,
				keyFrameSeconds: KEY_FRAME_SECONDS,
				startSeconds: start,
				firstFrame: firstFrame + resumeOffset
			});
			try {
				this.renderer.expectUntil(startFrame + firstFrame + frameCount - 1);
				for (let i = 0; i < prefetchedPlanes.length; i++) {
					const frame = new VideoFrame(prefetchedPlanes[i]!, {
						format: 'I420',
						codedWidth: width,
						codedHeight: height,
						timestamp: 0,
						colorSpace: VIDEO_COLOR_SPACE
					});
					try {
						await encoder.add(frame, start + i / fps);
					} finally {
						frame.close();
					}
					onFrame();
				}
				for (let offset = resumeOffset + prefetchedPlanes.length; offset < frameCount; offset++) {
					const picture = fromMemory
						? await this.renderer.renderPicture(startFrame + firstFrame + offset)
						: await this.renderer.render(startFrame + firstFrame + offset);
					try {
						await encoder.add(picture, start + (offset - resumeOffset) / fps);
					} finally {
						if (picture instanceof VideoFrame) picture.close();
					}
					onFrame();
				}
				const finished = await encoder.finish();
				decoderConfig = finished.decoderConfig;
				webPackets = finished.packets;
			} catch (error) {
				encoder.close();
				throw error;
			}
		} else {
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
				for (let i = 0; i < prefetchedPlanes.length; i++) {
					const frame = new VideoFrame(prefetchedPlanes[i]!, {
						format: 'I420',
						codedWidth: width,
						codedHeight: height,
						timestamp: 0,
						colorSpace: VIDEO_COLOR_SPACE
					});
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
				for (let offset = resumeOffset + prefetchedPlanes.length; offset < frameCount; offset++) {
					const picture = fromMemory
						? await this.renderer.renderPicture(startFrame + firstFrame + offset)
						: await this.renderer.render(startFrame + firstFrame + offset);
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
				await output.finalize();
			} catch (error) {
				await output.cancel().catch(() => undefined);
				throw error;
			}
		}

		if (!decoderConfig) return null;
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
			decoderConfig: joinedDecoderConfig(this.joiner),
			packets: prefixPackets
		};
	}

	/**
	 * Sub-fps repeat skipping (`fps30in60`, slow motion, hardware-encoder repeats): encodes only
	 * unique frames through WebCodecs and inserts all-P_SKIP pictures for repeated frames.
	 */
	private async encodeRepeat(
		segment: VideoSegment,
		fromMemory: boolean,
		onFrame: () => void
	): Promise<EncodedVideoSegment | null> {
		this.release();
		const encoderInput = this.joiner.inputs[ENCODER_INPUT];
		if (!encoderInput) return null;
		for (const sps of encoderInput.sps.values()) {
			if (sps.maxReorderFrames > 0) return null;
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

		const isSkip = new Uint8Array(frameCount);
		const uniqueOffsets: number[] = [];
		let prevKey: FrameStepKey | null = null;
		if (settings.encoderConfig && typeof VideoEncoder !== 'undefined') {
			const encoder = new DirectPacketEncoder(settings.encoderConfig, {
				fps,
				keyFrameSeconds: KEY_FRAME_SECONDS,
				startSeconds: start,
				firstFrame
			});
			try {
				this.renderer.expectUntil(settings.startFrame + firstFrame + frameCount - 1);
				for (let offset = -(segment.warmUpFrames ?? 0); offset < frameCount; offset++) {
					// Output frame 0 must never be skipped so the segment always starts on a fresh IDR.
					const step = await this.renderer.renderIfChanged(
						settings.startFrame + firstFrame + offset,
						offset === 0 ? null : prevKey,
						fromMemory
					);
					if (step.repeated) {
						if (offset >= 0) {
							isSkip[offset] = 1;
							onFrame();
						}
						continue;
					}
					prevKey = step.key;
					try {
						await encoder.add(step.picture, start + offset / fps);
					} finally {
						if (step.picture instanceof VideoFrame) step.picture.close();
					}
					if (offset >= 0) {
						uniqueOffsets.push(offset);
						onFrame();
					}
				}
				const finished = await encoder.finish();
				decoderConfig = finished.decoderConfig;
				webPackets = finished.packets;
			} catch (error) {
				encoder.close();
				throw error;
			}
		} else {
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
					// Output frame 0 must never be skipped so the segment always starts on a fresh IDR.
					const step = await this.renderer.renderIfChanged(
						settings.startFrame + firstFrame + offset,
						offset === 0 ? null : prevKey,
						fromMemory
					);
					if (step.repeated) {
						if (offset >= 0) {
							isSkip[offset] = 1;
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
				await output.finalize();
			} catch (error) {
				await output.cancel().catch(() => undefined);
				throw error;
			}
		}

		if (!decoderConfig) return null;
		if (!sameBytes(descriptionBytes(decoderConfig), settings.join![ENCODER_INPUT]!)) {
			throw new Error(`${SPLICE_FAILED}encoder-settings-differ`);
		}
		if (webPackets.length !== uniqueOffsets.length || webPackets.length === 0) return null;
		if (!isIdrPacket(webPackets[0]!.data, encoderInput.lengthSize)) return null;
		for (let i = 1; i < webPackets.length; i++) {
			if (webPackets[i]!.timestamp < webPackets[i - 1]!.timestamp) return null;
		}

		const state = createJoinState(segment.index);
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
			decoderConfig: joinedDecoderConfig(this.joiner),
			packets
		};
	}
}
