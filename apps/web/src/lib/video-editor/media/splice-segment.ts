/** Copies one stretch of a clip into the export, with what is on top put into its pictures. */
import { EncodedPacketSink, type EncodedPacket, type InputVideoTrack } from 'mediabunny';
import { nalType, packetNals } from '../export/avc/bits';
import { GopSplicer, type SplicePicture } from '../export/avc/gop-splicer';
import {
	createJoinState,
	StreamJoinError,
	type JoinState,
	type StreamJoiner
} from '../export/avc/stream-joiner';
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
		onFrame: () => void
	): Promise<EncodedVideoSegment> {
		const { joiner, fps } = this;
		const splicer = this.splicerFor(stretch);
		const state = createJoinState(segment.index);
		const packets: EncodedVideoSegment['packets'] = [];
		let frame = segment.firstFrame;
		for await (const { group, coded } of this.readGroups(stretch)) {
			const pictures = await this.pictures(group, coded, stretch, frame);
			for (const [index, data] of splicer.splice(pictures, state).entries()) {
				packets.push({
					// Packets move to the page whole, so each needs its own buffer.
					data: new Uint8Array(data),
					type: index === 0 ? 'key' : 'delta',
					timestamp: frame / fps,
					duration: 1 / fps
				});
				frame++;
				onFrame();
			}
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
	}: SpliceStretch): AsyncGenerator<{ group: SpliceGroup; coded: EncodedPacket[] }> {
		const track = await this.reader.videoTrack(mediaId);
		if (!track) throw new StreamJoinError('The source has no video.');
		const sink = new EncodedPacketSink(track);
		const first = await sink.getKeyPacket(groups[0]!.start + TIME_TOLERANCE);
		if (!first) throw new StreamJoinError('The source has no key frame here.');
		const { lengthSize } = this.joiner.inputs[input]!;
		let index = 0;
		let coded: EncodedPacket[] = [];
		for await (const packet of sink.packets(first)) {
			const group = groups[index]!;
			const wanted = group.advances.filter(Boolean).length;
			if (coded.length === 0) {
				if (packet.timestamp < group.start - TIME_TOLERANCE) continue;
				const starts = Math.abs(packet.timestamp - group.start) <= TIME_TOLERANCE;
				if (!starts || !isIdr(packet, lengthSize))
					throw new StreamJoinError('A group does not start with an IDR picture.');
			}
			coded.push(packet);
			if (coded.length < wanted) continue;
			yield { group, coded };
			coded = [];
			index++;
			if (index === groups.length) return;
		}
		throw new StreamJoinError('The source ends too early.');
	}

	private async pictures(
		group: SpliceGroup,
		coded: readonly EncodedPacket[],
		stretch: SpliceStretch,
		firstFrame: number
	): Promise<SplicePicture[]> {
		const pictures: SplicePicture[] = [];
		const seen = new Set<PicturePatch>();
		let bytes = 0;
		let next = 0;
		for (const [index, advances] of group.advances.entries()) {
			const frame = this.startFrame + firstFrame + index;
			const patches = await this.reader.coverPatches(frame, stretch.itemId);
			if (!patches) throw new StreamJoinError('Something on top has to be drawn.');
			for (const patch of patches) {
				if (seen.has(patch)) continue;
				seen.add(patch);
				bytes += patchBytes(patch);
			}
			if (bytes > MAX_GROUP_PATCH_BYTES) throw new StreamJoinError('Too much changes on top.');
			pictures.push({ packet: advances ? coded[next++]!.data : null, grayscale: false, patches });
		}
		return pictures;
	}
}

function isIdr({ data }: EncodedPacket, lengthSize: number): boolean {
	for (const nal of packetNals(data, lengthSize)) {
		const type = nalType(nal);
		if (type >= 1 && type <= NAL_IDR) return type === NAL_IDR;
	}
	return false;
}
