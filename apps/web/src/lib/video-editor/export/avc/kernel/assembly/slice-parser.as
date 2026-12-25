/** Parses CABAC slice data of I and P slices (7.3.4, 7.3.5 and 9.3) into a `Picture`. */
import {
	INVALID_QP_DELTA,
	INVALID_REFERENCE,
	SHORT_SLICE,
	TOO_MANY_MACROBLOCKS,
	copyDecoderContexts,
	decodeBin,
	decodeBlocks4x4,
	decodeBlocks4x4Light,
	decodeBlocks4x4LightLog,
	decodeBlocks4x4Log,
	decodeBlocks8x8,
	decodeMvd,
	decodePcm,
	decodeTerminate,
	decoderBitPosition,
	decoderInside,
	decoderOffset,
	decoderRange,
	ensureReplay,
	fail,
	failure,
	finishReplay,
	growHost,
	logActive,
	replayCountNow,
	replayLogPcm,
	setLogActive,
	setNeighbourBlocks,
	skipPcm,
	startDecoder,
	startReplay
} from './cabac-decoder';
import {
	CAT_CHROMA_AC,
	CAT_CHROMA_DC,
	CAT_LUMA_4X4,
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
	CTX_SUB_MB_TYPE_B
} from './cabac-tables';
import {
	COEFS_PER_MB,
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
	predictVector16x16,
	predictVector16x16List,
	predictVectorList,
	skipVector,
	sliceFlags,
	spatialDirect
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
	setMvd16x16,
	setMvd16x16List,
	skipContext,
	skipContextB,
	startNeighbours,
	topCbp,
	topFlags,
	transformContext
} from './neighbours';

/** `cbp` of an I_PCM macroblock: everything counts as coded for its neighbours. */
const PCM_CBP = 47;

function record(c: Checkpoints, entry: i32, mb: i32, slice: i32): void {
	store<i32>(c.mb + (entry << 2), mb);
	store<u8>(c.slice + entry, slice);
	store<i32>(c.position + (entry << 2), decoderBitPosition());
	store<i32>(c.range + (entry << 2), decoderRange());
	store<i32>(c.offset + (entry << 2), decoderOffset());
	copyDecoderContexts(c.contexts + entry * CONTEXT_COUNT);
}

/**
 * Parse one slice from byte `start` of `rbsp` on and return the macroblock after its last one, or
 * minus a failure code. `sliceType` is 0 = P, 1 = B, 2 = I. `rbsp` is followed by zeros.
 */
export function parseSlice(
	p: Picture,
	rbsp: usize,
	length: i32,
	start: i32,
	first: i32,
	sliceType: i32,
	cabacInitIdc: i32,
	sliceQp: i32,
	numRefIdx: i32,
	sliceIndex: i32,
	scratch: usize,
	checkpoints: usize,
	named: i32,
	replay: usize,
	keepLevels: usize,
	numRefIdxL1: i32,
	colZeroPtr: usize
): i32 {
	const mbCount = p.mbCount;
	const mbWidth = p.mbWidth;
	const intraSlice = sliceType == 2;
	const bSlice = sliceType == 1;
	startDecoder(rbsp, length, start, intraSlice ? -1 : cabacInitIdc, sliceQp);
	startReplay(replay);
	startNeighbours(p, scratch);

	const replayFrom = replay != 0 ? changetype<Replay>(replay).from : mbCount;
	let column = first % mbWidth;
	let previousQp = sliceQp;
	/** Whether the previous macroblock had a non-zero mb_qp_delta. */
	let qpChanged = 0;
	for (let mb = first; mb < mbCount; mb++) {
		const col = column;
		if (checkpoints != 0) {
			const c = changetype<Checkpoints>(checkpoints);
			if (col == 0) record(c, mb / mbWidth, mb, sliceIndex);
			if (mb == named) record(c, p.mbHeight, mb, sliceIndex);
		}
		const doLog = mb >= replayFrom;
		const origPrevQp = previousQp;
		const origPrevQpChanged = qpChanged;
		if (doLog) {
			setLogActive(true);
			ensureReplay(512);
			const r = changetype<Replay>(replay);
			store<u32>(r.mbOffset + (mb << 2), replayCountNow());
			store<u8>(r.mbSlice + mb, sliceIndex);
		} else if (replay != 0) {
			setLogActive(false);
		}
		store<u8>(p.slice + mb, sliceIndex);
		const flags = sliceFlags(mb, col, first, mbWidth);
		if (++column == mbWidth) column = 0;

		if (!intraSlice && decodeBin(bSlice ? skipContextB(p, mb, flags) : skipContext(p, mb, flags)) == 1) {
			if (bSlice) parseSkipB(p, mb, col, flags, colZeroPtr);
			else parseSkip(p, mb, col, flags);
			store<i8>(p.qp + mb, previousQp);
			qpChanged = 0;
			const eos = decodeTerminate();
			if (doLog) {
				const r = changetype<Replay>(replay);
				store<u8>(r.mbMeta + mb, <u8>((origPrevQp & 63) | (origPrevQpChanged << 6)));
				store<u32>(r.mbOffset + ((mb + 1) << 2), replayCountNow());
			}
			if (eos == 1) {
				finishReplay();
				return mb + 1;
			}
			continue;
		}
		const storeLevels = keepLevels == 0 || load<u8>(keepLevels + mb) != 0;
		const type = intraSlice
			? parseIntraType(p, mb, flags)
			: bSlice
				? parseBType(p, mb, flags)
				: parseInterType();
		if (type == TYPE_PCM) {
			parsePcm(p, mb, col, storeLevels);
			store<i8>(p.qp + mb, previousQp);
			qpChanged = 0;
		} else {
			let cbp: i32;
			if (type >= TYPE_I16) cbp = parseIntra16(p, mb, col, flags, type - TYPE_I16);
			else if (type == TYPE_INTRA_NXN) cbp = parseIntraNxN(p, mb, col, flags);
			else if (bSlice) cbp = parseInterB(p, mb, col, flags, type, numRefIdx, numRefIdxL1, colZeroPtr);
			else cbp = parseInter(p, mb, col, flags, type, numRefIdx);
			store<u8>(p.cbp + mb, cbp);
			if (cbp != 0 || type >= TYPE_I16) {
				const delta = parseQpDelta(qpChanged);
				qpChanged = delta != 0 ? 1 : 0;
				previousQp += delta;
				if (previousQp > 51) previousQp -= 52;
				else if (previousQp < 0) previousQp += 52;
				store<i8>(p.qp + mb, previousQp);
				parseResidual(p, mb, col, flags, cbp, storeLevels, doLog);
			} else {
				clearNonZero(p, mb);
				setCodedFlags(col, 0);
				store<i8>(p.qp + mb, previousQp);
				qpChanged = 0;
				store<i32>(p.coefStart + (mb << 2), -1);
			}
		}
		if (!decoderInside()) fail(SHORT_SLICE);
		if (failure != 0) {
			finishReplay();
			return -failure;
		}
		const eos = decodeTerminate();
		if (doLog) {
			const r = changetype<Replay>(replay);
			store<u8>(
				r.mbMeta + mb,
				<u8>((origPrevQp & 63) | (origPrevQpChanged << 6) | (qpChanged << 7))
			);
			store<u32>(r.mbOffset + ((mb + 1) << 2), replayCountNow());
		}
		if (eos == 1) {
			finishReplay();
			return mb + 1;
		}
	}
	finishReplay();
	return -TOO_MANY_MACROBLOCKS;
}

// @ts-ignore: decorator
@inline
function clearNonZero(p: Picture, mb: i32): void {
	const at = p.nonZero + mb * NZ_PER_MB;
	const zero = i64x2.splat(0);
	v128.store(at, zero);
	v128.store(at, zero, NZ_PER_MB - 16);
}

// Macroblock types while parsing: P_ kinds (0..4) or B types (0..22) for inter, then these.
// TYPE_I16 + n is Intra16x16 with n = prediction mode + 4 * chroma cbp + 12 * (luma coded).
const TYPE_INTRA_NXN = 24;
const TYPE_PCM = 25;
const TYPE_I16 = 32;

function parseIntraType(p: Picture, mb: i32, flags: i32): i32 {
	if (decodeBin(CTX_MB_TYPE_I + intraTypeIncrement(p, mb, flags)) == 0) return TYPE_INTRA_NXN;
	if (decodeTerminate() == 1) return TYPE_PCM;
	let type = TYPE_I16 + 12 * decodeBin(CTX_MB_TYPE_I + 3);
	if (decodeBin(CTX_MB_TYPE_I + 4) == 1) type += 4 + 4 * decodeBin(CTX_MB_TYPE_I + 5);
	type += 2 * decodeBin(CTX_MB_TYPE_I + 6);
	return type + decodeBin(CTX_MB_TYPE_I + 7);
}

function parseInterType(): i32 {
	if (decodeBin(CTX_MB_TYPE_P) == 0) {
		if (decodeBin(CTX_MB_TYPE_P + 1) == 0) {
			return decodeBin(CTX_MB_TYPE_P + 2) == 0 ? P_16X16 : P_8X8;
		}
		return decodeBin(CTX_MB_TYPE_P + 3) == 0 ? P_8X16 : P_16X8;
	}
	if (decodeBin(CTX_MB_TYPE_P_INTRA) == 0) return TYPE_INTRA_NXN;
	if (decodeTerminate() == 1) return TYPE_PCM;
	let type = TYPE_I16 + 12 * decodeBin(CTX_MB_TYPE_P_INTRA + 1);
	if (decodeBin(CTX_MB_TYPE_P_INTRA + 2) == 1) {
		type += 4 + 4 * decodeBin(CTX_MB_TYPE_P_INTRA + 2);
	}
	type += 2 * decodeBin(CTX_MB_TYPE_P_INTRA + 3);
	return type + decodeBin(CTX_MB_TYPE_P_INTRA + 3);
}

/** B-slice mb_type (Table 9-37 & 9-39): returns 0..22 for B inter, or TYPE_INTRA_NXN/PCM/I16. */
function parseBType(p: Picture, mb: i32, flags: i32): i32 {
	if (decodeBin(mbTypeBContext0(p, mb, flags)) == 0) return 0; // B_Direct_16x16
	if (decodeBin(CTX_MB_TYPE_B + 3) == 0) return 1 + decodeBin(CTX_MB_TYPE_B + 5); // 1 or 2
	if (decodeBin(CTX_MB_TYPE_B + 4) == 0) {
		const b3 = decodeBin(CTX_MB_TYPE_B + 5);
		const b4 = decodeBin(CTX_MB_TYPE_B + 5);
		const b5 = decodeBin(CTX_MB_TYPE_B + 5);
		return 3 + ((b3 << 2) | (b4 << 1) | b5); // 3..10
	}
	if (decodeBin(CTX_MB_TYPE_B + 5) == 0) {
		const b4 = decodeBin(CTX_MB_TYPE_B + 5);
		const b5 = decodeBin(CTX_MB_TYPE_B + 5);
		const b6 = decodeBin(CTX_MB_TYPE_B + 5);
		return 12 + ((b4 << 2) | (b5 << 1) | b6); // 12..19
	}
	if (decodeBin(CTX_MB_TYPE_B + 5) == 1) {
		return decodeBin(CTX_MB_TYPE_B + 5) == 0 ? 11 : 22;
	}
	if (decodeBin(CTX_MB_TYPE_B + 5) == 0) {
		return 20 + decodeBin(CTX_MB_TYPE_B + 5);
	}
	// Intra suffix (contexts 32..35)
	if (decodeBin(CTX_MB_TYPE_B_INTRA) == 0) return TYPE_INTRA_NXN;
	if (decodeTerminate() == 1) return TYPE_PCM;
	let type = TYPE_I16 + 12 * decodeBin(CTX_MB_TYPE_B_INTRA + 1);
	if (decodeBin(CTX_MB_TYPE_B_INTRA + 2) == 1) {
		type += 4 + 4 * decodeBin(CTX_MB_TYPE_B_INTRA + 2);
	}
	type += 2 * decodeBin(CTX_MB_TYPE_B_INTRA + 3);
	return type + decodeBin(CTX_MB_TYPE_B_INTRA + 3);
}

/** Give the whole macroblock one vector in list 0 or 1. */
// @ts-ignore: decorator
@inline
function fillVectorsList(mvArr: usize, mb: i32, vector: i32): void {
	const at = mvArr + (mb << 6);
	const four = i32x4.splat(vector);
	v128.store(at, four);
	v128.store(at, four, 16);
	v128.store(at, four, 32);
	v128.store(at, four, 48);
}

// @ts-ignore: decorator
@inline
function fillVectors(p: Picture, mb: i32, vector: i32): void {
	fillVectorsList(p.mv, mb, vector);
}

// @ts-ignore: decorator
@inline
function fillReferences(p: Picture, mb: i32, reference: i32): void {
	store<i32>(p.ref + (mb << 2), (reference & 0xff) * 0x01010101);
}

// @ts-ignore: decorator
@inline
function fillReferences1(p: Picture, mb: i32, reference: i32): void {
	store<i32>(p.ref1 + (mb << 2), (reference & 0xff) * 0x01010101);
}

// @ts-ignore: decorator
@inline
function fillPredFlag(p: Picture, mb: i32, pf: i32): void {
	store<i32>(p.predFlag + (mb << 2), (pf & 0xff) * 0x01010101);
}

function parseSkip(p: Picture, mb: i32, col: i32, flags: i32): void {
	store<u8>(p.kind + mb, P_SKIP);
	store<u8>(p.cbp + mb, 0);
	store<u8>(p.transform8x8 + mb, 0);
	store<u8>(p.intraChromaMode + mb, 0);
	store<u8>(p.directFlag + mb, 0);
	store<i32>(p.coefStart + (mb << 2), -1);
	clearNonZero(p, mb);
	clearMvd(col);
	setCodedFlags(col, 0);
	fillVectors(p, mb, skipVector(p, mb, flags));
	fillReferences(p, mb, 0);
	fillReferences1(p, mb, -1);
	fillPredFlag(p, mb, PRED_L0);
}

function parseSkipB(p: Picture, mb: i32, col: i32, flags: i32, colZeroPtr: usize): void {
	store<u8>(p.kind + mb, P_SKIP);
	store<u8>(p.cbp + mb, 0);
	store<u8>(p.transform8x8 + mb, 0);
	store<u8>(p.intraChromaMode + mb, 0);
	store<u8>(p.directFlag + mb, 0x1f);
	store<i32>(p.coefStart + (mb << 2), -1);
	clearNonZero(p, mb);
	clearMvdBoth(col);
	setCodedFlags(col, 0);
	spatialDirect(p, mb, flags, colZeroPtr, 0x0f);
}

/** Ensure room for up to one macroblock's packed levels and set `coefStart[mb]`. */
// @ts-ignore: decorator
@inline
function reserveLevels(p: Picture, mb: i32): i32 {
	const start = p.coefEnd;
	if (start + COEFS_PER_MB > p.coefCapacity) growHost();
	store<i32>(p.coefStart + (mb << 2), start);
	return start;
}

function parsePcm(p: Picture, mb: i32, col: i32, storeLevels: bool): void {
	store<u8>(p.kind + mb, I_PCM);
	store<u8>(p.cbp + mb, PCM_CBP);
	store<u8>(p.transform8x8 + mb, 0);
	store<u8>(p.intraChromaMode + mb, 0);
	store<u8>(p.directFlag + mb, 0);
	fillReferences(p, mb, -1);
	fillReferences1(p, mb, -1);
	fillPredFlag(p, mb, 0);
	fillVectors(p, mb, 0);
	fillVectorsList(p.mv1, mb, 0);
	clearMvdBoth(col);
	if (storeLevels || logActive) {
		const start = reserveLevels(p, mb);
		p.coefEnd = start + 384;
		decodePcm(p.coefs + (<usize>start << 1));
	} else {
		store<i32>(p.coefStart + (mb << 2), -1);
		skipPcm();
	}
	replayLogPcm();
	memory.fill(p.nonZero + mb * NZ_PER_MB, 16, NZ_PER_MB);
	setCodedFlags(col, ALL_CODED);
}

function parseIntra16(p: Picture, mb: i32, col: i32, flags: i32, type: i32): i32 {
	store<u8>(p.kind + mb, I_16X16);
	store<u8>(p.transform8x8 + mb, 0);
	store<u8>(p.intra16Mode + mb, type & 3);
	store<u8>(p.directFlag + mb, 0);
	fillReferences(p, mb, -1);
	fillReferences1(p, mb, -1);
	fillPredFlag(p, mb, 0);
	fillVectors(p, mb, 0);
	fillVectorsList(p.mv1, mb, 0);
	clearMvdBoth(col);
	parseChromaMode(p, mb, flags);
	return type >= 12 ? 15 | (((type - 12) >> 2) << 4) : (type >> 2) << 4;
}

function parseChromaMode(p: Picture, mb: i32, flags: i32): void {
	let mode = 0;
	if (decodeBin(chromaModeContext(p, mb, flags)) == 1) {
		mode = 1;
		if (decodeBin(CTX_INTRA_CHROMA + 3) == 1) mode = 2 + decodeBin(CTX_INTRA_CHROMA + 3);
	}
	store<u8>(p.intraChromaMode + mb, mode);
}

function parseIntraNxN(p: Picture, mb: i32, col: i32, flags: i32): i32 {
	const wide = parameters.transform8x8Mode ? decodeBin(transformContext(p, mb, flags)) : 0;
	store<u8>(p.transform8x8 + mb, wide);
	store<u8>(p.kind + mb, wide == 1 ? I_8X8 : I_4X4);
	store<u8>(p.directFlag + mb, 0);
	fillReferences(p, mb, -1);
	fillReferences1(p, mb, -1);
	fillPredFlag(p, mb, 0);
	fillVectors(p, mb, 0);
	fillVectorsList(p.mv1, mb, 0);
	clearMvdBoth(col);
	const step = wide == 1 ? 4 : 1;
	for (let blk = 0; blk < 16; blk += step) {
		const ras = blkToRas(blk);
		let mode = predictIntraMode(p, mb, flags, ras);
		if (decodeBin(CTX_PREV_INTRA_MODE) == 0) {
			let rem = decodeBin(CTX_REM_INTRA_MODE);
			rem += decodeBin(CTX_REM_INTRA_MODE) << 1;
			rem += decodeBin(CTX_REM_INTRA_MODE) << 2;
			mode = rem < mode ? rem : rem + 1;
		}
		const at = p.intraMode + (mb << 4) + ras;
		if (wide == 1) {
			store<u16>(at, mode * 0x101);
			store<u16>(at, mode * 0x101, 4);
		} else store<u8>(at, mode);
	}
	parseChromaMode(p, mb, flags);
	return parseCbp(p, mb, flags);
}

function parseCbp(p: Picture, mb: i32, flags: i32): i32 {
	const left = leftCbp(p, mb, flags);
	const top = topCbp(p, mb, flags);
	let cbp = decodeBin(cbpLumaContext(0, 0, left, top));
	cbp |= decodeBin(cbpLumaContext(1, cbp, left, top)) << 1;
	cbp |= decodeBin(cbpLumaContext(2, cbp, left, top)) << 2;
	cbp |= decodeBin(cbpLumaContext(3, cbp, left, top)) << 3;
	if (decodeBin(cbpChromaContext(left, top)) == 1) {
		cbp |= (1 + decodeBin(cbpChromaAcContext(left, top))) << 4;
	}
	return cbp;
}

function parseQpDelta(previousChanged: i32): i32 {
	if (decodeBin(CTX_QP_DELTA + previousChanged) == 0) return 0;
	let value = 1;
	let context = CTX_QP_DELTA + 2;
	while (decodeBin(context) == 1) {
		context = CTX_QP_DELTA + 3;
		if (++value > 104) {
			fail(INVALID_QP_DELTA);
			return 0;
		}
	}
	return (value & 1) == 1 ? (value + 1) >> 1 : -(value >> 1);
}

function parseReferenceList(p: Picture, mb: i32, flags: i32, b8: i32, list: i32): i32 {
	let context = referenceContextList(p, mb, flags, b8, list);
	let index = 0;
	while (decodeBin(context) == 1) {
		context = index == 0 ? CTX_REF_IDX + 4 : CTX_REF_IDX + 5;
		if (++index > 31) {
			fail(INVALID_REFERENCE);
			return 0;
		}
	}
	return index;
}

function parseReference(p: Picture, mb: i32, flags: i32, b8: i32): i32 {
	return parseReferenceList(p, mb, flags, b8, 0);
}

/** Parse the mvd of a partition of w x h 4x4 blocks in `list` (0 or 1) and store its vector. */
function parseVectorList(
	p: Picture,
	mb: i32,
	col: i32,
	flags: i32,
	ras: i32,
	w: i32,
	h: i32,
	reference: i32,
	direction: i32,
	list: i32
): void {
	const sums = mvdSumsList(col, flags, ras, list);
	const dx = decodeMvd(CTX_MVD_X, sums & 0xffff);
	const dy = decodeMvd(CTX_MVD_Y, sums >> 16);
	const predicted = predictVectorList(p, mb, flags, ras, w, reference, direction, list);
	const vector = (((predicted >> 16) + dy) << 16) | ((predicted + dx) & 0xffff);
	const stored = min(abs(dx), 127) | (min(abs(dy), 127) << 8);
	const mvArr = list == 0 ? p.mv : p.mv1;
	const cm = list == 0 ? curMvd : curMvd1;
	let mv = mvArr + (((mb << 4) + ras) << 2);
	let mvd = cm + (ras << 1);
	for (let y = 0; y < h; y++, mv += 16, mvd += 8) {
		for (let x = 0; x < w; x++) {
			store<i32>(mv + (x << 2), vector);
			store<u16>(mvd + (x << 1), stored);
		}
	}
}

function parseVector(
	p: Picture,
	mb: i32,
	col: i32,
	flags: i32,
	ras: i32,
	w: i32,
	h: i32,
	reference: i32,
	direction: i32
): void {
	parseVectorList(p, mb, col, flags, ras, w, h, reference, direction, 0);
}

/** Pairs (pf0, pf1) for B mb_type 4..21 indexed by `(type - 4) >> 1`. */
const B_PAIR_PF0: usize = memory.data<u8>([1, 2, 1, 2, 1, 2, 3, 3, 3]);
const B_PAIR_PF1: usize = memory.data<u8>([1, 2, 2, 1, 3, 3, 1, 2, 3]);
/** B sub_mb_type 0..12: sub partition shape and predFlag (0 for B_Direct_8x8). */
const B_SUB_SHAPE: usize = memory.data<u8>([0, 0, 0, 0, 1, 2, 1, 2, 1, 2, 3, 3, 3]);
const B_SUB_PF: usize = memory.data<u8>([0, 1, 2, 3, 1, 1, 2, 2, 3, 3, 1, 2, 3]);

function parseBSubType(): i32 {
	if (decodeBin(CTX_SUB_MB_TYPE_B) == 0) return 0; // B_Direct_8x8
	if (decodeBin(CTX_SUB_MB_TYPE_B + 1) == 0) return 1 + decodeBin(CTX_SUB_MB_TYPE_B + 3);
	if (decodeBin(CTX_SUB_MB_TYPE_B + 2) == 0) {
		const b3 = decodeBin(CTX_SUB_MB_TYPE_B + 3);
		const b4 = decodeBin(CTX_SUB_MB_TYPE_B + 3);
		return 3 + ((b3 << 1) | b4); // 3..6
	}
	if (decodeBin(CTX_SUB_MB_TYPE_B + 3) == 0) {
		const b4 = decodeBin(CTX_SUB_MB_TYPE_B + 3);
		const b5 = decodeBin(CTX_SUB_MB_TYPE_B + 3);
		return 7 + ((b4 << 1) | b5); // 7..10
	}
	return 11 + decodeBin(CTX_SUB_MB_TYPE_B + 3); // 11..12
}

// @ts-ignore: decorator
@inline
function zeroPartVectors(mvArr: usize, mb: i32, ras: i32, w: i32, h: i32): void {
	let mv = mvArr + (((mb << 4) + ras) << 2);
	for (let y = 0; y < h; y++, mv += 16) {
		for (let x = 0; x < w; x++) store<i32>(mv + (x << 2), 0);
	}
}

function parseInterB(
	p: Picture,
	mb: i32,
	col: i32,
	flags: i32,
	bType: i32,
	numRefIdxL0: i32,
	numRefIdxL1: i32,
	colZeroPtr: usize
): i32 {
	const refs0 = p.ref + (mb << 2);
	const refs1 = p.ref1 + (mb << 2);
	const pfBase = p.predFlag + (mb << 2);
	store<u8>(p.intraChromaMode + mb, 0);
	const coded0 = numRefIdxL0 > 1;
	const coded1 = numRefIdxL1 > 1;
	let wideAllowed = parameters.transform8x8Mode != 0;

	if (bType == 0) {
		// B_Direct_16x16
		store<u8>(p.kind + mb, P_8X8);
		store<i32>(p.sub + (mb << 2), 0);
		store<u8>(p.directFlag + mb, 0x1f);
		clearMvdBoth(col);
		spatialDirect(p, mb, flags, colZeroPtr, 0x0f);
	} else if (bType <= 3) {
		// B_L0_16x16 (1), B_L1_16x16 (2), B_Bi_16x16 (3)
		store<u8>(p.kind + mb, P_16X16);
		store<u8>(p.directFlag + mb, 0);
		fillPredFlag(p, mb, bType);
		const r0 = (bType & PRED_L0) != 0 ? (coded0 ? parseReferenceList(p, mb, flags, 0, 0) : 0) : -1;
		const r1 = (bType & PRED_L1) != 0 ? (coded1 ? parseReferenceList(p, mb, flags, 0, 1) : 0) : -1;
		fillReferences(p, mb, r0);
		fillReferences1(p, mb, r1);
		if ((bType & PRED_L0) != 0) {
			const sums = mvdSums16x16List(col, flags, 0);
			const dx = decodeMvd(CTX_MVD_X, sums & 0xffff);
			const dy = decodeMvd(CTX_MVD_Y, sums >> 16);
			const pred = predictVector16x16List(p, mb, flags, r0, 0);
			fillVectorsList(p.mv, mb, (((pred >> 16) + dy) << 16) | ((pred + dx) & 0xffff));
			setMvd16x16List(col, min(abs(dx), 127) | (min(abs(dy), 127) << 8), 0);
		} else {
			fillVectorsList(p.mv, mb, 0);
			clearMvd(col);
		}
		if ((bType & PRED_L1) != 0) {
			const sums = mvdSums16x16List(col, flags, 1);
			const dx = decodeMvd(CTX_MVD_X, sums & 0xffff);
			const dy = decodeMvd(CTX_MVD_Y, sums >> 16);
			const pred = predictVector16x16List(p, mb, flags, r1, 1);
			fillVectorsList(p.mv1, mb, (((pred >> 16) + dy) << 16) | ((pred + dx) & 0xffff));
			setMvd16x16List(col, min(abs(dx), 127) | (min(abs(dy), 127) << 8), 1);
		} else {
			fillVectorsList(p.mv1, mb, 0);
			clearMvd1(col);
		}
	} else if (bType < 22) {
		const is8x16 = (bType & 1) == 1;
		const pair = (bType - 4) >> 1;
		const pf0 = <i32>load<u8>(B_PAIR_PF0 + pair);
		const pf1 = <i32>load<u8>(B_PAIR_PF1 + pair);
		store<u8>(p.kind + mb, is8x16 ? P_8X16 : P_16X8);
		store<u8>(p.directFlag + mb, 0);
		memory.fill(curMvd, 0, 32);
		memory.fill(curMvd1, 0, 32);
		if (!is8x16) {
			store<u16>(pfBase, pf0 * 0x101);
			store<u16>(pfBase, pf1 * 0x101, 2);
			const a0 = (pf0 & PRED_L0) != 0 ? (coded0 ? parseReferenceList(p, mb, flags, 0, 0) : 0) : -1;
			const b0 = (pf1 & PRED_L0) != 0 ? (coded0 ? parseReferenceList(p, mb, flags, 2, 0) : 0) : -1;
			store<u16>(refs0, (a0 & 0xff) * 0x101);
			store<u16>(refs0, (b0 & 0xff) * 0x101, 2);
			const a1 = (pf0 & PRED_L1) != 0 ? (coded1 ? parseReferenceList(p, mb, flags, 0, 1) : 0) : -1;
			const b1 = (pf1 & PRED_L1) != 0 ? (coded1 ? parseReferenceList(p, mb, flags, 2, 1) : 0) : -1;
			store<u16>(refs1, (a1 & 0xff) * 0x101);
			store<u16>(refs1, (b1 & 0xff) * 0x101, 2);
			if ((pf0 & PRED_L0) != 0) parseVectorList(p, mb, col, flags, 0, 4, 2, a0, TOP, 0);
			else zeroPartVectors(p.mv, mb, 0, 4, 2);
			if ((pf1 & PRED_L0) != 0) parseVectorList(p, mb, col, flags, 8, 4, 2, b0, LEFT, 0);
			else zeroPartVectors(p.mv, mb, 8, 4, 2);
			if ((pf0 & PRED_L1) != 0) parseVectorList(p, mb, col, flags, 0, 4, 2, a1, TOP, 1);
			else zeroPartVectors(p.mv1, mb, 0, 4, 2);
			if ((pf1 & PRED_L1) != 0) parseVectorList(p, mb, col, flags, 8, 4, 2, b1, LEFT, 1);
			else zeroPartVectors(p.mv1, mb, 8, 4, 2);
		} else {
			store<u8>(pfBase, pf0);
			store<u8>(pfBase, pf0, 2);
			store<u8>(pfBase, pf1, 1);
			store<u8>(pfBase, pf1, 3);
			const a0 = (pf0 & PRED_L0) != 0 ? (coded0 ? parseReferenceList(p, mb, flags, 0, 0) : 0) : -1;
			const b0 = (pf1 & PRED_L0) != 0 ? (coded0 ? parseReferenceList(p, mb, flags, 1, 0) : 0) : -1;
			store<u8>(refs0, a0);
			store<u8>(refs0, a0, 2);
			store<u8>(refs0, b0, 1);
			store<u8>(refs0, b0, 3);
			const a1 = (pf0 & PRED_L1) != 0 ? (coded1 ? parseReferenceList(p, mb, flags, 0, 1) : 0) : -1;
			const b1 = (pf1 & PRED_L1) != 0 ? (coded1 ? parseReferenceList(p, mb, flags, 1, 1) : 0) : -1;
			store<u8>(refs1, a1);
			store<u8>(refs1, a1, 2);
			store<u8>(refs1, b1, 1);
			store<u8>(refs1, b1, 3);
			if ((pf0 & PRED_L0) != 0) parseVectorList(p, mb, col, flags, 0, 2, 4, a0, LEFT, 0);
			else zeroPartVectors(p.mv, mb, 0, 2, 4);
			if ((pf1 & PRED_L0) != 0) parseVectorList(p, mb, col, flags, 2, 2, 4, b0, TOP_RIGHT, 0);
			else zeroPartVectors(p.mv, mb, 2, 2, 4);
			if ((pf0 & PRED_L1) != 0) parseVectorList(p, mb, col, flags, 0, 2, 4, a1, LEFT, 1);
			else zeroPartVectors(p.mv1, mb, 0, 2, 4);
			if ((pf1 & PRED_L1) != 0) parseVectorList(p, mb, col, flags, 2, 2, 4, b1, TOP_RIGHT, 1);
			else zeroPartVectors(p.mv1, mb, 2, 2, 4);
		}
		commitSubMvd(col);
		commitSubMvd1(col);
	} else {
		// B_8x8 (22)
		store<u8>(p.kind + mb, P_8X8);
		const subs = p.sub + (mb << 2);
		let dirMask = 0;
		for (let b8 = 0; b8 < 4; b8++) {
			const st = parseBSubType();
			const shape = <i32>load<u8>(B_SUB_SHAPE + st);
			const pf = <i32>load<u8>(B_SUB_PF + st);
			store<u8>(subs + b8, shape);
			store<u8>(pfBase + b8, pf);
			if (st == 0) dirMask |= 1 << b8;
			if (shape != SUB_8X8) wideAllowed = false;
		}
		store<u8>(p.directFlag + mb, dirMask);
		memory.fill(curMvd, 0, 32);
		memory.fill(curMvd1, 0, 32);
		// Ref idx L0 for non-direct L0 sub-MBs
		for (let b8 = 0; b8 < 4; b8++) {
			if ((dirMask & (1 << b8)) != 0) continue;
			const pf = <i32>load<u8>(pfBase + b8);
			store<i8>(refs0 + b8, (pf & PRED_L0) != 0 ? (coded0 ? parseReferenceList(p, mb, flags, b8, 0) : 0) : -1);
		}
		// Ref idx L1 for non-direct L1 sub-MBs
		for (let b8 = 0; b8 < 4; b8++) {
			if ((dirMask & (1 << b8)) != 0) continue;
			const pf = <i32>load<u8>(pfBase + b8);
			store<i8>(refs1 + b8, (pf & PRED_L1) != 0 ? (coded1 ? parseReferenceList(p, mb, flags, b8, 1) : 0) : -1);
		}
		// Derive any B_Direct_8x8 sub-MBs before parsing MVs so intra-MB neighbours see them.
		if (dirMask != 0) spatialDirect(p, mb, flags, colZeroPtr, dirMask);
		// MVD L0
		for (let b8 = 0; b8 < 4; b8++) {
			if ((dirMask & (1 << b8)) != 0) continue;
			const pf = <i32>load<u8>(pfBase + b8);
			const ras = (b8 & 1) * 2 + (b8 >> 1) * 8;
			if ((pf & PRED_L0) == 0) {
				zeroPartVectors(p.mv, mb, ras, 2, 2);
				continue;
			}
			const shape = <i32>load<u8>(subs + b8);
			const ref0 = <i32>load<i8>(refs0 + b8);
			const w = shape == SUB_4X8 || shape == SUB_4X4 ? 1 : 2;
			const h = shape == SUB_8X4 || shape == SUB_4X4 ? 1 : 2;
			for (let y = 0; y < 2; y += h) {
				for (let x = 0; x < 2; x += w) {
					parseVectorList(p, mb, col, flags, ras + y * 4 + x, w, h, ref0, 0, 0);
				}
			}
		}
		// MVD L1
		for (let b8 = 0; b8 < 4; b8++) {
			if ((dirMask & (1 << b8)) != 0) continue;
			const pf = <i32>load<u8>(pfBase + b8);
			const ras = (b8 & 1) * 2 + (b8 >> 1) * 8;
			if ((pf & PRED_L1) == 0) {
				zeroPartVectors(p.mv1, mb, ras, 2, 2);
				continue;
			}
			const shape = <i32>load<u8>(subs + b8);
			const ref1 = <i32>load<i8>(refs1 + b8);
			const w = shape == SUB_4X8 || shape == SUB_4X4 ? 1 : 2;
			const h = shape == SUB_8X4 || shape == SUB_4X4 ? 1 : 2;
			for (let y = 0; y < 2; y += h) {
				for (let x = 0; x < 2; x += w) {
					parseVectorList(p, mb, col, flags, ras + y * 4 + x, w, h, ref1, 0, 1);
				}
			}
		}
		commitSubMvd(col);
		commitSubMvd1(col);
	}
	const cbp = parseCbp(p, mb, flags);
	const wide = wideAllowed && (cbp & 15) != 0 ? decodeBin(transformContext(p, mb, flags)) : 0;
	store<u8>(p.transform8x8 + mb, wide);
	return cbp;
}

function parseInter(p: Picture, mb: i32, col: i32, flags: i32, kind: i32, numRefIdx: i32): i32 {
	const refs = p.ref + (mb << 2);
	store<u8>(p.kind + mb, kind);
	store<u8>(p.intraChromaMode + mb, 0);
	store<u8>(p.directFlag + mb, 0);
	fillReferences1(p, mb, -1);
	fillPredFlag(p, mb, PRED_L0);
	const coded = numRefIdx > 1;
	let wideAllowed = parameters.transform8x8Mode != 0;
	if (kind == P_16X16) {
		const reference = coded ? parseReference(p, mb, flags, 0) : 0;
		fillReferences(p, mb, reference);
		const sums = mvdSums16x16(col, flags);
		const dx = decodeMvd(CTX_MVD_X, sums & 0xffff);
		const dy = decodeMvd(CTX_MVD_Y, sums >> 16);
		const predicted = predictVector16x16(p, mb, flags, reference);
		const vector = (((predicted >> 16) + dy) << 16) | ((predicted + dx) & 0xffff);
		fillVectors(p, mb, vector);
		setMvd16x16(col, min(abs(dx), 127) | (min(abs(dy), 127) << 8));
	} else if (kind == P_16X8) {
		const first = coded ? parseReference(p, mb, flags, 0) : 0;
		store<u16>(refs, first * 0x101);
		const second = coded ? parseReference(p, mb, flags, 2) : 0;
		store<u16>(refs, second * 0x101, 2);
		parseVector(p, mb, col, flags, 0, 4, 2, first, TOP);
		parseVector(p, mb, col, flags, 8, 4, 2, second, LEFT);
		commitSubMvd(col);
	} else if (kind == P_8X16) {
		const first = coded ? parseReference(p, mb, flags, 0) : 0;
		store<u8>(refs, first);
		store<u8>(refs, first, 2);
		const second = coded ? parseReference(p, mb, flags, 1) : 0;
		store<u8>(refs, second, 1);
		store<u8>(refs, second, 3);
		parseVector(p, mb, col, flags, 0, 2, 4, first, LEFT);
		parseVector(p, mb, col, flags, 2, 2, 4, second, TOP_RIGHT);
		commitSubMvd(col);
	} else {
		const subs = p.sub + (mb << 2);
		for (let b8 = 0; b8 < 4; b8++) {
			let type = SUB_8X8;
			if (decodeBin(CTX_SUB_MB_TYPE) == 0) {
				wideAllowed = false;
				if (decodeBin(CTX_SUB_MB_TYPE + 1) == 0) type = SUB_8X4;
				else type = decodeBin(CTX_SUB_MB_TYPE + 2) == 1 ? SUB_4X8 : SUB_4X4;
			}
			store<u8>(subs + b8, type);
		}
		for (let b8 = 0; b8 < 4; b8++) {
			store<i8>(refs + b8, coded ? parseReference(p, mb, flags, b8) : 0);
		}
		for (let b8 = 0; b8 < 4; b8++) {
			const type = <i32>load<u8>(subs + b8);
			const reference = <i32>load<i8>(refs + b8);
			const ras = (b8 & 1) * 2 + (b8 >> 1) * 8;
			const w = type == SUB_4X8 || type == SUB_4X4 ? 1 : 2;
			const h = type == SUB_8X4 || type == SUB_4X4 ? 1 : 2;
			for (let y = 0; y < 2; y += h) {
				for (let x = 0; x < 2; x += w) {
					parseVector(p, mb, col, flags, ras + y * 4 + x, w, h, reference, 0);
				}
			}
		}
		commitSubMvd(col);
	}
	const cbp = parseCbp(p, mb, flags);
	const wide = wideAllowed && (cbp & 15) != 0 ? decodeBin(transformContext(p, mb, flags)) : 0;
	store<u8>(p.transform8x8 + mb, wide);
	return cbp;
}

function parseResidual(
	p: Picture,
	mb: i32,
	col: i32,
	flags: i32,
	cbp: i32,
	storeLevels: bool,
	doLog: bool
): void {
	clearNonZero(p, mb);
	if (storeLevels) reserveLevels(p, mb);
	else store<i32>(p.coefStart + (mb << 2), -1);
	const counts = p.nonZero + mb * NZ_PER_MB;
	const kind = <i32>load<u8>(p.kind + mb);
	const missing = kind >= I_4X4 ? ALL_CODED : 0;
	setNeighbourBlocks(leftFlags(flags, missing), topFlags(col, flags, missing));
	let coded = 0;
	if (!doLog) {
		if (storeLevels) {
			if (kind == I_16X16) {
				coded = decodeBlocks4x4(p, CAT_LUMA_DC, 1 << NZ_LUMA_DC, 16, counts);
				if ((cbp & 15) != 0) coded |= decodeBlocks4x4(p, CAT_LUMA_AC, 0xffff, 15, counts);
			} else if ((cbp & 15) != 0) {
				const luma = cbpBlocks(cbp & 15);
				if (load<u8>(p.transform8x8 + mb) == 1) {
					decodeBlocks8x8(p, luma & 0x1111, counts, true, false);
					for (let blk = 0; blk < 16; blk += 4) {
						store<u32>(counts + blk, <u32>load<u8>(counts + blk) * 0x01010101);
					}
					coded = luma;
				} else {
					coded = decodeBlocks4x4(p, CAT_LUMA_4X4, luma, 16, counts);
				}
			}
			if (cbp > 15) {
				coded |= decodeBlocks4x4(p, CAT_CHROMA_DC, 3 << NZ_CB_DC, 4, counts);
				if (cbp > 31) {
					coded |= decodeBlocks4x4(p, CAT_CHROMA_AC, 0xff << NZ_CB, 15, counts);
				}
			}
		} else {
			if (kind == I_16X16) {
				coded = decodeBlocks4x4Light(CAT_LUMA_DC, 1 << NZ_LUMA_DC, 16, counts);
				if ((cbp & 15) != 0) coded |= decodeBlocks4x4Light(CAT_LUMA_AC, 0xffff, 15, counts);
			} else if ((cbp & 15) != 0) {
				const luma = cbpBlocks(cbp & 15);
				if (load<u8>(p.transform8x8 + mb) == 1) {
					decodeBlocks8x8(p, luma & 0x1111, counts, false, false);
					for (let blk = 0; blk < 16; blk += 4) {
						store<u32>(counts + blk, <u32>load<u8>(counts + blk) * 0x01010101);
					}
					coded = luma;
				} else {
					coded = decodeBlocks4x4Light(CAT_LUMA_4X4, luma, 16, counts);
				}
			}
			if (cbp > 15) {
				coded |= decodeBlocks4x4Light(CAT_CHROMA_DC, 3 << NZ_CB_DC, 4, counts);
				if (cbp > 31) {
					coded |= decodeBlocks4x4Light(CAT_CHROMA_AC, 0xff << NZ_CB, 15, counts);
				}
			}
		}
	} else if (storeLevels) {
		if (kind == I_16X16) {
			coded = decodeBlocks4x4Log(p, CAT_LUMA_DC, 1 << NZ_LUMA_DC, 16, counts);
			if ((cbp & 15) != 0) coded |= decodeBlocks4x4Log(p, CAT_LUMA_AC, 0xffff, 15, counts);
		} else if ((cbp & 15) != 0) {
			const luma = cbpBlocks(cbp & 15);
			if (load<u8>(p.transform8x8 + mb) == 1) {
				decodeBlocks8x8(p, luma & 0x1111, counts, true, true);
				for (let blk = 0; blk < 16; blk += 4) {
					store<u32>(counts + blk, <u32>load<u8>(counts + blk) * 0x01010101);
				}
				coded = luma;
			} else {
				coded = decodeBlocks4x4Log(p, CAT_LUMA_4X4, luma, 16, counts);
			}
		}
		if (cbp > 15) {
			coded |= decodeBlocks4x4Log(p, CAT_CHROMA_DC, 3 << NZ_CB_DC, 4, counts);
			if (cbp > 31) {
				coded |= decodeBlocks4x4Log(p, CAT_CHROMA_AC, 0xff << NZ_CB, 15, counts);
			}
		}
	} else {
		if (kind == I_16X16) {
			coded = decodeBlocks4x4LightLog(CAT_LUMA_DC, 1 << NZ_LUMA_DC, 16, counts);
			if ((cbp & 15) != 0) coded |= decodeBlocks4x4LightLog(CAT_LUMA_AC, 0xffff, 15, counts);
		} else if ((cbp & 15) != 0) {
			const luma = cbpBlocks(cbp & 15);
			if (load<u8>(p.transform8x8 + mb) == 1) {
				decodeBlocks8x8(p, luma & 0x1111, counts, false, true);
				for (let blk = 0; blk < 16; blk += 4) {
					store<u32>(counts + blk, <u32>load<u8>(counts + blk) * 0x01010101);
				}
				coded = luma;
			} else {
				coded = decodeBlocks4x4LightLog(CAT_LUMA_4X4, luma, 16, counts);
			}
		}
		if (cbp > 15) {
			coded |= decodeBlocks4x4LightLog(CAT_CHROMA_DC, 3 << NZ_CB_DC, 4, counts);
			if (cbp > 31) {
				coded |= decodeBlocks4x4LightLog(CAT_CHROMA_AC, 0xff << NZ_CB, 15, counts);
			}
		}
	}
	setCodedFlags(col, coded);
}
