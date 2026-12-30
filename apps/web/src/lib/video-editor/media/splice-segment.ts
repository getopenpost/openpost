/** Copies one stretch of a clip into the export, with what is on top put into its pictures. */
import { isAbortError, throwIfAborted } from '@openpost/editor-shared/abort';
import { EncodedPacketSink, type EncodedPacket, type InputVideoTrack } from 'mediabunny';
import { nalType, packetNals } from '../export/avc/bits';
import { GopSplicer, type SplicePicture } from '../export/avc/gop-splicer';
import { createPlanes, releasePlanes, type Planes } from '../export/avc/picture';
import {
	buildSmartHeadBridgePackets,
	decodeBridgePlanesInWasm,
	planSmartHeadBridge,
	type CodedPacket,
	type SmartHeadBridgePlan
} from '../export/avc/smart-head';
import {
	createJoinState,
	StreamJoinError,
	type JoinState,
	type StreamJoiner
} from '../export/avc/stream-joiner';
import type { SequenceParameters } from '../export/avc/stream-types';
import { ToneTranscoder } from '../export/avc/tone-transcoder';
import type { SpliceGroup, SpliceStretch } from '../export/splice-plan';
import type { PicturePatch } from './planar-picture';
import { joinedDecoderConfig } from './splice-job';
import type { EncodedVideoSegment, VideoSegment } from './render-segments';

/** Where the pictures and what covers them come from. */
export interface SpliceSourceReader {
	videoTrack(mediaId: string): Promise<InputVideoTrack | null>;
	/** What is above a clip in a timeline frame, or null when it has to be drawn. */
	coverPatches(frame: number, clipId: string): Promise<PicturePatch[] | null>;
	/** Takes back patches that are not used any more. */
	recyclePatches(patches: Iterable<PicturePatch>): void;
}

const NAL_IDR = 5;
const TIME_TOLERANCE = 1e-6;
/** Covers of one group wait in memory together. Large ones that keep changing are rendered. */
const MAX_GROUP_PATCH_BYTES = 128 * 1024 * 1024;

function patchBytes({ luma, lumaAlpha, u, v, chromaAlpha }: PicturePatch): number {
	return [luma, lumaAlpha, u, v, chromaAlpha].reduce(
		(total, { byteLength }) => total + byteLength,
		0
	);
}

/** Changes the pictures of one group. Gives one packet for each. */
interface GroupSplicer {
	splice(pictures: readonly SplicePicture[], state: JoinState): Uint8Array[];
	/** Give back its memory, which is not garbage collected. */
	release(): void;
}

interface BridgeDecoderSlot {
	key: string;
	decoder: VideoDecoder;
	onFrame: ((frame: VideoFrame) => void) | null;
	onError: ((error: DOMException) => void) | null;
}

function copyPlaneWithCrop(
	src: Uint8Array,
	srcOffset: number,
	srcW: number,
	srcH: number,
	dst: Uint8Array,
	dstW: number,
	dstH: number,
	cropLeft: number,
	cropTop: number
): void {
	if (cropLeft === 0 && cropTop === 0 && srcW === dstW) {
		const activeBytes = srcW * srcH;
		dst.set(src.subarray(srcOffset, srcOffset + activeBytes), 0);
		if (srcH < dstH) {
			const lastRow = src.subarray(srcOffset + (srcH - 1) * srcW, srcOffset + activeBytes);
			for (let y = srcH; y < dstH; y++) dst.set(lastRow, y * dstW);
		}
		return;
	}
	const cropRightStart = cropLeft + srcW;
	for (let y = 0; y < srcH; y++) {
		const srcRowStart = srcOffset + y * srcW;
		const dstRowStart = (cropTop + y) * dstW;
		const row = src.subarray(srcRowStart, srcRowStart + srcW);
		dst.set(row, dstRowStart + cropLeft);
		if (cropLeft > 0) dst.fill(row[0]!, dstRowStart, dstRowStart + cropLeft);
		if (cropRightStart < dstW) {
			dst.fill(row[srcW - 1]!, dstRowStart + cropRightStart, dstRowStart + dstW);
		}
	}
	if (cropTop > 0) {
		const firstRow = dst.subarray(cropTop * dstW, (cropTop + 1) * dstW);
		for (let y = 0; y < cropTop; y++) dst.set(firstRow, y * dstW);
	}
	const bottomStart = cropTop + srcH;
	if (bottomStart < dstH) {
		const lastRow = dst.subarray((bottomStart - 1) * dstW, bottomStart * dstW);
		for (let y = bottomStart; y < dstH; y++) dst.set(lastRow, y * dstW);
	}
}

export class SegmentSplicer {
	/** It holds a group of decoded pictures, so only the one in use is kept. */
	private current: { key: string; splicer: GroupSplicer } | null = null;
	private bridgeDecoder: BridgeDecoderSlot | null = null;
	private readonly decoderConfigs = new Map<string, Promise<VideoDecoderConfig | null>>();
	private copyScratch: Uint8Array<ArrayBuffer> | null = null;

	constructor(
		private readonly joiner: StreamJoiner,
		private readonly reader: SpliceSourceReader,
		private readonly fps: number,
		/** Timeline frame of output frame 0. */
		private readonly startFrame: number
	) {}

	/** When it throws, the segment can still be rendered. */
	async splice(
		segment: VideoSegment,
		stretch: SpliceStretch,
		onFrame: () => void,
		signal?: AbortSignal
	): Promise<EncodedVideoSegment> {
		const { joiner, fps } = this;
		const splicer = this.splicerFor(stretch);
		const state = createJoinState(segment.joinIndex ?? segment.index);
		const packets: EncodedVideoSegment['packets'] = [];
		let frame = segment.firstFrame;
		let encodedFrames = 0;
		for await (const { group, coded, track } of this.readGroups(stretch)) {
			throwIfAborted(signal, 'Render cancelled');
			let spliced: Uint8Array[];
			let pictures: SplicePicture[] = [];
			let outputFrames: number[];
			if (group.smartHead || group.smartTail) {
				const patchesByFrame = await this.collectPatches(group, stretch, frame, signal);
				throwIfAborted(signal, 'Render cancelled');
				const plan = planSmartHeadBridge(joiner, stretch.input, coded, group.start, {
					endTime: group.smartTail?.endTime
				});
				const planesByIdx = await this.decodeBridgePlanes(
					stretch.mediaId,
					track,
					stretch.input,
					coded,
					plan,
					signal
				);
				try {
					const synthPackets = buildSmartHeadBridgePackets(plan, planesByIdx);
					const arrangedSynth = arrangeGroupPictures(group.advances, synthPackets, patchesByFrame);
					pictures = arrangedSynth.pictures;
					outputFrames = arrangedSynth.outputFrames;
					spliced = splicer.splice(pictures, state);
					encodedFrames += plan.intraCount;
				} finally {
					for (const planes of planesByIdx.values()) releasePlanes(planes);
				}
			} else {
				const arranged = await this.pictures(group, coded, stretch, frame, signal);
				throwIfAborted(signal, 'Render cancelled');
				pictures = arranged.pictures;
				outputFrames = arranged.outputFrames;
				spliced = splicer.splice(pictures, state);
			}
			for (let index = 0; index < spliced.length; index++) {
				packets.push({
					// Packets move to the page whole, so each needs its own buffer.
					data: new Uint8Array(spliced[index]!),
					type: index === 0 ? 'key' : 'delta',
					timestamp: (frame + outputFrames[index]!) / fps,
					duration: 1 / fps
				});
				onFrame();
			}
			frame += group.advances.length;
			this.reader.recyclePatches(new Set(pictures.flatMap(({ patches }) => patches)));
		}
		return {
			index: segment.index,
			encodedFrames,
			joined: true,
			decoderConfig: joinedDecoderConfig(joiner),
			packets
		};
	}

	/** Give back the memory for decoded pictures. The next segment takes it again. */
	release(): void {
		this.current?.splicer.release();
		this.current = null;
		this.closeBridgeDecoder();
		this.copyScratch = null;
		this.decoderConfigs.clear();
	}

	private closeBridgeDecoder(): void {
		if (!this.bridgeDecoder) return;
		this.bridgeDecoder.onFrame = null;
		this.bridgeDecoder.onError = null;
		try {
			if (this.bridgeDecoder.decoder.state !== 'closed') {
				this.bridgeDecoder.decoder.close();
			}
		} catch {
			// Ignore close errors on an already errored decoder.
		}
		this.bridgeDecoder = null;
	}

	private decoderConfigFor(
		mediaId: string,
		track: InputVideoTrack
	): Promise<VideoDecoderConfig | null> {
		let pending = this.decoderConfigs.get(mediaId);
		if (!pending) {
			pending = track.getDecoderConfig().catch(() => null);
			this.decoderConfigs.set(mediaId, pending);
		}
		return pending;
	}

	private acquireBridgeDecoder(mediaId: string, config: VideoDecoderConfig): BridgeDecoderSlot {
		if (
			this.bridgeDecoder &&
			this.bridgeDecoder.key === mediaId &&
			this.bridgeDecoder.decoder.state === 'configured'
		) {
			return this.bridgeDecoder;
		}
		this.closeBridgeDecoder();
		const slot: BridgeDecoderSlot = {
			key: mediaId,
			onFrame: null,
			onError: null,
			decoder: new VideoDecoder({
				output: (frame) => {
					if (slot.onFrame) slot.onFrame(frame);
					else frame.close();
				},
				error: (error) => {
					slot.onError?.(error);
				}
			})
		};
		slot.decoder.configure({
			...config,
			hardwareAcceleration: 'prefer-software'
		});
		this.bridgeDecoder = slot;
		return slot;
	}

	private async copyFrameToPlanes(frame: VideoFrame, sps: SequenceParameters): Promise<Planes> {
		if (frame.format !== 'I420') {
			throw new StreamJoinError(`Smart head decoder returned unsupported format ${frame.format}.`);
		}
		const codedW = sps.mbWidth * 16;
		const codedH = sps.mbHeight * 16;
		const visibleW = codedW - sps.crop.left - sps.crop.right;
		const visibleH = codedH - sps.crop.top - sps.crop.bottom;
		const fx = frame.visibleRect?.x ?? 0;
		const fy = frame.visibleRect?.y ?? 0;
		const fw = frame.visibleRect?.width ?? frame.codedWidth;
		const fh = frame.visibleRect?.height ?? frame.codedHeight;
		if (fw !== visibleW || fh !== visibleH || (visibleW & 1) !== 0 || (visibleH & 1) !== 0) {
			throw new StreamJoinError('Smart head decoded frame size does not match SPS dimensions.');
		}
		const cw = visibleW >> 1;
		const ch = visibleH >> 1;
		const yBytes = visibleW * visibleH;
		const uvBytes = cw * ch;
		const totalBytes = yBytes + uvBytes * 2;
		if (!this.copyScratch || this.copyScratch.byteLength < totalBytes) {
			this.copyScratch = new Uint8Array(new ArrayBuffer(totalBytes));
		}
		const scratch = this.copyScratch;
		await frame.copyTo(scratch.subarray(0, totalBytes), {
			rect: { x: fx, y: fy, width: visibleW, height: visibleH },
			layout: [
				{ offset: 0, stride: visibleW },
				{ offset: yBytes, stride: cw },
				{ offset: yBytes + uvBytes, stride: cw }
			]
		});
		const planes = createPlanes(sps.mbWidth, sps.mbHeight);
		try {
			copyPlaneWithCrop(
				scratch,
				0,
				visibleW,
				visibleH,
				planes.y,
				codedW,
				codedH,
				sps.crop.left,
				sps.crop.top
			);
			copyPlaneWithCrop(
				scratch,
				yBytes,
				cw,
				ch,
				planes.u,
				codedW >> 1,
				codedH >> 1,
				sps.crop.left >> 1,
				sps.crop.top >> 1
			);
			copyPlaneWithCrop(
				scratch,
				yBytes + uvBytes,
				cw,
				ch,
				planes.v,
				codedW >> 1,
				codedH >> 1,
				sps.crop.left >> 1,
				sps.crop.top >> 1
			);
			return planes;
		} catch (error) {
			releasePlanes(planes);
			throw error;
		}
	}

	private async decodeBridgePlanesWithWebCodecs(
		mediaId: string,
		track: InputVideoTrack,
		coded: readonly CodedPacket[],
		plan: SmartHeadBridgePlan,
		signal?: AbortSignal
	): Promise<Map<number, Planes>> {
		const config = await this.decoderConfigFor(mediaId, track);
		if (!config) throw new StreamJoinError('Source track has no decoder configuration.');
		const slot = this.acquireBridgeDecoder(mediaId, config);
		const wanted = new Set(plan.encodeSourceIndices);
		const captured = new Map<number, VideoFrame>();
		let decodeError: DOMException | null = null;
		slot.onFrame = (frame) => {
			const srcIdx = frame.timestamp;
			if (!wanted.has(srcIdx) || captured.has(srcIdx)) {
				frame.close();
				return;
			}
			captured.set(srcIdx, frame);
		};
		slot.onError = (error) => {
			decodeError ??= error;
		};
		const planesByIdx = new Map<number, Planes>();
		try {
			for (let k = 0; k < plan.decodeFeedIndices.length; k++) {
				throwIfAborted(signal, 'Render cancelled');
				if (decodeError) throw decodeError;
				const srcIdx = plan.decodeFeedIndices[k]!;
				slot.decoder.decode(
					new EncodedVideoChunk({
						type: k === 0 ? 'key' : 'delta',
						timestamp: srcIdx,
						data: coded[srcIdx]!.data
					})
				);
			}
			await slot.decoder.flush();
			throwIfAborted(signal, 'Render cancelled');
			if (decodeError) throw decodeError;
			if (captured.size !== wanted.size) {
				throw new StreamJoinError('Smart head decoder did not emit all bridge pictures.');
			}
			for (const srcIdx of plan.encodeSourceIndices) {
				throwIfAborted(signal, 'Render cancelled');
				const vf = captured.get(srcIdx)!;
				captured.delete(srcIdx);
				try {
					planesByIdx.set(srcIdx, await this.copyFrameToPlanes(vf, plan.sps));
				} finally {
					vf.close();
				}
			}
			return planesByIdx;
		} catch (error) {
			for (const planes of planesByIdx.values()) releasePlanes(planes);
			this.closeBridgeDecoder();
			if (isAbortError(error)) throw error;
			if (error instanceof StreamJoinError) throw error;
			throw new StreamJoinError(
				`Smart head decode failed: ${error instanceof Error ? error.message : String(error)}`
			);
		} finally {
			slot.onFrame = null;
			slot.onError = null;
			for (const vf of captured.values()) vf.close();
			captured.clear();
		}
	}

	private async decodeBridgePlanes(
		mediaId: string,
		track: InputVideoTrack,
		input: number,
		coded: readonly CodedPacket[],
		plan: SmartHeadBridgePlan,
		signal?: AbortSignal
	): Promise<Map<number, Planes>> {
		if (plan.encodeSourceIndices.length === 0) return new Map();
		if (typeof VideoDecoder !== 'undefined') {
			return this.decodeBridgePlanesWithWebCodecs(mediaId, track, coded, plan, signal);
		}
		return decodeBridgePlanesInWasm(this.joiner, input, coded, plan);
	}

	/** The one place that decides how the pictures of a stretch are changed. */
	private splicerFor({ input, tone }: SpliceStretch): GroupSplicer {
		const key = JSON.stringify([input, tone]);
		if (this.current?.key !== key) {
			this.current?.splicer.release();
			this.current = null;
			const splicer = tone
				? new ToneTranscoder(this.joiner, input, tone)
				: new GopSplicer(this.joiner, input);
			this.current = { key, splicer };
		}
		return this.current.splicer;
	}

	/** The coded pictures each group shows. Those after its last shown one are left behind. */
	private async *readGroups({ mediaId, input, groups }: SpliceStretch): AsyncGenerator<{
		group: SpliceGroup;
		coded: CodedPacket[];
		track: InputVideoTrack;
	}> {
		const track = await this.reader.videoTrack(mediaId);
		if (!track) throw new StreamJoinError('The source has no video.');
		const sink = new EncodedPacketSink(track);
		const { lengthSize } = this.joiner.inputs[input]!;
		const keyOf = (g: SpliceGroup): number => g.smartHead?.keyStart ?? g.start;
		let index = 0;
		while (index < groups.length) {
			const startKey = keyOf(groups[index]!);
			const first = await sink.getKeyPacket(startKey + TIME_TOLERANCE);
			if (!first) throw new StreamJoinError('The source has no key frame here.');
			let coded: CodedPacket[] = [];
			let keptCount = 0;
			let reseek = false;
			for await (const packet of sink.packets(first)) {
				const group = groups[index]!;
				const keyTime = keyOf(group);
				if (coded.length === 0) {
					if (packet.timestamp < keyTime - TIME_TOLERANCE) continue;
					const starts = Math.abs(packet.timestamp - keyTime) <= TIME_TOLERANCE;
					if (!starts || !isIdr(packet, lengthSize))
						throw new StreamJoinError('A group does not start with an IDR picture.');
				} else if ((group.smartHead || group.smartTail) && isIdr(packet, lengthSize)) {
					throw new StreamJoinError(
						'Smart head group hit the next IDR before collecting all frames.'
					);
				}
				if (
					group.dropTimes &&
					group.dropTimes.some((t) => Math.abs(t - packet.timestamp) <= TIME_TOLERANCE)
				) {
					if (!isNonRef(packet, lengthSize)) {
						throw new StreamJoinError('Cannot drop a reference picture.');
					}
					continue;
				}
				coded.push(packet);
				const wanted = group.advances.filter(Boolean).length;
				const inRange =
					(!group.smartHead || packet.timestamp >= group.start - TIME_TOLERANCE) &&
					(!group.smartTail || packet.timestamp <= group.smartTail.endTime + TIME_TOLERANCE);
				if (inRange) keptCount++;
				if (keptCount < wanted) continue;
				yield { group, coded, track };
				coded = [];
				keptCount = 0;
				index++;
				if (index === groups.length) return;
				const nextKey = keyOf(groups[index]!);
				if (nextKey <= packet.timestamp + TIME_TOLERANCE) {
					reseek = true;
					break;
				}
			}
			if (!reseek) throw new StreamJoinError('The source ends too early.');
		}
	}

	private async collectPatches(
		group: SpliceGroup,
		stretch: SpliceStretch,
		firstFrame: number,
		signal?: AbortSignal
	): Promise<PicturePatch[][]> {
		const patchesByFrame: PicturePatch[][] = [];
		const seen = new Set<PicturePatch>();
		let bytes = 0;
		for (let offset = 0; offset < group.advances.length; offset++) {
			throwIfAborted(signal, 'Render cancelled');
			const frame = this.startFrame + firstFrame + offset;
			const patches = await this.reader.coverPatches(frame, stretch.itemId);
			if (!patches) throw new StreamJoinError('Something on top has to be drawn.');
			for (const patch of patches) {
				if (seen.has(patch)) continue;
				seen.add(patch);
				bytes += patchBytes(patch);
			}
			if (bytes > MAX_GROUP_PATCH_BYTES) throw new StreamJoinError('Too much changes on top.');
			patchesByFrame.push(patches);
		}
		return patchesByFrame;
	}

	private async pictures(
		group: SpliceGroup,
		coded: readonly CodedPacket[],
		stretch: SpliceStretch,
		firstFrame: number,
		signal?: AbortSignal
	): Promise<ArrangedGroupPictures> {
		const patchesByFrame = await this.collectPatches(group, stretch, firstFrame, signal);
		return arrangeGroupPictures(group.advances, coded, patchesByFrame);
	}
}

export interface ArrangedGroupPictures {
	pictures: SplicePicture[];
	outputFrames: number[];
}

/**
 * Pair coded packets (in decode order) with display-order `advances` and place repeated pictures
 * at the earliest decode position after every picture shown before them.
 */
export function arrangeGroupPictures(
	advances: readonly boolean[],
	coded: ReadonlyArray<{ data: Uint8Array; timestamp: number }>,
	patchesByFrame: readonly PicturePatch[][]
): ArrangedGroupPictures {
	const count = coded.length;
	const displayToDecode = Array.from({ length: count }, (_, index) => index).sort(
		(left, right) => coded[left]!.timestamp - coded[right]!.timestamp || left - right
	);
	const outputFrameOfDecode = new Int32Array(count).fill(-1);
	const repeatFramesOfDecode: number[][] = Array.from({ length: count }, () => []);
	let display = -1;
	for (let offset = 0; offset < advances.length; offset++) {
		if (advances[offset]) {
			display++;
			if (display >= count) throw new StreamJoinError('The group ran out of coded pictures.');
			outputFrameOfDecode[displayToDecode[display]!] = offset;
		} else {
			if (display < 0) throw new StreamJoinError('There is no picture to repeat.');
			repeatFramesOfDecode[displayToDecode[display]!]!.push(offset);
		}
	}
	if (display + 1 !== count) throw new StreamJoinError('Unused coded pictures in the group.');

	// Place each repeat right after the latest decode index among pictures shown at or before it,
	// so it adds zero reorder delay and lands immediately after its target in display order.
	const repeatsAfter: Array<Array<{ targetDecode: number; outputFrame: number }>> = Array.from(
		{ length: count },
		() => []
	);
	let maxDecode = -1;
	for (let d = 0; d < count; d++) {
		const decode = displayToDecode[d]!;
		if (decode > maxDecode) maxDecode = decode;
		for (const outputFrame of repeatFramesOfDecode[decode]!) {
			repeatsAfter[maxDecode]!.push({ targetDecode: decode, outputFrame });
		}
	}

	const pictures: SplicePicture[] = [];
	const outputFrames: number[] = [];
	const outIdxOfDecode = new Int32Array(count);
	for (let p = 0; p < count; p++) {
		const offset = outputFrameOfDecode[p]!;
		outIdxOfDecode[p] = pictures.length;
		pictures.push({
			packet: coded[p]!.data,
			displayOrder: offset,
			grayscale: false,
			patches: patchesByFrame[offset]!
		});
		outputFrames.push(offset);
		for (const { targetDecode, outputFrame } of repeatsAfter[p]!) {
			pictures.push({
				packet: null,
				repeatOf: outIdxOfDecode[targetDecode]!,
				displayOrder: outputFrame,
				grayscale: false,
				patches: patchesByFrame[outputFrame]!
			});
			outputFrames.push(outputFrame);
		}
	}
	return { pictures, outputFrames };
}

function isIdr({ data }: EncodedPacket, lengthSize: number): boolean {
	for (const nal of packetNals(data, lengthSize)) {
		const type = nalType(nal);
		if (type >= 1 && type <= NAL_IDR) return type === NAL_IDR;
	}
	return false;
}

function isNonRef({ data }: EncodedPacket, lengthSize: number): boolean {
	for (const nal of packetNals(data, lengthSize)) {
		const type = nalType(nal);
		if (type >= 1 && type <= NAL_IDR) return ((nal[0]! >> 5) & 3) === 0;
	}
	return false;
}
