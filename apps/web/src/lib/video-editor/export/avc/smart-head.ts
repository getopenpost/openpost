/**
 * Smart head for mid-GOP cuts, fades, dissolves and title moments.
 *
 * When a spliceable stretch begins between two key frames, decodes only the minimal I/P ancestor
 * chain from the preceding IDR up to the cut picture (skipping all unreferenced B-frames), encodes
 * the cut picture as a fresh IDR in WASM SIMD, and rewrites only the slice headers of the
 * remaining packets in the GOP so every reference list and MMCO marking stays valid against the
 * new IDR. Zero CABAC parsing or writing is performed on the kept tail packets.
 */

import {
	blendPicturePatch,
	type PicturePatch,
	type PlanarPicture
} from '../../media/planar-picture';
import { BitWriter, escapeNal, nalType, packetNals, unescapeNal } from './bits.ts';
import { deblockPicture } from './deblock.ts';
import { kernel, setGrowth } from './kernel/kernel.ts';
import { releaseScratchIfIdle } from './kernel/memory.ts';
import { setParameters } from './kernel/parameters.ts';
import {
	COEFS_PER_MB,
	createPlanes,
	I_16X16,
	PictureSyntax,
	planesAddress,
	releasePlanes,
	type Planes
} from './picture.ts';
import { reconstructSamples, setSliceBipredContext } from './reconstruct.ts';
import { ReferencePictures } from './reference-pictures.ts';
import {
	hasActivePredWeights,
	parseSliceHeader,
	slicePpsId,
	writeSliceHeader
} from './slice-header.ts';
import { computeColZero, parseSliceData } from './slice-parser.ts';
import { writeSliceData } from './slice-writer.ts';
import { StreamJoinError, type JoinState, type StreamJoiner } from './stream-joiner.ts';
import type { PictureParameters, SequenceParameters, SliceHeader } from './stream-types.ts';

const TIME_TOLERANCE = 1e-6;
const HEADER_BYTES = 2048;

export interface CodedPacket {
	data: Uint8Array;
	timestamp: number;
}

export interface DecodedSmartHead {
	/** Deblocked source samples of the cut picture. Caller must call `releasePlanes(planes)`. */
	planes: Planes;
	/** Source slice header of the cut picture (used as template for IDR encoding). */
	header: SliceHeader;
	sps: SequenceParameters;
	pps: PictureParameters;
	timestamp: number;
	/**
	 * Remaining packets of the GOP (`timestamp > cutTime`) in decode order, with slice headers
	 * rewritten in the source's SPS/PPS relative to a synthetic IDR at `frameNum = 0, poc = 0`.
	 */
	tailPackets: CodedPacket[];
}

interface ParsedGopSlice {
	nal: Uint8Array;
	header: SliceHeader;
	l0: number[];
	l1: number[];
	refPocsL0: number[];
	refPocsL1: number[];
	refLtL0: boolean[];
	refLtL1: boolean[];
	colPicIndex: number;
}

interface ParsedGopPacket {
	index: number;
	timestamp: number;
	slices: ParsedGopSlice[];
	sps: SequenceParameters;
	pps: PictureParameters;
	poc: number;
}

/** Pack NAL units using the input's AVCC length prefix size (1, 2, 3, or 4 bytes). */
function packNals(nals: readonly Uint8Array[], lengthSize: number): Uint8Array {
	let total = 0;
	for (const nal of nals) total += lengthSize + nal.length;
	const out = new Uint8Array(total);
	let at = 0;
	for (const nal of nals) {
		const len = nal.length;
		if (lengthSize === 4) {
			out[at] = (len >>> 24) & 255;
			out[at + 1] = (len >>> 16) & 255;
			out[at + 2] = (len >>> 8) & 255;
			out[at + 3] = len & 255;
		} else if (lengthSize === 2) {
			if (len > 0xffff) throw new StreamJoinError('NAL unit exceeds 2-byte length prefix.');
			out[at] = (len >>> 8) & 255;
			out[at + 1] = len & 255;
		} else if (lengthSize === 3) {
			if (len > 0xffffff) throw new StreamJoinError('NAL unit exceeds 3-byte length prefix.');
			out[at] = (len >>> 16) & 255;
			out[at + 1] = (len >>> 8) & 255;
			out[at + 2] = len & 255;
		} else {
			if (len > 0xff) throw new StreamJoinError('NAL unit exceeds 1-byte length prefix.');
			out[at] = len & 255;
		}
		at += lengthSize;
		out.set(nal, at);
		at += len;
	}
	return out;
}

/** Compute minimal `ref_pic_list_modification` commands so `outTracker` yields `want`. */
function buildRefListMods(
	outTracker: ReferencePictures<number>,
	baseHeader: SliceHeader,
	outFn: number,
	outPoc: number,
	want: readonly number[],
	isL1: boolean,
	maxFn: number
): Array<[number, number]> {
	if (want.length === 0) return [];
	const plainHeader: SliceHeader = {
		...baseHeader,
		frameNum: outFn,
		refListModifications: [],
		refListModificationsL1: []
	};
	const [defL0, defL1] = outTracker.lists(plainHeader, outPoc);
	const def = isL1 ? defL1 : defL0;
	if (def.length === want.length && def.every((id, idx) => id === want[idx])) {
		return [];
	}
	let predicted = outFn;
	const mods: Array<[number, number]> = [];
	for (const targetId of want) {
		const entry = outTracker.find(targetId);
		if (!entry) throw new StreamJoinError('Smart head cannot drop a referenced picture.');
		if (entry.longTerm >= 0) {
			mods.push([2, entry.longTerm]);
		} else {
			const targetFn = entry.frameNum;
			const back = (predicted - targetFn + maxFn) % maxFn;
			if (back === 0) {
				mods.push([0, maxFn - 1]);
			} else if (back <= maxFn >> 1) {
				mods.push([0, back - 1]);
			} else {
				const fwd = maxFn - back;
				mods.push([1, fwd - 1]);
			}
			predicted = targetFn;
		}
	}
	return mods;
}

/** Remap source MMCO marking operations against the kept output DPB, dropping removed targets. */
function remapMarking(
	marking: ReadonlyArray<[number, number, number]> | undefined,
	srcTracker: ReferencePictures<number>,
	outTracker: ReferencePictures<number>,
	srcFn: number,
	outFn: number,
	maxFn: number
): Array<[number, number, number]> | undefined {
	if (!marking) return undefined;
	const srcEntries = srcTracker.entries();
	const findSrcShortTerm = (diff: number): number | undefined => {
		const targetPicNum = srcFn - (diff + 1);
		for (const entry of srcEntries) {
			if (entry.longTerm >= 0 || entry.picture === undefined) continue;
			const pn = entry.frameNum > srcFn ? entry.frameNum - maxFn : entry.frameNum;
			if (pn === targetPicNum) return entry.picture;
		}
		return undefined;
	};
	const remapped: Array<[number, number, number]> = [];
	for (const [op, first, second] of marking) {
		if (op === 1 || op === 3) {
			const picId = findSrcShortTerm(first);
			if (picId === undefined) continue;
			const outEntry = outTracker.find(picId);
			if (!outEntry || outEntry.longTerm >= 0) continue;
			const diff = ((outFn - outEntry.frameNum + maxFn) % maxFn) - 1;
			if (diff < 0) throw new StreamJoinError('Invalid smart-head MMCO reference distance.');
			remapped.push([op, diff, second]);
		} else {
			remapped.push([op, first, second]);
		}
	}
	return remapped.length > 0 ? remapped : undefined;
}

/** Rewrite only the CABAC slice header of a source slice NAL, copying slice_data() bit for bit. */
function rewriteCabacSliceHeader(
	nal: Uint8Array,
	srcHeader: SliceHeader,
	newHeader: SliceHeader,
	sps: SequenceParameters,
	pps: PictureParameters
): Uint8Array {
	const startByte = (srcHeader.dataBit + 7) >> 3;
	const raw = unescapeNal(nal, startByte + 32);
	let sync = startByte;
	while (sync < raw.length && raw[sync] === 0) sync++;
	const fullRaw = sync >= raw.length ? unescapeNal(nal) : raw;
	while (sync < fullRaw.length && fullRaw[sync] === 0) sync++;
	const endRaw = Math.min(sync + 1, fullRaw.length);

	const writer = new BitWriter(HEADER_BYTES);
	writeSliceHeader(writer, { ...newHeader, wholePicture: false, numRefIdxCoded: false }, sps, pps);
	writer.alignOne();
	writer.appendBits(fullRaw, startByte * 8, endRaw * 8);
	const head = escapeNal(writer.bytes());
	// Find escaped byte offset matching `endRaw` raw bytes in `nal`.
	let zeros = 0;
	let at = 0;
	for (let r = 0; r < endRaw; r++) {
		if (zeros >= 2 && nal[at] === 3) {
			at++;
			zeros = 0;
		}
		zeros = nal[at++] === 0 ? zeros + 1 : 0;
	}
	const tail = nal.subarray(at);
	const out = new Uint8Array(head.length + tail.length);
	out.set(head);
	out.set(tail, head.length);
	return out;
}

/**
 * Decode the minimal ancestor chain of `cutTime` inside `gopPackets` and rewrite the headers of
 * every kept packet after `cutTime` relative to a fresh IDR at `cutTime`.
 */
export function decodeSmartHead(
	joiner: StreamJoiner,
	input: number,
	gopPackets: readonly CodedPacket[],
	cutTime: number
): DecodedSmartHead {
	if (gopPackets.length === 0) throw new StreamJoinError('Smart head has no packets.');
	const joinInput = joiner.inputs[input]!;
	const parsed: ParsedGopPacket[] = [];
	let tracker: ReferencePictures<number> | null = null;
	let prevPocMsb = 0;
	let prevPocLsb = 0;
	let poc2Count = 0;
	let gopSps!: SequenceParameters;

	// 1. Header-only pass over the GOP to build the exact source reference DAG.
	for (let idx = 0; idx < gopPackets.length; idx++) {
		const pkt = gopPackets[idx]!;
		const slices: ParsedGopSlice[] = [];
		let ppsId = -1;
		let sps!: SequenceParameters;
		let pps!: PictureParameters;
		let poc = 0;
		let curPocMsb = prevPocMsb;

		for (const nal of packetNals(pkt.data, joinInput.lengthSize)) {
			const type = nalType(nal);
			if (type >= 2 && type <= 4) throw new StreamJoinError('The stream uses data partitions.');
			if (type !== 1 && type !== 5) continue;
			const head = unescapeNal(nal, 1024);
			const id = slicePpsId(head);
			if (ppsId >= 0 && id !== ppsId) {
				throw new StreamJoinError('The slices of a picture have different settings.');
			}
			if (ppsId < 0) {
				const found = joinInput.pps.get(id);
				if (!found) throw new StreamJoinError('A slice uses unknown settings.');
				if (!found.source.cabac || found.source.constrainedIntraPred) {
					throw new StreamJoinError('Smart head requires plain CABAC slices.');
				}
				ppsId = id;
				sps = found.sourceSps;
				pps = found.source;
				gopSps ??= sps;
				tracker ??= new ReferencePictures<number>(sps);
			}
			const header = parseSliceHeader(head, sps, pps);
			if (!header) throw new StreamJoinError('The stream has unsupported slice types.');
			if (slices.length === 0) {
				if (header.firstMb !== 0) throw new StreamJoinError('A picture is incomplete.');
				if ((header.nalType === 5) !== (idx === 0)) {
					throw new StreamJoinError('Smart head GOP must have its only IDR picture first.');
				}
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
					throw new StreamJoinError('Smart head does not support picture order type 1.');
				}
			}
			const [l0, l1] = tracker!.lists(header, poc);
			const refPocsL0 = l0.map((ref) => tracker!.find(ref)?.poc ?? 0);
			const refPocsL1 = l1.map((ref) => tracker!.find(ref)?.poc ?? 0);
			const refLtL0 = l0.map((ref) => (tracker!.find(ref)?.longTerm ?? -1) >= 0);
			const refLtL1 = l1.map((ref) => (tracker!.find(ref)?.longTerm ?? -1) >= 0);
			const colPicIndex = header.type === 1 && l1.length > 0 && !refLtL1[0] ? l1[0]! : -1;
			slices.push({
				nal,
				header,
				l0,
				l1,
				refPocsL0,
				refPocsL1,
				refLtL0,
				refLtL1,
				colPicIndex
			});
		}
		if (slices.length === 0) throw new StreamJoinError('A packet has no picture.');
		const firstHeader = slices[0]!.header;
		if (firstHeader.nalRefIdc !== 0) {
			if (sps.pocType === 0) {
				if (firstHeader.marking?.some(([op]) => op === 5)) {
					prevPocMsb = 0;
					prevPocLsb = 0;
				} else {
					prevPocMsb = curPocMsb;
					prevPocLsb = firstHeader.pocLsb;
				}
			}
		}
		tracker!.finish(firstHeader, idx, poc);
		parsed.push({ index: idx, timestamp: pkt.timestamp, slices, sps, pps, poc });
	}

	// 2. Locate the cut picture (display time == cutTime) and kept tail packets (> cutTime).
	const cutIdx = parsed.findIndex((p) => Math.abs(p.timestamp - cutTime) <= TIME_TOLERANCE);
	if (cutIdx < 0) throw new StreamJoinError('Smart head cut picture not found in GOP.');
	const cutPic = parsed[cutIdx]!;
	if (cutPic.slices.some((s) => s.header.type === 1)) {
		throw new StreamJoinError('Smart head cut picture must be an I or P frame.');
	}

	// 3. Re-walk source and output DPBs in lockstep to verify no kept tail packet references dropped frames,
	//    and rewrite ONLY the slice headers of kept tail packets.
	const srcTracker = new ReferencePictures<number>(gopSps);
	const outTracker = new ReferencePictures<number>(gopSps);
	const maxFn = 1 << gopSps.log2MaxFrameNum;
	const maxPoc = gopSps.pocType === 0 ? 1 << gopSps.log2MaxPocLsb : 0;
	const cutPoc = cutPic.poc;
	let outRefFn = 0;
	let outRefPoc = 0;
	let cutStarted = false;
	const tailPackets: CodedPacket[] = [];

	for (const pic of parsed) {
		const h0 = pic.slices[0]!.header;
		srcTracker.start(h0);

		if (pic.index === cutIdx) {
			// Synthetic IDR resets output DPB to contain only `cutIdx` at frameNum 0, poc 0.
			const idrHeader: SliceHeader = {
				...h0,
				nalType: 5,
				nalRefIdc: Math.max(1, h0.nalRefIdc),
				type: 2,
				frameNum: 0,
				pocLsb: 0,
				longTermReference: false,
				marking: undefined
			};
			outTracker.start(idrHeader);
			outTracker.finish(idrHeader, cutIdx, 0);
			outRefFn = 0;
			outRefPoc = 0;
			cutStarted = true;
			srcTracker.finish(h0, pic.index, pic.poc);
			continue;
		}

		// Drop leading packets (including B-frames decoded after cutIdx whose display time < cutTime).
		if (!cutStarted || pic.timestamp < cutTime - TIME_TOLERANCE) {
			srcTracker.finish(h0, pic.index, pic.poc);
			continue;
		}

		const outFn = (outRefFn + 1) % maxFn;
		const outPoc = pic.poc - cutPoc;
		if (outPoc < 0) {
			throw new StreamJoinError('Smart head tail picture precedes the cut in display order.');
		}
		let outPocLsb = 0;
		if (gopSps.pocType === 0) {
			const delta = outPoc - outRefPoc;
			if (delta <= -maxPoc / 2 || delta > maxPoc / 2) {
				throw new StreamJoinError('Smart head picture order jump exceeds source POC range.');
			}
			outPocLsb = ((outPoc % maxPoc) + maxPoc) % maxPoc;
		}
		const outMarking =
			h0.nalRefIdc !== 0
				? remapMarking(h0.marking, srcTracker, outTracker, h0.frameNum, outFn, maxFn)
				: undefined;

		const rewrittenNals: Uint8Array[] = [];
		let firstOutHeader!: SliceHeader;
		for (const slice of pic.slices) {
			const [wantL0, wantL1] = srcTracker.lists(slice.header, pic.poc);
			for (const refId of wantL0) {
				if (!outTracker.find(refId)) {
					throw new StreamJoinError('Smart head cannot drop a referenced picture.');
				}
			}
			for (const refId of wantL1) {
				if (!outTracker.find(refId)) {
					throw new StreamJoinError('Smart head cannot drop a referenced picture.');
				}
			}
			// Replacing cutIdx with an IDR changes its macroblock syntax (and thus colZeroFlag if a
			// B slice ever places it in RefPicList1[0] via explicit list modification).
			if (slice.header.type === 1 && wantL1[0] === cutIdx) {
				throw new StreamJoinError(
					'Smart head cannot replace a B slice colocated reference with an IDR.'
				);
			}
			const outModL0 =
				slice.header.type !== 2
					? buildRefListMods(outTracker, slice.header, outFn, outPoc, wantL0, false, maxFn)
					: [];
			const outModL1 =
				slice.header.type === 1
					? buildRefListMods(outTracker, slice.header, outFn, outPoc, wantL1, true, maxFn)
					: undefined;
			const newHeader: SliceHeader = {
				...slice.header,
				frameNum: outFn,
				pocLsb: outPocLsb,
				refListModifications: outModL0,
				refListModificationsL1: outModL1,
				marking: outMarking
			};
			// Self-verify that the rewritten slice header produces the exact same reference lists.
			const [gotL0, gotL1] = outTracker.lists(newHeader, outPoc);
			if (
				gotL0.length !== wantL0.length ||
				gotL1.length !== wantL1.length ||
				!gotL0.every((id, i) => id === wantL0[i]) ||
				!gotL1.every((id, i) => id === wantL1[i])
			) {
				throw new StreamJoinError('Smart head reference list rewrite verification failed.');
			}
			firstOutHeader ??= newHeader;
			rewrittenNals.push(
				rewriteCabacSliceHeader(slice.nal, slice.header, newHeader, pic.sps, pic.pps)
			);
		}
		tailPackets.push({
			data: packNals(rewrittenNals, joinInput.lengthSize),
			timestamp: pic.timestamp
		});
		if (h0.nalRefIdc !== 0) {
			outRefFn = outFn;
			outRefPoc = outPoc;
			if (outMarking?.some(([op]) => op === 5)) {
				outRefFn = 0;
				outRefPoc = 0;
			}
		}
		outTracker.finish(firstOutHeader, pic.index, outPoc);
		srcTracker.finish(h0, pic.index, pic.poc);
	}

	// 4. Trace the minimal ancestor chain of `cutIdx` (skips all unreferenced B-frames!).
	const needed = new Set<number>([cutIdx]);
	const stack = [cutIdx];
	while (stack.length > 0) {
		const cur = stack.pop()!;
		const p = parsed[cur]!;
		for (const slice of p.slices) {
			if (slice.header.type === 1) {
				throw new StreamJoinError('Smart head ancestor chain includes a B slice.');
			}
			if (hasActivePredWeights(slice.header.predWeightTable)) {
				throw new StreamJoinError('Smart head ancestor uses weighted prediction.');
			}
			for (const refId of slice.l0) {
				if (!needed.has(refId)) {
					needed.add(refId);
					stack.push(refId);
				}
			}
		}
	}
	const ancestors = [...needed].sort((a, b) => a - b);
	const lastConsumer = new Map<number, number>();
	for (let pos = 0; pos < ancestors.length; pos++) {
		const p = parsed[ancestors[pos]!]!;
		for (const slice of p.slices) {
			for (const refId of slice.l0) lastConsumer.set(refId, pos);
		}
	}

	// 5. Decode ONLY the minimal ancestor chain in WASM to reconstruct `cutIdx`.
	const { mbWidth, mbHeight } = gopSps;
	const mbCount = mbWidth * mbHeight;
	const syntax = new PictureSyntax(mbWidth, mbHeight, 0);
	const pool: Planes[] = [];
	const decoded = new Map<number, Planes>();
	const acquire = (): Planes => {
		const inUse = new Set(decoded.values());
		let free = pool.find((p) => !inUse.has(p));
		if (!free) {
			free = createPlanes(mbWidth, mbHeight);
			pool.push(free);
		}
		return free;
	};
	let cutPlanes: Planes | null = null;
	try {
		for (let pos = 0; pos < ancestors.length; pos++) {
			const id = ancestors[pos]!;
			const p = parsed[id]!;
			syntax.reset();
			let estBytes = 0;
			for (const s of p.slices) estBytes += s.nal.length;
			syntax.reserveCoefLevels(Math.min(mbCount * COEFS_PER_MB, estBytes * 16 + 16384));
			const headers: SliceHeader[] = [];
			const refLists: Planes[][] = [];
			for (const [sIdx, s] of p.slices.entries()) {
				const rbsp = unescapeNal(s.nal);
				const end = parseSliceData(rbsp, s.header, p.sps, p.pps, syntax, sIdx);
				const expectedEnd = p.slices[sIdx + 1]?.header.firstMb ?? mbCount;
				if (end !== expectedEnd) throw new StreamJoinError('A picture is incomplete.');
				headers.push(s.header);
				refLists.push(s.l0.map((refId) => decoded.get(refId)!));
			}
			const out = acquire();
			reconstructSamples(syntax, p.pps, refLists, out);
			syntax.releaseCoefs();
			deblockPicture(syntax, headers, p.pps, refLists, out);
			decoded.set(id, out);
			for (const [refId] of decoded) {
				if (refId !== cutIdx && (lastConsumer.get(refId) ?? -1) <= pos) {
					decoded.delete(refId);
				}
			}
		}
		cutPlanes = decoded.get(cutIdx)!;
	} finally {
		syntax.release();
		for (const planes of pool) {
			if (planes !== cutPlanes) releasePlanes(planes);
		}
		releaseScratchIfIdle();
	}

	return {
		planes: cutPlanes!,
		header: cutPic.slices[0]!.header,
		sps: cutPic.sps,
		pps: cutPic.pps,
		timestamp: cutPic.timestamp,
		tailPackets
	};
}

/** Encode `target` planes as a single-slice CABAC IDR packet in the source's own SPS/PPS. */
export function encodeSourceIdr(
	target: Planes,
	sps: SequenceParameters,
	pps: PictureParameters,
	baseHeader: SliceHeader,
	lengthSize: number,
	qpBias = -4
): Uint8Array {
	const { mbWidth, mbHeight } = sps;
	const mbCount = mbWidth * mbHeight;
	const outPic = new PictureSyntax(mbWidth, mbHeight, 0);
	const outPlanes = createPlanes(mbWidth, mbHeight);
	try {
		outPic.reset();
		outPic.kind.fill(I_16X16);
		outPic.slice.fill(0);
		outPic.ref.fill(-1);
		outPic.mv.fill(0);
		outPic.sub.fill(0);
		outPic.intraChromaMode.fill(0);
		outPic.transform8x8.fill(0);
		outPic.cbp.fill(0);
		outPic.nonZero.fill(0);
		outPic.coefStart.fill(-1);
		const idrQp = Math.max(12, Math.min(16, baseHeader.qp + qpBias));
		outPic.reserveCoefLevels(mbCount * 64 + 16384);
		setParameters(pps);
		setGrowth(outPic);
		kernel().encodeColorSlice(
			0,
			outPic.address,
			planesAddress(target),
			planesAddress(outPlanes),
			0,
			mbCount,
			idrQp,
			0,
			0,
			1,
			0
		);
		const header: SliceHeader = {
			...baseHeader,
			nalType: 5,
			nalRefIdc: Math.max(1, baseHeader.nalRefIdc),
			firstMb: 0,
			type: 2,
			frameNum: 0,
			idrPicId: 0,
			pocLsb: 0,
			deltaPocBottom: 0,
			numRefIdx: 0,
			numRefIdxL1: undefined,
			refListModifications: [],
			refListModificationsL1: undefined,
			predWeightTable: undefined,
			marking: undefined,
			longTermReference: false,
			noOutputOfPriorPics: false,
			qp: idrQp,
			disableDeblocking: 0,
			alphaOffset: 0,
			betaOffset: 0
		};
		const sliceData = writeSliceData(outPic, header, sps, pps, 0, 0, mbCount);
		const writer = new BitWriter(64 + sliceData.length);
		writeSliceHeader(writer, { ...header, wholePicture: false, numRefIdxCoded: false }, sps, pps);
		writer.alignOne();
		writer.appendBits(sliceData, 0, sliceData.length * 8);
		writer.alignZero();
		return packNals([escapeNal(writer.bytes())], lengthSize);
	} finally {
		outPic.release();
		releasePlanes(outPlanes);
		releaseScratchIfIdle();
	}
}

/**
 * Turn a mid-GOP range into a synthetic closed GOP starting at a fresh IDR at `cutTime`, in the
 * source's own SPS/PPS so `GopSplicer` or `ToneTranscoder` can process it
 * identically to a keyframe-aligned group.
 */
export function rewriteSmartHeadGroup(
	joiner: StreamJoiner,
	input: number,
	gopPackets: readonly CodedPacket[],
	cutTime: number
): CodedPacket[] {
	return rewriteSmartHeadGroupResult(joiner, input, gopPackets, cutTime);
}

function rewriteSmartHeadGroupResult(
	joiner: StreamJoiner,
	input: number,
	gopPackets: readonly CodedPacket[],
	cutTime: number
): CodedPacket[] {
	const head = decodeSmartHead(joiner, input, gopPackets, cutTime);
	try {
		const lengthSize = joiner.inputs[input]!.lengthSize;
		const idr = encodeSourceIdr(head.planes, head.sps, head.pps, head.header, lengthSize);
		return [{ data: idr, timestamp: head.timestamp }, ...head.tailPackets];
	} finally {
		releasePlanes(head.planes);
	}
}

function blendPatchesOntoPlanes(planes: Planes, patches: readonly PicturePatch[]): void {
	if (patches.length === 0) return;
	const { width, height, y, u, v } = planes;
	const lumaLen = width * height;
	const chromaLen = lumaLen >> 2;
	const buf = new Uint8Array(lumaLen + chromaLen * 2);
	buf.set(y, 0);
	buf.set(u, lumaLen);
	buf.set(v, lumaLen + chromaLen);
	const picture: PlanarPicture = { format: 'I420', width, height, data: buf };
	for (const patch of patches) blendPicturePatch(picture, patch);
	y.set(buf.subarray(0, lumaLen));
	u.set(buf.subarray(lumaLen, lumaLen + chromaLen));
	v.set(buf.subarray(lumaLen + chromaLen));
}

/**
 * Decode 1..4 boundary B-frames (leading before a P-anchor or trailing after the last closed cut)
 * from `gopPackets` using the minimal ancestor chain and emit each as a standalone CABAC IDR
 * rewritten into the joined stream.
 */
export function encodeSmartBoundaryFrames(
	joiner: StreamJoiner,
	input: number,
	gopPackets: readonly CodedPacket[],
	targetTimes: readonly number[],
	patchesByFrame: readonly (readonly PicturePatch[])[],
	state: JoinState
): Uint8Array[] {
	if (gopPackets.length === 0 || targetTimes.length === 0) {
		throw new StreamJoinError('Smart boundary has no packets.');
	}
	const joinInput = joiner.inputs[input]!;
	const parsed: ParsedGopPacket[] = [];
	let tracker: ReferencePictures<number> | null = null;
	let prevPocMsb = 0;
	let prevPocLsb = 0;
	let poc2Count = 0;
	let gopSps!: SequenceParameters;

	for (let idx = 0; idx < gopPackets.length; idx++) {
		const pkt = gopPackets[idx]!;
		const slices: ParsedGopSlice[] = [];
		let ppsId = -1;
		let sps!: SequenceParameters;
		let pps!: PictureParameters;
		let poc = 0;
		let curPocMsb = prevPocMsb;
		for (const nal of packetNals(pkt.data, joinInput.lengthSize)) {
			const type = nalType(nal);
			if (type >= 2 && type <= 4) throw new StreamJoinError('The stream uses data partitions.');
			if (type !== 1 && type !== 5) continue;
			const head = unescapeNal(nal, 1024);
			const id = slicePpsId(head);
			if (ppsId >= 0 && id !== ppsId) {
				throw new StreamJoinError('The slices of a picture have different settings.');
			}
			if (ppsId < 0) {
				const found = joinInput.pps.get(id);
				if (!found) throw new StreamJoinError('A slice uses unknown settings.');
				if (
					!found.source.cabac ||
					found.source.constrainedIntraPred ||
					found.source.weightedBipredIdc === 1
				) {
					throw new StreamJoinError('Smart boundary requires plain CABAC slices.');
				}
				ppsId = id;
				sps = found.sourceSps;
				pps = found.source;
				gopSps ??= sps;
				tracker ??= new ReferencePictures<number>(sps);
			}
			const header = parseSliceHeader(head, sps, pps);
			if (!header) throw new StreamJoinError('The stream has unsupported slice types.');
			if (header.type === 1) {
				if (!sps.direct8x8Inference || header.directSpatialMvPred === false) {
					throw new StreamJoinError('Smart boundary requires spatial direct B slices.');
				}
			}
			if (hasActivePredWeights(header.predWeightTable)) {
				throw new StreamJoinError('Smart boundary does not support explicit weighted prediction.');
			}
			if (slices.length === 0) {
				if (header.firstMb !== 0) throw new StreamJoinError('A picture is incomplete.');
				if ((header.nalType === 5) !== (idx === 0)) {
					throw new StreamJoinError('Smart boundary GOP must start with an IDR.');
				}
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
					throw new StreamJoinError('Smart boundary does not support picture order type 1.');
				}
			}
			const [l0, l1] = tracker!.lists(header, poc);
			const refPocsL0 = l0.map((ref) => tracker!.find(ref)?.poc ?? 0);
			const refPocsL1 = l1.map((ref) => tracker!.find(ref)?.poc ?? 0);
			const refLtL0 = l0.map((ref) => (tracker!.find(ref)?.longTerm ?? -1) >= 0);
			const refLtL1 = l1.map((ref) => (tracker!.find(ref)?.longTerm ?? -1) >= 0);
			const colPicIndex = header.type === 1 && l1.length > 0 && !refLtL1[0] ? l1[0]! : -1;
			slices.push({
				nal,
				header,
				l0,
				l1,
				refPocsL0,
				refPocsL1,
				refLtL0,
				refLtL1,
				colPicIndex
			});
		}
		if (slices.length === 0) throw new StreamJoinError('A packet has no picture.');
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
		tracker!.finish(firstHeader, idx, poc);
		parsed.push({ index: idx, timestamp: pkt.timestamp, slices, sps, pps, poc });
	}

	const targetIndices = targetTimes.map((time) => {
		const found = parsed.findIndex((p) => Math.abs(p.timestamp - time) <= TIME_TOLERANCE);
		if (found < 0) throw new StreamJoinError('Smart boundary frame not found in GOP.');
		return found;
	});
	const needed = new Set<number>(targetIndices);
	const stack = [...targetIndices];
	while (stack.length > 0) {
		const cur = stack.pop()!;
		for (const slice of parsed[cur]!.slices) {
			for (const refId of slice.l0) {
				if (!needed.has(refId)) {
					needed.add(refId);
					stack.push(refId);
				}
			}
			for (const refId of slice.l1) {
				if (!needed.has(refId)) {
					needed.add(refId);
					stack.push(refId);
				}
			}
		}
	}
	const ancestors = [...needed].sort((a, b) => a - b);
	const targetSet = new Set(targetIndices);
	const lastConsumer = new Map<number, number>();
	for (let pos = 0; pos < ancestors.length; pos++) {
		const p = parsed[ancestors[pos]!]!;
		for (const slice of p.slices) {
			for (const refId of slice.l0) lastConsumer.set(refId, pos);
			for (const refId of slice.l1) lastConsumer.set(refId, pos);
		}
	}

	const { mbWidth, mbHeight } = gopSps;
	const mbCount = mbWidth * mbHeight;
	const syntax = new PictureSyntax(mbWidth, mbHeight, 0);
	const pool: Planes[] = [];
	const decoded = new Map<number, Planes>();
	const colZeros = new Map<number, Uint8Array>();
	const acquire = (): Planes => {
		const inUse = new Set(decoded.values());
		let free = pool.find((p) => !inUse.has(p));
		if (!free) {
			free = createPlanes(mbWidth, mbHeight);
			pool.push(free);
		}
		return free;
	};
	try {
		for (let pos = 0; pos < ancestors.length; pos++) {
			const id = ancestors[pos]!;
			const p = parsed[id]!;
			syntax.reset();
			let estBytes = 0;
			for (const s of p.slices) estBytes += s.nal.length;
			syntax.reserveCoefLevels(Math.min(mbCount * COEFS_PER_MB, estBytes * 16 + 16384));
			const headers: SliceHeader[] = [];
			const refLists0: Planes[][] = [];
			const refLists1: Planes[][] = [];
			for (const [sIdx, s] of p.slices.entries()) {
				const rbsp = unescapeNal(s.nal);
				const cz = s.colPicIndex >= 0 ? colZeros.get(s.colPicIndex) : undefined;
				const end = parseSliceData(
					rbsp,
					s.header,
					p.sps,
					p.pps,
					syntax,
					sIdx,
					undefined,
					undefined,
					undefined,
					cz
				);
				const expectedEnd = p.slices[sIdx + 1]?.header.firstMb ?? mbCount;
				if (end !== expectedEnd) throw new StreamJoinError('A picture is incomplete.');
				headers.push(s.header);
				refLists0.push(s.l0.map((refId) => decoded.get(refId)!));
				refLists1.push(s.l1.map((refId) => decoded.get(refId)!));
			}
			if (p.slices[0]!.header.nalRefIdc !== 0) {
				colZeros.set(id, computeColZero(syntax));
			}
			setSliceBipredContext(
				headers,
				p.pps,
				p.poc,
				p.slices.map((s) => s.refPocsL0),
				p.slices.map((s) => s.refPocsL1),
				p.slices.map((s) => s.refLtL0),
				p.slices.map((s) => s.refLtL1)
			);
			const out = acquire();
			reconstructSamples(syntax, p.pps, refLists0, out, undefined, refLists1, headers);
			syntax.releaseCoefs();
			deblockPicture(syntax, headers, p.pps, refLists0, out, undefined, undefined, refLists1);
			decoded.set(id, out);
			for (const [refId] of decoded) {
				if (!targetSet.has(refId) && (lastConsumer.get(refId) ?? -1) <= pos) {
					decoded.delete(refId);
				}
			}
		}

		const outPackets: Uint8Array[] = [];
		const lengthSize = joinInput.lengthSize;
		for (let i = 0; i < targetIndices.length; i++) {
			const id = targetIndices[i]!;
			const p = parsed[id]!;
			const planes = decoded.get(id)!;
			const patches = patchesByFrame[i] ?? [];
			if (patches.length > 0) blendPatchesOntoPlanes(planes, patches);
			const idr = encodeSourceIdr(planes, p.sps, p.pps, p.slices[0]!.header, lengthSize, -4);
			outPackets.push(joiner.rewritePacket(idr, input, state));
		}
		return outPackets;
	} finally {
		syntax.release();
		for (const planes of pool) releasePlanes(planes);
		releaseScratchIfIdle();
	}
}
