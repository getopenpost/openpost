/**
 * Changes a group of coded pictures without encoding it again: what is drawn on top replaces the
 * macroblocks under it, black and white drops the colour, and everything else keeps its bits.
 *
 * Two versions of every picture are followed: what the source decodes to, and what a decoder will
 * make of our packets. They are the same except in the 4x4 blocks marked in `changed`. A macroblock
 * that predicts only from equal samples keeps its syntax. One that predicts from changed samples is
 * decoded and compared with the source, and encoded again when it is too far off. The comparison is
 * always with the source, so errors never add up.
 */
import type { PicturePatch } from '../../media/planar-picture';
import { nalType, packetNals, unescapeNal } from './bits.ts';
import { deblockPicture } from './deblock.ts';
import { setGrowth } from './kernel/kernel.ts';
import { releaseScratchIfIdle } from './kernel/memory.ts';
import { neighbourFlags, skipVector, vectorX, vectorY } from './motion-vectors.ts';
import { carryQp, copyMacroblocks, Frame, PlanTooSmall, Redraw } from './overlay-encoder.ts';
import { unsupportedEdit } from './parameter-sets.ts';
import { coverMacroblocks, KernelPatches } from './patch-cover.ts';
import {
	COEFS_PER_MB,
	createPlanes,
	releasePlanes,
	I_16X16,
	I_PCM,
	NZ_CB,
	NZ_CB_DC,
	NZ_LUMA_DC,
	NZ_PER_MB,
	P_16X16,
	P_8X8,
	P_SKIP,
	PictureSyntax,
	SUB_8X8,
	type Planes
} from './picture.ts';
import { reconstructSamples, setSliceBipredContext } from './reconstruct.ts';
import { ReferencePictures } from './reference-pictures.ts';
import { PicturePlan, planChanges, type ParsedPicture } from './required-macroblocks.ts';
import { hasActivePredWeights, parseSliceHeader, slicePpsId } from './slice-header.ts';
import { computeColZero, parseSliceData, ReplayLog, SliceCheckpoints } from './slice-parser.ts';
import { writeSliceData } from './slice-writer.ts';
import { StreamJoinError, type JoinState, type StreamJoiner } from './stream-joiner.ts';
import type { PictureParameters, SequenceParameters, SliceHeader } from './stream-types.ts';

export interface SplicePicture {
	/** The picture's packet as stored in the source, or null to show an earlier picture again. */
	packet: Uint8Array | null;
	/** Position in `pictures` of the source picture to repeat; defaults to the previous shown one. */
	repeatOf?: number;
	/** Expected display rank (0..pictures.length-1) within the group, when checking order. */
	displayOrder?: number;
	grayscale: boolean;
	/** Drawn on top, bottom first. The same patch object means the same pixels. */
	patches: readonly PicturePatch[];
}

/** Longer groups are decoded whole, because planning backwards keeps every parsed picture. */
const MAX_PLANNED = 64;
/** Above this union cover share, full decode beats partial-plan retries on moving/large covers. */
const MAX_PLANNED_COVER_SHARE = 0.35;
/** Macroblocks around the expected changes that are decoded too: at first, at least and at most. */
const FIRST_MARGIN = 4;
const LEAST_MARGIN = 2;
const MOST_MARGIN = 14;

function present<T>(value: T | null | undefined): T {
	if (value === null || value === undefined) throw new Error('A picture is missing.');
	return value;
}

/** True when the union of patches across the group covers at least `MAX_PLANNED_COVER_SHARE`. */
function largeCoverUnion(
	pictures: readonly SplicePicture[],
	mbWidth: number,
	mbHeight: number,
	workspace: Workspace
): boolean {
	const mbCount = mbWidth * mbHeight;
	if (mbCount === 0) return false;
	const union = workspace.coverUnion;
	const cover = workspace.redraw.cover;
	union.fill(0);
	let covered = 0;
	const threshold = Math.ceil(mbCount * MAX_PLANNED_COVER_SHARE);
	for (const { patches } of pictures) {
		if (patches.length === 0) continue;
		coverMacroblocks(patches, mbWidth, cover);
		for (let mb = 0; mb < mbCount; mb++) {
			if (cover[mb] !== 0 && union[mb] === 0) {
				union[mb] = 1;
				if (++covered >= threshold) return true;
			}
		}
	}
	return false;
}

/** Put the join back to where it was, and say why. */
function refusal(error: Error | string, state: JoinState, before: JoinState): StreamJoinError {
	Object.assign(state, before);
	if (error instanceof StreamJoinError) return error;
	const reason = error instanceof Error ? error.message : error;
	return new StreamJoinError(`The pictures cannot be changed. ${reason}`);
}

/** One slice of the source. */
interface SourceSlice {
	nal: Uint8Array;
	header: SliceHeader;
	/** List 0 as positions in the group. */
	references: number[];
	/** List 1 as positions in the group (B slices). */
	referencesL1: number[];
	/** POCs and long-term flags of L0 and L1 entries, for implicit biprediction weights. */
	refPocsL0: number[];
	refPocsL1: number[];
	refLtL0: boolean[];
	refLtL1: boolean[];
	/** Group index of `RefPicList1[0]` when B slice uses a short-term colocated picture, else -1. */
	colPicIndex: number;
}

/** What the group needs to know about a source picture before parsing its macroblocks. */
interface SourcePicture {
	slices: SourceSlice[];
	pps: PictureParameters;
	sps: SequenceParameters;
	poc: number;
}

/** A parsed source picture. The memory is used again for the next group. */
class ParsedSource implements ParsedPicture {
	readonly picture: PictureSyntax;
	readonly replay: ReplayLog;
	headers: SliceHeader[] = [];
	references: number[][] = [];
	referencesL1: number[][] = [];
	rbsps: Uint8Array[] = [];
	readonly checkpoints: SliceCheckpoints[] = [];
	pps!: PictureParameters;
	hasAllLevels = true;
	replayFrom = 0;

	constructor(mbWidth: number, mbHeight: number, initialCoefSlots = 0) {
		this.picture = new PictureSyntax(mbWidth, mbHeight, initialCoefSlots);
		this.replay = new ReplayLog(mbWidth * mbHeight, 0);
	}

	releaseTransient(): void {
		this.picture.releaseCoefs();
		this.replay.releaseEntries();
		this.rbsps = [];
	}

	parse(
		source: SourcePicture,
		replayFrom: number,
		keepLevels?: Uint8Array,
		keptCount?: number,
		srcColZero?: ReadonlyMap<number, Uint8Array>
	): void {
		const { picture, replay } = this;
		this.pps = source.pps;
		this.headers = source.slices.map((slice) => slice.header);
		this.references = source.slices.map((slice) => slice.references);
		this.referencesL1 = source.slices.map((slice) => slice.referencesL1);
		this.rbsps = source.slices.map(({ nal }) => unescapeNal(nal));
		this.hasAllLevels = keepLevels === undefined;
		this.replayFrom = replayFrom;
		let rbspBytes = 0;
		for (const rbsp of this.rbsps) rbspBytes += rbsp.length;
		picture.reset();
		// Size coefs and replay from the slice byte length before parsing so nothing moves mid-slice.
		const mbCount = picture.mbCount;
		const kept = keptCount ?? mbCount;
		if (kept > 0) {
			const keepFrac = kept / mbCount;
			const estLevels = Math.min(kept * COEFS_PER_MB, Math.ceil(rbspBytes * keepFrac * 16) + 16384);
			picture.reserveCoefLevels(Math.max(COEFS_PER_MB, estLevels));
		} else {
			picture.releaseCoefs();
		}
		const activeReplay = replayFrom < mbCount ? replay : undefined;
		if (activeReplay) {
			activeReplay.reset(replayFrom);
			const remMbs = mbCount - replayFrom;
			const frac = remMbs / mbCount;
			activeReplay.reserve(Math.ceil(rbspBytes * frac * 14) + remMbs * 4 + 8192);
		} else {
			replay.releaseEntries();
		}
		for (const [index, { header, colPicIndex }] of source.slices.entries()) {
			const rbsp = this.rbsps[index]!;
			const checkpoints = (this.checkpoints[index] ??= new SliceCheckpoints(
				picture.mbWidth,
				picture.mbHeight
			));
			checkpoints.reset();
			const colZero = colPicIndex >= 0 ? srcColZero?.get(colPicIndex) : undefined;
			const end = parseSliceData(
				rbsp,
				header,
				source.sps,
				source.pps,
				picture,
				index,
				checkpoints,
				activeReplay,
				keepLevels,
				colZero
			);
			if (end !== (source.slices[index + 1]?.header.firstMb ?? picture.mbCount))
				throw new StreamJoinError('A picture is incomplete.');
		}
		picture.trimCoefs(kept > 0 ? Math.min(28672, kept * 48) : 0);
		if (activeReplay) activeReplay.trim();
	}
}

/** Per-slot directional padding (in macroblocks) learned from previous groups. */
interface KeepReach {
	learned: boolean;
	/** Per relative frame position (0..MAX_PLANNED-1): [left, right, top, bottom] padding. */
	slots: Int16Array;
	/** Fallback padding for cold start / motion probe. */
	startL: number;
	startR: number;
	startT: number;
	startB: number;
	endL: number;
	endR: number;
	endT: number;
	endB: number;
}

/** Memory that stays between groups. */
interface Workspace {
	redraw: Redraw;
	patches: KernelPatches;
	parsed: ParsedSource[];
	/** Used by position in the group, like `parsed`. */
	plans: PicturePlan[];
	planes: Planes[];
	frames: Frame[];
	repeated: PictureSyntax;
	changed: Uint8Array;
	coverUnion: Uint8Array;
	keepLevels: Uint8Array;
	reach: KeepReach;
	skipData: Uint8Array | null;
}

export class GopSplicer {
	private workspace: Workspace | null = null;
	/** How far around the expected changes to decode. Follows what the last group needed. */
	private margin = FIRST_MARGIN;
	/** Macroblocks outside the patches that were encoded again so far. For measurements. */
	repaired = 0;
	/** Called with every followed picture before its memory is used again. For tests. */
	inspect?: (index: number, output: Planes, unknown: Uint16Array | null) => void;

	constructor(
		private readonly joiner: StreamJoiner,
		private readonly input: number
	) {}

	/**
	 * Pictures in decoding order, from an IDR picture up to where the clip leaves the group. Gives
	 * one output packet per picture. Throws StreamJoinError when the stream cannot be changed.
	 */
	splice(pictures: readonly SplicePicture[], state: JoinState): Uint8Array[] {
		const copyOnly = pictures.every(({ grayscale, patches }) => !grayscale && patches.length === 0);
		const before = { ...state };
		if (copyOnly) {
			try {
				return this.copyGroup(pictures, state);
			} catch (error) {
				throw refusal(error instanceof Error ? error : String(error), state, before);
			}
		}
		const { mbWidth, mbHeight } = this.joiner.sps;
		const workspace = (this.workspace ??= {
			redraw: new Redraw(mbWidth * mbHeight),
			patches: new KernelPatches(),
			parsed: [],
			plans: [],
			planes: [],
			frames: [],
			repeated: new PictureSyntax(mbWidth, mbHeight, 0),
			changed: new Uint8Array(mbWidth * mbHeight),
			coverUnion: new Uint8Array(mbWidth * mbHeight),
			keepLevels: new Uint8Array(mbWidth * mbHeight),
			reach: {
				learned: false,
				slots: new Int16Array(MAX_PLANNED * 4),
				startL: 16,
				startR: 16,
				startT: 16,
				startB: 16,
				endL: 10,
				endR: 10,
				endT: 10,
				endB: 10
			},
			skipData: null
		});
		const run = (margin: number | null) => {
			Object.assign(state, before);
			const group = new GroupSplice(this.joiner, this.input, workspace, pictures, state, margin);
			group.inspect = this.inspect;
			const packets = group.run();
			this.repaired += group.repaired;
			return packets;
		};
		try {
			const skipPartial = largeCoverUnion(pictures, mbWidth, mbHeight, workspace);
			while (!skipPartial && pictures.length <= MAX_PLANNED && this.margin <= MOST_MARGIN) {
				const margin = this.margin;
				workspace.redraw.margin = 0;
				try {
					const packets = run(margin);
					this.margin = Math.max(LEAST_MARGIN, margin - 1, workspace.redraw.margin + 1);
					return packets;
				} catch (error) {
					if (!(error instanceof PlanTooSmall)) throw error;
					this.margin = Math.max(margin + 3, workspace.redraw.margin + 2);
				}
			}
			this.margin = FIRST_MARGIN;
			return run(null);
		} catch (error) {
			throw refusal(error instanceof Error ? error : String(error), state, before);
		}
	}

	/** Copy a group with no overlays or tone changes, inserting bit-exact repeats when asked. */
	private copyGroup(pictures: readonly SplicePicture[], state: JoinState): Uint8Array[] {
		if (pictures.length === 0) return [];
		const hasRepeats = pictures.some(({ packet }) => packet === null);
		if (!hasRepeats) {
			const out: Uint8Array[] = [];
			const pocs: number[] = [];
			for (const [index, { packet }] of pictures.entries()) {
				const data = this.joiner.rewritePacket(present(packet), this.input, state);
				if (index > 0 && isIdrPacket(data)) {
					throw new StreamJoinError('A group must have its only IDR picture first.');
				}
				out.push(data);
				pocs.push(state.lastOutputPoc);
			}
			verifyDisplayOrder(pictures, pocs);
			return out;
		}
		return copyGroupWithRepeats(this.joiner, this.input, pictures, state);
	}

	/** Give the kernel's memory back, which nothing else does. `splice` may be called again. */
	release(): void {
		if (!this.workspace) return;
		const { parsed, planes, repeated, plans, frames, redraw, patches } = this.workspace;
		parsed.forEach(({ picture, checkpoints, replay }) => {
			picture.release();
			replay.release();
			for (const each of checkpoints) each.release();
		});
		for (const each of planes) releasePlanes(each);
		plans.forEach((each) => each.release());
		for (const each of [...frames, redraw, patches]) each.release();
		repeated.release();
		this.workspace = null;
		releaseScratchIfIdle();
	}
}

/** One call of `splice`. */
class GroupSplice {
	repaired = 0;
	inspect?: GopSplicer['inspect'];
	private readonly mbWidth: number;
	private readonly mbCount: number;
	/** By position in the group, null for repeated pictures. */
	private readonly sources: Array<SourcePicture | null> = [];
	/** The source picture that each position shows. */
	private readonly shown: number[] = [];
	/** Last position that predicts from each position. */
	private readonly lastUse: number[] = [];
	/** For a repeated reference picture, the position that took its place in the output. */
	private readonly replaced = new Map<number, number>();
	private readonly frames = new Map<number, Frame>();
	private readonly srcColZero = new Map<number, Uint8Array>();
	private readonly outColZero = new Map<number, Uint8Array>();
	private hasB = false;
	/** Whether the group has patches, so that samples matter. */
	private readonly drawn: boolean;
	private readonly planned: boolean;
	private readonly singleReference: boolean;
	private lastWasReference = true;

	/** By slice, where the current picture stops being the source's. Empty when nothing changed. */
	private firstChanged: number[] = [];
	/** First macroblock to log replay bins from, or mbCount to skip logging. */
	private replayFrom: number;
	/** Whether selective level storage is active for this planned group. */
	private selectiveLevels = false;
	/** Bounding box of all patches in the group (macroblocks). */
	private coverX0 = 0;
	private coverY0 = 0;
	private coverX1 = -1;
	private coverY1 = -1;

	constructor(
		private readonly joiner: StreamJoiner,
		private readonly input: number,
		private readonly workspace: Workspace,
		private readonly pictures: readonly SplicePicture[],
		private readonly join: JoinState,
		/** Null to decode every picture completely. */
		private readonly margin: number | null
	) {
		this.mbWidth = joiner.sps.mbWidth;
		this.mbCount = joiner.sps.mbWidth * joiner.sps.mbHeight;
		this.drawn = pictures.some((picture) => picture.patches.length > 0);
		this.planned = this.drawn && margin !== null;
		this.replayFrom = this.mbCount;
		this.readHeaders();
		this.prepareParseScope();
		this.singleReference = this.sources.every(
			(source) =>
				source === null ||
				(source.sps.maxRefFrames <= 1 &&
					source.slices.every((slice) => slice.header.numRefIdx <= 1))
		);
	}

	run(): Uint8Array[] {
		try {
			if (this.planned) {
				const count = this.pictures.length;
				// Probe the first P picture to estimate motion direction before parsing the rest.
				let probe = -1;
				if (this.selectiveLevels && !this.hasB && count > 1) {
					for (let i = 1; i < count; i++) {
						if (this.sources[i] !== null && this.sources[i]!.slices[0]!.header.type === 0) {
							probe = i;
							break;
						}
					}
				}
				if (probe >= 0) {
					const parsed = this.parse(probe);
					if (parsed) this.estimateReachFromMotion(parsed.picture, count);
				}
				for (let index = 0; index < count; index++) {
					if (index !== probe) this.parse(index);
				}
				this.makePlan(present(this.margin));
				this.ensureLevels();
			}
			return this.pictures.map((_, index) => {
				const packet = this.sources[index] === null ? this.repeat(index) : this.change(index);
				this.release(index);
				return packet;
			});
		} finally {
			this.workspace.parsed.forEach((parsed) => parsed.releaseTransient());
			this.workspace.repeated.releaseCoefs();
		}
	}

	/** Choose where to log replay bins and whether selective level storage applies. */
	private prepareParseScope(): void {
		const gray = this.pictures[0]?.grayscale ?? false;
		if (gray || !this.drawn) {
			this.replayFrom = this.mbCount;
			this.selectiveLevels = false;
			return;
		}
		const { mbWidth, mbCount } = this;
		const mbHeight = this.joiner.sps.mbHeight;
		const { cover } = this.workspace.redraw;
		const union = this.workspace.coverUnion;
		union.fill(0);
		let x0 = mbWidth;
		let y0 = mbHeight;
		let x1 = -1;
		let y1 = -1;
		for (const { patches } of this.pictures) {
			if (patches.length === 0) continue;
			coverMacroblocks(patches, mbWidth, cover);
			for (let mb = 0; mb < mbCount; mb++) {
				if (cover[mb] === 0) continue;
				union[mb] = 1;
				const x = mb % mbWidth;
				const y = (mb / mbWidth) | 0;
				if (x < x0) x0 = x;
				if (x > x1) x1 = x;
				if (y < y0) y0 = y;
				if (y > y1) y1 = y;
			}
		}
		this.coverX0 = x0;
		this.coverY0 = y0;
		this.coverX1 = x1;
		this.coverY1 = y1;
		if (x1 < 0) {
			this.replayFrom = this.mbCount;
			this.selectiveLevels = false;
			return;
		}
		const replayMargin = Math.max(6, (this.margin ?? 4) + 2);
		this.replayFrom = Math.max(0, y0 - replayMargin) * mbWidth;
		// Skip selective levels on tiny pictures where the whole picture is already small.
		this.selectiveLevels = this.planned && this.mbCount >= 512;
	}

	/** Estimate directional reach across the group from one P picture's motion percentiles. */
	private estimateReachFromMotion(picture: PictureSyntax, count: number): void {
		const { mv, kind, mbWidth, mbHeight } = picture;
		const xs: number[] = [];
		const ys: number[] = [];
		// Sample inter macroblocks in a wide region around the patch to capture scene motion.
		const sx0 = Math.max(0, this.coverX0 - 40);
		const sx1 = Math.min(mbWidth - 1, this.coverX1 + 40);
		const sy0 = Math.max(0, this.coverY0 - 32);
		const sy1 = Math.min(mbHeight - 1, this.coverY1 + 32);
		for (let y = sy0; y <= sy1; y += 2) {
			const row = y * mbWidth;
			for (let x = sx0; x <= sx1; x += 2) {
				const mb = row + x;
				if (kind[mb]! >= 5) continue;
				xs.push(mv[mb * 32]!);
				ys.push(mv[mb * 32 + 1]!);
			}
		}
		if (xs.length < 16) return;
		xs.sort((a, b) => a - b);
		ys.sort((a, b) => a - b);
		const loX = xs[Math.floor(xs.length * 0.03)]!;
		const hiX = xs[Math.floor(xs.length * 0.97)]!;
		const loY = ys[Math.floor(ys.length * 0.03)]!;
		const hiY = ys[Math.floor(ys.length * 0.97)]!;
		const steps = Math.max(1, count - 1);
		// Forward change drift goes opposite to mv; backward reconstruction follows mv.
		const negX = Math.ceil((Math.max(0, -loX) * steps * 1.25) / 64);
		const posX = Math.ceil((Math.max(0, hiX) * steps * 1.25) / 64);
		const negY = Math.ceil((Math.max(0, -loY) * steps * 1.2) / 64);
		const posY = Math.ceil((Math.max(0, hiY) * steps * 1.2) / 64);
		const base = Math.max(10, (this.margin ?? 4) + 6);
		const reach = this.workspace.reach;
		reach.endL = Math.min(mbWidth, base + posX);
		reach.endR = Math.min(mbWidth, base + negX);
		reach.endT = Math.min(mbHeight, base + Math.min(posY, 12));
		reach.endB = Math.min(mbHeight, base + Math.min(negY, 12));
		reach.startL = Math.min(mbWidth, base + Math.max(posX, negX) + 12);
		reach.startR = Math.min(mbWidth, base + Math.max(posX, negX) + 12);
		reach.startT = Math.min(mbHeight, base + Math.max(negY, posY) + Math.min(steps + 10, 38));
		reach.startB = Math.min(mbHeight, base + Math.max(negY, posY) + 10);
	}

	/** Build the keepLevels map for picture `index` in a planned group, or undefined for all. */
	private keepMapFor(index: number): { keep: Uint8Array; count: number } | undefined {
		if (!this.selectiveLevels) return undefined;
		const { mbWidth, mbCount } = this;
		const mbHeight = this.joiner.sps.mbHeight;
		const reach = this.workspace.reach;
		const denom = Math.max(1, this.pictures.length - 2);
		const t = index === 0 ? 1 : (denom - (index - 1)) / denom;
		let padL = Math.round(reach.endL + (reach.startL - reach.endL) * t);
		let padR = Math.round(reach.endR + (reach.startR - reach.endR) * t);
		let padT = Math.round(reach.endT + (reach.startT - reach.endT) * t);
		let padB = Math.round(reach.endB + (reach.startB - reach.endB) * t);
		if (index === 0) {
			padT = mbHeight;
			padL += 6;
			padR += 6;
		}
		if (reach.learned && index < MAX_PLANNED && reach.slots[index * 4]! >= 0) {
			const at = index * 4;
			padL = Math.max(reach.slots[at]!, Math.round(padL * 0.75));
			padR = Math.max(reach.slots[at + 1]!, Math.round(padR * 0.75));
			padT = Math.max(reach.slots[at + 2]!, index === 0 ? mbHeight : Math.round(padT * 0.65));
			padB = Math.max(reach.slots[at + 3]!, Math.round(padB * 0.65));
		}
		const keep = this.workspace.keepLevels;
		const kept = dilateRects(
			this.workspace.coverUnion,
			keep,
			mbWidth,
			mbHeight,
			padL,
			padR,
			padT,
			padB
		);
		return kept * 10 < mbCount * 8 ? { keep, count: kept } : undefined;
	}

	/** Re-parse only pictures whose planned work lacks levels, and learn the group's reach. */
	private ensureLevels(): void {
		if (!this.selectiveLevels && this.replayFrom >= this.mbCount) return;
		const { mbWidth, mbCount } = this;
		const mbHeight = this.joiner.sps.mbHeight;
		const count = this.pictures.length;
		const keep = this.workspace.keepLevels;
		const reach = this.workspace.reach;
		if (this.selectiveLevels && this.coverX1 >= 0 && !reach.learned) {
			reach.slots.fill(-1);
		}
		for (let index = 0; index < count; index++) {
			const source = this.sources[index];
			if (source === null) continue;
			const parsed = this.workspace.parsed[index];
			const plan = this.workspace.plans[index];
			const { reconstruct, changes } = plan;
			const { kind, cbp, coefStart } = parsed.picture;
			let rx0 = mbWidth;
			let ry0 = mbHeight;
			let rx1 = -1;
			let ry1 = -1;
			let firstChgRow = mbHeight;
			let missing = false;
			for (let mb = 0; mb < mbCount; mb++) {
				const rec = reconstruct[mb]! !== 0;
				const chg = changes[mb]! !== 0;
				if (!rec && !chg) continue;
				const col = mb % mbWidth;
				const row = (mb / mbWidth) | 0;
				if (rec) {
					if (col < rx0) rx0 = col;
					if (col > rx1) rx1 = col;
					if (row < ry0) ry0 = row;
					if (row > ry1) ry1 = row;
					if (
						!parsed.hasAllLevels &&
						coefStart[mb]! < 0 &&
						(cbp[mb]! !== 0 || kind[mb] === I_16X16 || kind[mb] === I_PCM)
					) {
						missing = true;
					}
				}
				if (chg) {
					if (row < firstChgRow) firstChgRow = row;
					if (this.replayFrom < mbCount && mb < parsed.replayFrom) missing = true;
					if (!parsed.hasAllLevels && !missing) {
						const y1 = Math.min(mbHeight - 1, row + 2);
						const x0 = Math.max(0, col - 1);
						const x1 = Math.min(mbWidth - 1, col + 2);
						for (let y = row; y <= y1 && !missing; y++) {
							const base = y * mbWidth;
							for (let x = x0; x <= x1; x++) {
								const k = base + x;
								if (
									coefStart[k]! < 0 &&
									(cbp[k]! !== 0 || kind[k] === I_16X16 || kind[k] === I_PCM)
								) {
									missing = true;
									break;
								}
							}
						}
					}
				}
			}
			if (this.selectiveLevels && index < MAX_PLANNED && rx1 >= 0 && this.coverX1 >= 0) {
				const at = index * 4;
				const pad = 4;
				const dl = Math.max(4, this.coverX0 - rx0 + pad);
				const dr = Math.max(4, rx1 - this.coverX1 + pad);
				const dt = Math.max(4, this.coverY0 - ry0 + pad);
				const db = Math.max(4, ry1 - this.coverY1 + pad);
				const decay = (prev: number, next: number): number =>
					prev < 0
						? next
						: next >= prev
							? next
							: Math.max(next, prev - Math.max(1, (prev - next) >> 3));
				reach.slots[at] = decay(reach.slots[at]!, dl);
				reach.slots[at + 1] = decay(reach.slots[at + 1]!, dr);
				reach.slots[at + 2] = decay(reach.slots[at + 2]!, dt);
				reach.slots[at + 3] = decay(reach.slots[at + 3]!, db);
			}
			if (!missing) {
				if (rx1 < 0 && firstChgRow === mbHeight) parsed.picture.releaseCoefs();
				if (firstChgRow === mbHeight) parsed.replay.releaseEntries();
				continue;
			}
			// Re-parse storing only the exact macroblocks this picture needs (not the whole frame).
			keep.set(reconstruct);
			for (let mb = 0; mb < mbCount; mb++) {
				if (changes[mb] === 0) continue;
				const col = mb % mbWidth;
				const row = (mb / mbWidth) | 0;
				const y1 = Math.min(mbHeight - 1, row + 2);
				const x0 = Math.max(0, col - 1);
				const x1 = Math.min(mbWidth - 1, col + 2);
				for (let y = row; y <= y1; y++) {
					const base = y * mbWidth;
					for (let x = x0; x <= x1; x++) keep[base + x] = 1;
				}
			}
			let keptCount = 0;
			for (let mb = 0; mb < mbCount; mb++) if (keep[mb] !== 0) keptCount++;
			const from = Math.min(
				parsed.replayFrom,
				firstChgRow < mbHeight ? Math.max(0, firstChgRow - 2) * mbWidth : mbCount
			);
			parsed.parse(source, from, keep, keptCount, this.srcColZero);
			if (this.pictures[index].grayscale) dropColour(parsed.picture);
		}
		if (this.selectiveLevels && this.coverX1 >= 0) reach.learned = true;
	}

	/** Find the slices of every picture and what they predict from. */
	private readHeaders(): void {
		const { pictures, sources, shown } = this;
		const gray = pictures[0]?.grayscale ?? false;
		const input = this.joiner.inputs[this.input];
		let tracker: ReferencePictures<number> | null = null;
		let prevPocMsb = 0;
		let prevPocLsb = 0;
		let poc2Count = 0;
		for (const [index, { packet, grayscale }] of pictures.entries()) {
			this.lastUse[index] = index;
			if (grayscale !== gray) throw new StreamJoinError('Colour changes inside a group.');
			if (packet === null) {
				if (index === 0) throw new StreamJoinError('There is no picture to repeat.');
				if (this.hasB)
					throw new StreamJoinError('Repeated pictures cannot be edited with B slices.');
				sources.push(null);
				shown.push(shown[index - 1]);
				this.lastUse[shown[index]] = index;
				continue;
			}
			const slices: SourceSlice[] = [];
			let ppsId = -1;
			let pps!: PictureParameters;
			let sps!: SequenceParameters;
			let poc = 0;
			let curPocMsb = prevPocMsb;
			for (const nal of packetNals(packet, input.lengthSize)) {
				const type = nalType(nal);
				if (type >= 2 && type <= 4) throw new StreamJoinError('The stream uses data partitions.');
				if (type !== 1 && type !== 5) continue;
				const start = unescapeNal(nal, 1024);
				const id = slicePpsId(start);
				if (ppsId >= 0 && id !== ppsId)
					throw new StreamJoinError('The slices of a picture have different settings.');
				if (ppsId < 0) {
					const found = input.pps.get(id);
					if (!found) throw new StreamJoinError('A slice uses unknown settings.');
					const refusal = unsupportedEdit(found.sourceSps, found.source);
					if (refusal) throw new StreamJoinError(`The stream has ${refusal}.`);
					ppsId = id;
					pps = found.source;
					sps = found.sourceSps;
					tracker ??= new ReferencePictures<number>(sps);
				}
				const header = parseSliceHeader(start, sps, pps);
				if (!header) throw new StreamJoinError('The stream has unsupported slice types.');
				if (header.type === 1) {
					if (!sps.direct8x8Inference)
						throw new StreamJoinError('B slices require direct 8x8 inference.');
					if (header.directSpatialMvPred === false)
						throw new StreamJoinError('The stream uses temporal direct prediction.');
					if (pps.weightedBipredIdc === 1)
						throw new StreamJoinError('The stream uses explicit weighted biprediction.');
					if (header.numRefIdx > 16 || (header.numRefIdxL1 ?? 1) > 16)
						throw new StreamJoinError('B slice exceeds 16 active references.');
					this.hasB = true;
				}
				if (hasActivePredWeights(header.predWeightTable))
					throw new StreamJoinError('The stream uses weighted prediction.');
				if (slices.length === 0) {
					if (header.firstMb !== 0) throw new StreamJoinError('A picture is incomplete.');
					if ((header.nalType === 5) !== (index === 0))
						throw new StreamJoinError('A group must have its only IDR picture first.');
					tracker!.start(header);
					if (sps.pocType === 0) {
						if (header.nalType === 5) {
							curPocMsb = 0;
							prevPocMsb = 0;
							prevPocLsb = header.pocLsb;
							poc = header.pocLsb;
						} else {
							const maxPoc = 1 << sps.log2MaxPocLsb;
							const diff = header.pocLsb - prevPocLsb;
							if (diff <= -maxPoc / 2) curPocMsb = prevPocMsb + maxPoc;
							else if (diff > maxPoc / 2) curPocMsb = prevPocMsb - maxPoc;
							else curPocMsb = prevPocMsb;
							poc = curPocMsb + header.pocLsb;
						}
					} else if (sps.pocType === 2) {
						poc = poc2Count * 2;
						poc2Count++;
					} else {
						throw new StreamJoinError('The stream uses picture order type 1.');
					}
				}
				const [references, referencesL1] = tracker!.lists(header, poc);
				for (const reference of references) this.lastUse[reference] = index;
				for (const reference of referencesL1) this.lastUse[reference] = index;
				const refPocsL0 = references.map((ref) => tracker!.find(ref)?.poc ?? 0);
				const refPocsL1 = referencesL1.map((ref) => tracker!.find(ref)?.poc ?? 0);
				const refLtL0 = references.map((ref) => (tracker!.find(ref)?.longTerm ?? -1) >= 0);
				const refLtL1 = referencesL1.map((ref) => (tracker!.find(ref)?.longTerm ?? -1) >= 0);
				const colPicIndex =
					header.type === 1 && referencesL1.length > 0 && !refLtL1[0] ? referencesL1[0]! : -1;
				slices.push({
					nal,
					header,
					references,
					referencesL1,
					refPocsL0,
					refPocsL1,
					refLtL0,
					refLtL1,
					colPicIndex
				});
			}
			if (slices.length === 0) throw new StreamJoinError('A packet has no picture.');
			if (slices.length > 255) throw new StreamJoinError('A picture has too many slices.');
			const firstHeader = slices[0]!.header;
			if (firstHeader.nalRefIdc !== 0 && sps.pocType === 0) {
				if (firstHeader.marking?.some(([op]) => op === 5)) {
					prevPocMsb = 0;
					prevPocLsb = 0;
				} else {
					prevPocMsb = curPocMsb;
					prevPocLsb = firstHeader.pocLsb;
				}
			}
			tracker!.finish(firstHeader, index, poc);
			sources.push({ slices, pps, sps, poc });
			shown.push(index);
		}
		if (this.hasB && sources.some((s) => s === null)) {
			throw new StreamJoinError('Repeated pictures cannot be edited with B slices.');
		}
	}

	private parse(index: number): ParsedSource | null {
		const source = this.sources[index];
		if (source === null) return null;
		const slot = this.planned ? index : 0;
		const { mbWidth, mbHeight } = this.joiner.sps;
		const parsed = (this.workspace.parsed[slot] ??= new ParsedSource(mbWidth, mbHeight));
		const scope = this.keepMapFor(index);
		parsed.parse(source, this.replayFrom, scope?.keep, scope?.count, this.srcColZero);
		if (this.hasB && source.slices[0]!.header.nalRefIdc !== 0) {
			this.srcColZero.set(index, computeColZero(parsed.picture));
		}
		if (this.pictures[index].grayscale) dropColour(parsed.picture);
		return parsed;
	}

	/** Decide which source samples to decode: those that changes will be compared with. */
	private makePlan(margin: number): void {
		const { mbWidth, mbCount } = this;
		const { cover } = this.workspace.redraw;
		// Only source pictures predict. A repeated one asks for samples of the picture it shows.
		const place = new Map<number, number>();
		const parsed: ParsedPicture[] = [];
		const plans: PicturePlan[] = [];
		for (const [index, { patches }] of this.pictures.entries()) {
			if (this.sources[index] === null) {
				const shown = plans[present(place.get(this.shown[index]))].cover;
				coverMacroblocks(patches, mbWidth, cover);
				for (let mb = 0; mb < mbCount; mb++) shown[mb] |= cover[mb];
				continue;
			}
			place.set(index, plans.length);
			const source = this.workspace.parsed[index];
			const entry: ParsedPicture = {
				picture: source.picture,
				headers: source.headers,
				pps: source.pps,
				references: source.references.map((list) =>
					list.map((reference) => present(place.get(reference)))
				)
			};
			if (this.hasB) {
				entry.referencesL1 = source.referencesL1.map((list) =>
					list.map((reference) => present(place.get(reference)))
				);
			}
			parsed.push(entry);
			const plan = (this.workspace.plans[index] ??= new PicturePlan(mbCount));
			coverMacroblocks(patches, mbWidth, plan.cover);
			plans.push(plan);
		}
		planChanges(parsed, plans, margin);
	}

	/** Planes that no frame uses, nor the ones in `taken`. */
	private acquire(...taken: Planes[]): Planes {
		const used = new Set<Planes>(taken);
		for (const frame of this.frames.values()) used.add(frame.source).add(frame.output);
		let free = this.workspace.planes.find((planes) => !used.has(planes));
		if (!free) {
			free = createPlanes(this.mbWidth, this.joiner.sps.mbHeight);
			this.workspace.planes.push(free);
		}
		return free;
	}

	private acquireFrame(source: Planes, output: Planes, plan: PicturePlan | null): Frame {
		const used = new Set(this.frames.values());
		let free = this.workspace.frames.find((frame) => !used.has(frame));
		if (!free) {
			free = new Frame(this.mbCount);
			this.workspace.frames.push(free);
		}
		free.start(source, output, plan);
		return free;
	}

	private release(index: number): void {
		const frame = this.frames.get(index);
		if (frame && this.inspect) {
			frame.complete();
			this.inspect(index, frame.output, frame.plan && invert(frame.plan.known));
		}
		for (const position of this.frames.keys()) {
			const shown = this.shown[position];
			if (this.lastUse[shown] <= index && shown !== this.shown[index + 1])
				this.frames.delete(position);
		}
	}

	/** The frame that a reference to `position` finds in the output. */
	private reference(position: number): Frame {
		return present(this.frames.get(this.replaced.get(position) ?? position));
	}

	private change(index: number): Uint8Array {
		const source = present(this.sources[index]);
		const { packet, grayscale, patches } = this.pictures[index];
		this.lastWasReference = source.slices[0].header.nalRefIdc !== 0;
		if (!this.drawn && !grayscale)
			return this.joiner.rewritePacket(present(packet), this.input, this.join);
		const parsed = this.planned ? this.workspace.parsed[index] : present(this.parse(index));
		this.firstChanged = [];
		if (this.drawn) {
			const plan = this.planned ? this.workspace.plans[index] : null;
			const { redraw } = this.workspace;
			const frames = parsed.references.map((list) => list.map((at) => this.reference(at)));
			const framesL1 = this.hasB
				? parsed.referencesL1.map((list) => list.map((at) => this.reference(at)))
				: undefined;
			const lists = parsed.references.map((list) =>
				list.map((at) => present(this.frames.get(at)).source)
			);
			const listsL1 = this.hasB
				? parsed.referencesL1.map((list) => list.map((at) => present(this.frames.get(at)).source))
				: undefined;
			const { picture, headers, pps } = parsed;
			setSliceBipredContext(
				headers,
				pps,
				source.poc,
				this.hasB ? source.slices.map((s) => s.refPocsL0) : undefined,
				this.hasB ? source.slices.map((s) => s.refPocsL1) : undefined,
				this.hasB ? source.slices.map((s) => s.refLtL0) : undefined,
				this.hasB ? source.slices.map((s) => s.refLtL1) : undefined
			);
			const decoded = this.acquire();
			reconstructSamples(picture, pps, lists, decoded, plan?.reconstruct, listsL1, headers);
			const covered = coverMacroblocks(patches, this.mbWidth, redraw.cover);
			const sameL0 = frames.every((list) => list.every((other) => !other.changed));
			const sameL1 = !framesL1 || framesL1.every((list) => list.every((other) => !other.changed));
			const same = covered === 0 && sameL0 && sameL1;
			const output = same ? decoded : this.acquire(decoded);
			if (!same) copyMacroblocks(decoded, output, plan?.drawn);
			deblockPicture(picture, headers, pps, lists, decoded, plan?.area, plan?.filter, listsL1);
			const frame = this.acquireFrame(decoded, output, plan);
			if (same) {
				redraw.own.fill(0);
				if (this.hasB) this.settle(parsed, source);
			} else {
				this.redraw(frame, parsed, frames, patches, source, framesL1);
			}
			this.frames.set(index, frame);
			if (this.hasB && source.slices[0]!.header.nalRefIdc !== 0) {
				this.outColZero.set(
					index,
					same ? this.srcColZero.get(index)! : computeColZero(parsed.picture)
				);
			}
		} else this.workspace.redraw.own.fill(0);
		if (grayscale && this.firstChanged.length === 0) this.settle(parsed, source);
		const written = this.write(source, parsed, grayscale);
		parsed.releaseTransient();
		return written;
	}

	/** Show the previous picture again, with this position's patches. */
	private repeat(index: number): Uint8Array {
		const { join, workspace, singleReference } = this;
		const at = this.shown[index];
		const { slices, pps, sps } = present(this.sources[at]);
		const last = slices[0].header;
		if (last.nalRefIdc === 0) throw new StreamJoinError('A repeated picture is not a reference.');
		if (last.longTermReference || last.marking?.some(([operation]) => operation > 2))
			throw new StreamJoinError('A repeated picture is a long-term reference.');
		// With one reference picture the repeated one takes its place. Otherwise nothing may push out
		// the pictures that later ones expect, so nobody predicts from the repeated one.
		if (!singleReference && this.joiner.sps.pocType === 2 && !this.lastWasReference)
			throw new StreamJoinError('A picture is repeated more than once.');
		this.lastWasReference = singleReference;
		const header: SliceHeader = {
			...last,
			nalType: 1,
			nalRefIdc: singleReference ? last.nalRefIdc : 0,
			type: 0,
			frameNum: (join.sourceRefFrameNum + 1) % 2 ** sps.log2MaxFrameNum,
			pocLsb: 0,
			numRefIdx: 1,
			refListModifications: [],
			predWeightTable: pps.weightedPred
				? { lumaLog2WeightDenom: 0, chromaLog2WeightDenom: 0, l0: [{}], l1: [] }
				: undefined,
			longTermReference: false,
			marking: undefined,
			cabacInitIdc: 0,
			qp: pps.initQp,
			disableDeblocking: 0,
			alphaOffset: 0,
			betaOffset: 0
		};
		let data: Uint8Array | null = null;
		const { patches } = this.pictures[index];
		const { repeated } = workspace;
		const { sps: outputSps } = this.joiner;
		if (this.drawn) {
			const before = this.reference(at);
			const covered = coverMacroblocks(patches, this.mbWidth, workspace.redraw.cover);
			if (covered === 0 && !before.changed) this.frames.set(index, before);
			else {
				resetRepeated(repeated, header.qp);
				setSliceBipredContext([header], pps);
				const { source, plan } = present(this.frames.get(at));
				const output = this.acquire(source);
				copyMacroblocks(source, output, plan?.drawn);
				const frame = this.acquireFrame(source, output, plan);
				const parsed = { picture: repeated, headers: [header], pps, references: [[at]] };
				this.redraw(frame, parsed, [[before]], patches);
				this.frames.set(index, frame);
				data = writeSliceData(repeated, header, outputSps, pps, 0, 0, this.mbCount);
				repeated.releaseCoefs();
			}
		}
		if (data === null) {
			if (workspace.skipData === null) {
				resetRepeated(repeated, header.qp);
				const all = this.mbCount;
				workspace.skipData = writeSliceData(repeated, header, outputSps, pps, 0, 0, all).slice();
			}
			data = workspace.skipData;
		}
		if (singleReference) this.replaced.set(at, index);

		// The input does not know this picture, so its counters stay where they were.
		const { sourceRefFrameNum, sourcePocMsb, sourcePocLsb, lastSourcePoc } = join;
		join.lastSourcePoc = -Infinity;
		const writer = this.joiner.startPicture(this.input, join);
		writer.startSlice(header).appendBits(data, 0, data.length * 8);
		writer.endSlice();
		Object.assign(join, { sourceRefFrameNum, sourcePocMsb, sourcePocLsb, lastSourcePoc });
		return writer.finish();
	}

	/**
	 * Draw the patches, and repair what predicts from changed samples. `frame.output` starts with the
	 * source's samples before the filter and ends with the output's after it.
	 */
	private redraw(
		frame: Frame,
		parsed: ParsedPicture,
		frames: ReadonlyArray<readonly Frame[]>,
		patches: readonly PicturePatch[],
		source?: SourcePicture,
		framesL1?: ReadonlyArray<readonly Frame[]>
	): void {
		const { redraw, patches: placed } = this.workspace;
		const { picture, headers, pps } = parsed;
		const newest = parsed.references.map((list) => list.indexOf(Math.max(...list)));
		placed.set(patches);
		setGrowth(picture);
		redraw.draw(picture, pps, frame, frames, newest, placed, framesL1);
		this.repaired += redraw.repaired;
		this.settle(parsed, source);
		const area = redraw.startFilter(picture, frame);
		const outputs = frames.map((list) => list.map((other) => other.output));
		const outputsL1 = framesL1?.map((list) => list.map((other) => other.output));
		if (area.width > 0)
			deblockPicture(picture, headers, pps, outputs, frame.output, area, redraw.filter, outputsL1);
		redraw.endFilter(picture, frame);
	}

	/**
	 * Make syntax that depends on neighbours hold again after some were encoded again: vectors that
	 * skipped/direct macroblocks infer, and QPs of macroblocks that code none. Leaves the first
	 * macroblock that changed in `firstChanged`, or the slice's end.
	 */
	private settle({ picture, headers }: ParsedPicture, source?: SourcePicture): void {
		this.firstChanged = headers.map((header, slice) => {
			const colPicIndex = source?.slices[slice]?.colPicIndex ?? -1;
			const srcCz = colPicIndex >= 0 ? this.srcColZero.get(colPicIndex) : undefined;
			const outCz = colPicIndex >= 0 ? this.outColZero.get(colPicIndex) : undefined;
			return this.settleSlice(
				picture,
				header.firstMb,
				headers[slice + 1]?.firstMb ?? this.mbCount,
				header.qp,
				header.type === 1,
				srcCz,
				outCz
			);
		});
	}

	private settleSlice(
		picture: PictureSyntax,
		first: number,
		end: number,
		sliceQp: number,
		bSlice = false,
		srcColZero?: Uint8Array,
		outColZero?: Uint8Array
	): number {
		const { mbWidth } = this;
		const { own } = this.workspace.redraw;
		const { changed: modified } = this.workspace;
		const { kind, cbp, qp, mv, directFlag } = picture;
		modified.set(own.subarray(first, end), first);
		let changed = end;
		let previous = sliceQp;
		for (let mb = first; mb < end; mb++) {
			if (own[mb] !== 0 && changed === end) changed = mb;
			const type = kind[mb]!;
			// In B slices, direct macroblocks infer MVs from neighbours and colPic's colZeroFlag.
			// Convert affected direct MBs to explicit non-direct syntax keeping their exact vectors.
			if (bSlice && own[mb] === 0 && directFlag[mb]! !== 0) {
				const above = mb - mbWidth;
				const col = mb % mbWidth;
				// Spatial direct inference reads only neighbours' motion/ref/intra state, which
				// `deDirectMacroblock` and `carryQp` preserve intact; only `own` changes them.
				const neighChanged =
					(col > 0 && mb > first && own[mb - 1] !== 0) ||
					(above >= first && own[above] !== 0) ||
					(col + 1 < mbWidth && above + 1 >= first && own[above + 1] !== 0) ||
					(col > 0 && above - 1 >= first && own[above - 1] !== 0);
				const czChanged =
					srcColZero !== undefined &&
					outColZero !== undefined &&
					srcColZero[mb]! !== outColZero[mb]!;
				if (neighChanged || czChanged) {
					deDirectMacroblock(picture, mb);
					modified[mb] = 1;
					if (changed === end) changed = mb;
				}
			}
			const curType = kind[mb]!;
			if (curType === I_PCM) {
				qp[mb] = previous;
				continue;
			}
			if (cbp[mb] !== 0 || curType === I_16X16) {
				previous = qp[mb]!;
				continue;
			}
			if (own[mb] !== 0) {
				qp[mb] = previous;
				continue;
			}
			if (qp[mb] !== previous) {
				previous = qp[mb]!;
				if (bSlice && curType === P_SKIP) deDirectMacroblock(picture, mb);
				carryQp(picture, mb);
				modified[mb] = 1;
				if (changed === end) changed = mb;
				continue;
			}
			if (bSlice || curType !== P_SKIP || changed === end) continue;
			const above = mb - mbWidth;
			if (
				own[mb - 1] === 0 &&
				!(above >= 0 && (own[above] | own[above + 1] | own[above - 1]) !== 0)
			)
				continue;
			const vector = skipVector(picture, mb, neighbourFlags(picture, mb));
			if (mv[mb * 32] !== vectorX(vector) || mv[mb * 32 + 1] !== vectorY(vector)) {
				kind[mb] = P_16X16;
				modified[mb] = 1;
			}
		}
		return changed;
	}

	private write(source: SourcePicture, parsed: ParsedSource, all: boolean): Uint8Array {
		const { picture, pps } = parsed;
		const writer = this.joiner.startPicture(this.input, this.join);
		const useReplay = !all && parsed.replayFrom < this.mbCount ? parsed.replay : undefined;
		for (const [index, { nal, header }] of source.slices.entries()) {
			const first = header.firstMb;
			const end = source.slices[index + 1]?.header.firstMb ?? this.mbCount;
			const changed = this.firstChanged[index] ?? end;
			if (changed === end && !all) {
				writer.copySlice(nal);
				continue;
			}
			let data: Uint8Array;
			try {
				data = writeSliceData(picture, header, source.sps, pps, index, first, end, {
					rbsp: parsed.rbsps[index],
					dataBit: header.dataBit,
					checkpoints: parsed.checkpoints[index],
					firstChanged: all ? first : changed,
					replay: useReplay,
					changed: useReplay ? this.workspace.changed : undefined
				});
			} catch (error) {
				if (
					this.planned &&
					!parsed.hasAllLevels &&
					error instanceof Error &&
					error.message.includes('has no levels')
				) {
					throw new PlanTooSmall();
				}
				throw error;
			}
			writer.startSlice(header).appendBits(data, 0, data.length * 8);
			writer.endSlice();
		}
		return writer.finish();
	}
}

/** Convert a direct B-slice macroblock (B_Skip, B_Direct_16x16, or B_Direct_8x8) to explicit syntax. */
function deDirectMacroblock(picture: PictureSyntax, mb: number): void {
	const dir = picture.directFlag[mb]!;
	picture.directFlag[mb] = 0;
	if ((dir & 0x10) === 0) return; // B_8x8 already has sub[b8] = SUB_8X8 and predFlag/ref/mv populated.
	const b = mb * 4;
	const pf0 = picture.predFlag[b]!;
	const r0 = picture.ref[b]!;
	const r1 = picture.ref1[b]!;
	const m0 = mb * 32;
	const v0x = picture.mv[m0]!;
	const v0y = picture.mv[m0 + 1]!;
	const v1x = picture.mv1[m0]!;
	const v1y = picture.mv1[m0 + 1]!;
	let uniform = true;
	for (let i = 1; i < 4; i++) {
		const ras = (i & 1) * 2 + (i >> 1) * 8;
		const m = m0 + ras * 2;
		if (
			picture.predFlag[b + i] !== pf0 ||
			picture.ref[b + i] !== r0 ||
			picture.ref1[b + i] !== r1 ||
			picture.mv[m] !== v0x ||
			picture.mv[m + 1] !== v0y ||
			picture.mv1[m] !== v1x ||
			picture.mv1[m + 1] !== v1y
		) {
			uniform = false;
			break;
		}
	}
	if (uniform) {
		picture.kind[mb] = P_16X16;
	} else {
		picture.kind[mb] = P_8X8;
		picture.sub.fill(SUB_8X8, b, b + 4);
	}
}

/** Remove the colour of a parsed picture. All chroma then predicts as 128 from 128. */
function dropColour(picture: PictureSyntax): void {
	const { kind, cbp, nonZero, intraChromaMode, coefs, coefStart, mbCount } = picture;
	for (let mb = 0; mb < mbCount; mb++) {
		if (kind[mb] === I_PCM) {
			coefs.fill(128, coefStart[mb] + 256, coefStart[mb] + 384);
			continue;
		}
		intraChromaMode[mb] = 0;
		if (cbp[mb] < 16) continue;
		cbp[mb] &= 15;
		const counts = mb * NZ_PER_MB;
		nonZero.fill(0, counts + NZ_CB, counts + NZ_LUMA_DC);
		nonZero.fill(0, counts + NZ_CB_DC, counts + NZ_PER_MB);
	}
}

/** A picture that copies the one before it. */
function resetRepeated(picture: PictureSyntax, qp: number): void {
	picture.reset();
	picture.kind.fill(P_SKIP);
	picture.slice.fill(0);
	picture.ref.fill(0);
	picture.mv.fill(0);
	picture.intraChromaMode.fill(0);
	picture.transform8x8.fill(0);
	picture.cbp.fill(0);
	picture.qp.fill(qp);
	picture.nonZero.fill(0);
	picture.coefStart.fill(-1);
}

function invert(blocks: Int16Array): Uint16Array {
	const out = new Uint16Array(blocks.length);
	for (let i = 0; i < out.length; i++) out[i] = ~blocks[i];
	return out;
}

function isIdrPacket(packet: Uint8Array): boolean {
	for (const nal of packetNals(packet, 4)) {
		const type = nalType(nal);
		if (type >= 1 && type <= 5) return type === 5;
	}
	return false;
}

function firstOutputSliceHeader(joiner: StreamJoiner, packet: Uint8Array): SliceHeader {
	for (const nal of packetNals(packet, 4)) {
		const type = nalType(nal);
		if (type !== 1 && type !== 5) continue;
		const rbsp = unescapeNal(nal, 2048);
		const pps = joiner.pps[slicePpsId(rbsp)];
		const header = pps ? parseSliceHeader(rbsp, joiner.sps, pps) : null;
		if (!header) throw new StreamJoinError('A rewritten slice header cannot be read.');
		return header;
	}
	throw new StreamJoinError('A packet has no picture.');
}

function verifyDisplayOrder(pictures: readonly SplicePicture[], pocs: readonly number[]): void {
	if (pictures.length === 0 || pictures[0]!.displayOrder === undefined) return;
	const byDisplay = new Array<number>(pictures.length);
	for (let i = 0; i < pictures.length; i++) {
		const slot = pictures[i]!.displayOrder;
		if (
			slot === undefined ||
			slot < 0 ||
			slot >= pictures.length ||
			byDisplay[slot] !== undefined
		) {
			throw new StreamJoinError('Invalid picture display order.');
		}
		byDisplay[slot] = pocs[i]!;
	}
	for (let i = 1; i < byDisplay.length; i++) {
		if (!(byDisplay[i]! > byDisplay[i - 1]!)) {
			throw new StreamJoinError('Picture order disagrees with timestamps.');
		}
	}
}

interface CopyPictureMeta {
	firstHeader: SliceHeader;
	pps: PictureParameters;
	sps: SequenceParameters;
	poc: number;
	picUsesPoc: boolean;
}

/**
 * Copy a group with inserted repeats while keeping every source slice untouched.
 *
 * Source POC differences are preserved verbatim whenever a B slice relies on implicit weights or
 * temporal direct prediction. Repeated pictures use non-reference all-P_SKIP slices (or exact
 * non-reference duplicates when POC-independent) placed in display order.
 */
function copyGroupWithRepeats(
	joiner: StreamJoiner,
	inputIndex: number,
	pictures: readonly SplicePicture[],
	state: JoinState
): Uint8Array[] {
	const input = joiner.inputs[inputIndex]!;
	const meta: Array<CopyPictureMeta | null> = [];
	const repeatTarget = new Int32Array(pictures.length).fill(-1);
	const repeatRank = new Int32Array(pictures.length);
	const repeatCount = new Int32Array(pictures.length);
	const sourceIndices: number[] = [];

	let prevSource = -1;
	let sourcePocMsb = 0;
	let sourcePocLsb = 0;
	let idrSourcePoc = 0;
	let srcSeq = 0;
	let groupUsesPocDistances = false;

	for (let i = 0; i < pictures.length; i++) {
		const { packet, repeatOf } = pictures[i]!;
		if (packet === null) {
			const target = repeatOf ?? prevSource;
			if (target < 0 || target >= i || meta[target] === null) {
				throw new StreamJoinError('There is no picture to repeat.');
			}
			repeatTarget[i] = target;
			repeatRank[i] = ++repeatCount[target]!;
			meta.push(null);
			continue;
		}
		let firstHeader: SliceHeader | null = null;
		let picPps!: PictureParameters;
		let picSps!: SequenceParameters;
		let picUsesPoc = false;
		for (const nal of packetNals(packet, input.lengthSize)) {
			const type = nalType(nal);
			if (type >= 2 && type <= 4) throw new StreamJoinError('The stream uses data partitions.');
			if (type !== 1 && type !== 5) continue;
			const start = unescapeNal(nal, 2048);
			const found = input.pps.get(slicePpsId(start));
			if (!found) throw new StreamJoinError('A slice uses unknown settings.');
			const header = parseSliceHeader(start, found.sourceSps, found.source);
			if (!header) throw new StreamJoinError('The stream has slices other than I, P and B.');
			if (!firstHeader) {
				firstHeader = header;
				picPps = found.source;
				picSps = found.sourceSps;
				if ((header.nalType === 5) !== (i === 0)) {
					throw new StreamJoinError('A group must have its only IDR picture first.');
				}
			}
			if (
				header.type === 1 &&
				(found.source.weightedBipredIdc === 2 || !header.directSpatialMvPred)
			) {
				picUsesPoc = true;
				groupUsesPocDistances = true;
			}
		}
		if (!firstHeader) throw new StreamJoinError('A packet has no picture.');
		if (firstHeader.nalRefIdc !== 0 && firstHeader.marking?.some(([op]) => op === 5)) {
			throw new StreamJoinError('A repeated group resets its picture order.');
		}
		let poc: number;
		if (picSps.pocType === 0) {
			if (i === 0) {
				sourcePocMsb = 0;
				sourcePocLsb = firstHeader.pocLsb;
				idrSourcePoc = firstHeader.pocLsb;
				poc = 0;
			} else {
				const size = 2 ** picSps.log2MaxPocLsb;
				const change = firstHeader.pocLsb - sourcePocLsb;
				const msb = sourcePocMsb + (change <= -size / 2 ? size : change > size / 2 ? -size : 0);
				poc = msb + firstHeader.pocLsb - idrSourcePoc;
				if (poc < 0) throw new StreamJoinError('A picture comes before its key frame.');
				if (firstHeader.nalRefIdc !== 0) {
					sourcePocMsb = msb;
					sourcePocLsb = firstHeader.pocLsb;
				}
			}
		} else {
			poc = srcSeq * 2;
		}
		srcSeq++;
		meta.push({ firstHeader, pps: picPps, sps: picSps, poc, picUsesPoc });
		sourceIndices.push(i);
		prevSource = i;
	}

	const displaySources = [...sourceIndices].sort((a, b) => meta[a]!.poc - meta[b]!.poc);
	for (let k = 1; k < displaySources.length; k++) {
		if (!(meta[displaySources[k]!]!.poc > meta[displaySources[k - 1]!]!.poc)) {
			throw new StreamJoinError('Pictures share the same picture order.');
		}
	}

	let pocScale = 1;
	if (joiner.sps.pocType === 0) {
		for (let k = 0; k + 1 < displaySources.length; k++) {
			const s = displaySources[k]!;
			const nextS = displaySources[k + 1]!;
			const reps = repeatCount[s]!;
			const gap = meta[nextS]!.poc - meta[s]!.poc;
			if (reps > 0 && gap <= reps) {
				if (groupUsesPocDistances) {
					throw new StreamJoinError('Repeated pictures cannot preserve picture order distances.');
				}
				pocScale = Math.max(pocScale, Math.ceil((reps + 1) / gap));
			}
		}
	}

	const singleReference =
		joiner.sps.pocType === 2 &&
		sourceIndices.every(
			(s) => meta[s]!.sps.maxRefFrames <= 1 && meta[s]!.firstHeader.numRefIdx <= 1
		);
	const outputRange = 2 ** joiner.sps.log2MaxFrameNum;
	const tracker = new ReferencePictures<number>(joiner.sps);
	const refChangesAt = new Int32Array(pictures.length);
	let refChanges = 0;
	let lastWasReference = true;
	const out: Uint8Array[] = [];
	const pocs: number[] = [];

	for (let i = 0; i < pictures.length; i++) {
		const info = meta[i];
		if (info !== null) {
			const explicitPoc = joiner.sps.pocType === 0 ? info.poc * pocScale : undefined;
			const data = joiner.rewritePacket(
				present(pictures[i]!.packet),
				inputIndex,
				state,
				explicitPoc
			);
			const outHeader = firstOutputSliceHeader(joiner, data);
			tracker.start(outHeader);
			tracker.finish(outHeader, i, state.lastOutputPoc);
			if (outHeader.nalRefIdc !== 0) refChanges++;
			refChangesAt[i] = refChanges;
			lastWasReference = outHeader.nalRefIdc !== 0;
			out.push(data);
			pocs.push(state.lastOutputPoc);
			continue;
		}

		const target = repeatTarget[i]!;
		const targetInfo = meta[target]!;
		const ref = tracker.find(target);
		if (ref !== undefined) {
			let nalRefIdc = 0;
			let outPoc: number;
			if (joiner.sps.pocType === 2) {
				if (singleReference) {
					if (
						targetInfo.firstHeader.longTermReference ||
						targetInfo.firstHeader.marking?.some(([op]) => op > 2)
					) {
						throw new StreamJoinError('A repeated picture is a long-term reference.');
					}
					nalRefIdc = targetInfo.firstHeader.nalRefIdc;
					outPoc = state.pictures * 2;
					state.pictures++;
				} else {
					if (!lastWasReference) {
						throw new StreamJoinError('A picture is repeated more than once.');
					}
					outPoc = state.pictures * 2 - 1;
				}
			} else {
				outPoc = targetInfo.poc * pocScale + repeatRank[i]!;
			}
			const repeatFrameNum = (state.refFrameNum + 1) & (outputRange - 1);
			const first = tracker.defaultFirstRef(repeatFrameNum);
			let refMod: Array<[number, number]> = [];
			if (first !== ref) {
				if (ref.longTerm >= 0) refMod = [[2, ref.longTerm]];
				else refMod = [[0, ((repeatFrameNum - ref.frameNum) & (outputRange - 1)) - 1]];
			}
			const data = joiner.writeSkipPicture(
				inputIndex,
				state,
				targetInfo.firstHeader.ppsId,
				outPoc,
				refMod,
				nalRefIdc
			);
			if (nalRefIdc !== 0) {
				const outHeader = firstOutputSliceHeader(joiner, data);
				tracker.start(outHeader);
				tracker.finish(outHeader, target, state.lastOutputPoc);
				refChanges++;
			}
			lastWasReference = nalRefIdc !== 0;
			out.push(data);
			pocs.push(state.lastOutputPoc);
			continue;
		}

		// Non-reference picture: duplicate verbatim only when the DPB is unchanged and POC distance is unused.
		if (
			joiner.sps.pocType === 0 &&
			targetInfo.firstHeader.nalRefIdc === 0 &&
			!targetInfo.picUsesPoc &&
			refChanges === refChangesAt[target]
		) {
			const outPoc = targetInfo.poc * pocScale + repeatRank[i]!;
			const saved = {
				sourceRefFrameNum: state.sourceRefFrameNum,
				sourcePocMsb: state.sourcePocMsb,
				sourcePocLsb: state.sourcePocLsb,
				lastSourcePoc: state.lastSourcePoc,
				pictures: state.pictures
			};
			state.lastSourcePoc = -Infinity;
			const data = joiner.rewritePacket(
				present(pictures[target]!.packet),
				inputIndex,
				state,
				outPoc
			);
			Object.assign(state, saved);
			lastWasReference = false;
			out.push(data);
			pocs.push(state.lastOutputPoc);
			continue;
		}
		throw new StreamJoinError('A repeated picture is not a reference.');
	}

	verifyDisplayOrder(pictures, pocs);
	return out;
}

/** Grow non-zero entries of `src` asymmetrically into `out`. Returns count set. */
function dilateRects(
	src: Uint8Array,
	out: Uint8Array,
	mbWidth: number,
	mbHeight: number,
	left: number,
	right: number,
	top: number,
	bottom: number
): number {
	out.fill(0);
	for (let y = 0; y < mbHeight; y++) {
		const row = y * mbWidth;
		let rem = 0;
		for (let x = 0; x < mbWidth; x++) {
			if (src[row + x] !== 0) rem = right + 1;
			if (rem > 0) {
				out[row + x] = 1;
				rem--;
			}
		}
		rem = 0;
		for (let x = mbWidth - 1; x >= 0; x--) {
			if (src[row + x] !== 0) rem = left + 1;
			if (rem > 0) {
				out[row + x] = 1;
				rem--;
			}
		}
	}
	let count = 0;
	for (let x = 0; x < mbWidth; x++) {
		let rem = 0;
		for (let y = 0; y < mbHeight; y++) {
			const at = y * mbWidth + x;
			if (out[at] === 1) rem = bottom + 1;
			if (rem > 0) {
				if (out[at] === 0) out[at] = 2;
				rem--;
			}
		}
		rem = 0;
		for (let y = mbHeight - 1; y >= 0; y--) {
			const at = y * mbWidth + x;
			if (out[at] === 1) rem = top + 1;
			if (rem > 0) {
				if (out[at] === 0) out[at] = 2;
				rem--;
			}
		}
	}
	for (let i = 0; i < out.length; i++) {
		if (out[i] !== 0) {
			out[i] = 1;
			count++;
		}
	}
	return count;
}
