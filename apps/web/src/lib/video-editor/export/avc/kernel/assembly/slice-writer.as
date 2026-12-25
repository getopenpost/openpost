/** Writes the CABAC slice data of I and P slices from a `Picture`. */
import { setNeighbourBlocks } from './cabac-decoder';
import {
	encodeBin,
	encodeBlocks,
	encodeMvd,
	encodePcm,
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
	CTX_MB_TYPE_B,
	CTX_MB_TYPE_B_INTRA,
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
	CTX_SUB_MB_TYPE_B,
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
	PRED_L0,
	PRED_L1,
	Picture,
	Replay,
	SUB_4X4,
	SUB_4X8,
	SUB_8X4,
	SUB_8X8,
	blkToRas,
	parameters
} from './layout';
import {
	LEFT,
	TOP,
	TOP_RIGHT,
	predictVector,
	predictVectorList,
	skipVector,
	sliceFlags
} from './motion-vectors';
import {
	ALL_CODED,
	cbpBlocks,
	cbpChromaAcContext,
	cbpChromaContext,
	cbpLumaContext,
	chromaModeContext,
	clearMvd,
	clearMvd1,
	clearMvdBoth,
	commitSubMvd,
	commitSubMvd1,
	curMvd,
	curMvd1,
	getLeftCoded,
	getLeftMvd,
	getLeftMvd1,
	intraTypeIncrement,
	leftCbp,
	leftFlags,
	mbTypeBContext0,
	mvdSums,
	mvdSums16x16,
	mvdSums16x16List,
	mvdSumsList,
	predictIntraMode,
	referenceContext,
	referenceContextList,
	setCodedFlags,
	setLeftState,
	setMvd16x16,
	setMvd16x16List,
	skipContext,
	skipContextB,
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
	sliceType: i32,
	cabacInitIdc: i32,
	sliceQp: i32,
	numRefIdx: i32,
	scratch: usize,
	source: usize,
	start: i32,
	checkpoints: usize,
	entry: i32,
	replay: usize,
	changed: usize,
	numRefIdxL1: i32
): i32 {
	const mbWidth = p.mbWidth;
	const mbHeight = p.mbHeight;
	const intraSlice = sliceType == 2;
	const bSlice = sliceType == 1;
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
		topValid = scratch + <usize>mbWidth * 24;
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
			remember(p, i, seenCol, first, bSlice);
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
				const savedMvd1 = getLeftMvd1();
				remember(p, mb - mbWidth, col, first, bSlice);
				store<i32>(topValid + (col << 2), mb - mbWidth);
				if (leftValid) setLeftState(savedCoded, savedMvd, savedMvd1);
			}
			if ((flags & LEFT) != 0 && !leftValid) {
				remember(p, mb - 1, col - 1, first, bSlice);
				store<i32>(topValid + ((col - 1) << 2), mb - 1);
			}
		}

		if (!reserveMacroblock()) return -OUTPUT_FULL;
		if (mb + 2 < endMb && (replay == 0 || (changed != 0 && (load<u8>(mbFlags + mb + 2) & 1) != 0))) {
			fetchLevels(p, mb + 2);
		}
		if (!intraSlice) {
			encodeBin(bSlice ? skipContextB(p, mb, flags) : skipContext(p, mb, flags), own == P_SKIP ? 1 : 0);
		}
		if (own == P_SKIP) {
			if (intraSlice) return failed(NOT_SKIPPABLE, mb);
			if (!bSlice) {
				if (
					load<i8>(p.ref + (mb << 2)) != 0 ||
					load<i32>(p.mv + (mb << 6)) != skipVector(p, mb, flags)
				) {
					return failed(NOT_SKIPPABLE, mb);
				}
			}
			clearMvdBoth(col);
			setCodedFlags(col, 0);
			qpChanged = 0;
		} else if (own == I_PCM) {
			writeIntraType(p, mb, flags, sliceType, own, cbp);
			const pcmStart = load<i32>(p.coefStart + (mb << 2));
			if (pcmStart < 0) return failed(NO_LEVELS, mb);
			if (!encodePcm(p.coefs + (pcmStart << 1))) return -OUTPUT_FULL;
			clearMvdBoth(col);
			setCodedFlags(col, ALL_CODED);
			qpChanged = 0;
		} else {
			if (own >= I_4X4) {
				clearMvdBoth(col);
				writeIntraType(p, mb, flags, sliceType, own, cbp);
				if (own != I_16X16) writeIntraModes(p, mb, flags, own);
				writeChromaMode(p, mb, flags);
				if (own != I_16X16) writeCbp(p, mb, flags, cbp);
			} else if (bSlice) {
				writeInterB(p, mb, col, flags, own, numRefIdx > 1, numRefIdxL1 > 1);
				writeCbp(p, mb, flags, cbp);
				if (parameters.transform8x8Mode && (cbp & 15) != 0 && allowsTransform8x8(p, mb, own)) {
					writeTransformFlag(p, mb, flags);
				} else if (load<u8>(p.transform8x8 + mb) != 0) {
					failure = NO_TRANSFORM_8X8;
				}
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
function remember(p: Picture, mb: i32, col: i32, first: i32, bSlice: bool): void {
	const kind = <i32>load<u8>(p.kind + mb);
	if (kind == P_SKIP) {
		clearMvdBoth(col);
		setCodedFlags(col, 0);
		return;
	}
	if (kind < I_4X4) {
		const flags = sliceFlags(mb, col, first, p.mbWidth);
		if (bSlice) writeMotionB(p, mb, col, flags, kind, false, false, false);
		else writeMotion(p, mb, col, flags, kind, false, false);
	} else {
		clearMvdBoth(col);
	}
	const counts = p.nonZero + mb * NZ_PER_MB;
	const zero = i64x2.splat(0);
	const luma = i8x16.bitmask(i8x16.eq(v128.load(counts), zero));
	const others = i8x16.bitmask(i8x16.eq(v128.load(counts + NZ_PER_MB - 16), zero));
	setCodedFlags(col, ~(luma | (others << (NZ_PER_MB - 16))) & ALL_CODED);
}

function writeIntraType(p: Picture, mb: i32, flags: i32, sliceType: i32, own: i32, cbp: i32): void {
	const intraSlice = sliceType == 2;
	const bSlice = sliceType == 1;
	let first = CTX_MB_TYPE_P_INTRA;
	if (intraSlice) {
		first = CTX_MB_TYPE_I + intraTypeIncrement(p, mb, flags);
	} else if (bSlice) {
		encodeBin(mbTypeBContext0(p, mb, flags), 1);
		encodeBin(CTX_MB_TYPE_B + 3, 1);
		encodeBin(CTX_MB_TYPE_B + 4, 1);
		encodeBin(CTX_MB_TYPE_B + 5, 1);
		encodeBin(CTX_MB_TYPE_B + 5, 0);
		encodeBin(CTX_MB_TYPE_B + 5, 1);
		first = CTX_MB_TYPE_B_INTRA;
	} else {
		encodeBin(CTX_MB_TYPE_P, 1);
	}
	if (own == I_4X4 || own == I_8X8) {
		encodeBin(first, 0);
		return;
	}
	encodeBin(first, 1);
	encodeTerminate(own == I_PCM ? 1 : 0);
	if (own == I_PCM) return;
	// I slices have a context more for each of the two parts.
	const base = intraSlice
		? CTX_MB_TYPE_I + 3
		: bSlice
			? CTX_MB_TYPE_B_INTRA + 1
			: CTX_MB_TYPE_P_INTRA + 1;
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

function writeReferenceList(p: Picture, mb: i32, flags: i32, b8: i32, list: i32): void {
	let context = referenceContextList(p, mb, flags, b8, list);
	const refArr = list == 0 ? p.ref : p.ref1;
	const index = <i32>load<i8>(refArr + (mb << 2) + b8);
	for (let i = 0; i < index; i++) {
		encodeBin(context, 1);
		context = i == 0 ? CTX_REF_IDX + 4 : CTX_REF_IDX + 5;
	}
	encodeBin(context, 0);
}

function writeReference(p: Picture, mb: i32, flags: i32, b8: i32): void {
	writeReferenceList(p, mb, flags, b8, 0);
}

/** Store the mvd of a partition of w x h 4x4 blocks in `list` and write it when `emit` is set. */
function writeVectorList(
	p: Picture,
	mb: i32,
	col: i32,
	flags: i32,
	ras: i32,
	w: i32,
	h: i32,
	reference: i32,
	direction: i32,
	list: i32,
	emit: bool
): void {
	const predicted = predictVectorList(p, mb, flags, ras, w, reference, direction, list);
	const mvArr = list == 0 ? p.mv : p.mv1;
	const vector = load<i32>(mvArr + (((mb << 4) + ras) << 2));
	const dx = <i32>(<i16>(vector - predicted));
	const dy = <i32>(<i16>((vector >> 16) - (predicted >> 16)));
	if (emit) {
		const sums = mvdSumsList(col, flags, ras, list);
		encodeMvd(CTX_MVD_X, sums & 0xffff, dx);
		encodeMvd(CTX_MVD_Y, sums >> 16, dy);
	}
	const stored = min(abs(dx), 127) | (min(abs(dy), 127) << 8);
	const cm = list == 0 ? curMvd : curMvd1;
	let mvd = cm + (ras << 1);
	for (let y = 0; y < h; y++, mvd += 8) {
		for (let x = 0; x < w; x++) store<u16>(mvd + (x << 1), stored);
	}
}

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
	writeVectorList(p, mb, col, flags, ras, w, h, reference, direction, 0, emit);
}

/** Map (pf0, pf1) in {1,2,3}^2 to index 0..8 for B_16x8 / B_8x16 types 4..21. */
const PAIR_TO_IDX: usize = memory.data<u8>([0, 2, 4, 3, 1, 5, 6, 7, 8]);

function writeBTypeCode(p: Picture, mb: i32, flags: i32, bType: i32): void {
	const ctx0 = mbTypeBContext0(p, mb, flags);
	if (bType == 0) {
		encodeBin(ctx0, 0);
		return;
	}
	encodeBin(ctx0, 1);
	if (bType <= 2) {
		encodeBin(CTX_MB_TYPE_B + 3, 0);
		encodeBin(CTX_MB_TYPE_B + 5, bType - 1);
		return;
	}
	encodeBin(CTX_MB_TYPE_B + 3, 1);
	if (bType <= 10) {
		const v = bType - 3;
		encodeBin(CTX_MB_TYPE_B + 4, 0);
		encodeBin(CTX_MB_TYPE_B + 5, (v >> 2) & 1);
		encodeBin(CTX_MB_TYPE_B + 5, (v >> 1) & 1);
		encodeBin(CTX_MB_TYPE_B + 5, v & 1);
		return;
	}
	encodeBin(CTX_MB_TYPE_B + 4, 1);
	if (bType >= 12 && bType <= 19) {
		const v = bType - 12;
		encodeBin(CTX_MB_TYPE_B + 5, 0);
		encodeBin(CTX_MB_TYPE_B + 5, (v >> 2) & 1);
		encodeBin(CTX_MB_TYPE_B + 5, (v >> 1) & 1);
		encodeBin(CTX_MB_TYPE_B + 5, v & 1);
		return;
	}
	encodeBin(CTX_MB_TYPE_B + 5, 1);
	if (bType == 11 || bType == 22) {
		encodeBin(CTX_MB_TYPE_B + 5, 1);
		encodeBin(CTX_MB_TYPE_B + 5, bType == 22 ? 1 : 0);
		return;
	}
	// 20 or 21
	encodeBin(CTX_MB_TYPE_B + 5, 0);
	encodeBin(CTX_MB_TYPE_B + 5, 0);
	encodeBin(CTX_MB_TYPE_B + 5, bType - 20);
}

function writeBSubTypeCode(st: i32): void {
	if (st == 0) {
		encodeBin(CTX_SUB_MB_TYPE_B, 0);
		return;
	}
	encodeBin(CTX_SUB_MB_TYPE_B, 1);
	if (st <= 2) {
		encodeBin(CTX_SUB_MB_TYPE_B + 1, 0);
		encodeBin(CTX_SUB_MB_TYPE_B + 3, st - 1);
		return;
	}
	encodeBin(CTX_SUB_MB_TYPE_B + 1, 1);
	if (st <= 6) {
		const v = st - 3;
		encodeBin(CTX_SUB_MB_TYPE_B + 2, 0);
		encodeBin(CTX_SUB_MB_TYPE_B + 3, (v >> 1) & 1);
		encodeBin(CTX_SUB_MB_TYPE_B + 3, v & 1);
		return;
	}
	encodeBin(CTX_SUB_MB_TYPE_B + 2, 1);
	if (st <= 10) {
		const v = st - 7;
		encodeBin(CTX_SUB_MB_TYPE_B + 3, 0);
		encodeBin(CTX_SUB_MB_TYPE_B + 3, (v >> 1) & 1);
		encodeBin(CTX_SUB_MB_TYPE_B + 3, v & 1);
		return;
	}
	encodeBin(CTX_SUB_MB_TYPE_B + 3, 1);
	encodeBin(CTX_SUB_MB_TYPE_B + 3, st - 11);
}

/** Map (shape, pf) to B sub_mb_type 1..12. */
const SHAPE_PF_TO_SUB: usize = memory.data<u8>([1, 2, 3, 4, 6, 8, 5, 7, 9, 10, 11, 12]);

function writeInterB(
	p: Picture,
	mb: i32,
	col: i32,
	flags: i32,
	own: i32,
	coded0: bool,
	coded1: bool
): void {
	const dir = <i32>load<u8>(p.directFlag + mb);
	const pfBase = p.predFlag + (mb << 2);
	if (own == P_8X8 && (dir & 0x10) != 0) {
		writeBTypeCode(p, mb, flags, 0);
		clearMvdBoth(col);
		return;
	}
	let bType = 22;
	if (own == P_16X16) {
		bType = <i32>load<u8>(pfBase);
	} else if (own == P_16X8) {
		const pf0 = <i32>load<u8>(pfBase) - 1;
		const pf1 = <i32>load<u8>(pfBase + 2) - 1;
		bType = 4 + (<i32>load<u8>(PAIR_TO_IDX + pf0 * 3 + pf1) << 1);
	} else if (own == P_8X16) {
		const pf0 = <i32>load<u8>(pfBase) - 1;
		const pf1 = <i32>load<u8>(pfBase + 1) - 1;
		bType = 5 + (<i32>load<u8>(PAIR_TO_IDX + pf0 * 3 + pf1) << 1);
	}
	writeBTypeCode(p, mb, flags, bType);
	writeMotionB(p, mb, col, flags, own, coded0, coded1, true);
}

function writeMotionB(
	p: Picture,
	mb: i32,
	col: i32,
	flags: i32,
	own: i32,
	coded0: bool,
	coded1: bool,
	emit: bool
): void {
	const dir = <i32>load<u8>(p.directFlag + mb);
	if (own == P_8X8 && (dir & 0x10) != 0) {
		clearMvdBoth(col);
		return;
	}
	const refs0 = p.ref + (mb << 2);
	const refs1 = p.ref1 + (mb << 2);
	const pfBase = p.predFlag + (mb << 2);
	if (own == P_16X16) {
		const pf = <i32>load<u8>(pfBase);
		if (emit && coded0 && (pf & PRED_L0) != 0) writeReferenceList(p, mb, flags, 0, 0);
		if (emit && coded1 && (pf & PRED_L1) != 0) writeReferenceList(p, mb, flags, 0, 1);
		if ((pf & PRED_L0) != 0) {
			const pred = predictVectorList(p, mb, flags, 0, 4, load<i8>(refs0), 0, 0);
			const vec = load<i32>(p.mv + (mb << 6));
			const dx = <i32>(<i16>(vec - pred));
			const dy = <i32>(<i16>((vec >> 16) - (pred >> 16)));
			if (emit) {
				const sums = mvdSums16x16List(col, flags, 0);
				encodeMvd(CTX_MVD_X, sums & 0xffff, dx);
				encodeMvd(CTX_MVD_Y, sums >> 16, dy);
			}
			setMvd16x16List(col, min(abs(dx), 127) | (min(abs(dy), 127) << 8), 0);
		} else {
			clearMvd(col);
		}
		if ((pf & PRED_L1) != 0) {
			const pred = predictVectorList(p, mb, flags, 0, 4, load<i8>(refs1), 0, 1);
			const vec = load<i32>(p.mv1 + (mb << 6));
			const dx = <i32>(<i16>(vec - pred));
			const dy = <i32>(<i16>((vec >> 16) - (pred >> 16)));
			if (emit) {
				const sums = mvdSums16x16List(col, flags, 1);
				encodeMvd(CTX_MVD_X, sums & 0xffff, dx);
				encodeMvd(CTX_MVD_Y, sums >> 16, dy);
			}
			setMvd16x16List(col, min(abs(dx), 127) | (min(abs(dy), 127) << 8), 1);
		} else {
			clearMvd1(col);
		}
		return;
	}
	memory.fill(curMvd, 0, 32);
	memory.fill(curMvd1, 0, 32);
	if (own == P_16X8) {
		const pf0 = <i32>load<u8>(pfBase);
		const pf1 = <i32>load<u8>(pfBase + 2);
		if (emit && coded0) {
			if ((pf0 & PRED_L0) != 0) writeReferenceList(p, mb, flags, 0, 0);
			if ((pf1 & PRED_L0) != 0) writeReferenceList(p, mb, flags, 2, 0);
		}
		if (emit && coded1) {
			if ((pf0 & PRED_L1) != 0) writeReferenceList(p, mb, flags, 0, 1);
			if ((pf1 & PRED_L1) != 0) writeReferenceList(p, mb, flags, 2, 1);
		}
		if ((pf0 & PRED_L0) != 0) writeVectorList(p, mb, col, flags, 0, 4, 2, load<i8>(refs0), TOP, 0, emit);
		if ((pf1 & PRED_L0) != 0) writeVectorList(p, mb, col, flags, 8, 4, 2, load<i8>(refs0, 2), LEFT, 0, emit);
		if ((pf0 & PRED_L1) != 0) writeVectorList(p, mb, col, flags, 0, 4, 2, load<i8>(refs1), TOP, 1, emit);
		if ((pf1 & PRED_L1) != 0) writeVectorList(p, mb, col, flags, 8, 4, 2, load<i8>(refs1, 2), LEFT, 1, emit);
	} else if (own == P_8X16) {
		const pf0 = <i32>load<u8>(pfBase);
		const pf1 = <i32>load<u8>(pfBase + 1);
		if (emit && coded0) {
			if ((pf0 & PRED_L0) != 0) writeReferenceList(p, mb, flags, 0, 0);
			if ((pf1 & PRED_L0) != 0) writeReferenceList(p, mb, flags, 1, 0);
		}
		if (emit && coded1) {
			if ((pf0 & PRED_L1) != 0) writeReferenceList(p, mb, flags, 0, 1);
			if ((pf1 & PRED_L1) != 0) writeReferenceList(p, mb, flags, 1, 1);
		}
		if ((pf0 & PRED_L0) != 0) writeVectorList(p, mb, col, flags, 0, 2, 4, load<i8>(refs0), LEFT, 0, emit);
		if ((pf1 & PRED_L0) != 0) writeVectorList(p, mb, col, flags, 2, 2, 4, load<i8>(refs0, 1), TOP_RIGHT, 0, emit);
		if ((pf0 & PRED_L1) != 0) writeVectorList(p, mb, col, flags, 0, 2, 4, load<i8>(refs1), LEFT, 1, emit);
		if ((pf1 & PRED_L1) != 0) writeVectorList(p, mb, col, flags, 2, 2, 4, load<i8>(refs1, 1), TOP_RIGHT, 1, emit);
	} else {
		const subs = p.sub + (mb << 2);
		if (emit) {
			for (let b8 = 0; b8 < 4; b8++) {
				if ((dir & (1 << b8)) != 0) {
					writeBSubTypeCode(0);
				} else {
					const shape = <i32>load<u8>(subs + b8);
					const pf = <i32>load<u8>(pfBase + b8);
					writeBSubTypeCode(<i32>load<u8>(SHAPE_PF_TO_SUB + shape * 3 + pf - 1));
				}
			}
			if (coded0) {
				for (let b8 = 0; b8 < 4; b8++) {
					if ((dir & (1 << b8)) == 0 && (load<u8>(pfBase + b8) & PRED_L0) != 0) {
						writeReferenceList(p, mb, flags, b8, 0);
					}
				}
			}
			if (coded1) {
				for (let b8 = 0; b8 < 4; b8++) {
					if ((dir & (1 << b8)) == 0 && (load<u8>(pfBase + b8) & PRED_L1) != 0) {
						writeReferenceList(p, mb, flags, b8, 1);
					}
				}
			}
		}
		for (let b8 = 0; b8 < 4; b8++) {
			if ((dir & (1 << b8)) != 0 || (load<u8>(pfBase + b8) & PRED_L0) == 0) continue;
			const shape = <i32>load<u8>(subs + b8);
			const ref0 = <i32>load<i8>(refs0 + b8);
			const ras = (b8 & 1) * 2 + (b8 >> 1) * 8;
			const w = shape == SUB_4X8 || shape == SUB_4X4 ? 1 : 2;
			const h = shape == SUB_8X4 || shape == SUB_4X4 ? 1 : 2;
			for (let y = 0; y < 2; y += h) {
				for (let x = 0; x < 2; x += w) {
					writeVectorList(p, mb, col, flags, ras + y * 4 + x, w, h, ref0, 0, 0, emit);
				}
			}
		}
		for (let b8 = 0; b8 < 4; b8++) {
			if ((dir & (1 << b8)) != 0 || (load<u8>(pfBase + b8) & PRED_L1) == 0) continue;
			const shape = <i32>load<u8>(subs + b8);
			const ref1 = <i32>load<i8>(refs1 + b8);
			const ras = (b8 & 1) * 2 + (b8 >> 1) * 8;
			const w = shape == SUB_4X8 || shape == SUB_4X4 ? 1 : 2;
			const h = shape == SUB_8X4 || shape == SUB_4X4 ? 1 : 2;
			for (let y = 0; y < 2; y += h) {
				for (let x = 0; x < 2; x += w) {
					writeVectorList(p, mb, col, flags, ras + y * 4 + x, w, h, ref1, 0, 1, emit);
				}
			}
		}
	}
	commitSubMvd(col);
	commitSubMvd1(col);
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
