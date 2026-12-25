/**
 * Parses CABAC slice data of I and P slices (7.3.4, 7.3.5 and 9.3) into a `PictureSyntax`. The work
 * is done by kernel/assembly/slice-parser.as.
 *
 * What the picture holds after parsing, beyond the comments in picture.ts:
 * - `cbp` is 47 and all `nonZero` entries are 16 for I_PCM, 0 for P_SKIP.
 * - `sub` is only set for P_8X8, `intraMode` only for I_4X4 and I_8X8, `intra16Mode` only for
 *   I_16X16. `intraChromaMode` and `transform8x8` are 0 where they do not apply.
 */
import { kernel, kernelTables, setGrowth } from './kernel/kernel.ts';
import {
	allocate,
	bytesAt,
	grow,
	heap,
	isShared,
	release,
	scratchBlock,
	trim,
	wordsAt
} from './kernel/memory.ts';
import { setParameters } from './kernel/parameters.ts';
import type { PictureSyntax } from './picture.ts';
import type { PictureParameters, SequenceParameters, SliceHeader } from './stream-types.ts';

/** `cbp` of an I_PCM macroblock: everything counts as coded for its neighbours. */
export const PCM_CBP = 47;
/** Context states per slice: ctxIdx 0..459. */
export const CONTEXT_COUNT = 460;
const HEADER_BYTES = 64;
/** Zeros after the slice, which the decoder may read ahead. */
const PADDING = 64;
/** More than one macroblock can take, because the end is only checked between macroblocks. */
const OVERRUN = 1 << 14;
/** Headroom checked before each block/macroblock when logging replay bins. */
const REPLAY_HEADROOM = 4096;

/** By the kernel's failure codes. */
const FAILURES = [
	'',
	'Invalid CABAC escape code',
	'Invalid mb_qp_delta',
	'Invalid ref_idx',
	'The slice ends inside an I_PCM macroblock',
	'The slice ends too early',
	'The slice has more macroblocks than the picture'
];

/**
 * Decoder states at macroblock starts, from which `writeSliceData` continues a slice whose
 * beginning did not change. The parser fills one at the start of every macroblock row and one at
 * `named`. Reused between pictures; the memory is the kernel's, see picture.ts.
 */
export class SliceCheckpoints {
	/** A macroblock to record in addition to the row starts, or -1. */
	named = -1;
	/** Macroblock of each entry or -1. The last entry is the named one. */
	readonly mb: Int32Array;
	readonly slice: Uint8Array;
	/** Bits of the RBSP read by the decoder. */
	readonly position: Int32Array;
	readonly range: Int32Array;
	readonly offset: Int32Array;
	readonly contexts: Uint8Array;
	/** Where the kernel finds them: `Checkpoints` of kernel/assembly/layout.as. */
	readonly address: number;
	private readonly bytes: number;

	constructor(
		readonly mbWidth: number,
		readonly mbHeight: number
	) {
		const entries = mbHeight + 1;
		this.bytes = HEADER_BYTES + entries * (4 * 4 + CONTEXT_COUNT + 1);
		this.address = allocate(this.bytes);
		const words = this.address + HEADER_BYTES;
		const contexts = words + entries * 16;
		const slice = contexts + entries * CONTEXT_COUNT;
		this.mb = wordsAt(words, entries).fill(-1);
		this.position = wordsAt(words + entries * 4, entries);
		this.range = wordsAt(words + entries * 8, entries);
		this.offset = wordsAt(words + entries * 12, entries);
		this.contexts = bytesAt(contexts, entries * CONTEXT_COUNT);
		this.slice = bytesAt(slice, entries);
		wordsAt(this.address, 6).set(
			[this.mb, this.slice, this.position, this.range, this.offset, this.contexts].map(
				(array) => array.byteOffset
			)
		);
	}

	/** Give the kernel's memory back. The checkpoints must not be used afterwards. */
	release(): void {
		release(this.address, this.bytes);
	}

	/** Forget the previous picture. */
	reset(): void {
		this.mb.fill(-1);
	}

	/** The last entry of a slice at or before a macroblock, or -1. */
	find(mb: number, slice: number): number {
		const last = this.mbHeight;
		const row = Math.floor(mb / this.mbWidth);
		const named = this.mb[last]!;
		if (named <= mb && named > row * this.mbWidth && this.slice[last] === slice) return last;
		return this.mb[row] === row * this.mbWidth && this.slice[row] === slice ? row : -1;
	}
}

/**
 * Packed CABAC bins logged during `parseSliceData` so unchanged macroblocks after a change can be
 * re-encoded without deriving syntax again. Reused between pictures; lives in kernel memory.
 */
export class ReplayLog {
	readonly address: number;
	private readonly header: Int32Array;
	private readonly mbSlice: Uint8Array;
	private readonly bytes: number;
	private entriesAt: number;
	private entriesCapacity: number;

	constructor(mbCount: number, initialEntries = 0) {
		this.bytes = HEADER_BYTES + (mbCount + 1) * 4 + mbCount * 2;
		this.address = allocate(this.bytes);
		const mbOffset = this.address + HEADER_BYTES;
		const mbMeta = mbOffset + (mbCount + 1) * 4;
		const mbSlice = mbMeta + mbCount;
		this.entriesCapacity = initialEntries;
		this.entriesAt = initialEntries > 0 ? allocate(initialEntries * 2, false) : 0;
		this.header = wordsAt(this.address, 8);
		this.mbSlice = bytesAt(mbSlice, mbCount).fill(255);
		this.header.set([0, 0, initialEntries, this.entriesAt, mbOffset, mbMeta, mbSlice, 0]);
	}

	/** Prepare to log a new picture starting from macroblock `from`. */
	reset(from = 0): void {
		this.header[0] = from;
		this.header[1] = 0;
		this.header[7] = 0;
		this.mbSlice.fill(255);
	}

	/** Non-zero while the kernel is requesting more room for replay entries. */
	get wantGrow(): number {
		return this.header[7]!;
	}

	/** Ensure room for at least `entries` packed bins before parsing. */
	reserve(entries: number): void {
		const nextCap = Math.ceil(Math.max(1, entries) / 32) * 32;
		if (nextCap <= this.entriesCapacity) return;
		const oldAt = this.entriesAt;
		const oldCap = this.entriesCapacity;
		const usedBytes = this.header[1]! * 2;
		const nextAt =
			oldCap > 0
				? grow(oldAt, oldCap * 2, nextCap * 2, usedBytes, false)
				: allocate(nextCap * 2, false);
		this.entriesAt = nextAt;
		this.entriesCapacity = nextCap;
		this.header[2] = nextCap;
		this.header[3] = nextAt;
	}

	/** Grow the entry buffer in kernel memory to fit at least `count + need` entries. */
	grow(need = REPLAY_HEADROOM): void {
		const oldAt = this.entriesAt;
		const oldCap = this.entriesCapacity;
		const minCap = this.header[1]! + need;
		let nextCap = oldCap;
		while (nextCap < minCap) {
			nextCap =
				nextCap < 4096
					? Math.max(nextCap * 2, 64)
					: nextCap < 65536
						? nextCap * 2
						: nextCap + (nextCap >> 1);
		}
		nextCap = Math.ceil(nextCap / 32) * 32;
		const usedBytes = this.header[1]! * 2;
		const nextAt =
			oldCap > 0
				? grow(oldAt, oldCap * 2, nextCap * 2, usedBytes, false)
				: allocate(nextCap * 2, false);
		this.entriesAt = nextAt;
		this.entriesCapacity = nextCap;
		this.header[2] = nextCap;
		this.header[3] = nextAt;
		this.header[7] = 0;
	}

	/** Trim unused replay entry storage in place back to the allocator. */
	trim(): void {
		if (this.entriesCapacity === 0) return;
		const used = this.header[1]!;
		if (used <= 0) {
			this.releaseEntries();
			return;
		}
		const wanted = Math.ceil(used / 32) * 32;
		if (wanted >= this.entriesCapacity) return;
		trim(this.entriesAt, this.entriesCapacity * 2, wanted * 2);
		this.entriesCapacity = wanted;
		this.header[2] = wanted;
	}

	/** Release the entry buffer while keeping the log header reusable for the next group. */
	releaseEntries(): void {
		if (this.entriesCapacity > 0) release(this.entriesAt, this.entriesCapacity * 2);
		this.entriesAt = 0;
		this.entriesCapacity = 0;
		this.header[1] = 0;
		this.header[2] = 0;
		this.header[3] = 0;
		this.header[7] = 0;
	}

	/** Total kernel bytes held by this log. */
	get byteLength(): number {
		return this.bytes + this.entriesCapacity * 2;
	}

	/** Give the kernel's memory back. The log must not be used afterwards. */
	release(): void {
		this.releaseEntries();
		release(this.address, this.bytes);
	}
}

/**
 * Parse the slice whose header is `header` and return the macroblock after its last one. `rbsp` is
 * the unescaped NAL unit with its header byte. Call `picture.reset()` before the first slice.
 * With `keepLevels`, only macroblocks with non-zero bytes store their transform levels; others keep
 * `nonZero` counts and metadata with `coefStart` set to -1.
 */
export function parseSliceData(
	rbsp: Uint8Array,
	header: SliceHeader,
	_sps: SequenceParameters,
	pps: PictureParameters,
	picture: PictureSyntax,
	sliceIndex: number,
	checkpoints?: SliceCheckpoints,
	replay?: ReplayLog,
	keepLevels?: Uint8Array,
	colZero?: Uint8Array
): number {
	const first = header.firstMb;
	const start = (header.dataBit + 7) >> 3;
	if (!pps.cabac) throw new Error('Only CABAC slices can be parsed');
	if (first >= picture.mbCount) throw new Error('The slice starts outside the picture');
	if (rbsp.length < start + 2) throw new Error('The slice has no data');
	if (header.cabacInitIdc > 2) throw new Error('Invalid cabac_init_idc');
	const input = scratchBlock('slice', rbsp.length + OVERRUN);
	heap.set(rbsp, input);
	heap.fill(0, input + rbsp.length, input + rbsp.length + PADDING);
	let keepAt = 0;
	if (keepLevels) {
		if (isShared(keepLevels)) keepAt = keepLevels.byteOffset;
		else {
			keepAt = scratchBlock('keepLevels', picture.mbCount);
			heap.set(keepLevels.subarray(0, picture.mbCount), keepAt);
		}
	}
	let colZeroAt = 0;
	if (colZero) {
		if (isShared(colZero)) colZeroAt = colZero.byteOffset;
		else {
			colZeroAt = scratchBlock('colZero', picture.mbCount);
			heap.set(colZero.subarray(0, picture.mbCount), colZeroAt);
		}
	}
	setParameters(pps);
	setGrowth(
		replay
			? {
					growCoefs() {
						const need = replay.wantGrow;
						if (need > 0) replay.grow(need);
						else picture.growCoefs();
					}
				}
			: picture
	);
	const end = kernel().parseSlice(
		picture.address,
		input,
		rbsp.length,
		start,
		first,
		header.type,
		header.cabacInitIdc,
		header.qp,
		header.numRefIdx,
		sliceIndex,
		scratchBlock('neighbours', picture.mbWidth * 24),
		checkpoints ? checkpoints.address : 0,
		checkpoints ? checkpoints.named : -1,
		replay ? replay.address : 0,
		keepAt,
		header.numRefIdxL1 ?? 0,
		colZeroAt
	);
	if (end < 0) throw new Error(FAILURES[-end]);
	return end;
}

/** Compute per-MB 4-bit `colZeroFlag` masks for a decoded reference picture (H.264 8.4.1.2.2). */
export function computeColZero(picture: PictureSyntax, into?: Uint8Array): Uint8Array {
	const out = into ?? new Uint8Array(picture.mbCount);
	const at = scratchBlock('colZeroOut', picture.mbCount);
	kernel().computeColZero(picture.address, at);
	out.set(heap.subarray(at, at + picture.mbCount));
	return out;
}

/**
 * The most probable Intra4x4 or Intra8x8 mode of the block at `ras` (8.3.1.1 and 8.3.2.1).
 */
export function predictIntraMode(
	picture: PictureSyntax,
	mb: number,
	flags: number,
	ras: number,
	constrainedIntraPred: boolean
): number {
	kernelTables().parameters[2] = constrainedIntraPred ? 1 : 0;
	return kernel().predictIntraMode(picture.address, mb, flags, ras);
}
