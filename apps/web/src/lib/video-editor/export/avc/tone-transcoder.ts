/**
 * Fast closed-loop H.264 transcoder for monochrome tone-mapped clips (grayscale plus optional
 * master curve), with optional colour overlays blended on top.
 *
 * Reuses each macroblock's partitions, references, motion vectors and intra modes from the source
 * bitstream instead of running motion search or mode search. Inter predictions run in one bulk
 * `reconstructSamples` call into the output planes, and tone mapping plus residual coding run in
 * WebAssembly SIMD (`kernel/assembly/tone.as`). Chroma stays 128 outside patches so chroma work is
 * skipped whenever no patch or patched reference touches the picture.
 */

import {
	blendPicturePatch,
	type PicturePatch,
	type PlanarPicture
} from '../../media/planar-picture';
import { nalType, packetNals, unescapeNal } from './bits.ts';
import { deblockPicture } from './deblock.ts';
import { kernel, kernelTables, setGrowth } from './kernel/kernel.ts';
import {
	allocate,
	bytesAt,
	heap,
	release,
	releaseScratchIfIdle,
	scratchBlock
} from './kernel/memory.ts';
import { setParameters } from './kernel/parameters.ts';
import { unsupportedEdit } from './parameter-sets.ts';
import { coverMacroblocks } from './patch-cover.ts';
import {
	COEFS_PER_MB,
	createPlanes,
	I_4X4,
	P_16X16,
	P_16X8,
	P_8X16,
	P_SKIP,
	PictureSyntax,
	planesAddress,
	releasePlanes,
	SUB_4X4,
	SUB_4X8,
	SUB_8X4,
	type Planes
} from './picture.ts';
import { reconstructSamples } from './reconstruct.ts';
import { ReferencePictures } from './reference-pictures.ts';
import { hasActivePredWeights, parseSliceHeader, slicePpsId } from './slice-header.ts';
import { parseSliceData } from './slice-parser.ts';
import { writeSliceData } from './slice-writer.ts';
import { StreamJoinError, type JoinState, type StreamJoiner } from './stream-joiner.ts';
import type { PictureParameters, SequenceParameters, SliceHeader } from './stream-types.ts';
import { buildToneTables, type ToneMap } from './tone-map.ts';

export interface TonePicture {
	/** The picture's packet as stored in the source, or null to show the previous picture again. */
	packet: Uint8Array | null;
	/** Drawn on top, bottom first. */
	patches: readonly PicturePatch[];
}

/** Base QP bounds for repeated-picture patches; live slices use the same limits in `tone.as`. */
const MIN_QP = 16;
const MAX_PATCH_QP = 22;

/** Target output-to-source byte ratio window for bit-budget QP trimming. */
const RC_HIGH_RATIO = 0.86;
const RC_LOW_RATIO = 0.72;
const RC_MIN_ADJ = -4;
const RC_MAX_ADJ = 6;

const PADDED_LUMA_BYTES = 512;

interface SourceSlice {
	nal: Uint8Array;
	header: SliceHeader;
	references: number[];
}

interface SourcePicture {
	slices: SourceSlice[];
	pps: PictureParameters;
	sps: SequenceParameters;
	bytes: number;
}

interface OutputFrame {
	planes: Planes;
	/** Non-null when any chroma sample in `planes` is not 128; one byte per MB. */
	chromaDirty: Uint8Array | null;
	/** Non-null when patches were blended onto this picture; one byte per MB. */
	patchedCover: Uint8Array | null;
}

interface PooledOutput {
	planes: Planes;
	cleanChroma: boolean;
}

interface Workspace {
	mbCount: number;
	srcPic: PictureSyntax;
	outPic: PictureSyntax;
	repeated: PictureSyntax | null;
	target: Planes;
	targetPlanar: PlanarPicture;
	targetChromaDirty: boolean;
	paddedLumaAddr: number;
	coverAddr: number;
	cover: Uint8Array;
	chromaMaskAddr: number;
	chromaMask: Uint8Array;
	matchedAddr: number;
	matched: Uint8Array;
	interMask: Uint8Array;
	srcPool: Planes[];
	outPool: PooledOutput[];
	skipData: Uint8Array | null;
	/** Running QP adjustment carried smoothly across GOPs so IDR frames do not pulse. */
	rcAdj: number;
	rcStarted: boolean;
}

/** Filter only the luma plane in place, skipping constant-128 or negligible chroma edges. */
function deblockLumaOnly(
	picture: PictureSyntax,
	headers: readonly SliceHeader[],
	lists: ReadonlyArray<readonly Planes[]>,
	planes: Planes,
	clearMask = 0
): void {
	const { slices, identities } = kernelTables();
	const seen: Planes[] = [];
	for (let slice = 0; slice < headers.length; slice++) {
		const header = headers[slice]!;
		slices[slice * 4] = header.disableDeblocking;
		slices[slice * 4 + 1] = header.alphaOffset;
		slices[slice * 4 + 2] = header.betaOffset;
		const list = lists[slice] ?? [];
		for (let i = 0; i < list.length; i++) {
			let id = seen.indexOf(list[i]!);
			if (id < 0) id = seen.push(list[i]!) - 1;
			identities[slice * 32 + i] = id;
		}
	}
	const scratch = scratchBlock('coded blocks', picture.mbCount * 2);
	kernel().deblockLuma(picture.address, planesAddress(planes), scratch, clearMask);
}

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

/** Whether any chroma sample in macroblock `(mbX, mbY)` is not 128. */
function macroblockChromaNonNeutral(planes: Planes, mbX: number, mbY: number): boolean {
	const cs = planes.width >> 1;
	const u = planes.u;
	const v = planes.v;
	let pos = mbY * 8 * cs + mbX * 8;
	for (let y = 0; y < 8; y++, pos += cs) {
		for (let x = 0; x < 8; x++) {
			if (u[pos + x] !== 128 || v[pos + x] !== 128) return true;
		}
	}
	return false;
}

/** Find macroblocks whose chroma planes deviate from 128, or null when the entire picture is 128. */
function findDirtyChroma(planes: Planes, mbWidth: number, mbHeight: number): Uint8Array | null {
	let dirty: Uint8Array | null = null;
	for (let mbY = 0; mbY < mbHeight; mbY++) {
		for (let mbX = 0; mbX < mbWidth; mbX++) {
			if (!macroblockChromaNonNeutral(planes, mbX, mbY)) continue;
			dirty ??= new Uint8Array(mbWidth * mbHeight);
			dirty[mbY * mbWidth + mbX] = 1;
		}
	}
	return dirty;
}

/** Whether a chroma motion-compensated block touches any macroblock marked in `dirty`. */
function blockReadsDirtyChroma(
	dirty: Uint8Array,
	mbWidth: number,
	mbHeight: number,
	x: number,
	y: number,
	width: number,
	height: number,
	mvx: number,
	mvy: number
): boolean {
	const cx = (x >> 1) + (mvx >> 3);
	const cy = (y >> 1) + (mvy >> 3);
	const extraX = (mvx & 7) === 0 ? 0 : 1;
	const extraY = (mvy & 7) === 0 ? 0 : 1;
	const x0 = Math.min(mbWidth - 1, Math.max(0, cx >> 3));
	const y0 = Math.min(mbHeight - 1, Math.max(0, cy >> 3));
	const x1 = Math.max(0, Math.min(mbWidth - 1, (cx + (width >> 1) + extraX - 1) >> 3));
	const y1 = Math.max(0, Math.min(mbHeight - 1, (cy + (height >> 1) + extraY - 1) >> 3));
	for (let by = y0; by <= y1; by++) {
		const row = by * mbWidth;
		for (let bx = x0; bx <= x1; bx++) {
			if (dirty[row + bx] !== 0) return true;
		}
	}
	return false;
}

/** Whether an inter macroblock's partitions read any non-128 chroma from `refs`. */
function interReadsDirtyChroma(
	picture: PictureSyntax,
	mb: number,
	refs: readonly OutputFrame[]
): boolean {
	const kind = picture.kind[mb]!;
	const mbWidth = picture.mbWidth;
	const mbHeight = picture.mbHeight;
	const x = (mb % mbWidth) * 16;
	const y = ((mb / mbWidth) | 0) * 16;
	const r = mb * 4;
	const v = mb * 32;
	const mv = picture.mv;
	const ref = picture.ref;
	if (kind <= P_16X16) {
		const dirty = refs[ref[r]!]!.chromaDirty;
		return (
			dirty !== null &&
			blockReadsDirtyChroma(dirty, mbWidth, mbHeight, x, y, 16, 16, mv[v]!, mv[v + 1]!)
		);
	}
	if (kind === P_16X8) {
		const d0 = refs[ref[r]!]!.chromaDirty;
		if (
			d0 !== null &&
			blockReadsDirtyChroma(d0, mbWidth, mbHeight, x, y, 16, 8, mv[v]!, mv[v + 1]!)
		)
			return true;
		const d1 = refs[ref[r + 2]!]!.chromaDirty;
		return (
			d1 !== null &&
			blockReadsDirtyChroma(d1, mbWidth, mbHeight, x, y + 8, 16, 8, mv[v + 16]!, mv[v + 17]!)
		);
	}
	if (kind === P_8X16) {
		const d0 = refs[ref[r]!]!.chromaDirty;
		if (
			d0 !== null &&
			blockReadsDirtyChroma(d0, mbWidth, mbHeight, x, y, 8, 16, mv[v]!, mv[v + 1]!)
		)
			return true;
		const d1 = refs[ref[r + 1]!]!.chromaDirty;
		return (
			d1 !== null &&
			blockReadsDirtyChroma(d1, mbWidth, mbHeight, x + 8, y, 8, 16, mv[v + 4]!, mv[v + 5]!)
		);
	}
	for (let b8 = 0; b8 < 4; b8++) {
		const dirty = refs[ref[r + b8]!]!.chromaDirty;
		if (dirty === null) continue;
		const sub = picture.sub[r + b8]!;
		const w = sub === SUB_4X8 || sub === SUB_4X4 ? 4 : 8;
		const h = sub === SUB_8X4 || sub === SUB_4X4 ? 4 : 8;
		const bx = (b8 & 1) * 8;
		const by = (b8 >> 1) * 8;
		for (let py = by; py < by + 8; py += h) {
			for (let px = bx; px < bx + 8; px += w) {
				const at = v + (py + (px >> 2)) * 2;
				if (
					blockReadsDirtyChroma(
						dirty,
						mbWidth,
						mbHeight,
						x + px,
						y + py,
						w,
						h,
						mv[at]!,
						mv[at + 1]!
					)
				)
					return true;
			}
		}
	}
	return false;
}

export class ToneTranscoder {
	private workspace: Workspace | null = null;
	private readonly paddedLuma: Uint8Array;
	/** Called with every deblocked output picture before its memory is recycled. For tests. */
	inspect?: (index: number, output: Planes) => void;

	constructor(
		private readonly joiner: StreamJoiner,
		private readonly input: number,
		private readonly tone: ToneMap
	) {
		this.paddedLuma = buildToneTables(tone).paddedLuma;
	}

	/** Give back the WebAssembly kernel memory held for reuse. */
	release(): void {
		const ws = this.workspace;
		if (ws === null) return;
		this.workspace = null;
		ws.srcPic.release();
		ws.outPic.release();
		ws.repeated?.release();
		releasePlanes(ws.target);
		release(ws.paddedLumaAddr, PADDED_LUMA_BYTES);
		release(ws.coverAddr, ws.mbCount);
		release(ws.chromaMaskAddr, ws.mbCount);
		release(ws.matchedAddr, ws.mbCount);
		for (const planes of ws.srcPool) releasePlanes(planes);
		for (const entry of ws.outPool) releasePlanes(entry.planes);
		releaseScratchIfIdle();
	}

	/**
	 * Transcode one closed group of pictures (starting at an IDR picture) with the tone map and
	 * optional overlays. Returns one output packet per entry.
	 */
	splice(pictures: readonly TonePicture[], state: JoinState): Uint8Array[] {
		const { mbWidth, mbHeight } = this.joiner.sps;
		if (this.workspace === null) {
			const mbCount = mbWidth * mbHeight;
			const target = createPlanes(mbWidth, mbHeight);
			target.u.fill(128);
			target.v.fill(128);
			const targetPlanar: PlanarPicture = {
				format: 'I420',
				width: target.width,
				height: target.height,
				data: bytesAt(target.y.byteOffset, (target.y.length * 3) >> 1)
			};
			const paddedLumaAddr = allocate(PADDED_LUMA_BYTES);
			heap.set(this.paddedLuma, paddedLumaAddr);
			const coverAddr = allocate(mbCount);
			const chromaMaskAddr = allocate(mbCount);
			const matchedAddr = allocate(mbCount);
			this.workspace = {
				mbCount,
				srcPic: new PictureSyntax(mbWidth, mbHeight, 0),
				outPic: new PictureSyntax(mbWidth, mbHeight, 0),
				repeated: null,
				target,
				targetPlanar,
				targetChromaDirty: false,
				paddedLumaAddr,
				coverAddr,
				cover: bytesAt(coverAddr, mbCount),
				chromaMaskAddr,
				chromaMask: bytesAt(chromaMaskAddr, mbCount),
				matchedAddr,
				matched: bytesAt(matchedAddr, mbCount),
				interMask: new Uint8Array(mbCount),
				srcPool: [],
				outPool: [],
				skipData: null,
				rcAdj: 0,
				rcStarted: false
			};
		}
		const before = { ...state };
		const prevRcAdj = this.workspace.rcAdj;
		const prevRcStarted = this.workspace.rcStarted;
		try {
			const group = new GroupToneTranscode(
				this.joiner,
				this.input,
				this.tone,
				this.workspace,
				pictures,
				state
			);
			group.inspect = this.inspect;
			return group.run();
		} catch (error) {
			Object.assign(state, before);
			this.workspace.rcAdj = prevRcAdj;
			this.workspace.rcStarted = prevRcStarted;
			if (error instanceof StreamJoinError) throw error;
			const reason = error instanceof Error ? error.message : String(error);
			throw new StreamJoinError(`The pictures cannot be transcoded. ${reason}`);
		}
	}
}

class GroupToneTranscode {
	inspect?: ToneTranscoder['inspect'];
	private readonly mbWidth: number;
	private readonly mbHeight: number;
	private readonly mbCount: number;
	private readonly sources: Array<SourcePicture | null> = [];
	private readonly shown: number[] = [];
	private readonly lastUse: number[] = [];
	private readonly replaced = new Map<number, number>();
	private readonly srcFrames = new Map<number, Planes>();
	private readonly outFrames = new Map<number, OutputFrame>();
	private readonly singleReference: boolean;
	private lastWasReference = true;
	private gopSrcBytes = 0;
	private gopOutBytes = 0;

	constructor(
		private readonly joiner: StreamJoiner,
		private readonly input: number,
		private readonly tone: ToneMap,
		private readonly workspace: Workspace,
		private readonly pictures: readonly TonePicture[],
		private readonly join: JoinState
	) {
		this.mbWidth = joiner.sps.mbWidth;
		this.mbHeight = joiner.sps.mbHeight;
		this.mbCount = this.mbWidth * this.mbHeight;
		this.readHeaders();
		this.singleReference = this.sources.every(
			(source) =>
				source === null ||
				(source.sps.maxRefFrames <= 1 &&
					source.slices.every((slice) => slice.header.numRefIdx <= 1))
		);
	}

	run(): Uint8Array[] {
		try {
			return this.pictures.map((_, index) => {
				const packet = this.sources[index] === null ? this.repeat(index) : this.transcode(index);
				this.release(index);
				return packet;
			});
		} finally {
			this.workspace.srcPic.releaseCoefs();
			this.workspace.outPic.releaseCoefs();
			this.workspace.repeated?.releaseCoefs();
		}
	}

	private readHeaders(): void {
		const { pictures, sources, shown } = this;
		if (pictures.length === 0) throw new StreamJoinError('There are no pictures to transcode.');
		const input = this.joiner.inputs[this.input]!;
		let tracker: ReferencePictures<number> | null = null;
		for (const [index, { packet }] of pictures.entries()) {
			this.lastUse[index] = index;
			if (packet === null) {
				if (index === 0) throw new StreamJoinError('There is no picture to repeat.');
				sources.push(null);
				shown.push(shown[index - 1]!);
				this.lastUse[shown[index]!] = index;
				continue;
			}
			const slices: SourceSlice[] = [];
			let bytes = 0;
			let ppsId = -1;
			let pps!: PictureParameters;
			let sps!: SequenceParameters;
			for (const nal of packetNals(packet, input.lengthSize)) {
				const type = nalType(nal);
				if (type >= 2 && type <= 4) throw new StreamJoinError('The stream uses data partitions.');
				if (type !== 1 && type !== 5) continue;
				bytes += nal.length + 4;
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
				if (!header || header.type === 1)
					throw new StreamJoinError('The stream has slices other than plain I and P.');
				if (hasActivePredWeights(header.predWeightTable))
					throw new StreamJoinError('The stream uses weighted prediction.');
				if (slices.length === 0) {
					if (header.firstMb !== 0) throw new StreamJoinError('A picture is incomplete.');
					if ((header.nalType === 5) !== (index === 0))
						throw new StreamJoinError('A group must have its only IDR picture first.');
					tracker!.start(header);
				}
				const references = tracker!.list(header);
				for (const reference of references) this.lastUse[reference] = index;
				slices.push({ nal, header, references });
			}
			if (slices.length === 0) throw new StreamJoinError('A packet has no picture.');
			if (slices.length > 255) throw new StreamJoinError('A picture has too many slices.');
			tracker!.finish(slices[0]!.header, index);
			sources.push({ slices, pps, sps, bytes });
			shown.push(index);
		}
	}

	private acquireSrc(): Planes {
		const used = new Set(this.srcFrames.values());
		let free = this.workspace.srcPool.find((planes) => !used.has(planes));
		if (!free) {
			free = createPlanes(this.mbWidth, this.mbHeight);
			this.workspace.srcPool.push(free);
		}
		return free;
	}

	private acquireOut(): PooledOutput {
		const used = new Set<Planes>();
		for (const frame of this.outFrames.values()) used.add(frame.planes);
		let entry = this.workspace.outPool.find((candidate) => !used.has(candidate.planes));
		if (!entry) {
			const planes = createPlanes(this.mbWidth, this.mbHeight);
			planes.u.fill(128);
			planes.v.fill(128);
			entry = { planes, cleanChroma: true };
			this.workspace.outPool.push(entry);
		} else if (!entry.cleanChroma) {
			entry.planes.u.fill(128);
			entry.planes.v.fill(128);
			entry.cleanChroma = true;
		}
		return entry;
	}

	private release(index: number): void {
		const outFrame = this.outFrames.get(index);
		if (outFrame && this.inspect) this.inspect(index, outFrame.planes);
		for (const position of this.srcFrames.keys()) {
			const shown = this.shown[position]!;
			if (this.lastUse[shown]! <= index && shown !== this.shown[index + 1]) {
				this.srcFrames.delete(position);
			}
		}
		for (const position of this.outFrames.keys()) {
			const shown = this.shown[position]!;
			if (this.lastUse[shown]! <= index && shown !== this.shown[index + 1]) {
				this.outFrames.delete(position);
			}
		}
	}

	private outRef(position: number): OutputFrame {
		return this.outFrames.get(this.replaced.get(position) ?? position)!;
	}

	private prepareTarget(
		srcPlanes: Planes,
		hasPatches: boolean,
		patches: readonly PicturePatch[]
	): void {
		const ws = this.workspace;
		kernel().toneMapLuma(
			planesAddress(srcPlanes),
			ws.target.y.byteOffset,
			this.tone.cb,
			this.tone.cr,
			ws.paddedLumaAddr
		);
		if (hasPatches) {
			if (ws.targetChromaDirty) {
				ws.target.u.fill(128);
				ws.target.v.fill(128);
			}
			for (const patch of patches) blendPicturePatch(ws.targetPlanar, patch);
			ws.targetChromaDirty = true;
		} else if (ws.targetChromaDirty) {
			ws.target.u.fill(128);
			ws.target.v.fill(128);
			ws.targetChromaDirty = false;
		}
	}

	private transcode(index: number): Uint8Array {
		const source = this.sources[index]!;
		const { patches } = this.pictures[index]!;
		const ws = this.workspace;
		const { srcPic, outPic, interMask, cover, chromaMask } = ws;
		this.lastWasReference = source.slices[0]!.header.nalRefIdc !== 0;

		if (index === 0 && !ws.rcStarted) {
			const bytesPerMb = source.bytes / this.mbCount;
			ws.rcAdj = bytesPerMb > 22 ? -3 : bytesPerMb > 14 ? -1 : 0;
			ws.rcStarted = true;
		}

		// 1. Parse source picture.
		srcPic.reset();
		srcPic.reserveCoefLevels(Math.min(this.mbCount * COEFS_PER_MB, source.bytes * 16 + 16384));
		const headers: SliceHeader[] = [];
		const srcRefLists: Planes[][] = [];
		const outRefLists: OutputFrame[][] = [];
		const outRefPlaneLists: Planes[][] = [];
		let anyInterSlice = false;
		for (const [sliceIdx, { nal, header, references }] of source.slices.entries()) {
			const rbsp = unescapeNal(nal);
			const end = parseSliceData(rbsp, header, source.sps, source.pps, srcPic, sliceIdx);
			const expectedEnd = source.slices[sliceIdx + 1]?.header.firstMb ?? this.mbCount;
			if (end !== expectedEnd) throw new StreamJoinError('A picture is incomplete.');
			headers.push(header);
			if (header.type === 0) anyInterSlice = true;
			srcRefLists.push(references.map((at) => this.srcFrames.get(at)!));
			const oRefs = references.map((at) => this.outRef(at));
			outRefLists.push(oRefs);
			outRefPlaneLists.push(oRefs.map((frame) => frame.planes));
		}

		// 2. Reconstruct source picture S (exact samples + luma-only deblocking).
		const srcPlanes = this.acquireSrc();
		const wasm = kernel();
		reconstructSamples(srcPic, source.pps, srcRefLists, srcPlanes);
		srcPic.releaseCoefs();
		if (index === 0 || !this.singleReference) ws.matched.fill(0);
		deblockLumaOnly(
			srcPic,
			headers,
			srcRefLists,
			srcPlanes,
			this.singleReference && index > 0 ? ws.matchedAddr : 0
		);
		this.srcFrames.set(index, srcPlanes);

		// 3. Tone map S -> T and blend any colour overlays on top.
		const hasPatches = patches.length > 0 && coverMacroblocks(patches, this.mbWidth, cover) > 0;
		const anyRefChroma =
			anyInterSlice && outRefLists.some((refs) => refs.some((frame) => frame.chromaDirty !== null));
		const picHasChroma = hasPatches || anyRefChroma;
		this.prepareTarget(srcPlanes, hasPatches, patches);

		// 4. Reset output picture syntax from source and prepare chroma/inter state.
		const outEntry = this.acquireOut();
		const outPlanes = outEntry.planes;
		wasm.prepareToneOutput(srcPic.address, outPic.address);

		if (anyInterSlice) {
			if (picHasChroma) {
				const kinds = srcPic.kind;
				let interCount = 0;
				for (let mb = 0; mb < this.mbCount; mb++) {
					const isInter = kinds[mb]! < I_4X4 ? 1 : 0;
					interMask[mb] = isInter;
					interCount += isInter;
				}
				if (interCount === this.mbCount) {
					reconstructSamples(outPic, source.pps, outRefPlaneLists, outPlanes);
				} else if (interCount > 0) {
					reconstructSamples(outPic, source.pps, outRefPlaneLists, outPlanes, interMask);
				}
			} else {
				const { references } = kernelTables();
				for (let sliceIdx = 0; sliceIdx < outRefPlaneLists.length; sliceIdx++) {
					const refs = outRefPlaneLists[sliceIdx]!;
					for (let i = 0; i < refs.length; i++) {
						references[sliceIdx * 32 + i] = planesAddress(refs[i]!);
					}
				}
			}
		}

		// 5. Mark macroblocks that need chroma coding (patches or dirty chroma from references).
		if (picHasChroma) {
			if (hasPatches) chromaMask.set(cover);
			else chromaMask.fill(0);
			if (anyRefChroma) {
				const kinds = srcPic.kind;
				for (let sliceIdx = 0; sliceIdx < source.slices.length; sliceIdx++) {
					const oRefs = outRefLists[sliceIdx]!;
					if (headers[sliceIdx]!.type !== 0 || !oRefs.some((f) => f.chromaDirty !== null)) continue;
					const firstMb = headers[sliceIdx]!.firstMb;
					const endMb = headers[sliceIdx + 1]?.firstMb ?? this.mbCount;
					for (let mb = firstMb; mb < endMb; mb++) {
						if (
							chromaMask[mb] === 0 &&
							kinds[mb]! < I_4X4 &&
							interReadsDirtyChroma(srcPic, mb, oRefs)
						) {
							chromaMask[mb] = 1;
						}
					}
				}
			}
		}

		// 6. Encode slices in WebAssembly SIMD (with luma-only inter prediction when monochrome).
		outPic.reserveCoefLevels(Math.min(this.mbCount * COEFS_PER_MB, source.bytes * 12 + 16384));
		setParameters(source.pps);
		setGrowth(outPic);
		const targetAddr = planesAddress(ws.target);
		const outAddr = planesAddress(outPlanes);
		const coverAddr = hasPatches ? ws.coverAddr : 0;
		const chromaAddr = picHasChroma ? ws.chromaMaskAddr : 0;
		const listsBase = !picHasChroma ? kernelTables().lists : 0;
		const useMatched = !picHasChroma && this.singleReference;
		if (!useMatched) ws.matched.fill(0);
		const matchedAddr = useMatched ? ws.matchedAddr : 0;
		let codedMbs = 0;
		for (let sliceIdx = 0; sliceIdx < source.slices.length; sliceIdx++) {
			const header = headers[sliceIdx]!;
			const firstMb = header.firstMb;
			const endMb = headers[sliceIdx + 1]?.firstMb ?? this.mbCount;
			const listsAddr = listsBase !== 0 && header.type === 0 ? listsBase + sliceIdx * 128 : 0;
			codedMbs += wasm.encodeToneSlice(
				srcPic.address,
				outPic.address,
				targetAddr,
				outAddr,
				matchedAddr,
				listsAddr,
				firstMb,
				endMb,
				header.qp,
				ws.rcAdj,
				coverAddr,
				chromaAddr
			);
		}

		// 7. Deblock O (luma-only when chroma is constant 128, bit-exact with full deblocking).
		let chromaDirty: Uint8Array | null = null;
		if (picHasChroma) {
			deblockPicture(outPic, headers, source.pps, outRefPlaneLists, outPlanes);
			outEntry.cleanChroma = false;
			chromaDirty = findDirtyChroma(outPlanes, this.mbWidth, this.mbHeight);
		} else {
			deblockLumaOnly(outPic, headers, outRefPlaneLists, outPlanes, matchedAddr);
		}
		this.outFrames.set(index, {
			planes: outPlanes,
			chromaDirty,
			patchedCover: hasPatches ? cover.slice() : null
		});

		// 8. Write slices and update gentle bit-budget QP feedback.
		const writer = this.joiner.startPicture(this.input, this.join);
		for (let sliceIdx = 0; sliceIdx < source.slices.length; sliceIdx++) {
			const header = headers[sliceIdx]!;
			const firstMb = header.firstMb;
			const endMb = headers[sliceIdx + 1]?.firstMb ?? this.mbCount;
			const data = writeSliceData(outPic, header, source.sps, source.pps, sliceIdx, firstMb, endMb);
			writer.startSlice(header).appendBits(data, 0, data.length * 8);
			writer.endSlice();
		}
		const packet = writer.finish();
		outPic.releaseCoefs();
		if (!hasPatches) {
			this.gopSrcBytes += source.bytes;
			this.gopOutBytes += packet.length;
			const ratio = this.gopOutBytes / this.gopSrcBytes;
			if (ratio > RC_HIGH_RATIO && ws.rcAdj < RC_MAX_ADJ) {
				ws.rcAdj++;
			} else if (
				anyInterSlice &&
				ratio < RC_LOW_RATIO &&
				codedMbs * 2 > this.mbCount &&
				ws.rcAdj > RC_MIN_ADJ
			) {
				ws.rcAdj--;
			}
		}
		return packet;
	}

	/** Repeat the previous shown picture with this position's patches. */
	private repeat(index: number): Uint8Array {
		const { join, workspace: ws, singleReference } = this;
		const at = this.shown[index]!;
		const { slices, pps, sps } = this.sources[at]!;
		const last = slices[0]!.header;
		if (last.nalRefIdc === 0) throw new StreamJoinError('A repeated picture is not a reference.');
		if (last.longTermReference || last.marking?.some(([operation]) => operation > 2))
			throw new StreamJoinError('A repeated picture is a long-term reference.');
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

		const { patches } = this.pictures[index]!;
		const { cover, chromaMask } = ws;
		const repeated = (ws.repeated ??= new PictureSyntax(this.mbWidth, this.mbHeight, 0));
		const { sps: outputSps } = this.joiner;
		const before = this.outRef(at);
		const covered = patches.length > 0 ? coverMacroblocks(patches, this.mbWidth, cover) : 0;
		let data: Uint8Array | null = null;

		if (covered === 0 && before.chromaDirty === null && before.patchedCover === null) {
			this.outFrames.set(index, before);
			if (ws.skipData === null) {
				resetRepeated(repeated, header.qp);
				ws.skipData = writeSliceData(repeated, header, outputSps, pps, 0, 0, this.mbCount).slice();
			}
			data = ws.skipData;
		} else {
			const hasPatches = covered > 0;
			const nextPatchedCover = hasPatches ? cover.slice() : null;
			if (before.patchedCover !== null) {
				if (!hasPatches) cover.set(before.patchedCover);
				else
					for (let mb = 0; mb < this.mbCount; mb++)
						cover[mb] = cover[mb]! | before.patchedCover[mb]!;
			}
			const needChroma = hasPatches || before.chromaDirty !== null;
			if (needChroma) {
				if (hasPatches) chromaMask.set(nextPatchedCover!);
				else chromaMask.fill(0);
				if (before.chromaDirty !== null) {
					for (let mb = 0; mb < this.mbCount; mb++) {
						chromaMask[mb] = chromaMask[mb]! | before.chromaDirty[mb]!;
					}
				}
			}

			const srcPlanes = this.srcFrames.get(at)!;
			this.prepareTarget(srcPlanes, hasPatches, patches);
			const outEntry = this.acquireOut();
			const out = outEntry.planes;
			out.y.set(before.planes.y);
			if (before.chromaDirty !== null) {
				out.u.set(before.planes.u);
				out.v.set(before.planes.v);
			}

			ws.matched.fill(0);
			const qp = Math.min(MAX_PATCH_QP, Math.max(MIN_QP, last.qp));
			resetRepeated(repeated, qp);
			setParameters(pps);
			setGrowth(repeated);
			kernel().encodeToneSlice(
				repeated.address,
				repeated.address,
				planesAddress(ws.target),
				planesAddress(out),
				0,
				0,
				0,
				this.mbCount,
				header.qp,
				0,
				ws.coverAddr,
				needChroma ? ws.chromaMaskAddr : 0
			);

			let chromaDirty: Uint8Array | null = null;
			if (needChroma) {
				deblockPicture(repeated, [header], pps, [[before.planes]], out);
				outEntry.cleanChroma = false;
				chromaDirty = findDirtyChroma(out, this.mbWidth, this.mbHeight);
			} else {
				deblockLumaOnly(repeated, [header], [[before.planes]], out);
			}
			this.outFrames.set(index, { planes: out, chromaDirty, patchedCover: nextPatchedCover });
			data = writeSliceData(repeated, header, outputSps, pps, 0, 0, this.mbCount);
			repeated.releaseCoefs();
		}

		if (singleReference) this.replaced.set(at, index);
		const { sourceRefFrameNum, sourcePocMsb, sourcePocLsb, lastSourcePoc } = join;
		join.lastSourcePoc = -Infinity;
		const writer = this.joiner.startPicture(this.input, join);
		writer.startSlice(header).appendBits(data, 0, data.length * 8);
		writer.endSlice();
		Object.assign(join, { sourceRefFrameNum, sourcePocMsb, sourcePocLsb, lastSourcePoc });
		return writer.finish();
	}
}
