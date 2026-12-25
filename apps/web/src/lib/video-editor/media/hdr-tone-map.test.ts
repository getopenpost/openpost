import { describe, expect, it } from 'vitest';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import type { Project } from '../project/types';
import { planInstantExport, type InstantSourceInfo } from '../export/instant-plan';
import {
	classifyMediaColorInfo,
	dolbyVisionProfileOf,
	formatHdrColorSummary,
	hdrTransferOf,
	isHdrAvcSpsColour,
	isHdrColorKey,
	isHdrColorSpace,
	isUnsupportedDolbyVisionCodec
} from './hdr-color-info';
import {
	HDR_REFERENCE_WHITE_NITS,
	hdrHalvingsForSize,
	hlgInverseOetf,
	pqToSdrRelativeLinear,
	toneMapHdrPlanes,
	toneMapHdrSignalToLinearBt709,
	toneMapHdrSignalToSrgbBytes,
	toneMapHdrYuvPlanesToRgba
} from './hdr-tone-map';

type PlanesSource = Parameters<typeof toneMapHdrPlanes>[0];

const convert = (source: PlanesSource) =>
	toneMapHdrPlanes(source, ({ planesView, width, height, halvings }) => ({
		planes: planesView.slice(),
		width,
		height,
		halvings
	}));

/** Stands in for `VideoFrame.copyTo` with planes whose rows are already tight. */
function copyPlanes(...planes: Uint16Array[]): PlanesSource['copyPlanes'] {
	return async (target, layout) => {
		for (const [index, plane] of planes.entries())
			target.set(new Uint8Array(plane.buffer), layout[index]!.offset);
		return layout;
	};
}

describe('HDR classification, Dolby Vision profiles and formatting', () => {
	it('identifies HLG, PQ and Dolby Vision profile 8 while rejecting profile 5', () => {
		const hlg = classifyMediaColorInfo(
			{ primaries: 'bt2020', transfer: 'arib-std-b67', matrix: 'bt2020-ncl', fullRange: false },
			'hvc1.2.4.L120.90'
		);
		expect(hlg?.hdr).toBe('hlg');
		expect(hlg?.dolbyVision).toBeUndefined();
		expect(formatHdrColorSummary(hlg)).toBe('HDR (HLG · BT.2020)');

		const pq = classifyMediaColorInfo(
			{ primaries: 'bt2020', transfer: 'smpte2084', matrix: 'bt2020-ncl', fullRange: false },
			'hvc1.2.4.L120.90'
		);
		expect(pq?.hdr).toBe('pq');
		expect(formatHdrColorSummary(pq)).toBe('HDR (PQ · BT.2020)');

		// iPhone Dolby Vision profile 8 level 09: level 09 must NOT be misread as PQ.
		expect(dolbyVisionProfileOf('dvh1.08.09')).toBe(8);
		expect(hdrTransferOf(null, 'dvh1.08.09')).toBe('hlg');
		expect(hdrTransferOf({ transfer: 'smpte2084' }, 'dvh1.08.09')).toBe('pq');
		expect(hdrTransferOf({ transfer: 'arib-std-b67' }, 'dvh1.08.09')).toBe('hlg');

		const dv8 = classifyMediaColorInfo(
			{ primaries: 'bt2020', transfer: 'arib-std-b67', matrix: 'bt2020-ncl', fullRange: false },
			'dvh1.08.09'
		);
		expect(dv8?.hdr).toBe('hlg');
		expect(dv8?.dolbyVision).toBe(true);
		expect(formatHdrColorSummary(dv8)).toBe('HDR (Dolby Vision · HLG · BT.2020)');

		// Dolby Vision Profile 5 uses proprietary IPTPQc2 and is marked unsupported.
		expect(dolbyVisionProfileOf('dvhe.05.07')).toBe(5);
		expect(isUnsupportedDolbyVisionCodec('dvhe.05.07')).toBe(true);
		expect(isUnsupportedDolbyVisionCodec('dvh1.05.06')).toBe(true);
		expect(isUnsupportedDolbyVisionCodec('dvh1.08.09')).toBe(false);
		expect(hdrTransferOf({ transfer: 'smpte2084' }, 'dvhe.05.07')).toBeNull();

		const sdr = classifyMediaColorInfo(
			{ primaries: 'bt709', transfer: 'bt709', matrix: 'bt709', fullRange: false },
			'avc1.640028'
		);
		expect(sdr?.hdr).toBeUndefined();
		expect(formatHdrColorSummary(sdr)).toBeNull();
		expect(isHdrColorSpace(sdr)).toBe(false);
	});

	it('detects HDR color keys and AVC SPS VUI colour tags', () => {
		expect(
			isHdrColorKey(JSON.stringify({ primaries: 'bt2020', transfer: 'hlg', matrix: 'bt2020-ncl' }))
		).toBe(true);
		expect(
			isHdrColorKey(
				JSON.stringify({ primaries: 'bt2020', transfer: 'smpte2084', matrix: 'bt2020-ncl' })
			)
		).toBe(true);
		expect(
			isHdrColorKey(JSON.stringify({ primaries: 'bt709', transfer: 'bt709', matrix: 'bt709' }))
		).toBe(false);
		expect(isHdrColorKey('bt709')).toBe(false);

		expect(isHdrAvcSpsColour({ primaries: 9, transfer: 18, matrix: 9 })).toBe(true);
		expect(isHdrAvcSpsColour({ primaries: 9, transfer: 16, matrix: 9 })).toBe(true);
		expect(isHdrAvcSpsColour({ primaries: 1, transfer: 1, matrix: 1 })).toBe(false);
	});
});

describe('shared HDR-to-SDR tone-mapping curve and WASM SIMD 3D-LUT accuracy', () => {
	it('maps 203-nit diffuse white identically for HLG (75% signal) and PQ (~58.07% signal)', () => {
		const lAbs = HDR_REFERENCE_WHITE_NITS / 10000;
		const m1 = 2610 / 16384;
		const m2 = 2523 / 32;
		const c1 = 3424 / 4096;
		const c2 = 2413 / 128;
		const c3 = 2392 / 128;
		const lm1 = Math.pow(lAbs, m1);
		const pqWhiteSignal = Math.pow((c1 + c2 * lm1) / (1 + c3 * lm1), m2);

		expect(pqToSdrRelativeLinear(pqWhiteSignal)).toBeCloseTo(1.0, 3);
		expect(hlgInverseOetf(0.75)).toBeCloseTo(0.26496, 4);

		const [hlgR, hlgG, hlgB] = toneMapHdrSignalToSrgbBytes(0.75, 0.75, 0.75, 'hlg', 'bt2020');
		const [pqR, pqG, pqB] = toneMapHdrSignalToSrgbBytes(
			pqWhiteSignal,
			pqWhiteSignal,
			pqWhiteSignal,
			'pq',
			'bt2020'
		);

		expect(hlgR).toBe(hlgG);
		expect(hlgG).toBe(hlgB);
		expect(pqR).toBe(pqG);
		expect(pqG).toBe(pqB);
		expect(Math.abs(hlgR - pqR)).toBeLessThanOrEqual(1);
		expect(hlgR).toBeGreaterThanOrEqual(238);
		expect(hlgR).toBeLessThanOrEqual(242);
	});

	it('keeps diffuse midtones 1:1 below the knee and rolls highlights monotonically without clipping', () => {
		let prevHlg = -1;
		let prevPq = -1;
		for (let i = 0; i <= 100; i++) {
			const s = i / 100;
			const [hr, hg, hb] = toneMapHdrSignalToLinearBt709(s, s, s, 'hlg', 'bt2020');
			const [pr, pg, pb] = toneMapHdrSignalToLinearBt709(s, s, s, 'pq', 'bt2020');
			expect(hr).toBeCloseTo(hg, 6);
			expect(hg).toBeCloseTo(hb, 6);
			expect(pr).toBeCloseTo(pg, 6);
			expect(pg).toBeCloseTo(pb, 6);
			expect(hr).toBeGreaterThanOrEqual(prevHlg);
			expect(pr).toBeGreaterThanOrEqual(prevPq);
			expect(hr).toBeLessThanOrEqual(1);
			expect(pr).toBeLessThanOrEqual(1);
			prevHlg = hr;
			prevPq = pr;
		}
		const [whiteHlg] = toneMapHdrSignalToLinearBt709(0.75, 0.75, 0.75, 'hlg', 'bt2020');
		const [peakHlg] = toneMapHdrSignalToLinearBt709(1.0, 1.0, 1.0, 'hlg', 'bt2020');
		expect(peakHlg).toBeGreaterThan(whiteHlg + 0.08);
	});

	it('matches the exact JS curve within mean < 0.5/255 and max < 3/255 in WASM SIMD 65^3 YUV->YUV', async () => {
		// 28 linear BT.709 scene patches: 6 neutrals, 2 skin tones, 16 Macbeth chromatic patches, 4 HDR highlights (1..4x ref white).
		const patches: ReadonlyArray<readonly [number, number, number]> = [
			[0.03, 0.03, 0.03],
			[0.08, 0.08, 0.08],
			[0.18, 0.18, 0.18],
			[0.32, 0.32, 0.32],
			[0.5, 0.5, 0.5],
			[0.68, 0.68, 0.68],
			[0.19, 0.09, 0.055],
			[0.44, 0.27, 0.19],
			[0.11, 0.19, 0.33],
			[0.11, 0.16, 0.07],
			[0.22, 0.19, 0.42],
			[0.14, 0.42, 0.36],
			[0.58, 0.2, 0.04],
			[0.09, 0.11, 0.38],
			[0.48, 0.1, 0.12],
			[0.12, 0.06, 0.17],
			[0.32, 0.46, 0.07],
			[0.65, 0.35, 0.05],
			[0.05, 0.07, 0.3],
			[0.08, 0.29, 0.09],
			[0.42, 0.06, 0.05],
			[0.68, 0.52, 0.05],
			[0.42, 0.1, 0.28],
			[0.04, 0.24, 0.36],
			[1.0, 1.0, 1.0],
			[2.5, 2.2, 1.8],
			[4.0, 4.0, 4.0],
			[0.9, 1.2, 1.8]
		];
		const bt709To2020 = (r: number, g: number, b: number): [number, number, number] => [
			0.627404 * r + 0.329282 * g + 0.0433136 * b,
			0.069097 * r + 0.91954 * g + 0.0113612 * b,
			0.0163916 * r + 0.0880132 * g + 0.895595 * b
		];
		const linToPq = (l: number): number => {
			const y = Math.max(0, Math.min(1, (l * HDR_REFERENCE_WHITE_NITS) / 10000));
			const ym1 = Math.pow(y, 2610 / 16384);
			return Math.pow((3424 / 4096 + (2413 / 128) * ym1) / (1 + (2392 / 128) * ym1), 2523 / 32);
		};
		const linToHlg = (r: number, g: number, b: number): [number, number, number] => {
			const yd = (0.2627 * r + 0.678 * g + 0.0593 * b) * (HDR_REFERENCE_WHITE_NITS / 1000);
			if (yd <= 0) return [0, 0, 0];
			const ys = Math.pow(yd, 1 / 1.2);
			const s = (HDR_REFERENCE_WHITE_NITS / 1000) * (ys / yd);
			const oetf = (e: number) => {
				const c = Math.max(0, Math.min(1, e));
				return c <= 1 / 12
					? Math.sqrt(3 * c)
					: 0.17883277 * Math.log(12 * c - 0.28466892) + 0.55991073;
			};
			return [oetf(r * s), oetf(g * s), oetf(b * s)];
		};

		const width = patches.length * 2;
		const height = 2;
		for (const transfer of ['hlg', 'pq'] as const) {
			const yPlane = new Uint16Array(width * height);
			const uPlane = new Uint16Array((width >> 1) * (height >> 1));
			const vPlane = new Uint16Array((width >> 1) * (height >> 1));
			for (let i = 0; i < patches.length; i++) {
				const [r20, g20, b20] = bt709To2020(...patches[i]!);
				const [rp, gp, bp] =
					transfer === 'pq' ? [linToPq(r20), linToPq(g20), linToPq(b20)] : linToHlg(r20, g20, b20);
				const Y = 0.2627 * rp + 0.678 * gp + 0.0593 * bp;
				const Cb = (bp - Y) / 1.8814;
				const Cr = (rp - Y) / 1.4746;
				const y10 = Math.round(64 + Y * 876);
				const u10 = Math.round(512 + Cb * 896);
				const v10 = Math.round(512 + Cr * 896);
				yPlane[i * 2] = y10;
				yPlane[i * 2 + 1] = y10;
				yPlane[width + i * 2] = y10;
				yPlane[width + i * 2 + 1] = y10;
				uPlane[i] = u10;
				vPlane[i] = v10;
			}

			const colorSpace = {
				primaries: 'bt2020',
				transfer,
				matrix: 'bt2020-ncl',
				fullRange: false
			};
			const fast = await convert({
				copyPlanes: copyPlanes(yPlane, uPlane, vPlane),
				width,
				height,
				format: 'I420P10',
				colorSpace,
				transfer
			});
			expect(fast).not.toBeNull();
			const exactRgba = toneMapHdrYuvPlanesToRgba({
				yPlane,
				yStride: width,
				uPlane,
				uStride: width >> 1,
				vPlane,
				vStride: width >> 1,
				width,
				height,
				format: 'I420P10',
				colorSpace,
				transfer
			});

			let sumErr = 0;
			let maxErr = 0;
			let count = 0;
			const ySize = width * height;
			const uOff = ySize;
			const vOff = ySize + (ySize >> 2);
			for (let i = 0; i < patches.length; i++) {
				const o = i * 2 * 4;
				const r = exactRgba[o]!;
				const g = exactRgba[o + 1]!;
				const b = exactRgba[o + 2]!;
				const expY = ((11966 * r + 40254 * g + 4064 * b + 32768) >> 16) + 16;
				const expU = ((-6596 * r - 22188 * g + 28784 * b + 32768) >> 16) + 128;
				const expV = ((28784 * r - 26145 * g - 2639 * b + 32768) >> 16) + 128;
				const gotY = fast!.planes[i * 2]!;
				const gotU = fast!.planes[uOff + i]!;
				const gotV = fast!.planes[vOff + i]!;
				for (const err of [Math.abs(gotY - expY), Math.abs(gotU - expU), Math.abs(gotV - expV)]) {
					sumErr += err;
					count++;
					if (err > maxErr) maxErr = err;
				}
			}
			expect(sumErr / count).toBeLessThan(0.5);
			expect(maxErr).toBeLessThan(3);
		}
	});

	it('shrinks oversized 10-bit planes first via power-of-two halving', async () => {
		expect(hdrHalvingsForSize(3840, 2160, 1920, 1080)).toBe(1);
		expect(hdrHalvingsForSize(3840, 2160, 320, 180)).toBe(3);
		expect(hdrHalvingsForSize(1920, 1080, 1920, 1080)).toBe(0);

		const width = 128;
		const height = 64;
		const yPlane = new Uint16Array(width * height).fill(721); // 75% HLG
		const uPlane = new Uint16Array((width >> 1) * (height >> 1)).fill(512);
		const vPlane = new Uint16Array((width >> 1) * (height >> 1)).fill(512);
		const fast = await convert({
			copyPlanes: copyPlanes(yPlane, uPlane, vPlane),
			width,
			height,
			format: 'I420P10',
			colorSpace: { primaries: 'bt2020', transfer: 'hlg', matrix: 'bt2020-ncl', fullRange: false },
			transfer: 'hlg',
			targetWidth: 64,
			targetHeight: 32
		});
		expect(fast).not.toBeNull();
		expect(fast!.halvings).toBe(1);
		expect(fast!.width).toBe(64);
		expect(fast!.height).toBe(32);
		expect(fast!.planes[0]).toBeGreaterThanOrEqual(220);
		expect(fast!.planes[0]).toBeLessThanOrEqual(224);
	});
});

describe('instant export preserves homogeneous HDR and blocks mixed HDR+SDR or rendered edits', () => {
	const makeMedia = (id: string, hdr?: 'hlg' | 'pq'): MediaMetadata => ({
		id,
		storageType: 'workspace',
		fileName: `${id}.mov`,
		fileSize: 1_000_000,
		mimeType: 'video/mp4',
		duration: 2,
		width: 1920,
		height: 1080,
		fps: 30,
		codec: 'hevc',
		color: hdr
			? { primaries: 'bt2020', transfer: hdr, matrix: 'bt2020-ncl', fullRange: false, hdr }
			: { primaries: 'bt709', transfer: 'bt709', matrix: 'bt709', fullRange: false },
		bitrate: 4_000_000,
		tags: ['video']
	});

	const makeSource = (mediaId: string, transfer: 'hlg' | 'pq' | 'bt709'): InstantSourceInfo => ({
		mediaId,
		duration: 2,
		video: {
			trackIndex: 0,
			codec: 'hevc',
			codedWidth: 1920,
			codedHeight: 1080,
			rotation: 0,
			fps: 30,
			colorKey: JSON.stringify(
				transfer === 'bt709'
					? { primaries: 'bt709', transfer: 'bt709', matrix: 'bt709', fullRange: false }
					: { primaries: 'bt2020', transfer, matrix: 'bt2020-ncl', fullRange: false }
			),
			configKey: 'hevc|00',
			keyframes: [0],
			closedCuts: null,
			duration: 2
		},
		audio: null
	});

	it('allows instant copy for a cut of homogeneous HLG or PQ HDR clips', () => {
		for (const transfer of ['hlg', 'pq'] as const) {
			const media = makeMedia('hdr-1', transfer);
			const project: Project = {
				id: 'p1',
				name: 'HDR Instant',
				description: '',
				duration: 2,
				createdAt: 0,
				updatedAt: 0,
				metadata: { width: 1920, height: 1080, fps: 30 },
				timeline: {
					tracks: [
						{
							id: 'v1',
							name: 'V1',
							kind: 'video',
							height: 64,
							locked: false,
							visible: true,
							muted: false,
							solo: false,
							order: 0
						}
					],
					items: [
						{
							id: 'c1',
							type: 'video',
							trackId: 'v1',
							mediaId: 'hdr-1',
							from: 0,
							durationInFrames: 60,
							label: 'Phone HDR'
						}
					],
					transitions: []
				}
			};
			const plan = planInstantExport({
				project,
				media: [media],
				sources: new Map([['hdr-1', makeSource('hdr-1', transfer)]]),
				settings: { format: 'mp4', codec: 'hevc' }
			});
			expect(plan.kind).toBe('instant');
			expect(plan.blockers).toHaveLength(0);
		}
	});

	it('blocks instant copy with hdr-source when HDR is mixed with SDR or requires rendering', () => {
		const hdrMedia = makeMedia('hdr-1', 'hlg');
		const sdrMedia = makeMedia('sdr-1');
		const mixedProject: Project = {
			id: 'p2',
			name: 'Mixed HDR + SDR',
			description: '',
			duration: 4,
			createdAt: 0,
			updatedAt: 0,
			metadata: { width: 1920, height: 1080, fps: 30 },
			timeline: {
				tracks: [
					{
						id: 'v1',
						name: 'V1',
						kind: 'video',
						height: 64,
						locked: false,
						visible: true,
						muted: false,
						solo: false,
						order: 0
					}
				],
				items: [
					{
						id: 'c1',
						type: 'video',
						trackId: 'v1',
						mediaId: 'hdr-1',
						from: 0,
						durationInFrames: 60,
						label: 'Phone HDR'
					},
					{
						id: 'c2',
						type: 'video',
						trackId: 'v1',
						mediaId: 'sdr-1',
						from: 60,
						durationInFrames: 60,
						label: 'SDR'
					}
				],
				transitions: []
			}
		};
		const mixedPlan = planInstantExport({
			project: mixedProject,
			media: [hdrMedia, sdrMedia],
			sources: new Map([
				['hdr-1', makeSource('hdr-1', 'hlg')],
				['sdr-1', makeSource('sdr-1', 'bt709')]
			]),
			settings: { format: 'mp4', codec: 'hevc' }
		});
		expect(mixedPlan.kind).toBe('render');
		expect(
			mixedPlan.blockers.some((b) => b.code === 'source-mismatch' && b.detail === 'color')
		).toBe(true);
		expect(mixedPlan.blockers.some((b) => b.code === 'hdr-source')).toBe(true);
	});
});
