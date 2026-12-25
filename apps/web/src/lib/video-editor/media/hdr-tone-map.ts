/**
 * Shared HDR-to-SDR colour pipeline used by thumbnails, filmstrips, preview,
 * stills, proxies, the memory compositor and rendered export so every surface
 * produces the same BT.709 SDR pixels.
 *
 * Documented tone-mapping curve (SDR reference white = 203 nits, ITU-R BT.2408):
 * 1. Decode source YCbCr (10/12-bit I420P10/I420P12/P010 or 8-bit I420/NV12)
 *    using the source matrix (BT.2020 NCL by default for HDR) into R'G'B' in [0, 1].
 * 2. Linearise with the source EOTF into SDR-relative linear light L (1.0 = 203 nits):
 *    - PQ (SMPTE ST 2084): standard inverse EOTF scaled by 10000 / 203.
 *    - HLG (ARIB STD-B67 / BT.2100, including iPhone Dolby Vision profile 8.4):
 *      inverse OETF followed by the 1000-nit reference display OOTF (gamma 1.2)
 *      scaled by 1000 / 203, so HLG 75% diffuse white maps to L = 1.0.
 * 3. Luminance shoulder with C1 continuity at knee k = 0.75:
 *    - Y <= k: Y_out = Y (diffuse shadows, skin and midtones stay 1:1).
 *    - Y >  k: t = (Y - k) / (1 - k); Y_out = k + (1 - k) * (t / (1 + t)).
 *    Scale RGB by Y_out / Y and gently desaturate highlights above Y_out = 0.80
 *    (smoothstep(0.80, 1.0, Y_out) * 0.65) toward neutral Y_out.
 * 4. Convert primaries to linear BT.709 (ITU-R BT.2087 for BT.2020, exact
 *    D65 matrix for Display P3) with luminance-preserving chroma soft clip.
 * 5. Encode to sRGB RGBA (for canvases/stills/thumbnails) or limited-range
 *    BT.709 I420 (VIDEO_COLOR_SPACE, for the memory compositor and export).
 */

import type {
	MediaColorInfo,
	MediaHdrTransfer,
	MediaMetadata
} from '@openpost/editor-shared/media';
import { planarByteLength, VIDEO_COLOR_SPACE } from './planar-picture';

/** Color space fields from WebCodecs, mediabunny or MediaMetadata (including HDR extensions beyond TS lib.dom). */
export interface HdrColorSpaceInit {
	primaries?: string | null;
	transfer?: string | null;
	matrix?: string | null;
	fullRange?: boolean | null;
}

export const HDR_REFERENCE_WHITE_NITS = 203;
export const HDR_TONE_MAP_KNEE = 0.75;
export const HDR_HIGHLIGHT_DESAT_START = 0.8;
export const HDR_HIGHLIGHT_DESAT_AMOUNT = 0.65;

// SMPTE ST 2084 (PQ) constants.
const PQ_M1 = 2610 / 16384;
const PQ_M2 = 2523 / 32;
const PQ_C1 = 3424 / 4096;
const PQ_C2 = 2413 / 128;
const PQ_C3 = 2392 / 128;
const PQ_INV_M1 = 1 / PQ_M1;
const PQ_INV_M2 = 1 / PQ_M2;
const PQ_TO_SDR_WHITE = 10000 / HDR_REFERENCE_WHITE_NITS;

// ARIB STD-B67 (HLG) constants.
const HLG_A = 0.17883277;
const HLG_B = 0.28466892;
const HLG_C = 0.55991073;
const HLG_OOTF_GAMMA_MINUS_1 = 0.2; // 1.2 - 1.0 for 1000-nit reference display
const HLG_TO_SDR_WHITE = 1000 / HDR_REFERENCE_WHITE_NITS;

// Luma weights (Kr, Kg, Kb) by matrix family.
const MATRIX_WEIGHTS = {
	bt2020: [0.2627, 0.678, 0.0593],
	bt709: [0.2126, 0.7152, 0.0722],
	bt601: [0.299, 0.587, 0.114]
} as const;

type MatrixFamily = keyof typeof MATRIX_WEIGHTS;
type PrimariesFamily = 'bt2020' | 'p3' | 'bt709';

// Precomputed 1D LUTs for fast deterministic per-pixel evaluation.
const EOTF_LUT_SIZE = 4096;
const OETF_LUT_SIZE = 4096;

const pqEotfLut = new Float32Array(EOTF_LUT_SIZE);
const hlgInvOetfLut = new Float32Array(EOTF_LUT_SIZE);
const srgbOetfLut = new Uint8Array(OETF_LUT_SIZE);

for (let i = 0; i < EOTF_LUT_SIZE; i++) {
	const v = i / (EOTF_LUT_SIZE - 1);
	pqEotfLut[i] = pqToSdrRelativeLinear(v);
	hlgInvOetfLut[i] = hlgInverseOetf(v);
}

for (let i = 0; i < OETF_LUT_SIZE; i++) {
	const linear = i / (OETF_LUT_SIZE - 1);
	srgbOetfLut[i] = Math.round(linearToSrgbChannel(linear) * 255);
}

/** SMPTE ST 2084 inverse EOTF returning linear light normalized to 203 nits = 1.0. */
export function pqToSdrRelativeLinear(signal: number): number {
	const v = Math.max(0, Math.min(1, signal));
	if (v === 0) return 0;
	const p = Math.pow(v, PQ_INV_M2);
	const num = Math.max(0, p - PQ_C1);
	const den = Math.max(1e-12, PQ_C2 - PQ_C3 * p);
	return Math.pow(num / den, PQ_INV_M1) * PQ_TO_SDR_WHITE;
}

/** ARIB STD-B67 inverse OETF returning scene-linear light in [0, 1]. */
export function hlgInverseOetf(signal: number): number {
	const v = Math.max(0, Math.min(1, signal));
	if (v <= 0.5) return (v * v) / 3;
	return (Math.exp((v - HLG_C) / HLG_A) + HLG_B) / 12;
}

/** IEC 61966-2-1 sRGB OETF (linear [0, 1] -> sRGB [0, 1]). */
export function linearToSrgbChannel(linear: number): number {
	const c = Math.max(0, Math.min(1, linear));
	return c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
}

/** Normalize raw transfer identifiers from WebCodecs, mediabunny or ISO H.273. */
export function hdrTransferOf(
	space: Pick<HdrColorSpaceInit, 'transfer'> | MediaColorInfo | null | undefined,
	codec?: string | null
): MediaHdrTransfer | null {
	const transfer = space?.transfer?.toLowerCase();
	if (transfer === 'pq' || transfer === 'smpte2084' || transfer === '16') return 'pq';
	if (transfer === 'hlg' || transfer === 'arib-std-b67' || transfer === '18') return 'hlg';
	if (space && 'hdr' in space && (space.hdr === 'hlg' || space.hdr === 'pq')) return space.hdr;
	if (codec && isDolbyVisionCodec(codec)) {
		// Profile 8.4 (iPhone) uses an HLG base layer; other DV profiles use PQ.
		return /\.0?8\.0?4\b/i.test(codec) ? 'hlg' : 'pq';
	}
	return null;
}

/** True for Dolby Vision codec identifiers (dvh1, dvhe, dva1, dvav, dav1). */
export function isDolbyVisionCodec(codec: string | null | undefined): boolean {
	if (!codec) return false;
	return /^(dvh1|dvhe|dva1|dvav|dav1)\b/i.test(codec.trim());
}

export function isHdrColorSpace(
	space: HdrColorSpaceInit | MediaColorInfo | null | undefined,
	codec?: string | null
): boolean {
	return hdrTransferOf(space, codec) !== null;
}

/** True when a serialized `InstantVideoStream.colorKey` describes an HDR stream. */
export function isHdrColorKey(colorKey: string | null | undefined, codec?: string | null): boolean {
	if (codec && isDolbyVisionCodec(codec)) return true;
	if (!colorKey) return false;
	const trimmed = colorKey.trim();
	if (trimmed.startsWith('{')) {
		try {
			// SAFETY: JSON.parse of an object literal from instant-sources yields color space keys.
			const parsed = JSON.parse(trimmed) as HdrColorSpaceInit;
			return isHdrColorSpace(parsed);
		} catch {
			return false;
		}
	}
	const lower = trimmed.toLowerCase();
	return (
		lower.includes('smpte2084') ||
		lower.includes('arib-std-b67') ||
		lower === 'pq' ||
		lower === 'hlg'
	);
}

/** True when parsed H.264 SPS VUI colour parameters indicate HDR or BT.2020 wide gamut. */
export function isHdrAvcSpsColour(
	colour: { primaries: number; transfer: number; matrix: number } | undefined
): boolean {
	if (!colour) return false;
	// H.273: transfer 16 = PQ, 18 = HLG; primaries 9 = BT.2020; matrix 9/10 = BT.2020.
	return (
		colour.transfer === 16 ||
		colour.transfer === 18 ||
		colour.primaries === 9 ||
		colour.matrix === 9 ||
		colour.matrix === 10
	);
}

export function isHdrMedia(media: Pick<MediaMetadata, 'color' | 'codec'> | undefined): boolean {
	if (!media) return false;
	return isHdrColorSpace(media.color, media.codec);
}

/** Build persisted MediaColorInfo from probed stream colorSpace and codec string. */
export function classifyMediaColorInfo(
	space: HdrColorSpaceInit | null | undefined,
	codec?: string | null
): MediaColorInfo | undefined {
	const dolbyVision = isDolbyVisionCodec(codec);
	const hdr = hdrTransferOf(space, codec);
	if (!space && !dolbyVision && !hdr) return undefined;
	const info: MediaColorInfo = {
		primaries: space?.primaries ?? null,
		transfer: space?.transfer ?? null,
		matrix: space?.matrix ?? null,
		fullRange: space?.fullRange ?? null
	};
	if (hdr) info.hdr = hdr;
	if (dolbyVision) info.dolbyVision = true;
	if (!hdr && !dolbyVision && !info.primaries && !info.transfer && !info.matrix) return undefined;
	return info;
}

/** Human-readable HDR summary for Media Info (for example "HDR (HLG · BT.2020)"). */
export function formatHdrColorSummary(color: MediaColorInfo | undefined): string | null {
	if (!color?.hdr) return null;
	const transfer = color.hdr === 'hlg' ? 'HLG' : 'PQ';
	const parts: string[] = [];
	if (color.dolbyVision) parts.push('Dolby Vision');
	parts.push(transfer);
	const primaries = color.primaries?.toLowerCase();
	if (primaries === 'bt2020') parts.push('BT.2020');
	else if (primaries === 'smpte432') parts.push('Display P3');
	else if (primaries === 'bt709') parts.push('BT.709');
	return `HDR (${parts.join(' · ')})`;
}

function matrixFamilyOf(space: HdrColorSpaceInit, fallback: MatrixFamily): MatrixFamily {
	const matrix = space.matrix?.toLowerCase();
	if (matrix === 'bt2020-ncl' || matrix === 'bt2020-cl' || matrix === 'bt2020nc') return 'bt2020';
	if (matrix === 'bt709') return 'bt709';
	if (matrix === 'smpte170m' || matrix === 'bt470bg') return 'bt601';
	return fallback;
}

function primariesFamilyOf(space: HdrColorSpaceInit, fallback: PrimariesFamily): PrimariesFamily {
	const primaries = space.primaries?.toLowerCase();
	if (primaries === 'bt2020') return 'bt2020';
	if (primaries === 'smpte432') return 'p3';
	if (primaries === 'bt709' || primaries === 'smpte170m' || primaries === 'bt470bg') return 'bt709';
	return fallback;
}

/**
 * Apply the shared HDR-to-SDR tone-mapping curve to one non-linear HDR RGB pixel
 * in [0, 1] and return linear BT.709 RGB in [0, 1].
 */
export function toneMapHdrSignalToLinearBt709(
	rPrime: number,
	gPrime: number,
	bPrime: number,
	transfer: MediaHdrTransfer,
	primaries: PrimariesFamily = 'bt2020'
): [number, number, number] {
	const rIdx = Math.max(0, Math.min(EOTF_LUT_SIZE - 1, Math.round(rPrime * (EOTF_LUT_SIZE - 1))));
	const gIdx = Math.max(0, Math.min(EOTF_LUT_SIZE - 1, Math.round(gPrime * (EOTF_LUT_SIZE - 1))));
	const bIdx = Math.max(0, Math.min(EOTF_LUT_SIZE - 1, Math.round(bPrime * (EOTF_LUT_SIZE - 1))));

	let lr: number;
	let lg: number;
	let lb: number;
	if (transfer === 'pq') {
		lr = pqEotfLut[rIdx]!;
		lg = pqEotfLut[gIdx]!;
		lb = pqEotfLut[bIdx]!;
	} else {
		const er = hlgInvOetfLut[rIdx]!;
		const eg = hlgInvOetfLut[gIdx]!;
		const eb = hlgInvOetfLut[bIdx]!;
		const ys = 0.2627 * er + 0.678 * eg + 0.0593 * eb;
		const ootfGain = ys > 0 ? Math.pow(ys, HLG_OOTF_GAMMA_MINUS_1) * HLG_TO_SDR_WHITE : 0;
		lr = er * ootfGain;
		lg = eg * ootfGain;
		lb = eb * ootfGain;
	}

	// Luminance in working primaries (BT.2020 for bt2020, BT.709 otherwise).
	const yIn =
		primaries === 'bt2020'
			? 0.2627 * lr + 0.678 * lg + 0.0593 * lb
			: 0.2126 * lr + 0.7152 * lg + 0.0722 * lb;

	// C1 luminance shoulder: 1:1 below HDR_TONE_MAP_KNEE, smooth rational roll-off above.
	let yOut = yIn;
	if (yIn > HDR_TONE_MAP_KNEE) {
		const span = 1 - HDR_TONE_MAP_KNEE;
		const t = (yIn - HDR_TONE_MAP_KNEE) / span;
		yOut = HDR_TONE_MAP_KNEE + span * (t / (1 + t));
	}
	const scale = yIn > 1e-6 ? yOut / yIn : 1;
	let tr = lr * scale;
	let tg = lg * scale;
	let tb = lb * scale;

	// Gentle highlight desaturation above 0.80 so clipped peaks roll to clean white.
	if (yOut > HDR_HIGHLIGHT_DESAT_START) {
		const u = Math.min(1, (yOut - HDR_HIGHLIGHT_DESAT_START) / (1 - HDR_HIGHLIGHT_DESAT_START));
		const desat = u * u * (3 - 2 * u) * HDR_HIGHLIGHT_DESAT_AMOUNT;
		tr += (yOut - tr) * desat;
		tg += (yOut - tg) * desat;
		tb += (yOut - tb) * desat;
	}

	// Primaries conversion to BT.709 linear.
	let r709: number;
	let g709: number;
	let b709: number;
	if (primaries === 'bt2020') {
		r709 = 1.660491 * tr - 0.5876411 * tg - 0.0728499 * tb;
		g709 = -0.1245505 * tr + 1.1328999 * tg - 0.0083494 * tb;
		b709 = -0.0181508 * tr - 0.1005789 * tg + 1.1187297 * tb;
	} else if (primaries === 'p3') {
		r709 = 1.2249401 * tr - 0.2249401 * tg;
		g709 = -0.0420569 * tr + 1.0420569 * tg;
		b709 = -0.0196376 * tr - 0.0786361 * tg + 1.0982737 * tb;
	} else {
		r709 = tr;
		g709 = tg;
		b709 = tb;
	}

	// Luminance-preserving soft gamut clip into [0, 1].
	const minC = Math.min(r709, g709, b709);
	const maxC = Math.max(r709, g709, b709);
	if (minC < 0 || maxC > 1) {
		const luma = Math.max(0, Math.min(1, 0.2126 * r709 + 0.7152 * g709 + 0.0722 * b709));
		let chromaScale = 1;
		for (const c of [r709, g709, b709]) {
			if (c < 0 && luma > c) chromaScale = Math.min(chromaScale, luma / (luma - c));
			else if (c > 1 && c > luma) chromaScale = Math.min(chromaScale, (1 - luma) / (c - luma));
		}
		chromaScale = Math.max(0, chromaScale);
		r709 = luma + (r709 - luma) * chromaScale;
		g709 = luma + (g709 - luma) * chromaScale;
		b709 = luma + (b709 - luma) * chromaScale;
	}

	return [
		Math.max(0, Math.min(1, r709)),
		Math.max(0, Math.min(1, g709)),
		Math.max(0, Math.min(1, b709))
	];
}

/** Tone-map one HDR non-linear RGB pixel in [0, 1] directly to 8-bit sRGB bytes. */
export function toneMapHdrSignalToSrgbBytes(
	rPrime: number,
	gPrime: number,
	bPrime: number,
	transfer: MediaHdrTransfer,
	primaries: PrimariesFamily = 'bt2020'
): [number, number, number] {
	const [r709, g709, b709] = toneMapHdrSignalToLinearBt709(
		rPrime,
		gPrime,
		bPrime,
		transfer,
		primaries
	);
	const scale = OETF_LUT_SIZE - 1;
	return [
		srgbOetfLut[Math.round(r709 * scale)]!,
		srgbOetfLut[Math.round(g709 * scale)]!,
		srgbOetfLut[Math.round(b709 * scale)]!
	];
}

function rgbToSdrI420(
	rgba: Uint8ClampedArray,
	width: number,
	height: number
): Uint8Array<ArrayBuffer> {
	const evenW = width & ~1;
	const evenH = height & ~1;
	const planes = new Uint8Array(planarByteLength(evenW, evenH));
	const ySize = evenW * evenH;
	const uOffset = ySize;
	const vOffset = ySize + (ySize >> 2);
	const chromaW = evenW >> 1;

	for (let y = 0; y < evenH; y++) {
		const rowOffset = y * width * 4;
		const yRow = y * evenW;
		for (let x = 0; x < evenW; x++) {
			const p = rowOffset + x * 4;
			const r = rgba[p]!;
			const g = rgba[p + 1]!;
			const b = rgba[p + 2]!;
			// Same BT.709 limited-range 8.8 weights as planar-picture.ts.
			planes[yRow + x] = ((11966 * r + 40254 * g + 4064 * b + 32768) >> 16) + 16;
		}
		if ((y & 1) === 1) {
			const topRow = (y - 1) * width * 4;
			const botRow = y * width * 4;
			const cRow = (y >> 1) * chromaW;
			for (let cx = 0; cx < chromaW; cx++) {
				const x0 = cx * 8;
				const r =
					(rgba[topRow + x0]! +
						rgba[topRow + x0 + 4]! +
						rgba[botRow + x0]! +
						rgba[botRow + x0 + 4]! +
						2) >>
					2;
				const g =
					(rgba[topRow + x0 + 1]! +
						rgba[topRow + x0 + 5]! +
						rgba[botRow + x0 + 1]! +
						rgba[botRow + x0 + 5]! +
						2) >>
					2;
				const b =
					(rgba[topRow + x0 + 2]! +
						rgba[topRow + x0 + 6]! +
						rgba[botRow + x0 + 2]! +
						rgba[botRow + x0 + 6]! +
						2) >>
					2;
				planes[uOffset + cRow + cx] = ((-6596 * r - 22188 * g + 28784 * b + 32768) >> 16) + 128;
				planes[vOffset + cRow + cx] = ((28784 * r - 26145 * g - 2639 * b + 32768) >> 16) + 128;
			}
		}
	}
	return planes;
}

interface UnpackedYuvSpec {
	yShift: number;
	yOffset: number;
	yInvRange: number;
	cOffset: number;
	cInvRange: number;
	subX: number;
	subY: number;
	bytesPerSample: 1 | 2;
	interleavedChroma: boolean;
}

function yuvSpecFor(format: string | null, fullRange: boolean): UnpackedYuvSpec | null {
	switch (format) {
		case 'I420':
			return {
				yShift: 0,
				yOffset: fullRange ? 0 : 16,
				yInvRange: 1 / (fullRange ? 255 : 219),
				cOffset: 128,
				cInvRange: 1 / (fullRange ? 255 : 224),
				subX: 1,
				subY: 1,
				bytesPerSample: 1,
				interleavedChroma: false
			};
		case 'NV12':
			return {
				yShift: 0,
				yOffset: fullRange ? 0 : 16,
				yInvRange: 1 / (fullRange ? 255 : 219),
				cOffset: 128,
				cInvRange: 1 / (fullRange ? 255 : 224),
				subX: 1,
				subY: 1,
				bytesPerSample: 1,
				interleavedChroma: true
			};
		case 'I420P10':
		case 'I422P10':
		case 'I444P10':
			return {
				yShift: 0,
				yOffset: fullRange ? 0 : 64,
				yInvRange: 1 / (fullRange ? 1023 : 876),
				cOffset: 512,
				cInvRange: 1 / (fullRange ? 1023 : 896),
				subX: format === 'I444P10' ? 0 : 1,
				subY: format === 'I420P10' ? 1 : 0,
				bytesPerSample: 2,
				interleavedChroma: false
			};
		case 'I420P12':
		case 'I422P12':
		case 'I444P12':
			return {
				yShift: 0,
				yOffset: fullRange ? 0 : 256,
				yInvRange: 1 / (fullRange ? 4095 : 3504),
				cOffset: 2048,
				cInvRange: 1 / (fullRange ? 4095 : 3584),
				subX: format === 'I444P12' ? 0 : 1,
				subY: format === 'I420P12' ? 1 : 0,
				bytesPerSample: 2,
				interleavedChroma: false
			};
		default:
			return null;
	}
}

/**
 * Tone-map raw planar/semi-planar YUV HDR bytes into sRGB RGBA bytes.
 * Pure over typed arrays so unit tests can verify exact 10-bit HLG/PQ math
 * without a browser VideoFrame.
 */
export function toneMapHdrYuvPlanesToRgba(options: {
	yPlane: Uint8Array | Uint16Array;
	yStride: number;
	uPlane: Uint8Array | Uint16Array;
	uStride: number;
	vPlane?: Uint8Array | Uint16Array;
	vStride?: number;
	width: number;
	height: number;
	format: string;
	colorSpace: HdrColorSpaceInit;
	transfer: MediaHdrTransfer;
}): Uint8ClampedArray<ArrayBuffer> {
	const { width, height, format, colorSpace, transfer } = options;
	const fullRange = colorSpace.fullRange === true;
	const spec = yuvSpecFor(format, fullRange);
	if (!spec) throw new Error(`Unsupported HDR pixel format: ${format}`);

	const matrix = matrixFamilyOf(colorSpace, 'bt2020');
	const primaries = primariesFamilyOf(colorSpace, 'bt2020');
	const [kr, kg, kb] = MATRIX_WEIGHTS[matrix];
	const rFromCr = 2 * (1 - kr);
	const bFromCb = 2 * (1 - kb);
	const gFromCb = -(2 * kb * (1 - kb)) / kg;
	const gFromCr = -(2 * kr * (1 - kr)) / kg;

	const rgba = new Uint8ClampedArray(width * height * 4);
	const { yPlane, uPlane, vPlane, yStride, uStride, vStride = uStride } = options;
	const { yShift, yOffset, yInvRange, cOffset, cInvRange, subX, subY, interleavedChroma } = spec;

	let out = 0;
	for (let y = 0; y < height; y++) {
		const yRow = y * yStride;
		const cy = y >> subY;
		const uRow = cy * uStride;
		const vRow = cy * vStride;
		for (let x = 0; x < width; x++) {
			const yRaw = (yPlane[yRow + x]! >> yShift) - yOffset;
			const cx = x >> subX;
			const cbRaw = interleavedChroma
				? (uPlane[uRow + cx * 2]! >> yShift) - cOffset
				: (uPlane[uRow + cx]! >> yShift) - cOffset;
			const crRaw = interleavedChroma
				? (uPlane[uRow + cx * 2 + 1]! >> yShift) - cOffset
				: (vPlane![vRow + cx]! >> yShift) - cOffset;

			const Y = Math.max(0, Math.min(1, yRaw * yInvRange));
			const Cb = Math.max(-0.5, Math.min(0.5, cbRaw * cInvRange));
			const Cr = Math.max(-0.5, Math.min(0.5, crRaw * cInvRange));

			const rPrime = Math.max(0, Math.min(1, Y + rFromCr * Cr));
			const gPrime = Math.max(0, Math.min(1, Y + gFromCb * Cb + gFromCr * Cr));
			const bPrime = Math.max(0, Math.min(1, Y + bFromCb * Cb));

			const [r8, g8, b8] = toneMapHdrSignalToSrgbBytes(rPrime, gPrime, bPrime, transfer, primaries);
			rgba[out++] = r8;
			rgba[out++] = g8;
			rgba[out++] = b8;
			rgba[out++] = 255;
		}
	}
	return rgba;
}

/**
 * Tone-map an HDR WebCodecs VideoFrame to sRGB RGBA ImageData using the shared
 * documented curve. Reads raw 10/12/8-bit YUV planes directly so browser canvas
 * tone-mapping never interferes.
 */
export async function toneMapHdrVideoFrameToImageData(
	frame: VideoFrame,
	overrideSpace?: HdrColorSpaceInit | null
): Promise<ImageData> {
	const frameSpace: HdrColorSpaceInit = frame.colorSpace;
	const space: HdrColorSpaceInit = {
		primaries: overrideSpace?.primaries ?? frameSpace.primaries ?? 'bt2020',
		transfer: overrideSpace?.transfer ?? frameSpace.transfer ?? undefined,
		matrix: overrideSpace?.matrix ?? frameSpace.matrix ?? 'bt2020-ncl',
		fullRange: overrideSpace?.fullRange ?? frameSpace.fullRange ?? false
	};
	const transfer = hdrTransferOf(space) ?? 'hlg';
	const rect = frame.visibleRect ?? {
		x: 0,
		y: 0,
		width: frame.codedWidth,
		height: frame.codedHeight
	};
	const width = Math.max(1, Math.round(rect.width));
	const height = Math.max(1, Math.round(rect.height));
	const format = frame.format;
	const spec = yuvSpecFor(format, space.fullRange === true);

	if (spec && format) {
		const byteLength = frame.allocationSize({ rect });
		const buffer = new ArrayBuffer(byteLength);
		const bytes = new Uint8Array(buffer);
		const layouts = await frame.copyTo(bytes, { rect });
		const planeView = (index: number) => {
			const layout = layouts[index]!;
			const sampleStride = layout.stride / spec.bytesPerSample;
			if (spec.bytesPerSample === 2) {
				return {
					data: new Uint16Array(
						buffer,
						layout.offset,
						Math.floor((byteLength - layout.offset) / 2)
					),
					stride: sampleStride
				};
			}
			return {
				data: new Uint8Array(buffer, layout.offset, byteLength - layout.offset),
				stride: sampleStride
			};
		};
		const y = planeView(0);
		const u = planeView(1);
		const v = spec.interleavedChroma ? undefined : planeView(2);
		const rgba = toneMapHdrYuvPlanesToRgba({
			yPlane: y.data,
			yStride: y.stride,
			uPlane: u.data,
			uStride: u.stride,
			vPlane: v?.data,
			vStride: v?.stride,
			width,
			height,
			format,
			colorSpace: space,
			transfer
		});
		return new ImageData(rgba, width, height);
	}

	// Fallback for RGB/RGBA VideoFrames (or P010 if not directly exposed above).
	if (format === 'RGBA' || format === 'RGBX' || format === 'BGRA' || format === 'BGRX') {
		const buffer = new Uint8ClampedArray(frame.allocationSize({ rect }));
		const layouts = await frame.copyTo(buffer, { rect });
		const stride = layouts[0]?.stride ?? width * 4;
		const swapRB = format === 'BGRA' || format === 'BGRX';
		const primaries = primariesFamilyOf(space, 'bt2020');
		const rgba = new Uint8ClampedArray(width * height * 4);
		let out = 0;
		for (let y = 0; y < height; y++) {
			const row = y * stride;
			for (let x = 0; x < width; x++) {
				const p = row + x * 4;
				const rPrime = buffer[p + (swapRB ? 2 : 0)]! / 255;
				const gPrime = buffer[p + 1]! / 255;
				const bPrime = buffer[p + (swapRB ? 0 : 2)]! / 255;
				const [r8, g8, b8] = toneMapHdrSignalToSrgbBytes(
					rPrime,
					gPrime,
					bPrime,
					transfer,
					primaries
				);
				rgba[out++] = r8;
				rgba[out++] = g8;
				rgba[out++] = b8;
				rgba[out++] = 255;
			}
		}
		return new ImageData(rgba, width, height);
	}

	// Last-resort canvas copy when the browser hides raw planes behind an opaque handle.
	const canvas = new OffscreenCanvas(width, height);
	const context = canvas.getContext('2d');
	if (!context) throw new Error('Canvas 2D context unavailable for HDR frame fallback.');
	context.drawImage(frame, 0, 0, width, height);
	return context.getImageData(0, 0, width, height);
}

/**
 * Tone-map an HDR VideoFrame into an SDR BT.709 limited-range I420 VideoFrame
 * (VIDEO_COLOR_SPACE). Both the memory compositor and the canvas compositor
 * consume this directly so export, stills and preview share one tone-map.
 */
export async function toneMapHdrVideoFrameToSdr(
	frame: VideoFrame,
	options: {
		colorSpace?: HdrColorSpaceInit | null;
		targetWidth?: number;
		targetHeight?: number;
		rotation?: number;
	} = {}
): Promise<VideoFrame> {
	const imageData = await toneMapHdrVideoFrameToImageData(frame, options.colorSpace);
	const turns = ((Math.round((options.rotation ?? 0) / 90) % 4) + 4) % 4;
	const uprightW = turns % 2 === 0 ? imageData.width : imageData.height;
	const uprightH = turns % 2 === 0 ? imageData.height : imageData.width;
	const outW = Math.max(2, (options.targetWidth ?? uprightW) & ~1);
	const outH = Math.max(2, (options.targetHeight ?? uprightH) & ~1);

	let pixels: Uint8ClampedArray = imageData.data;
	let pixelW = imageData.width;
	let pixelH = imageData.height;

	if (turns !== 0 || outW !== imageData.width || outH !== imageData.height) {
		const sourceCanvas = new OffscreenCanvas(imageData.width, imageData.height);
		sourceCanvas.getContext('2d')!.putImageData(imageData, 0, 0);
		const targetCanvas = new OffscreenCanvas(outW, outH);
		const ctx = targetCanvas.getContext('2d')!;
		ctx.imageSmoothingEnabled = true;
		ctx.imageSmoothingQuality = 'high';
		if (turns !== 0) {
			ctx.translate(outW / 2, outH / 2);
			ctx.rotate((turns * Math.PI) / 2);
			if (turns % 2 === 1) ctx.drawImage(sourceCanvas, -outH / 2, -outW / 2, outH, outW);
			else ctx.drawImage(sourceCanvas, -outW / 2, -outH / 2, outW, outH);
		} else {
			ctx.drawImage(sourceCanvas, 0, 0, outW, outH);
		}
		pixels = ctx.getImageData(0, 0, outW, outH).data;
		pixelW = outW;
		pixelH = outH;
	}

	const planes = rgbToSdrI420(pixels, pixelW, pixelH);
	return new VideoFrame(planes, {
		format: 'I420',
		codedWidth: pixelW,
		codedHeight: pixelH,
		timestamp: frame.timestamp,
		duration: frame.duration ?? undefined,
		colorSpace: VIDEO_COLOR_SPACE
	});
}

/**
 * Draw a tone-mapped HDR VideoFrame onto an OffscreenCanvas at the requested size
 * and orientation, for thumbnails, filmstrips and preview.
 */
export async function toneMapHdrVideoFrameToCanvas(
	frame: VideoFrame,
	options: {
		colorSpace?: HdrColorSpaceInit | null;
		width?: number;
		height?: number;
		rotation?: number;
	} = {}
): Promise<OffscreenCanvas> {
	const imageData = await toneMapHdrVideoFrameToImageData(frame, options.colorSpace);
	const turns = ((Math.round((options.rotation ?? 0) / 90) % 4) + 4) % 4;
	const uprightW = turns % 2 === 0 ? imageData.width : imageData.height;
	const uprightH = turns % 2 === 0 ? imageData.height : imageData.width;
	const width = Math.max(1, Math.round(options.width ?? uprightW));
	const height = Math.max(1, Math.round(options.height ?? uprightH));

	const sourceCanvas = new OffscreenCanvas(imageData.width, imageData.height);
	sourceCanvas.getContext('2d')!.putImageData(imageData, 0, 0);

	if (turns === 0 && width === imageData.width && height === imageData.height) {
		return sourceCanvas;
	}
	const target = new OffscreenCanvas(width, height);
	const ctx = target.getContext('2d')!;
	ctx.imageSmoothingEnabled = true;
	ctx.imageSmoothingQuality = 'high';
	if (turns !== 0) {
		ctx.translate(width / 2, height / 2);
		ctx.rotate((turns * Math.PI) / 2);
		if (turns % 2 === 1) ctx.drawImage(sourceCanvas, -height / 2, -width / 2, height, width);
		else ctx.drawImage(sourceCanvas, -width / 2, -height / 2, width, height);
	} else {
		ctx.drawImage(sourceCanvas, 0, 0, width, height);
	}
	return target;
}
