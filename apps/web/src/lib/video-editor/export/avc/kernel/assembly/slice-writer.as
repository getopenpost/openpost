/** Writes the CABAC slice data of I and P slices from a `Picture`. */
import { setNeighbourBlocks } from './cabac-decoder';
import {
	encodeBin,
	encodeBlocks,
	encodeMvd,
	encodePcm,
	encodeSkipRun,
	encodeTerminate,
	flushEncoder,
	replaySpan,
	reserveMacroblock,
	resumeEncoder,
	setCoefCursor,
	startEncoder
} from './cabac-encoder';
import {
	CAT_CHROMA_AC,
	CAT_CHROMA_DC,
	CAT_LUMA_4X4,
	CAT_LUMA_8X8,
	CAT_LUMA_AC,
	CAT_LUMA_DC,
	CONTEXT_COUNT,
	CTX_INTRA_CHROMA,
	CTX_MB_TYPE_I,
	CTX_MB_TYPE_P,
	CTX_MB_TYPE_P_INTRA,
	CTX_MVD_X,
	CTX_MVD_Y,
	CTX_PREV_INTRA_MODE,
	CTX_QP_DELTA,
	CTX_REF_IDX,
	CTX_REM_INTRA_MODE,
	CTX_SUB_MB_TYPE,
	CTX_TERMINATE
} from './cabac-tables';
import {
	Checkpoints,
	I_16X16,
	I_4X4,
	I_8X8,
	I_PCM,
	NZ_CB,
	NZ_CB_DC,
	NZ_LUMA_DC,
	NZ_PER_MB,
	P_16X16,
	P_16X8,
	P_8X16,
	P_8X8,
	P_SKIP,
	Picture,
	Replay,
	SUB_4X4,
	SUB_4X8,
	SUB_8X4,
	SUB_8X8,
	blkToRas,
	parameters
} from './layout';
import { LEFT, TOP, TOP_RIGHT, predictVector, skipVector, sliceFlags } from './motion-vectors';
import {
	ALL_CODED,
	cbpBlocks,
	cbpChromaAcContext,
	cbpChromaContext,
	cbpLumaContext,
	chromaModeContext,
	clearMvd,
	clearSkipRun,
	commitSubMvd,
	curMvd,
	getLeftCoded,
	getLeftMvd,
	intraTypeIncrement,
	leftCbp,
	leftFlags,
	mvdSums,
	mvdSums16x16,
	predictIntraMode,
	referenceContext,
	setCodedFlags,
	setLeftState,
	setMvd16x16,
	skipContext,
	startNeighbours,
	topCbp,
	topFlags,
	transformContext
} from './neighbours';
import { fetchLevels } from './reconstruct';

// Failure codes. `writeSlice` returns minus one of them minus 16 times the macroblock.
const OTHER_SLICE = 1;
const INTER_IN_INTRA = 2;
const NO_TRANSFORM_8X8 = 3;
const WRONG_TRANSFORM = 4;
const LOST_QP = 5;
const NOT_SKIPPABLE = 6;
const NO_LEVELS = 7;
const WRONG_COUNT = 8;
const OUTPUT_FULL = 9;

let failure: i32 = 0;

/**
 * Write macroblocks `first` up to `endMb` as one slice to `output` and return its size in bytes,
 * or a failure. With `entry` >= 0 the slice before that checkpoint is copied from `source`, whose
 * CABAC data starts at byte `start`. With `replay` != 0, unchanged macroblocks whose causal
 * neighbours and QP context match the source are written directly from the packed bin log.
 */
export function writeSlice(
	p: Picture,
	output: usize,
	outputEnd: usize,
	first: i32,
	endMb: i32,
	sliceIndex: i32,
	intraSlice: bool,
	cabacInitIdc: i32,
	sliceQp: i32,
	numRefIdx: i32,
	scratch: usize,
	source: usize,
	start: i32,
	checkpoints: usize,
	entry: i32,
	replay: usize,
	changed: usize
): i32 {
	const mbWidth = p.mbWidth;
	const mbHeight = p.mbHeight;
	failure = 0;
	let mb = first;
	let previousQp = sliceQp;
	/** Whether the previous macroblock had a non-zero mb_qp_delta. */
	let qpChanged = 0;
	let topValid: usize = 0;
	let topMvdChanged: usize = 0;
	let mbFlags: usize = 0;
	let leftValid: bool = false;
	let leftMvdChanged: i32 = 0;
	let spanStart: i32 = 0;
	let spanEnd: i32 = 0;
	if (replay != 0) {
		topValid = scratch + (<usize>mbWidth << 4);
		topMvdChanged = topValid + (<usize>mbWidth << 2);
		memory.fill(topValid, 0xff, mbWidth << 2);
		memory.fill(topMvdChanged, 0, mbWidth);
	}
	if (entry >= 0) {
		const c = changetype<Checkpoints>(checkpoints);
		const at = entry << 2;
		mb = load<i32>(c.mb + at);
		resumeEncoder(
			output,
			outputEnd,
			source,
			start,
			load<i32>(c.position + at),
			load<i32>(c.range + at),
			load<i32>(c.offset + at),
			c.contexts + entry * CONTEXT_COUNT
		);
		const seen = max(first, mb - mbWidth);
		startNeighbours(p, scratch);
		let seenCol = seen % mbWidth;
		for (let i = seen; i < mb; i++) {
			remember(p, i, seenCol, first);
			if (replay != 0) store<i32>(topValid + (seenCol << 2), i);
			if (++seenCol == mbWidth) seenCol = 0;
		}
		leftValid = mb > seen;
		previousQp = load<i8>(p.qp + mb - 1);
		const before = mb - 1 > first ? <i32>load<i8>(p.qp + mb - 2) : sliceQp;
		qpChanged = previousQp != before ? 1 : 0;
	} else {
		startEncoder(output, outputEnd, intraSlice ? -1 : cabacInitIdc, sliceQp);
		startNeighbours(p, scratch);
	}

	if (replay != 0 && changed != 0) {
		mbFlags = topMvdChanged + mbWidth;
		memory.fill(mbFlags + mb, 0, endMb - mb);
		const scanFrom = max(first, mb - mbWidth - 1);
		for (let m = scanFrom; m < endMb; m++) {
			if (load<u8>(changed + m) == 0) continue;
			const mx = m % mbWidth;
			const my = m / mbWidth;
			if (m >= mb) store<u8>(mbFlags + m, 1);
			if (mx + 1 < mbWidth && m + 1 >= mb && m + 1 < endMb) {
				store<u8>(mbFlags + m + 1, 1);
			}
			if (my + 1 < mbHeight) {
				const below = m + mbWidth;
				if (mx > 0 && below - 1 >= mb && below - 1 < endMb) {
					store<u8>(mbFlags + below - 1, 1);
				}
				if (below >= mb && below < endMb) {
					store<u8>(mbFlags + below, 1);
				}
				if (mx + 1 < mbWidth && below + 1 >= mb && below + 1 < endMb) {
					store<u8>(mbFlags + below + 1, 1);
				}
			}
		}
	}

	let column = mb % mbWidth;
	for (; mb < endMb; mb++) {
		if (load<u8>(p.slice + mb) != sliceIndex) return failed(OTHER_SLICE, mb);
		const col = column;
		const flags = sliceFlags(mb, col, first, mbWidth);
		if (++column == mbWidth) column = 0;
		const own = <i32>load<u8>(p.kind + mb);
		const cbp = <i32>load<u8>(p.cbp + mb);
		const qp = <i32>load<i8>(p.qp + mb);

		if (replay != 0) {
			const r = changetype<Replay>(replay);
			const mf: i32 = changed != 0 ? <i32>load<u8>(mbFlags + mb) : 0;
			const isInterMvd = own >= P_16X16 && own <= P_8X8;
			if (
				mf == 0 &&
				load<u8>(r.mbSlice + mb) == sliceIndex &&
				!(
					isInterMvd &&
					(((flags & LEFT) != 0 && leftMvdChanged != 0) ||
						((flags & TOP) != 0 && load<u8>(topMvdChanged + col) != 0))
				)
			) {
				const meta = <i32>load<u8>(r.mbMeta + mb);
				const origPrevQp = meta & 63;
				const origPrevQpChg = (meta >> 6) & 1;
				const hasQp = cbp != 0 || own == I_16X16;
				if (
					previousQp == origPrevQp &&
					(!hasQp || qpChanged == origPrevQpChg) &&
					(hasQp || qp == previousQp)
				) {
					const startIdx = <i32>load<u32>(r.mbOffset + (mb << 2));
					const endIdx = <i32>load<u32>(r.mbOffset + ((mb + 1) << 2));
					const lastE = <i32>load<u16>(r.entries + (<usize>(endIdx - 1) << 1));
					const wantEos = mb + 1 == endMb ? CTX_TERMINATE | (1 << 9) : CTX_TERMINATE;
					if (lastE == wantEos) {
						leftValid = false;
						leftMvdChanged = 0;
						store<u8>(topMvdChanged + col, 0);
						previousQp = qp;
						qpChanged = (meta >> 7) & 1;
						if (own == I_PCM) {
							if (spanStart < spanEnd) {
								if (!replaySpan(r.entries, spanStart, spanEnd, 0)) return -OUTPUT_FULL;
								spanStart = 0;
								spanEnd = 0;
							}
							const pcmStart = load<i32>(p.coefStart + (mb << 2));
							if (pcmStart < 0) return failed(NO_LEVELS, mb);
							if (!replaySpan(r.entries, startIdx, endIdx, p.coefs + (pcmStart << 1))) {
								return -OUTPUT_FULL;
							}
						} else if (spanStart < spanEnd && spanEnd == startIdx) {
							spanEnd = endIdx;
						} else {
							if (spanStart < spanEnd) {
								if (!replaySpan(r.entries, spanStart, spanEnd, 0)) return -OUTPUT_FULL;
							}
							spanStart = startIdx;
							spanEnd = endIdx;
						}
						continue;
					}
				}
			}
			if (spanStart < spanEnd) {
				if (!replaySpan(r.entries, spanStart, spanEnd, 0)) return -OUTPUT_FULL;
				spanStart = 0;
				spanEnd = 0;
			}
			// Restore any neighbour whose cached coded/mvd state was skipped during replay.
			if ((flags & TOP) != 0 && load<i32>(topValid + (col << 2)) != mb - mbWidth) {
				const savedCoded = getLeftCoded();
				const savedMvd = getLeftMvd();
				remember(p, mb - mbWidth, col, first);
				store<i32>(topValid + (col << 2), mb - mbWidth);
				if (leftValid) setLeftState(savedCoded, savedMvd);
			}
			if ((flags & LEFT) != 0 && !leftValid) {
				remember(p, mb - 1, col - 1, first);
				store<i32>(topValid + ((col - 1) << 2), mb - 1);
			}
		}

		if (
			replay == 0 &&
			!intraSlice &&
			own == P_SKIP &&
			mb + 1 < endMb &&
			qp == previousQp &&
			load<u32>(p.ref + (mb << 2)) == 0 &&
			load<i32>(p.mv + (mb << 6)) == 0 &&
			load<i32>(p.mv + (((mb << 4) + 3) << 2)) == 0 &&
			((flags & LEFT) == 0 ||
				(load<u8>(p.kind + mb - 1) == P_SKIP &&
					load<i8>(p.ref + (mb << 2) - 3) == 0 &&
					load<i32>(p.mv + ((mb * 16 - 13) << 2)) == 0)) &&
			((flags & TOP) == 0 || load<u8>(p.kind + mb - mbWidth) == P_SKIP)
		) {
			let runEnd = mb + 1;
			const limit = endMb - 1;
			while (
				runEnd < limit &&
				load<u8>(p.kind + runEnd) == P_SKIP &&
				load<u8>(p.slice + runEnd) == sliceIndex &&
				load<i8>(p.qp + runEnd) == previousQp &&
				load<u32>(p.ref + (runEnd << 2)) == 0 &&
				load<i32>(p.mv + (runEnd << 6)) == 0 &&
				load<i32>(p.mv + (((runEnd << 4) + 3) << 2)) == 0 &&
				(runEnd - mbWidth < first || load<u8>(p.kind + runEnd - mbWidth) == P_SKIP)
			) {
				runEnd++;
			}
			const runLen = runEnd - mb;
			if (!encodeSkipRun(runLen)) return -OUTPUT_FULL;
			clearSkipRun(col, runLen, mbWidth);
			qpChanged = 0;
			mb = runEnd - 1;
			column = (col + runLen) % mbWidth;
			continue;
		}

		if (!reserveMacroblock()) return -OUTPUT_FULL;
		if (
			mb + 2 < endMb &&
			load<u8>(p.kind + mb + 2) != P_SKIP &&
			(replay == 0 || (changed != 0 && (load<u8>(mbFlags + mb + 2) & 1) != 0))
		) {
			fetchLevels(p, mb + 2);
		}
		if (!intraSlice) encodeBin(skipContext(p, mb, flags), own == P_SKIP ? 1 : 0);
		if (own == P_SKIP) {
			if (
				intraSlice ||
				load<i8>(p.ref + (mb << 2)) != 0 ||
				load<i32>(p.mv + (mb << 6)) != skipVector(p, mb, flags)
			) {
				return failed(NOT_SKIPPABLE, mb);
			}
			clearMvd(col);
			setCodedFlags(col, 0);
			qpChanged = 0;
		} else if (own == I_PCM) {
			writeIntraType(p, mb, flags, intraSlice, own, cbp);
			const pcmStart = load<i32>(p.coefStart + (mb << 2));
			if (pcmStart < 0) return failed(NO_LEVELS, mb);
			if (!encodePcm(p.coefs + (pcmStart << 1))) return -OUTPUT_FULL;
			clearMvd(col);
			setCodedFlags(col, ALL_CODED);
			qpChanged = 0;
		} else {
			if (own >= I_4X4) {
				clearMvd(col);
				writeIntraType(p, mb, flags, intraSlice, own, cbp);
				if (own != I_16X16) writeIntraModes(p, mb, flags, own);
				writeChromaMode(p, mb, flags);
				if (own != I_16X16) writeCbp(p, mb, flags, cbp);
			} else {
				if (intraSlice) return failed(INTER_IN_INTRA, mb);
				writeInterType(own);
				writeMotion(p, mb, col, flags, own, numRefIdx > 1, true);
				writeCbp(p, mb, flags, cbp);
				if (parameters.transform8x8Mode && (cbp & 15) != 0 && allowsTransform8x8(p, mb, own)) {
					writeTransformFlag(p, mb, flags);
				} else if (load<u8>(p.transform8x8 + mb) != 0) {
					failure = NO_TRANSFORM_8X8;
				}
			}
			if (cbp != 0 || own == I_16X16) {
				let delta = qp - previousQp;
				if (delta > 25) delta -= 52;
				else if (delta < -26) delta += 52;
				writeQpDelta(delta, qpChanged);
				qpChanged = delta != 0 ? 1 : 0;
				previousQp = qp;
				writeResidual(p, mb, col, flags, cbp, own);
			} else {
				setCodedFlags(col, 0);
				qpChanged = 0;
			}
		}
		if (replay != 0) {
			leftValid = true;
			store<i32>(topValid + (col << 2), mb);
			const mc: i32 =
				changed != 0 && load<u8>(mbFlags + mb) != 0 && own >= P_16X16 && own <= P_8X8 ? 1 : 0;
			leftMvdChanged = mc;
			store<u8>(topMvdChanged + col, <u8>mc);
		}
		if (failure != 0) return failed(failure, mb);
		if (qp != previousQp) return failed(LOST_QP, mb);
		encodeTerminate(mb + 1 == endMb ? 1 : 0);
	}
	if (spanStart < spanEnd) {
		if (!replaySpan(changetype<Replay>(replay).entries, spanStart, spanEnd, 0)) return -OUTPUT_FULL;
	}
	const end = flushEncoder();
	return end == 0 ? -OUTPUT_FULL : <i32>(end - output);
}

function failed(code: i32, mb: i32): i32 {
	return -(code + mb * 16);
}

/** Set what later macroblocks need from one that is copied instead of written. */
function remember(p: Picture, mb: i32, col: i32, first: i32): void {
	const kind = <i32>load<u8>(p.kind + mb);
	if (kind == P_SKIP) {
		clearMvd(col);
		setCodedFlags(col, 0);
		return;
	}
	if (kind < I_4X4) {
		writeMotion(p, mb, col, sliceFlags(mb, col, first, p.mbWidth), kind, false, false);
	} else {
		clearMvd(col);
	}
	const counts = p.nonZero + mb * NZ_PER_MB;
	const zero = i64x2.splat(0);
	const luma = i8x16.bitmask(i8x16.eq(v128.load(counts), zero));
	const others = i8x16.bitmask(i8x16.eq(v128.load(counts + NZ_PER_MB - 16), zero));
	setCodedFlags(col, ~(luma | (others << (NZ_PER_MB - 16))) & ALL_CODED);
}

function writeIntraType(p: Picture, mb: i32, flags: i32, intraSlice: bool, own: i32, cbp: i32): void {
	let first = CTX_MB_TYPE_P_INTRA;
	if (intraSlice) first = CTX_MB_TYPE_I + intraTypeIncrement(p, mb, flags);
	else encodeBin(CTX_MB_TYPE_P, 1);
	if (own == I_4X4 || own == I_8X8) {
		encodeBin(first, 0);
		return;
	}
	encodeBin(first, 1);
	encodeTerminate(own == I_PCM ? 1 : 0);
	if (own == I_PCM) return;
	// I slices have a context more for each of the two parts.
	const base = intraSlice ? CTX_MB_TYPE_I + 3 : CTX_MB_TYPE_P_INTRA + 1;
	const extra = intraSlice ? 1 : 0;
	const mode = <i32>load<u8>(p.intra16Mode + mb);
	const chroma = cbp >> 4;
	encodeBin(base, (cbp & 15) != 0 ? 1 : 0);
	encodeBin(base + 1, chroma != 0 ? 1 : 0);
	if (chroma != 0) encodeBin(base + 1 + extra, chroma >> 1);
	encodeBin(base + 2 + extra, mode >> 1);
	encodeBin(base + 2 + extra * 2, mode & 1);
}

function writeInterType(own: i32): void {
	encodeBin(CTX_MB_TYPE_P, 0);
	if (own == P_16X16 || own == P_8X8) {
		encodeBin(CTX_MB_TYPE_P + 1, 0);
		encodeBin(CTX_MB_TYPE_P + 2, own == P_8X8 ? 1 : 0);
	} else {
		encodeBin(CTX_MB_TYPE_P + 1, 1);
		encodeBin(CTX_MB_TYPE_P + 3, own == P_16X8 ? 1 : 0);
	}
}

function writeChromaMode(p: Picture, mb: i32, flags: i32): void {
	const mode = <i32>load<u8>(p.intraChromaMode + mb);
	encodeBin(chromaModeContext(p, mb, flags), mode != 0 ? 1 : 0);
	if (mode == 0) return;
	encodeBin(CTX_INTRA_CHROMA + 3, mode > 1 ? 1 : 0);
	if (mode > 1) encodeBin(CTX_INTRA_CHROMA + 3, mode - 2);
}

function writeIntraModes(p: Picture, mb: i32, flags: i32, own: i32): void {
	const wide = own == I_8X8 ? 1 : 0;
	if (wide != <i32>load<u8>(p.transform8x8 + mb)) failure = WRONG_TRANSFORM;
	else if (parameters.transform8x8Mode) writeTransformFlag(p, mb, flags);
	else if (wide == 1) failure = NO_TRANSFORM_8X8;
	const step = wide == 1 ? 4 : 1;
	for (let blk = 0; blk < 16; blk += step) {
		const ras = blkToRas(blk);
		const predicted = predictIntraMode(p, mb, flags, ras);
		const mode = <i32>load<u8>(p.intraMode + (mb << 4) + ras);
		if (mode == predicted) {
			encodeBin(CTX_PREV_INTRA_MODE, 1);
			continue;
		}
		const rem = mode < predicted ? mode : mode - 1;
		encodeBin(CTX_PREV_INTRA_MODE, 0);
		encodeBin(CTX_REM_INTRA_MODE, rem & 1);
		encodeBin(CTX_REM_INTRA_MODE, (rem >> 1) & 1);
		encodeBin(CTX_REM_INTRA_MODE, (rem >> 2) & 1);
	}
}

function writeTransformFlag(p: Picture, mb: i32, flags: i32): void {
	encodeBin(transformContext(p, mb, flags), load<u8>(p.transform8x8 + mb));
}

function allowsTransform8x8(p: Picture, mb: i32, own: i32): bool {
	return own != P_8X8 || load<i32>(p.sub + (mb << 2)) == SUB_8X8 * 0x01010101;
}

function writeCbp(p: Picture, mb: i32, flags: i32, cbp: i32): void {
	const left = leftCbp(p, mb, flags);
	const top = topCbp(p, mb, flags);
	encodeBin(cbpLumaContext(0, cbp, left, top), cbp & 1);
	encodeBin(cbpLumaContext(1, cbp, left, top), (cbp >> 1) & 1);
	encodeBin(cbpLumaContext(2, cbp, left, top), (cbp >> 2) & 1);
	encodeBin(cbpLumaContext(3, cbp, left, top), (cbp >> 3) & 1);
	const chroma = cbp >> 4;
	encodeBin(cbpChromaContext(left, top), chroma != 0 ? 1 : 0);
	if (chroma != 0) encodeBin(cbpChromaAcContext(left, top), chroma >> 1);
}

function writeQpDelta(delta: i32, previousChanged: i32): void {
	let context = CTX_QP_DELTA + previousChanged;
	for (let value = delta > 0 ? delta * 2 - 1 : -delta * 2; value > 0; value--) {
		encodeBin(context, 1);
		context = context < CTX_QP_DELTA + 2 ? CTX_QP_DELTA + 2 : CTX_QP_DELTA + 3;
	}
	encodeBin(context, 0);
}

function writeReference(p: Picture, mb: i32, flags: i32, b8: i32): void {
	let context = referenceContext(p, mb, flags, b8);
	const index = <i32>load<i8>(p.ref + (mb << 2) + b8);
	for (let i = 0; i < index; i++) {
		encodeBin(context, 1);
		context = i == 0 ? CTX_REF_IDX + 4 : CTX_REF_IDX + 5;
	}
	encodeBin(context, 0);
}

/** Store the mvd of a partition of w x h 4x4 blocks and write it when `emit` is set. */
function writeVector(
	p: Picture,
	mb: i32,
	col: i32,
	flags: i32,
	ras: i32,
	w: i32,
	h: i32,
	reference: i32,
	direction: i32,
	emit: bool
): void {
	const predicted = predictVector(p, mb, flags, ras, w, reference, direction);
	const vector = load<i32>(p.mv + (((mb << 4) + ras) << 2));
	const dx = <i32>(<i16>(vector - predicted));
	const dy = <i32>(<i16>((vector >> 16) - (predicted >> 16)));
	if (emit) {
		const sums = mvdSums(col, flags, ras);
		encodeMvd(CTX_MVD_X, sums & 0xffff, dx);
		encodeMvd(CTX_MVD_Y, sums >> 16, dy);
	}
	const stored = min(abs(dx), 127) | (min(abs(dy), 127) << 8);
	let mvd = curMvd + (ras << 1);
	for (let y = 0; y < h; y++, mvd += 8) {
		for (let x = 0; x < w; x++) store<u16>(mvd + (x << 1), stored);
	}
}

/** sub_mb_type, ref_idx and mvd of an inter macroblock. Without `emit` only stores the mvds. */
function writeMotion(p: Picture, mb: i32, col: i32, flags: i32, own: i32, coded: bool, emit: bool): void {
	const refs = p.ref + (mb << 2);
	if (own == P_16X16) {
		if (coded) writeReference(p, mb, flags, 0);
		const predicted = predictVector(p, mb, flags, 0, 4, load<i8>(refs), 0);
		const vector = load<i32>(p.mv + (mb << 6));
		const dx = <i32>(<i16>(vector - predicted));
		const dy = <i32>(<i16>((vector >> 16) - (predicted >> 16)));
		if (emit) {
			const sums = mvdSums16x16(col, flags);
			encodeMvd(CTX_MVD_X, sums & 0xffff, dx);
			encodeMvd(CTX_MVD_Y, sums >> 16, dy);
		}
		setMvd16x16(col, min(abs(dx), 127) | (min(abs(dy), 127) << 8));
	} else if (own == P_16X8) {
		if (coded) {
			writeReference(p, mb, flags, 0);
			writeReference(p, mb, flags, 2);
		}
		writeVector(p, mb, col, flags, 0, 4, 2, load<i8>(refs), TOP, emit);
		writeVector(p, mb, col, flags, 8, 4, 2, load<i8>(refs, 2), LEFT, emit);
		commitSubMvd(col);
	} else if (own == P_8X16) {
		if (coded) {
			writeReference(p, mb, flags, 0);
			writeReference(p, mb, flags, 1);
		}
		writeVector(p, mb, col, flags, 0, 2, 4, load<i8>(refs), LEFT, emit);
		writeVector(p, mb, col, flags, 2, 2, 4, load<i8>(refs, 1), TOP_RIGHT, emit);
		commitSubMvd(col);
	} else {
		const subs = p.sub + (mb << 2);
		if (emit) {
			for (let b8 = 0; b8 < 4; b8++) {
				const type = <i32>load<u8>(subs + b8);
				encodeBin(CTX_SUB_MB_TYPE, type == SUB_8X8 ? 1 : 0);
				if (type == SUB_8X8) continue;
				encodeBin(CTX_SUB_MB_TYPE + 1, type == SUB_8X4 ? 0 : 1);
				if (type != SUB_8X4) encodeBin(CTX_SUB_MB_TYPE + 2, type == SUB_4X8 ? 1 : 0);
			}
		}
		if (coded) for (let b8 = 0; b8 < 4; b8++) writeReference(p, mb, flags, b8);
		for (let b8 = 0; b8 < 4; b8++) {
			const type = <i32>load<u8>(subs + b8);
			const reference = <i32>load<i8>(refs + b8);
			const ras = (b8 & 1) * 2 + (b8 >> 1) * 8;
			const w = type == SUB_4X8 || type == SUB_4X4 ? 1 : 2;
			const h = type == SUB_8X4 || type == SUB_4X4 ? 1 : 2;
			for (let y = 0; y < 2; y += h) {
				for (let x = 0; x < 2; x += w) {
					writeVector(p, mb, col, flags, ras + y * 4 + x, w, h, reference, 0, emit);
				}
			}
		}
		commitSubMvd(col);
	}
}

function writeResidual(p: Picture, mb: i32, col: i32, flags: i32, cbp: i32, own: i32): void {
	const start = load<i32>(p.coefStart + (mb << 2));
	if (start < 0) {
		failure = NO_LEVELS;
		return;
	}
	setCoefCursor(p.coefs + (<usize>start << 1));
	const counts = p.nonZero + mb * NZ_PER_MB;
	const missing = own >= I_4X4 ? ALL_CODED : 0;
	setNeighbourBlocks(leftFlags(flags, missing), topFlags(col, flags, missing));
	let coded = 0;
	if (own == I_16X16) {
		coded = encodeBlocks(CAT_LUMA_DC, 1 << NZ_LUMA_DC, 16, counts);
		if ((cbp & 15) != 0) coded |= encodeBlocks(CAT_LUMA_AC, 0xffff, 15, counts);
	} else if ((cbp & 15) != 0) {
		const luma = cbpBlocks(cbp & 15);
		if (load<u8>(p.transform8x8 + mb) == 1) {
			coded = luma | (encodeBlocks(CAT_LUMA_8X8, luma & 0x1111, 64, counts) >> 31);
		} else {
			coded = encodeBlocks(CAT_LUMA_4X4, luma, 16, counts);
		}
	}
	if (cbp > 15) {
		coded |= encodeBlocks(CAT_CHROMA_DC, 3 << NZ_CB_DC, 4, counts);
		if (cbp > 31) {
			coded |= encodeBlocks(CAT_CHROMA_AC, 0xff << NZ_CB, 15, counts);
		}
	}
	if (coded < 0) failure = WRONG_COUNT;
	setCodedFlags(col, coded);
}
