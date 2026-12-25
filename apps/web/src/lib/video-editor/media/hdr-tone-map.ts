/**
 * Shared HDR-to-SDR colour pipeline used by thumbnails, filmstrips, preview,
 * stills, proxies, the memory compositor and rendered export so every surface
 * produces the same BT.709 SDR pixels.
 *
 * Documented tone-mapping curve (SDR reference white = 203 nits, ITU-R BT.2408):
 * 1. Decode source YCbCr (10/12-bit I420P10/I422P10/I444P10/I420P12 or 8-bit I420/NV12)
 *    using the source matrix (BT.2020 NCL by default for HDR) into R'G'B' in [0, 1].
 * 2. Linearise with the source EOTF into SDR-relative linear light L (1.0 = 203 nits):
 *    - PQ (SMPTE ST 2084): standard inverse EOTF scaled by 10000 / 203.
 *    - HLG (ARIB STD-B67 / BT.2100, including iPhone Dolby Vision profile 8):
 *      inverse OETF followed by the 1000-nit reference display OOTF (gamma 1.2)
 *      scaled by 1000 / 203, so HLG 75% diffuse white maps to L = 1.0.
 * 3. Luminance shoulder with C1 continuity at knee k = 0.75:
 *    - Y <= k: Y_out = Y (diffuse shadows, skin and midtones stay 1:1).
 *    - Y >  k: t = (Y - k) / (1 - k); Y_out = k + (1 - k) * (t / (1 + t)).
 *    Scale RGB by Y_out / Y and gently desaturate highlights above Y_out = 0.80
 *    (smoothstep(0.80, 1.0, Y_out) * 0.65) toward neutral Y_out.
 * 4. Convert primaries to linear BT.709 (ITU-R BT.2087 for BT.2020, exact
 *    D65 matrix for Display P3) with luminance-preserving chroma soft clip.
 * 5. Encode to limited-range BT.709 I420 (VIDEO_COLOR_SPACE) or sRGB RGBA.
 *
 * Hot path: precomputes one 65x65x65 3D YUV->YUV table per source colour kind in
 * WebAssembly SIMD (`planar-kernel/assembly/hdr.as`), halves oversized planes first
 * (`halvePlane16` / `halvePlane`), and applies 3D trilinear lookup directly in YUV.
 */

import type {
	MediaColorInfo,
	MediaHdrTransfer,
	MediaMetadata
} from '@openpost/editor-shared/media';
import { planarKernel, type PlanarKernel } from './planar-kernel/kernel';
import { KernelMemory } from './planar-kernel/kernel-memory';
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
const HLG_OOTF_GAMMA_MINUS_1 = 0.2;
const HLG_TO_SDR_WHITE = 1000 / HDR_REFERENCE_WHITE_NITS;

const MATRIX_WEIGHTS = {
	bt2020: [0.2627, 0.678, 0.0593],
	bt709: [0.2126, 0.7152, 0.0722],
	bt601: [0.299, 0.587, 0.114]
} as const;

type MatrixFamily = keyof typeof MATRIX_WEIGHTS;
type PrimariesFamily = 'bt2020' | 'p3' | 'bt709';

const PRIMARIES_TO_BT709 = {
	bt2020: [
		1.660491, -0.5876411, -0.0728499, -0.1245505, 1.1328999, -0.0083494, -0.0181508, -0.1005789,
		1.1187297
	],
	p3: [1.2249401, -0.2249401, 0, -0.0420569, 1.0420569, 0, -0.0196376, -0.0786361, 1.0982737],
	bt709: [1, 0, 0, 0, 1, 0, 0, 0, 1]
} as const satisfies Record<
	PrimariesFamily,
	readonly [number, number, number, number, number, number, number, number, number]
>;

const EOTF_LUT_SIZE = 4096;
const OETF_LUT_SIZE = 4096;

const pqEotfLut = new Float32Array(EOTF_LUT_SIZE);
const hlgInvOetfLut = new Float32Array(EOTF_LUT_SIZE);
const hlgOotfLut = new Float32Array(EOTF_LUT_SIZE);
const srgbOetfFloatLut = new Float32Array(OETF_LUT_SIZE);
const srgbOetfLut = new Uint8Array(OETF_LUT_SIZE);

for (let i = 0; i < EOTF_LUT_SIZE; i++) {
	const v = i / (EOTF_LUT_SIZE - 1);
	pqEotfLut[i] = pqToSdrRelativeLinear(v);
	hlgInvOetfLut[i] = hlgInverseOetf(v);
	const ys = v * v;
	hlgOotfLut[i] = ys > 0 ? Math.pow(ys, HLG_OOTF_GAMMA_MINUS_1) * HLG_TO_SDR_WHITE : 0;
}

for (let i = 0; i < OETF_LUT_SIZE; i++) {
	const linear = i / (OETF_LUT_SIZE - 1);
	const encoded = linearToSrgbChannel(linear);
	srgbOetfFloatLut[i] = encoded;
	srgbOetfLut[i] = Math.round(encoded * 255);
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

/** Parse the Dolby Vision profile number from codec strings such as `dvh1.08.09` or `dvhe.05.07`. */
export function dolbyVisionProfileOf(codec: string | null | undefined): number | null {
	if (!codec) return null;
	const match = /^(?:dvh1|dvhe|dva1|dvav|dav1)\.(\d{1,2})(?:\.|$)/i.exec(codec.trim());
	if (!match) return null;
	const profile = Number.parseInt(match[1]!, 10);
	return Number.isFinite(profile) ? profile : null;
}

/** True for Dolby Vision codec identifiers (dvh1, dvhe, dva1, dvav, dav1). */
export function isDolbyVisionCodec(codec: string | null | undefined): boolean {
	if (!codec) return false;
	return /^(dvh1|dvhe|dva1|dvav|dav1)(?:\.|$)/i.test(codec.trim());
}

/**
 * Dolby Vision Profile 5 uses proprietary IPTPQc2 colour space with no HLG/PQ/SDR
 * base layer and cannot be tone-mapped with standard YCbCr BT.2020 matrices.
 */
export function isUnsupportedDolbyVisionCodec(codec: string | null | undefined): boolean {
	return dolbyVisionProfileOf(codec) === 5;
}

/**
 * Normalize raw transfer identifiers from WebCodecs, mediabunny or ISO H.273.
 * Trusts the signalled transfer first; only when nothing is signalled does it
 * infer HLG for Dolby Vision profile 8 (never misreading the level field as a
 * compatibility id). Returns null for SDR or unsupported Dolby Vision profile 5.
 */
export function hdrTransferOf(
	space: Pick<HdrColorSpaceInit, 'transfer'> | MediaColorInfo | null | undefined,
	codec?: string | null
): MediaHdrTransfer | null {
	if (isUnsupportedDolbyVisionCodec(codec)) return null;
	const transfer = space?.transfer?.toLowerCase();
	if (transfer === 'pq' || transfer === 'smpte2084' || transfer === '16') return 'pq';
	if (transfer === 'hlg' || transfer === 'arib-std-b67' || transfer === '18') return 'hlg';
	if (space && 'hdr' in space && (space.hdr === 'hlg' || space.hdr === 'pq')) return space.hdr;
	// Only when no transfer was signalled at container or stream level:
	if (!transfer && dolbyVisionProfileOf(codec) === 8) return 'hlg';
	return null;
}

export function isHdrColorSpace(
	space: HdrColorSpaceInit | MediaColorInfo | null | undefined,
	codec?: string | null
): boolean {
	return hdrTransferOf(space, codec) !== null;
}

/** True when a serialized `InstantVideoStream.colorKey` describes an HDR stream. */
export function isHdrColorKey(colorKey: string | null | undefined, codec?: string | null): boolean {
	if (isUnsupportedDolbyVisionCodec(codec)) return false;
	if (colorKey) {
		const trimmed = colorKey.trim();
		if (trimmed.startsWith('{')) {
			try {
				// SAFETY: JSON.parse of an object literal from instant-sources yields color space keys.
				const parsed = JSON.parse(trimmed) as HdrColorSpaceInit;
				return isHdrColorSpace(parsed, codec);
			} catch {
				return false;
			}
		}
		const lower = trimmed.toLowerCase();
		if (
			lower.includes('smpte2084') ||
			lower.includes('arib-std-b67') ||
			lower === 'pq' ||
			lower === 'hlg'
		) {
			return true;
		}
	}
	return dolbyVisionProfileOf(codec) === 8;
}

/** True when parsed H.264 SPS VUI colour parameters indicate HDR or BT.2020 wide gamut. */
export function isHdrAvcSpsColour(
	colour: { primaries: number; transfer: number; matrix: number } | undefined
): boolean {
	if (!colour) return false;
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
 * Apply the exact reference HDR-to-SDR tone-mapping curve to one non-linear HDR RGB
 * pixel in [0, 1] and return linear BT.709 RGB in [0, 1].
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

	const yIn =
		primaries === 'bt2020'
			? 0.2627 * lr + 0.678 * lg + 0.0593 * lb
			: 0.2126 * lr + 0.7152 * lg + 0.0722 * lb;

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

	if (yOut > HDR_HIGHLIGHT_DESAT_START) {
		const u = Math.min(1, (yOut - HDR_HIGHLIGHT_DESAT_START) / (1 - HDR_HIGHLIGHT_DESAT_START));
		const desat = u * u * (3 - 2 * u) * HDR_HIGHLIGHT_DESAT_AMOUNT;
		tr += (yOut - tr) * desat;
		tg += (yOut - tg) * desat;
		tb += (yOut - tb) * desat;
	}

	const m = PRIMARIES_TO_BT709[primaries];
	let r709 = m[0] * tr + m[1] * tg + m[2] * tb;
	let g709 = m[3] * tr + m[4] * tg + m[5] * tb;
	let b709 = m[6] * tr + m[7] * tg + m[8] * tb;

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

interface UnpackedYuvSpec {
	yOffset: number;
	yInvRange: number;
	cOffset: number;
	cInvRange: number;
	subX: number;
	subY: number;
	bytesPerSample: 1 | 2;
	interleavedChroma: boolean;
	shiftDownTo10: 0 | 2;
}

function yuvSpecFor(format: string | null, fullRange: boolean): UnpackedYuvSpec | null {
	switch (format) {
		case 'I420':
			return {
				yOffset: fullRange ? 0 : 16,
				yInvRange: 1 / (fullRange ? 255 : 219),
				cOffset: 128,
				cInvRange: 1 / (fullRange ? 255 : 224),
				subX: 1,
				subY: 1,
				bytesPerSample: 1,
				interleavedChroma: false,
				shiftDownTo10: 0
			};
		case 'NV12':
			return {
				yOffset: fullRange ? 0 : 16,
				yInvRange: 1 / (fullRange ? 255 : 219),
				cOffset: 128,
				cInvRange: 1 / (fullRange ? 255 : 224),
				subX: 1,
				subY: 1,
				bytesPerSample: 1,
				interleavedChroma: true,
				shiftDownTo10: 0
			};
		case 'I420P10':
		case 'I422P10':
		case 'I444P10':
			return {
				yOffset: fullRange ? 0 : 64,
				yInvRange: 1 / (fullRange ? 1023 : 876),
				cOffset: 512,
				cInvRange: 1 / (fullRange ? 1023 : 896),
				subX: format === 'I444P10' ? 0 : 1,
				subY: format === 'I420P10' ? 1 : 0,
				bytesPerSample: 2,
				interleavedChroma: false,
				shiftDownTo10: 0
			};
		case 'I420P12':
		case 'I422P12':
		case 'I444P12':
			return {
				yOffset: fullRange ? 0 : 256,
				yInvRange: 1 / (fullRange ? 4095 : 3504),
				cOffset: 2048,
				cInvRange: 1 / (fullRange ? 4095 : 3584),
				subX: format === 'I444P12' ? 0 : 1,
				subY: format === 'I420P12' ? 1 : 0,
				bytesPerSample: 2,
				interleavedChroma: false,
				shiftDownTo10: 2
			};
		default:
			return null;
	}
}

// ---------------------------------------------------------------------------
// Fast WebAssembly SIMD 3D-LUT HDR-to-SDR engine (shared by export, proxies,
// thumbnails, filmstrips and paused preview).
// ---------------------------------------------------------------------------

const HDR_LUT_BYTES = 8192 + 64 * 64 * 2048;
const HDR_BAKE_SCRATCH_BYTES = 32 + 65 * 65 * 65 * 6;
const HDR_TABLES_BYTES = 128 + EOTF_LUT_SIZE * 4 * 3;
const MAX_CACHED_HDR_LUTS = 4;
const MIN_HALVED_EDGE = 16;

interface CachedHdrLut {
	key: string;
	address: number;
	used: number;
}

class HdrWasmEngine {
	readonly memory = new KernelMemory();
	readonly kernel: PlanarKernel;
	private readonly luts = new Map<string, CachedHdrLut>();
	private tick = 0;
	private queue: Promise<unknown> = Promise.resolve();

	constructor() {
		this.kernel = planarKernel(this.memory.memory);
	}

	/** Serialize async WASM heap borrows so concurrent copyTo calls never detach memory.bytes. */
	runExclusive<T>(work: () => Promise<T>): Promise<T> {
		const next = this.queue.then(work, work);
		this.queue = next.then(
			() => undefined,
			() => undefined
		);
		return next;
	}

	/** Return a cached 65x65x65 3D YUV->YUV table address for this source kind. */
	getLut(
		transfer: MediaHdrTransfer,
		matrix: MatrixFamily,
		primaries: PrimariesFamily,
		fullRange: boolean
	): number {
		const key = `${transfer}|${matrix}|${primaries}|${fullRange ? 1 : 0}`;
		const existing = this.luts.get(key);
		if (existing) {
			existing.used = ++this.tick;
			return existing.address;
		}
		if (this.luts.size >= MAX_CACHED_HDR_LUTS) {
			let oldest: CachedHdrLut | null = null;
			for (const entry of this.luts.values()) {
				if (!oldest || entry.used < oldest.used) oldest = entry;
			}
			if (oldest) {
				this.memory.give(oldest.address);
				this.luts.delete(oldest.key);
			}
		}

		const tables = this.memory.take(HDR_TABLES_BYTES);
		const scratch = this.memory.take(HDR_BAKE_SCRATCH_BYTES);
		const lut = this.memory.take(HDR_LUT_BYTES);
		try {
			const [kr, kg, kb] = MATRIX_WEIGHTS[matrix];
			const yKr = primaries === 'bt2020' ? 0.2627 : 0.2126;
			const yKg = primaries === 'bt2020' ? 0.678 : 0.7152;
			const yKb = primaries === 'bt2020' ? 0.0593 : 0.0722;
			const m = PRIMARIES_TO_BT709[primaries];

			// 10-bit nominal range parameters (8-bit inputs shift << 1 into 9-bit; 12-bit >> 3).
			const f32 = new Float32Array(this.memory.memory.buffer, tables, 32);
			f32[0] = fullRange ? 0 : 64;
			f32[1] = 1 / (fullRange ? 1023 : 876);
			f32[2] = 512;
			f32[3] = 1 / (fullRange ? 1023 : 896);
			f32[4] = 2 * (1 - kr);
			f32[5] = -(2 * kb * (1 - kb)) / kg;
			f32[6] = -(2 * kr * (1 - kr)) / kg;
			f32[7] = 2 * (1 - kb);
			f32[8] = yKr;
			f32[9] = yKg;
			f32[10] = yKb;
			for (let i = 0; i < 9; i++) f32[11 + i] = m[i]!;
			f32[20] = transfer === 'hlg' ? 1 : 0;

			new Float32Array(this.memory.memory.buffer, tables + 128, EOTF_LUT_SIZE).set(
				transfer === 'pq' ? pqEotfLut : hlgInvOetfLut
			);
			new Float32Array(
				this.memory.memory.buffer,
				tables + 128 + EOTF_LUT_SIZE * 4,
				EOTF_LUT_SIZE
			).set(hlgOotfLut);
			new Float32Array(
				this.memory.memory.buffer,
				tables + 128 + EOTF_LUT_SIZE * 8,
				OETF_LUT_SIZE
			).set(srgbOetfFloatLut);

			this.kernel.bakeHdrLattice(tables, scratch, lut);
			this.luts.set(key, { key, address: lut, used: ++this.tick });
			return lut;
		} finally {
			this.memory.give(tables);
			this.memory.give(scratch);
		}
	}
}

let cachedEngine: HdrWasmEngine | null | undefined;

function getHdrWasmEngine(): HdrWasmEngine | null {
	if (cachedEngine !== undefined) return cachedEngine;
	try {
		cachedEngine = new HdrWasmEngine();
	} catch {
		cachedEngine = null;
	}
	return cachedEngine;
}

/** How many 2x2 halvings fit while staying >= the requested target size and keeping even chroma. */
export function hdrHalvingsForSize(
	sourceWidth: number,
	sourceHeight: number,
	targetWidth: number,
	targetHeight: number
): number {
	const step = Math.min(
		sourceWidth / Math.max(2, targetWidth),
		sourceHeight / Math.max(2, targetHeight)
	);
	let halvings = 0;
	let unit = 4; // 4:2:0 after halving must remain even in luma (multiple of 2) => source multiple of 2 * 2^h
	while (
		2 ** (halvings + 1) <= step + 1e-3 &&
		sourceWidth >= MIN_HALVED_EDGE * unit &&
		sourceHeight >= MIN_HALVED_EDGE * unit
	) {
		halvings++;
		unit *= 2;
	}
	return halvings;
}

export interface FastHdrYuvResult {
	planes: Uint8Array<ArrayBuffer>;
	width: number;
	height: number;
	halvings: number;
}

/**
 * Convert 10/12-bit (`I420P10`, `I420P12`) or 8-bit (`I420`, `NV12`) HDR YUV planes
 * directly into limited-range BT.709 8-bit `I420` in WebAssembly SIMD, halving first
 * when `targetWidth`/`targetHeight` are smaller than the source.
 */
export function toneMapHdrYuvPlanesToI420Fast(options: {
	yPlane: Uint8Array | Uint16Array;
	yStrideBytes: number;
	uPlane: Uint8Array | Uint16Array;
	uStrideBytes: number;
	vPlane?: Uint8Array | Uint16Array;
	vStrideBytes?: number;
	width: number;
	height: number;
	format: 'I420P10' | 'I420P12' | 'I420' | 'NV12';
	colorSpace: HdrColorSpaceInit;
	transfer: MediaHdrTransfer;
	targetWidth?: number;
	targetHeight?: number;
	turns?: number;
}): FastHdrYuvResult | null {
	const engine = getHdrWasmEngine();
	if (!engine) return null;
	const { width, height, format, colorSpace, transfer } = options;
	const fullRange = colorSpace.fullRange === true;
	const matrix = matrixFamilyOf(colorSpace, 'bt2020');
	const primaries = primariesFamilyOf(colorSpace, 'bt2020');
	const lut = engine.getLut(transfer, matrix, primaries, fullRange);

	const turns = (((options.turns ?? 0) % 4) + 4) % 4;
	const targetW = options.targetWidth ?? (turns % 2 === 0 ? width : height);
	const targetH = options.targetHeight ?? (turns % 2 === 0 ? height : width);
	const unrotatedTargetW = turns % 2 === 0 ? targetW : targetH;
	const unrotatedTargetH = turns % 2 === 0 ? targetH : targetW;
	const halvings = hdrHalvingsForSize(width, height, unrotatedTargetW, unrotatedTargetH);

	const unit = 2 << halvings;
	const workW = Math.max(2, (width - (width % unit)) >> halvings);
	const workH = Math.max(2, (height - (height % unit)) >> halvings);
	const srcUsedW = workW << halvings;
	const srcUsedH = workH << halvings;

	const is16 = format === 'I420P10' || format === 'I420P12';
	const bps = is16 ? 2 : 1;
	const srcYBytes = srcUsedW * srcUsedH * bps;
	const srcCBytes = (srcUsedW >> 1) * (srcUsedH >> 1) * bps;

	const { memory, kernel } = engine;
	const srcBuf = memory.take(srcYBytes + srcCBytes * 2);
	const splitBuf = format === 'NV12' ? memory.take(srcCBytes * 2) : 0;
	const dstI420 = memory.take(planarByteLength(workW, workH));
	const turnedI420 = turns !== 0 ? memory.take(planarByteLength(workW, workH)) : 0;

	try {
		// Copy source planes into contiguous WASM memory.
		const syAddr = srcBuf;
		const suAddr = syAddr + srcYBytes;
		const svAddr = suAddr + srcCBytes;
		copyPlaneBytes(
			memory.bytes,
			syAddr,
			options.yPlane,
			options.yStrideBytes,
			srcUsedW * bps,
			srcUsedH
		);
		if (format === 'NV12') {
			copyPlaneBytes(
				memory.bytes,
				splitBuf,
				options.uPlane,
				options.uStrideBytes,
				srcUsedW,
				srcUsedH >> 1
			);
			kernel.splitPlane(
				splitBuf,
				srcUsedW,
				suAddr,
				svAddr,
				srcUsedW >> 1,
				srcUsedW >> 1,
				srcUsedH >> 1
			);
		} else {
			const cRowBytes = (srcUsedW >> 1) * bps;
			copyPlaneBytes(
				memory.bytes,
				suAddr,
				options.uPlane,
				options.uStrideBytes,
				cRowBytes,
				srcUsedH >> 1
			);
			copyPlaneBytes(
				memory.bytes,
				svAddr,
				options.vPlane!,
				options.vStrideBytes ?? options.uStrideBytes,
				cRowBytes,
				srcUsedH >> 1
			);
		}

		// Shrink planes in-place via 2x2 halving before 3D LUT colour conversion.
		const curY = syAddr;
		const curU = suAddr;
		const curV = svAddr;
		let curW = srcUsedW;
		let curH = srcUsedH;
		for (let h = 0; h < halvings; h++) {
			const nextW = curW >> 1;
			const nextH = curH >> 1;
			if (is16) {
				kernel.halvePlane16(curY, curW * 2, curY, nextW * 2, nextW, nextH);
				kernel.halvePlane16(curU, curW, curU, nextW, nextW >> 1, nextH >> 1);
				kernel.halvePlane16(curV, curW, curV, nextW, nextW >> 1, nextH >> 1);
			} else {
				kernel.halvePlane(curY, curW, curY, nextW, nextW, nextH);
				kernel.halvePlane(curU, curW >> 1, curU, nextW >> 1, nextW >> 1, nextH >> 1);
				kernel.halvePlane(curV, curW >> 1, curV, nextW >> 1, nextW >> 1, nextH >> 1);
			}
			curW = nextW;
			curH = nextH;
		}

		// Apply 65x65x65 3D LUT directly from HDR YUV to limited-range BT.709 I420.
		const dy = dstI420;
		const du = dy + workW * workH;
		const dv = du + (workW >> 1) * (workH >> 1);
		if (is16) {
			kernel.applyHdrLook10(
				lut,
				curY,
				curU,
				curV,
				workW * 2,
				workW,
				dy,
				du,
				dv,
				workW,
				workW >> 1,
				workW,
				workH,
				format === 'I420P12' ? 2 : 0
			);
		} else {
			kernel.applyHdrLook8(
				lut,
				curY,
				curU,
				curV,
				workW,
				workW >> 1,
				dy,
				du,
				dv,
				workW,
				workW >> 1,
				workW,
				workH
			);
		}

		let outAddr = dstI420;
		let outW = workW;
		let outH = workH;
		if (turns !== 0) {
			outW = turns % 2 === 0 ? workW : workH;
			outH = turns % 2 === 0 ? workH : workW;
			const ty = turnedI420;
			const tu = ty + outW * outH;
			const tv = tu + (outW >> 1) * (outH >> 1);
			kernel.turnPlane(dy, workW, workW, workH, ty, outW, turns);
			kernel.turnPlane(du, workW >> 1, workW >> 1, workH >> 1, tu, outW >> 1, turns);
			kernel.turnPlane(dv, workW >> 1, workW >> 1, workH >> 1, tv, outW >> 1, turns);
			outAddr = turnedI420;
		}

		const total = planarByteLength(outW, outH);
		const planes = new Uint8Array(total);
		planes.set(memory.bytes.subarray(outAddr, outAddr + total));
		return { planes, width: outW, height: outH, halvings };
	} finally {
		if (turnedI420) memory.give(turnedI420);
		memory.give(dstI420);
		if (splitBuf) memory.give(splitBuf);
		memory.give(srcBuf);
	}
}

function copyPlaneBytes(
	dst: Uint8Array,
	dstOffset: number,
	src: Uint8Array | Uint16Array,
	srcStrideBytes: number,
	rowBytes: number,
	rows: number
): void {
	const srcBytes = new Uint8Array(src.buffer, src.byteOffset, src.byteLength);
	if (srcStrideBytes === rowBytes) {
		dst.set(srcBytes.subarray(0, rowBytes * rows), dstOffset);
		return;
	}
	for (let y = 0; y < rows; y++) {
		const s = y * srcStrideBytes;
		dst.set(srcBytes.subarray(s, s + rowBytes), dstOffset + y * rowBytes);
	}
}

type FastHdrPixelFormat = 'I420P10' | 'I420P12' | 'I420' | 'NV12';

function fastHdrFormatOf(format: string | null): FastHdrPixelFormat | null {
	if (format === 'I420P10' || format === 'I420P12' || format === 'I420' || format === 'NV12') {
		return format;
	}
	return null;
}

/**
 * Direct fast VideoFrame -> BT.709 I420 conversion in WASM SIMD without intermediate
 * JS pixel loops or extra plane copies. Copies directly from WebCodecs into WASM memory
 * and invokes `consume` with a view over the WASM I420 output before freeing scratch buffers.
 */
async function withToneMappedHdrVideoFrameI420<T>(
	frame: VideoFrame,
	space: HdrColorSpaceInit,
	transfer: MediaHdrTransfer,
	targetWidth: number | undefined,
	targetHeight: number | undefined,
	rotation: number,
	consume: (result: {
		engine: HdrWasmEngine;
		outAddr: number;
		planesView: Uint8Array;
		width: number;
		height: number;
		halvings: number;
	}) => T
): Promise<T | null> {
	const format = fastHdrFormatOf(frame.format);
	if (!format) {
		return null;
	}
	const engine = getHdrWasmEngine();
	if (!engine) return null;

	return engine.runExclusive(async () => {
		const rect = frame.visibleRect ?? {
			x: 0,
			y: 0,
			width: frame.codedWidth,
			height: frame.codedHeight
		};
		const width = Math.max(2, Math.floor(rect.width) & ~1);
		const height = Math.max(2, Math.floor(rect.height) & ~1);
		const copyRect = { x: rect.x & ~1, y: rect.y & ~1, width, height };
		const turns = ((Math.round(rotation / 90) % 4) + 4) % 4;
		const uprightW = turns % 2 === 0 ? width : height;
		const uprightH = turns % 2 === 0 ? height : width;
		const wantW = targetWidth ?? uprightW;
		const wantH = targetHeight ?? uprightH;
		const unrotatedWantW = turns % 2 === 0 ? wantW : wantH;
		const unrotatedWantH = turns % 2 === 0 ? wantH : wantW;
		const halvings = hdrHalvingsForSize(width, height, unrotatedWantW, unrotatedWantH);

		const unit = 2 << halvings;
		const workW = Math.max(2, (width - (width % unit)) >> halvings);
		const workH = Math.max(2, (height - (height % unit)) >> halvings);
		const srcUsedW = workW << halvings;
		const srcUsedH = workH << halvings;
		const cropRect = { x: copyRect.x, y: copyRect.y, width: srcUsedW, height: srcUsedH };

		const is16 = format === 'I420P10' || format === 'I420P12';
		const bps = is16 ? 2 : 1;
		const fullRange = space.fullRange === true;
		const matrix = matrixFamilyOf(space, 'bt2020');
		const primaries = primariesFamilyOf(space, 'bt2020');
		const lut = engine.getLut(transfer, matrix, primaries, fullRange);

		const { memory, kernel } = engine;
		const srcYBytes = srcUsedW * srcUsedH * bps;
		const srcCBytes = (srcUsedW >> 1) * (srcUsedH >> 1) * bps;
		const allocSize = frame.allocationSize({ rect: cropRect });
		const rawBuf = memory.take(Math.max(allocSize, srcYBytes + srcCBytes * 2));
		const splitBuf = format === 'NV12' ? memory.take(srcCBytes * 2) : 0;
		const dstI420 = memory.take(planarByteLength(workW, workH));
		const turnedI420 = turns !== 0 ? memory.take(planarByteLength(workW, workH)) : 0;

		try {
			const yRowBytes = srcUsedW * bps;
			const cRowBytes = (srcUsedW >> 1) * bps;
			const layout: PlaneLayout[] =
				format === 'NV12'
					? [
							{ offset: 0, stride: yRowBytes },
							{ offset: srcYBytes, stride: yRowBytes }
						]
					: [
							{ offset: 0, stride: yRowBytes },
							{ offset: srcYBytes, stride: cRowBytes },
							{ offset: srcYBytes + srcCBytes, stride: cRowBytes }
						];
			const copyView = memory.bytes.subarray(rawBuf, rawBuf + srcYBytes + srcCBytes * 2);
			await frame.copyTo(copyView, { rect: cropRect, layout });

			const syAddr = rawBuf;
			let suAddr = rawBuf + srcYBytes;
			let svAddr = suAddr + srcCBytes;
			if (format === 'NV12') {
				suAddr = splitBuf;
				svAddr = splitBuf + srcCBytes;
				kernel.splitPlane(
					rawBuf + srcYBytes,
					srcUsedW,
					suAddr,
					svAddr,
					srcUsedW >> 1,
					srcUsedW >> 1,
					srcUsedH >> 1
				);
			}

			let curW = srcUsedW;
			let curH = srcUsedH;
			for (let h = 0; h < halvings; h++) {
				const nextW = curW >> 1;
				const nextH = curH >> 1;
				if (is16) {
					kernel.halvePlane16(syAddr, curW * 2, syAddr, nextW * 2, nextW, nextH);
					kernel.halvePlane16(suAddr, curW, suAddr, nextW, nextW >> 1, nextH >> 1);
					kernel.halvePlane16(svAddr, curW, svAddr, nextW, nextW >> 1, nextH >> 1);
				} else {
					kernel.halvePlane(syAddr, curW, syAddr, nextW, nextW, nextH);
					kernel.halvePlane(suAddr, curW >> 1, suAddr, nextW >> 1, nextW >> 1, nextH >> 1);
					kernel.halvePlane(svAddr, curW >> 1, svAddr, nextW >> 1, nextW >> 1, nextH >> 1);
				}
				curW = nextW;
				curH = nextH;
			}

			const dy = dstI420;
			const du = dy + workW * workH;
			const dv = du + (workW >> 1) * (workH >> 1);
			if (is16) {
				kernel.applyHdrLook10(
					lut,
					syAddr,
					suAddr,
					svAddr,
					workW * 2,
					workW,
					dy,
					du,
					dv,
					workW,
					workW >> 1,
					workW,
					workH,
					format === 'I420P12' ? 2 : 0
				);
			} else {
				kernel.applyHdrLook8(
					lut,
					syAddr,
					suAddr,
					svAddr,
					workW,
					workW >> 1,
					dy,
					du,
					dv,
					workW,
					workW >> 1,
					workW,
					workH
				);
			}

			let outAddr = dstI420;
			let outW = workW;
			let outH = workH;
			if (turns !== 0) {
				outW = turns % 2 === 0 ? workW : workH;
				outH = turns % 2 === 0 ? workH : workW;
				const ty = turnedI420;
				const tu = ty + outW * outH;
				const tv = tu + (outW >> 1) * (outH >> 1);
				kernel.turnPlane(dy, workW, workW, workH, ty, outW, turns);
				kernel.turnPlane(du, workW >> 1, workW >> 1, workH >> 1, tu, outW >> 1, turns);
				kernel.turnPlane(dv, workW >> 1, workW >> 1, workH >> 1, tv, outW >> 1, turns);
				outAddr = turnedI420;
			}

			const total = planarByteLength(outW, outH);
			return consume({
				engine,
				outAddr,
				planesView: memory.bytes.subarray(outAddr, outAddr + total),
				width: outW,
				height: outH,
				halvings
			});
		} finally {
			if (turnedI420) memory.give(turnedI420);
			memory.give(dstI420);
			if (splitBuf) memory.give(splitBuf);
			memory.give(rawBuf);
		}
	});
}

function wasmI420AddrToImageData(
	engine: HdrWasmEngine,
	i420Addr: number,
	width: number,
	height: number
): ImageData {
	const { memory, kernel } = engine;
	const ySize = width * height;
	const cSize = (width >> 1) * (height >> 1);
	const rgbaAddr = memory.take(width * height * 4);
	try {
		kernel.bt709I420ToRgba(
			i420Addr,
			i420Addr + ySize,
			i420Addr + ySize + cSize,
			width,
			width >> 1,
			rgbaAddr,
			width,
			height
		);
		const rgba = new Uint8ClampedArray(width * height * 4);
		rgba.set(memory.bytes.subarray(rgbaAddr, rgbaAddr + width * height * 4));
		return new ImageData(rgba, width, height);
	} finally {
		memory.give(rgbaAddr);
	}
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

/**
 * Exact JavaScript reference tone-mapper over raw YUV planes. Used for verifying
 * the WebAssembly SIMD 3D-LUT kernel and as fallback for rare 4:2:2 / 4:4:4 formats.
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
	const { yOffset, yInvRange, cOffset, cInvRange, subX, subY, interleavedChroma } = spec;

	let out = 0;
	for (let y = 0; y < height; y++) {
		const yRow = y * yStride;
		const cy = y >> subY;
		const uRow = cy * uStride;
		const vRow = cy * vStride;
		for (let x = 0; x < width; x++) {
			const yRaw = yPlane[yRow + x]! - yOffset;
			const cx = x >> subX;
			const cbRaw = interleavedChroma
				? uPlane[uRow + cx * 2]! - cOffset
				: uPlane[uRow + cx]! - cOffset;
			const crRaw = interleavedChroma
				? uPlane[uRow + cx * 2 + 1]! - cOffset
				: vPlane![vRow + cx]! - cOffset;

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

interface EffectiveHdrSpace {
	space: HdrColorSpaceInit;
	transfer: MediaHdrTransfer;
}

function resolveEffectiveHdrSpace(
	frame: VideoFrame,
	overrideSpace?: HdrColorSpaceInit | null
): EffectiveHdrSpace {
	const frameSpace: HdrColorSpaceInit = frame.colorSpace;
	const space: HdrColorSpaceInit = {
		primaries: overrideSpace?.primaries ?? frameSpace.primaries ?? 'bt2020',
		transfer: overrideSpace?.transfer ?? frameSpace.transfer ?? undefined,
		matrix: overrideSpace?.matrix ?? frameSpace.matrix ?? 'bt2020-ncl',
		fullRange: overrideSpace?.fullRange ?? frameSpace.fullRange ?? false
	};
	return { space, transfer: hdrTransferOf(space) ?? 'hlg' };
}

/**
 * Tone-map an HDR WebCodecs VideoFrame to sRGB RGBA ImageData using the shared curve.
 * Uses the fast WASM SIMD shrink-first + 3D-LUT path when available.
 */
export async function toneMapHdrVideoFrameToImageData(
	frame: VideoFrame,
	overrideSpace?: HdrColorSpaceInit | null,
	targetWidth?: number,
	targetHeight?: number,
	rotation = 0
): Promise<ImageData> {
	const { space, transfer } = resolveEffectiveHdrSpace(frame, overrideSpace);
	const fast = await withToneMappedHdrVideoFrameI420(
		frame,
		space,
		transfer,
		targetWidth,
		targetHeight,
		rotation,
		({ engine, outAddr, width, height }) => wasmI420AddrToImageData(engine, outAddr, width, height)
	);
	if (fast) return fast;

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

	const canvas = new OffscreenCanvas(width, height);
	const context = canvas.getContext('2d');
	if (!context) throw new Error('Canvas 2D context unavailable for HDR frame fallback.');
	context.drawImage(frame, 0, 0, width, height);
	return context.getImageData(0, 0, width, height);
}

/**
 * Tone-map an HDR VideoFrame directly into an SDR BT.709 limited-range I420 VideoFrame
 * (`VIDEO_COLOR_SPACE`). Uses WebAssembly SIMD 3D-LUT YUV->YUV conversion, halving
 * oversized frames first so 4K->1080p runs in under 10 ms.
 */
export async function toneMapHdrVideoFrameToSdr(
	frame: VideoFrame,
	options: {
		colorSpace?: HdrColorSpaceInit | null;
		targetWidth?: number;
		targetHeight?: number;
		rotation?: number;
		/** When true, only power-of-two halve toward target dimensions (for PlanarCompositor). */
		halveOnly?: boolean;
	} = {}
): Promise<VideoFrame> {
	const { space, transfer } = resolveEffectiveHdrSpace(frame, options.colorSpace);
	const fastFrame = await withToneMappedHdrVideoFrameI420(
		frame,
		space,
		transfer,
		options.targetWidth,
		options.targetHeight,
		options.rotation ?? 0,
		({ planesView, width, height }) => {
			const outW = options.targetWidth ? Math.max(2, options.targetWidth & ~1) : width;
			const outH = options.targetHeight ? Math.max(2, options.targetHeight & ~1) : height;
			// Construct the VideoFrame directly from WASM memory (zero intermediate JS plane copy).
			const sdr = new VideoFrame(planesView, {
				format: 'I420',
				codedWidth: width,
				codedHeight: height,
				timestamp: frame.timestamp,
				duration: frame.duration ?? undefined,
				colorSpace: VIDEO_COLOR_SPACE
			});
			if (options.halveOnly || !options.targetWidth || (width === outW && height === outH)) {
				return sdr;
			}
			try {
				const canvas = new OffscreenCanvas(outW, outH);
				const ctx = canvas.getContext('2d')!;
				ctx.imageSmoothingEnabled = true;
				ctx.imageSmoothingQuality = 'high';
				ctx.drawImage(sdr, 0, 0, outW, outH);
				const planes = rgbToSdrI420(ctx.getImageData(0, 0, outW, outH).data, outW, outH);
				return new VideoFrame(planes, {
					format: 'I420',
					codedWidth: outW,
					codedHeight: outH,
					timestamp: frame.timestamp,
					duration: frame.duration ?? undefined,
					colorSpace: VIDEO_COLOR_SPACE
				});
			} finally {
				sdr.close();
			}
		}
	);
	if (fastFrame) return fastFrame;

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
 * and orientation, for thumbnails, filmstrips and paused preview. Shrinks planes
 * before tone-mapping when `width`/`height` are smaller than the source.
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
	const { space, transfer } = resolveEffectiveHdrSpace(frame, options.colorSpace);
	const fastCanvas = await withToneMappedHdrVideoFrameI420(
		frame,
		space,
		transfer,
		options.width,
		options.height,
		options.rotation ?? 0,
		({ engine, outAddr, width, height }) => {
			const outW = Math.max(1, Math.round(options.width ?? width));
			const outH = Math.max(1, Math.round(options.height ?? height));
			const imageData = wasmI420AddrToImageData(engine, outAddr, width, height);
			const sourceCanvas = new OffscreenCanvas(width, height);
			sourceCanvas.getContext('2d')!.putImageData(imageData, 0, 0);
			if (outW === width && outH === height) return sourceCanvas;
			const target = new OffscreenCanvas(outW, outH);
			const ctx = target.getContext('2d')!;
			ctx.imageSmoothingEnabled = true;
			ctx.imageSmoothingQuality = 'high';
			ctx.drawImage(sourceCanvas, 0, 0, outW, outH);
			return target;
		}
	);
	if (fastCanvas) return fastCanvas;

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
