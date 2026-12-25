/** Copies one stretch of a clip into the export, with what is on top put into its pictures. */
import { throwIfAborted } from '@openpost/editor-shared/abort';
import { EncodedPacketSink, type EncodedPacket, type InputVideoTrack } from 'mediabunny';
import { nalType, packetNals } from '../export/avc/bits';
import { GopSplicer, type SplicePicture } from '../export/avc/gop-splicer';
import { releasePlanes } from '../export/avc/picture';
import {
	decodeSmartHead,
	encodeSmartBoundaryFrames,
	encodeSourceIdr,
	type CodedPacket
} from '../export/avc/smart-head';
import {
	createJoinState,
	StreamJoinError,
	type JoinState,
	type StreamJoiner
} from '../export/avc/stream-joiner';
import { ToneTranscoder } from '../export/avc/tone-transcoder';
import { spliceFadeTransition } from '../export/avc/transition-splicer';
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

export class SegmentSplicer {
	/** It holds a group of decoded pictures, so only the one in use is kept. */
	private current: { key: string; splicer: GroupSplicer } | null = null;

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
		const state = createJoinState(segment.index);
		if (stretch.fade) {
			throwIfAborted(signal, 'Render cancelled');
			const packets = await spliceFadeTransition(
				joiner,
				(mediaId) => this.reader.videoTrack(mediaId),
				stretch.fade,
				segment.firstFrame,
				fps,
				state,
				onFrame
			);
			return {
				index: segment.index,
				encodedFrames: 0,
				decoderConfig: joinedDecoderConfig(joiner),
				packets
			};
		}
		const splicer = this.splicerFor(stretch);
		const packets: EncodedVideoSegment['packets'] = [];
		let frame = segment.firstFrame;
		for await (const { group, coded } of this.readGroups(stretch)) {
			throwIfAborted(signal, 'Render cancelled');
			let spliced: Uint8Array[];
			let pictures: SplicePicture[] = [];
			let outputFrames: number[];
			let allKey = false;
			if (group.smartBoundary) {
				const patchesByFrame = await this.collectPatches(group, stretch, frame, signal);
				throwIfAborted(signal, 'Render cancelled');
				spliced = encodeSmartBoundaryFrames(
					joiner,
					stretch.input,
					coded,
					group.smartBoundary.targetTimes,
					patchesByFrame,
					state
				);
				outputFrames = group.smartBoundary.targetTimes.map((_, i) => i);
				pictures = patchesByFrame.map((patches) => ({
					packet: null,
					grayscale: false,
					patches
				}));
				allKey = true;
			} else if (group.smartHead) {
				const patchesByFrame = await this.collectPatches(group, stretch, frame, signal);
				throwIfAborted(signal, 'Render cancelled');
				const head = decodeSmartHead(joiner, stretch.input, coded, group.start);
				try {
					const idr = encodeSourceIdr(
						head.planes,
						head.sps,
						head.pps,
						head.header,
						joiner.inputs[stretch.input]!.lengthSize
					);
					const arrangedSynth = arrangeGroupPictures(
						group.advances,
						[{ data: idr, timestamp: head.timestamp }, ...head.tailPackets],
						patchesByFrame
					);
					pictures = arrangedSynth.pictures;
					outputFrames = arrangedSynth.outputFrames;
					spliced = splicer.splice(pictures, state);
				} finally {
					releasePlanes(head.planes);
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
					type: allKey || index === 0 ? 'key' : 'delta',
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
			encodedFrames: 0,
			decoderConfig: joinedDecoderConfig(joiner),
			packets
		};
	}

	/** Give back the memory for decoded pictures. The next segment takes it again. */
	release(): void {
		this.current?.splicer.release();
		this.current = null;
	}

	/** The one place that decides how the pictures of a stretch are changed. */
	private splicerFor({ input, tone }: SpliceStretch): GroupSplicer {
		const key = JSON.stringify([input, tone]);
		if (this.current?.key !== key) {
			this.release();
			const splicer = tone
				? new ToneTranscoder(this.joiner, input, tone)
				: new GopSplicer(this.joiner, input);
			this.current = { key, splicer };
		}
		return this.current.splicer;
	}

	/** The coded pictures each group shows. Those after its last shown one are left behind. */
	private async *readGroups({
		mediaId,
		input,
		groups
	}: SpliceStretch): AsyncGenerator<{ group: SpliceGroup; coded: CodedPacket[] }> {
		const track = await this.reader.videoTrack(mediaId);
		if (!track) throw new StreamJoinError('The source has no video.');
		const sink = new EncodedPacketSink(track);
		const { lengthSize } = this.joiner.inputs[input]!;
		const keyOf = (g: SpliceGroup): number =>
			g.smartBoundary?.keyStart ?? g.smartHead?.keyStart ?? g.start;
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
				} else if ((group.smartHead || group.smartBoundary) && isIdr(packet, lengthSize)) {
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
				if (group.smartBoundary) {
					const targets = group.smartBoundary.targetTimes;
					if (targets.some((t) => Math.abs(t - packet.timestamp) <= TIME_TOLERANCE)) keptCount++;
					if (keptCount < targets.length) continue;
				} else {
					const wanted = group.advances.filter(Boolean).length;
					if (!group.smartHead || packet.timestamp >= group.start - TIME_TOLERANCE) keptCount++;
					if (keptCount < wanted) continue;
				}
				yield { group, coded };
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
