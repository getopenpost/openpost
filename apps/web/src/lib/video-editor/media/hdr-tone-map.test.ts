import { describe, expect, it } from 'vitest';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import type { Project } from '../project/types';
import { planInstantExport, type InstantSourceInfo } from '../export/instant-plan';
import {
	classifyMediaColorInfo,
	formatHdrColorSummary,
	HDR_REFERENCE_WHITE_NITS,
	hlgInverseOetf,
	isHdrAvcSpsColour,
	isHdrColorKey,
	isHdrColorSpace,
	pqToSdrRelativeLinear,
	toneMapHdrSignalToLinearBt709,
	toneMapHdrSignalToSrgbBytes,
	toneMapHdrYuvPlanesToRgba
} from './hdr-tone-map';

describe('HDR classification and formatting', () => {
	it('identifies HLG, PQ and iPhone Dolby Vision profile 8.4 streams', () => {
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

		const dv84 = classifyMediaColorInfo(
			{ primaries: 'bt2020', transfer: 'arib-std-b67', matrix: 'bt2020-ncl', fullRange: false },
			'dvh1.08.04'
		);
		expect(dv84?.hdr).toBe('hlg');
		expect(dv84?.dolbyVision).toBe(true);
		expect(formatHdrColorSummary(dv84)).toBe('HDR (Dolby Vision · HLG · BT.2020)');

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

describe('shared HDR-to-SDR tone-mapping curve', () => {
	it('maps 203-nit diffuse white identically for HLG (75% signal) and PQ (~58.07% signal)', () => {
		// PQ signal for 203 nits:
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

		// Neutral stays strictly neutral, and HLG diffuse white matches PQ diffuse white.
		expect(hlgR).toBe(hlgG);
		expect(hlgG).toBe(hlgB);
		expect(pqR).toBe(pqG);
		expect(pqG).toBe(pqB);
		expect(Math.abs(hlgR - pqR)).toBeLessThanOrEqual(1);
		// Above knee 0.75: Y_out = 0.75 + 0.25 * (1 / 2) = 0.875 linear -> ~240 sRGB.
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
		// 1000-nit HLG peak (signal 1.0) stays brighter than 203-nit white (signal 0.75).
		const [whiteHlg] = toneMapHdrSignalToLinearBt709(0.75, 0.75, 0.75, 'hlg', 'bt2020');
		const [peakHlg] = toneMapHdrSignalToLinearBt709(1.0, 1.0, 1.0, 'hlg', 'bt2020');
		expect(peakHlg).toBeGreaterThan(whiteHlg + 0.08);
	});

	it('tone-maps 10-bit I420P10 limited-range BT.2020 HLG and PQ planes accurately', () => {
		// 4x2 frame: neutral 75% HLG (Y10 = 64 + 0.75 * 876 = 721, U10 = 512, V10 = 512).
		const yPlane = new Uint16Array(8).fill(721);
		const uPlane = new Uint16Array(2).fill(512);
		const vPlane = new Uint16Array(2).fill(512);
		const rgba = toneMapHdrYuvPlanesToRgba({
			yPlane,
			yStride: 4,
			uPlane,
			uStride: 2,
			vPlane,
			vStride: 2,
			width: 4,
			height: 2,
			format: 'I420P10',
			colorSpace: {
				primaries: 'bt2020',
				transfer: 'hlg',
				matrix: 'bt2020-ncl',
				fullRange: false
			},
			transfer: 'hlg'
		});
		expect(rgba[0]).toBe(rgba[1]);
		expect(rgba[1]).toBe(rgba[2]);
		expect(rgba[3]).toBe(255);
		expect(rgba[0]).toBeGreaterThanOrEqual(238);
		expect(rgba[0]).toBeLessThanOrEqual(242);
	});
});

describe('instant export never copies HDR pictures into SDR', () => {
	it('blocks instant packet copy when a source clip is HLG or PQ HDR', () => {
		const media: MediaMetadata = {
			id: 'hdr-1',
			storageType: 'workspace',
			fileName: 'iphone-hdr.mov',
			fileSize: 1_000_000,
			mimeType: 'video/mp4',
			duration: 2,
			width: 1920,
			height: 1080,
			fps: 30,
			codec: 'hevc',
			color: {
				primaries: 'bt2020',
				transfer: 'hlg',
				matrix: 'bt2020-ncl',
				fullRange: false,
				hdr: 'hlg'
			},
			bitrate: 4_000_000,
			tags: ['video']
		};
		const project: Project = {
			id: 'p1',
			name: 'HDR Test',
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

		for (const transfer of ['hlg', 'pq'] as const) {
			const sources = new Map<string, InstantSourceInfo>([
				[
					'hdr-1',
					{
						mediaId: 'hdr-1',
						duration: 2,
						video: {
							trackIndex: 0,
							codec: 'hevc',
							codedWidth: 1920,
							codedHeight: 1080,
							rotation: 0,
							fps: 30,
							colorKey: JSON.stringify({
								primaries: 'bt2020',
								transfer,
								matrix: 'bt2020-ncl',
								fullRange: false
							}),
							configKey: 'hevc|00',
							keyframes: [0],
							closedCuts: null,
							duration: 2
						},
						audio: null
					}
				]
			]);

			const plan = planInstantExport({
				project,
				media: [media],
				sources,
				settings: { format: 'mp4', codec: 'hevc' }
			});

			expect(plan.kind).toBe('render');
			expect(plan.blockers.some((b) => b.code === 'hdr-source')).toBe(true);
		}
	});
});
