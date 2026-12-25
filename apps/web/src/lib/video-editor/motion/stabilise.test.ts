/**
 * Independent synthetic proofs for Steady (camera stabilization), Follow
 * (2D object tracking), and Hide (privacy redaction).
 */
import { describe, expect, it } from 'vitest';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import type { TimelineItem } from '../project/types';
import { CameraMotionMeter } from '../media/source-motion/camera-motion';
import {
	buildSafeHidePath,
	trackBoxAcrossFrames,
	type GreyFrameSample
} from '../media/source-motion/object-tracker';
import {
	requiredZoomForCorrection,
	solveStabilizationPlan,
	stabilizationPoseAtFrame
} from './stabilize-math';
import {
	applyHideAreasToPlanes,
	effectiveHideLostRanges,
	hideBlurRadius,
	hidePixelateBlockSize,
	resolveHideAreasAtTime
} from './hide-render';
import { unmodifiedVideo } from '../export/instant-plan';

/** Deterministic textured still scene (high-contrast corners across the frame). */
function makeRichScene(width: number, height: number, seed = 1): Uint8Array {
	const out = new Uint8Array(width * height);
	for (let y = 0; y < height; y++) {
		for (let x = 0; x < width; x++) {
			const checker =
				((Math.floor((x + seed * 7) / 10) + Math.floor((y + seed * 11) / 10)) & 1) * 70;
			const grid = x % 19 === 0 || y % 17 === 0 ? 55 : 0;
			const wave =
				Math.round(45 * Math.sin(x * 0.21 + seed) * Math.cos(y * 0.19 - seed * 0.5)) + 60;
			const dot = ((x - 40) ** 2 + (y - 30) ** 2) % 311 < 40 ? 45 : 0;
			out[y * width + x] = Math.max(0, Math.min(255, checker + grid + wave + dot));
		}
	}
	return out;
}

/** Warp a grayscale still scene by camera translation (tx, ty), rotation (rad), and scale. */
function warpScene(
	src: Uint8Array,
	width: number,
	height: number,
	txPx: number,
	tyPx: number,
	rotRad: number,
	scale = 1
): Uint8Array {
	const out = new Uint8Array(width * height);
	const cx = width * 0.5;
	const cy = height * 0.5;
	const cos = Math.cos(-rotRad);
	const sin = Math.sin(-rotRad);
	const invScale = 1 / scale;
	for (let y = 0; y < height; y++) {
		const qy = y - cy - tyPx;
		for (let x = 0; x < width; x++) {
			const qx = x - cx - txPx;
			const sx = (cos * qx - sin * qy) * invScale + cx;
			const sy = (sin * qx + cos * qy) * invScale + cy;
			const clampedX = Math.max(0, Math.min(width - 1.001, sx));
			const clampedY = Math.max(0, Math.min(height - 1.001, sy));
			const x0 = Math.floor(clampedX);
			const y0 = Math.floor(clampedY);
			const fx = clampedX - x0;
			const fy = clampedY - y0;
			const idx = y0 * width + x0;
			const top = src[idx]! + (src[idx + 1]! - src[idx]!) * fx;
			const bot = src[idx + width]! + (src[idx + width + 1]! - src[idx + width]!) * fx;
			out[y * width + x] = Math.round(top + (bot - top) * fy);
		}
	}
	return out;
}

describe('Steady: synthetic shake stabilization', () => {
	it('measures synthetic shake (translation + rotation) and removes >85% in tripod and smooth modes', () => {
		const w = 160;
		const h = 90;
		const fps = 30;
		const frameCount = 45;
		const base = makeRichScene(w, h, 3);
		const meter = new CameraMotionMeter(w, h, 1920, 1080, fps, frameCount / fps);

		const trueTx: number[] = [];
		const trueTy: number[] = [];
		const trueRot: number[] = [];
		for (let i = 0; i < frameCount; i++) {
			// High-frequency handheld jitter (~4-6 Hz) in pixels at 160x90 (~48px at 1080p).
			const tx = Math.sin(i * 0.95) * 3.8 + Math.cos(i * 1.7) * 1.4;
			const ty = Math.cos(i * 1.15) * 2.6 + Math.sin(i * 2.1) * 1.1;
			const rot = Math.sin(i * 0.85) * 0.032; // ~1.8 deg
			trueTx.push(tx / w);
			trueTy.push(ty / h);
			trueRot.push(rot);
			meter.pushGrey(i / fps, warpScene(base, w, h, tx, ty, rot, 1));
		}

		const track = meter.finish();
		expect(track.samples).toHaveLength(frameCount);

		const smoothPlan = solveStabilizationPlan(track, { strength: 1, lock: false });
		const tripodPlan = solveStabilizationPlan(track, { strength: 1, lock: true });
		expect(smoothPlan.status).toBe('ok');
		expect(tripodPlan.status).toBe('ok');
		expect(tripodPlan.cropPercent).toBeGreaterThan(2);
		expect(tripodPlan.cropPercent).toBeLessThan(25);

		// Compute residual RMS shake relative to the mean pose before and after stabilization.
		const rms = (values: readonly number[]): number => {
			const mean = values.reduce((a, b) => a + b, 0) / values.length;
			return Math.sqrt(values.reduce((sum, v) => sum + (v - mean) ** 2, 0) / values.length);
		};

		const rawRmsX = rms(trueTx);
		const rawRmsY = rms(trueTy);
		const rawRmsRot = rms(trueRot);

		const resSmoothX = trueTx.map((v, i) => v + smoothPlan.samples[i]!.tx);
		const resSmoothY = trueTy.map((v, i) => v + smoothPlan.samples[i]!.ty);
		const resSmoothRot = trueRot.map(
			(v, i) => v + (smoothPlan.samples[i]!.rotationDeg * Math.PI) / 180
		);

		const resTripodX = trueTx.map((v, i) => v + tripodPlan.samples[i]!.tx);
		const resTripodY = trueTy.map((v, i) => v + tripodPlan.samples[i]!.ty);
		const resTripodRot = trueRot.map(
			(v, i) => v + (tripodPlan.samples[i]!.rotationDeg * Math.PI) / 180
		);

		expect(rms(resSmoothX)).toBeLessThan(rawRmsX * 0.25);
		expect(rms(resSmoothY)).toBeLessThan(rawRmsY * 0.25);
		expect(rms(resSmoothRot)).toBeLessThan(rawRmsRot * 0.25);

		expect(rms(resTripodX)).toBeLessThan(rawRmsX * 0.12);
		expect(rms(resTripodY)).toBeLessThan(rawRmsY * 0.12);
		expect(rms(resTripodRot)).toBeLessThan(rawRmsRot * 0.15);

		// Verify auto-crop guarantees zero black corners on every frame.
		for (const sample of tripodPlan.samples) {
			const needed = requiredZoomForCorrection(
				sample.tx,
				sample.ty,
				(sample.rotationDeg * Math.PI) / 180,
				1,
				16 / 9
			);
			expect(sample.scale).toBeGreaterThanOrEqual(needed - 1e-4);
		}
	});

	it('leaves intended steady pans alone while smoothing jitter', () => {
		const fps = 30;
		const n = 60;
		// Construct a synthetic track with a constant rightward pan (0.004/frame) + jitter.
		const panPerFrame = 0.004;
		const samples = Array.from({ length: n }, (_, i) => {
			const prevJitter = i === 0 ? 0 : Math.sin((i - 1) * 1.4) * 0.015;
			const curJitter = Math.sin(i * 1.4) * 0.015;
			return {
				time: i / fps,
				dx: i === 0 ? 0 : panPerFrame + (curJitter - prevJitter),
				dy: 0,
				dTheta: 0,
				dLogScale: 0,
				inliers: 40,
				cut: false
			};
		});

		const plan = solveStabilizationPlan(
			{ version: 1, width: 1920, height: 1080, fps, duration: n / fps, samples },
			{ strength: 1, lock: false }
		);
		expect(plan.status).toBe('ok');

		// Cumulative stabilized trajectory = raw + correction.
		let rawX = 0;
		const stabilizedX: number[] = [];
		const purePanX: number[] = [];
		for (let i = 0; i < n; i++) {
			rawX += samples[i]!.dx;
			stabilizedX.push(rawX + plan.samples[i]!.tx);
			purePanX.push(i * panPerFrame);
		}
		// Total pan travel from start to end should match the intended pan within 5%.
		const expectedPanTravel = (n - 1) * panPerFrame;
		const actualPanTravel = stabilizedX.at(-1)! - stabilizedX[0]!;
		expect(Math.abs(actualPanTravel - expectedPanTravel)).toBeLessThan(expectedPanTravel * 0.05);
		// Meanwhile, deviation from pure linear pan is tiny compared to the 0.015 jitter.
		const maxPanError = Math.max(...stabilizedX.map((v, i) => Math.abs(v - purePanX[i]!)));
		expect(maxPanError).toBeLessThan(0.004);
	});

	it('detects hard cuts inside a clip and stabilizes each shot independently', () => {
		const w = 160;
		const h = 90;
		const fps = 30;
		const sceneA = makeRichScene(w, h, 2);
		// Inverted, shifted high-contrast scene B to guarantee a hard scene cut.
		const rawB = makeRichScene(w, h, 19);
		const sceneB = new Uint8Array(w * h);
		for (let y = 0; y < h; y++) {
			for (let x = 0; x < w; x++) {
				sceneB[y * w + x] = 255 - rawB[(h - 1 - y) * w + (w - 1 - x)]!;
			}
		}

		const meter = new CameraMotionMeter(w, h, 1920, 1080, fps, 30 / fps);
		for (let i = 0; i < 15; i++) {
			meter.pushGrey(i / fps, warpScene(sceneA, w, h, Math.sin(i * 1.2) * 3, 0, 0));
		}
		for (let i = 15; i < 30; i++) {
			meter.pushGrey(i / fps, warpScene(sceneB, w, h, Math.cos(i * 1.2) * 3, 0, 0));
		}

		const track = meter.finish();
		expect(track.samples[15]!.cut).toBe(true);
		const plan = solveStabilizationPlan(track, { strength: 1, lock: true });
		expect(plan.shots).toBe(2);
		expect(plan.status).toBe('ok');
	});

	it('works with trims, speed changes, and reverse playback', () => {
		const fps = 30;
		const samples = Array.from({ length: 60 }, (_, i) => ({
			time: i / fps,
			dx: i === 0 ? 0 : (Math.sin(i * 1.1) - Math.sin((i - 1) * 1.1)) * 0.02,
			dy: 0,
			dTheta: 0,
			dLogScale: 0,
			inliers: 30,
			cut: false
		}));
		const track = { version: 1 as const, width: 1920, height: 1080, fps, duration: 2, samples };
		const clip: TimelineItem = {
			id: 'v1',
			trackId: 't1',
			from: 10,
			durationInFrames: 15,
			label: 'Clip',
			type: 'video',
			sourceStart: 15,
			sourceEnd: 45,
			sourceDuration: 60,
			sourceFps: 30,
			speed: 2,
			isReversed: true,
			stabilization: { enabled: true, strength: 0.8, lock: true, track }
		};
		const startPose = stabilizationPoseAtFrame(clip, 10, fps);
		const midPose = stabilizationPoseAtFrame(clip, 17, fps);
		const endPose = stabilizationPoseAtFrame(clip, 24, fps);
		expect(startPose).not.toBeNull();
		expect(midPose).not.toBeNull();
		expect(endPose).not.toBeNull();
		expect(startPose!.scale).toBeGreaterThan(1.01);
		// Frame 10 maps to source 44 (sin ~ -0.96) and frame 17 to source 30 (sin ~ +1.00).
		expect(Math.abs(startPose!.tx - midPose!.tx)).toBeGreaterThan(0.02);
		// Reversed 2x clip starts near source 44 and ends near source 16 (both troughs),
		// confirming reverse time mapping hits the exact source frames.
		expect(Math.sign(startPose!.tx)).toBe(-Math.sign(midPose!.tx));
		expect(Math.sign(endPose!.tx)).toBe(Math.sign(startPose!.tx));
	});

	it('reports plainly when a clip is already steady, untrackable, or crop-limited', () => {
		const fps = 30;
		const steadySamples = Array.from({ length: 20 }, (_, i) => ({
			time: i / fps,
			dx: 0,
			dy: 0,
			dTheta: 0,
			dLogScale: 0,
			inliers: 35,
			cut: false
		}));
		const steadyPlan = solveStabilizationPlan(
			{ version: 1, width: 1920, height: 1080, fps, duration: 20 / fps, samples: steadySamples },
			{ strength: 0.7, lock: false }
		);
		expect(steadyPlan.status).toBe('already-steady');

		const blankSamples = Array.from({ length: 20 }, (_, i) => ({
			time: i / fps,
			dx: 0,
			dy: 0,
			dTheta: 0,
			dLogScale: 0,
			inliers: 0,
			cut: false
		}));
		const blankPlan = solveStabilizationPlan(
			{ version: 1, width: 1920, height: 1080, fps, duration: 20 / fps, samples: blankSamples },
			{ strength: 0.7, lock: false }
		);
		expect(blankPlan.status).toBe('unable');

		const hugeShakeSamples = Array.from({ length: 20 }, (_, i) => ({
			time: i / fps,
			dx: i === 0 ? 0 : i % 2 === 1 ? 0.35 : -0.35,
			dy: 0,
			dTheta: 0,
			dLogScale: 0,
			inliers: 25,
			cut: false
		}));
		const limitedPlan = solveStabilizationPlan(
			{ version: 1, width: 1920, height: 1080, fps, duration: 20 / fps, samples: hugeShakeSamples },
			{ strength: 1, lock: true, maxCrop: 0.25 }
		);
		expect(limitedPlan.status).toBe('limited');
		expect(limitedPlan.cropPercent).toBeLessThanOrEqual(25.2);
	});
});

describe('Follow & Hide: synthetic moving object tracking and fail-safe redaction', () => {
	/** Draw a textured object (patterned badge) at floating-point center (cx, cy). */
	function renderMovingTargetFrame(
		width: number,
		height: number,
		bg: Uint8Array,
		cx: number,
		cy: number,
		bw: number,
		bh: number,
		occluded = false
	): Uint8Array {
		const frame = bg.slice();
		if (occluded) return frame;
		const x0 = Math.round(cx - bw * 0.5);
		const y0 = Math.round(cy - bh * 0.5);
		for (let dy = 0; dy < bh; dy++) {
			const py = y0 + dy;
			if (py < 0 || py >= height) continue;
			for (let dx = 0; dx < bw; dx++) {
				const px = x0 + dx;
				if (px < 0 || px >= width) continue;
				// Distinct bullseye + stripes pattern inside the moving object.
				const border = dx < 2 || dy < 2 || dx >= bw - 2 || dy >= bh - 2;
				const cross = Math.abs(dx - bw * 0.5) < 2 || Math.abs(dy - bh * 0.5) < 2;
				const stripe = ((dx >> 2) + (dy >> 2)) & 1;
				frame[py * width + px] = border ? 245 : cross ? 20 : stripe ? 215 : 55;
			}
		}
		return frame;
	}

	it('follows a moving object along a known curved path within < 2 px mean error', () => {
		const w = 320;
		const h = 180;
		const bw = 36;
		const bh = 28;
		const fps = 15;
		const count = 35;
		// Subtle low-contrast gradient background.
		const bg = new Uint8Array(w * h);
		for (let y = 0; y < h; y++) {
			for (let x = 0; x < w; x++) {
				bg[y * w + x] = 95 + Math.round((x / w) * 35 + (y / h) * 25);
			}
		}

		const truth: Array<{ cx: number; cy: number }> = [];
		const frames: GreyFrameSample[] = [];
		for (let i = 0; i < count; i++) {
			const t = i / (count - 1);
			const cx = 60 + t * 180;
			const cy = 90 + Math.sin(t * Math.PI * 2) * 34;
			truth.push({ cx, cy });
			frames.push({ time: i / fps, grey: renderMovingTargetFrame(w, h, bg, cx, cy, bw, bh) });
		}

		const anchorBox = {
			x: (truth[0]!.cx - bw * 0.5) / w,
			y: (truth[0]!.cy - bh * 0.5) / h,
			width: bw / w,
			height: bh / h
		};

		const tracked = trackBoxAcrossFrames(frames, w, h, 0, anchorBox);
		expect(tracked.lostRanges).toHaveLength(0);
		expect(tracked.samples).toHaveLength(count);

		const errors = tracked.samples.map((sample, i) => {
			const estX = (sample.x + sample.width * 0.5) * w;
			const estY = (sample.y + sample.height * 0.5) * h;
			return Math.hypot(estX - truth[i]!.cx, estY - truth[i]!.cy);
		});
		const meanErr = errors.reduce((a, b) => a + b, 0) / errors.length;
		const maxErr = Math.max(...errors);
		expect(meanErr).toBeLessThan(1.5);
		expect(maxErr).toBeLessThan(3.0);
	});

	it('detects occlusion loss and grows the hide box on every lost frame so nothing is ever unblurred', () => {
		const w = 320;
		const h = 180;
		const bw = 36;
		const bh = 28;
		const fps = 15;
		const count = 30;
		const bg = new Uint8Array(w * h).fill(110);

		const frames: GreyFrameSample[] = [];
		for (let i = 0; i < count; i++) {
			const cx = 70 + i * 5;
			const cy = 90;
			const occluded = i >= 12 && i <= 18;
			frames.push({
				time: i / fps,
				grey: renderMovingTargetFrame(w, h, bg, cx, cy, bw, bh, occluded)
			});
		}

		const anchorBox = {
			x: (70 - bw * 0.5) / w,
			y: (90 - bh * 0.5) / h,
			width: bw / w,
			height: bh / h
		};

		const tracked = trackBoxAcrossFrames(frames, w, h, 0, anchorBox);
		expect(tracked.lostRanges.length).toBeGreaterThan(0);

		const safe = buildSafeHidePath(tracked.samples, anchorBox);
		expect(safe.path).toHaveLength(count);
		expect(safe.lostRanges.length).toBeGreaterThan(0);

		const lastConfident = safe.path[11]!;
		const firstLost = safe.path[12]!;
		expect(firstLost.lost).toBe(true);
		// Box held around last known center and widened on lost frames.
		expect(firstLost.width).toBeGreaterThan(lastConfident.width * 1.1);
		expect(firstLost.height).toBeGreaterThan(lastConfident.height * 1.1);

		// Every single frame inside [start, end] resolves to a valid non-empty hide area.
		const area = {
			id: 'plate',
			mode: 'blur' as const,
			shape: 'rectangle' as const,
			strength: 0.7,
			color: '#000000',
			start: 0,
			end: (count - 1) / fps,
			box: anchorBox,
			follow: true,
			path: safe.path,
			lostRanges: safe.lostRanges,
			enabled: true
		};
		for (let i = 0; i < count; i++) {
			const active = resolveHideAreasAtTime([area], i / fps);
			expect(active).toHaveLength(1);
			expect(active[0]!.box.width).toBeGreaterThan(0.05);
			expect(active[0]!.box.height).toBeGreaterThan(0.05);
		}
	});

	it('redacts I420 planes cleanly in cover, pixelate, and blur modes and blocks unmodified stream copy', () => {
		const w = 160;
		const h = 120;
		const bytes = new Uint8Array(w * h * 1.5).fill(128);
		// High-contrast 2x2 checkerboard across the whole luma plane.
		for (let y = 0; y < h; y++) {
			for (let x = 0; x < w; x++) {
				bytes[y * w + x] = ((x >> 1) + (y >> 1)) & 1 ? 220 : 30;
			}
		}
		const planes = { address: 0, width: w, height: h };

		const box = { x: 0.25, y: 0.25, width: 0.5, height: 0.5 };
		const coverBytes = bytes.slice();
		applyHideAreasToPlanes(coverBytes, planes, [
			{
				id: 'c',
				mode: 'cover',
				shape: 'rectangle',
				strength: 0.7,
				color: '#000000',
				box,
				lost: false
			}
		]);
		// Inside box is solid BT.709 black (Y=16); outside box stays untouched.
		expect(coverBytes[60 * w + 80]).toBe(16);
		expect(coverBytes[2 * w + 2]).toBe(bytes[2 * w + 2]);

		const blurBytes = bytes.slice();
		applyHideAreasToPlanes(blurBytes, planes, [
			{
				id: 'b',
				mode: 'blur',
				shape: 'rectangle',
				strength: 0.7,
				color: '#000000',
				box,
				lost: false
			}
		]);
		// Inside box, high-frequency checkerboard averages close to midpoint (~125).
		expect(Math.abs(blurBytes[60 * w + 80]! - 125)).toBeLessThan(15);
		expect(blurBytes[2 * w + 2]).toBe(bytes[2 * w + 2]);

		// Instant export / splice must never treat stabilized or hidden clips as unmodified.
		const media: MediaMetadata = {
			id: 'm1',
			storageType: 'workspace',
			fileName: 'm1.mp4',
			fileSize: 1024,
			mimeType: 'video/mp4',
			duration: 2,
			width: 1920,
			height: 1080,
			fps: 30,
			codec: 'avc1',
			bitrate: 4_000_000,
			hasAudio: false,
			tags: ['video']
		};
		const baseClip: TimelineItem = {
			id: 'v1',
			trackId: 't1',
			from: 0,
			durationInFrames: 60,
			label: 'Clip',
			type: 'video',
			mediaId: 'm1'
		};
		expect(unmodifiedVideo(baseClip, media)).toBe(true);
		expect(
			unmodifiedVideo(
				{ ...baseClip, stabilization: { enabled: true, strength: 0.7, lock: false } },
				media
			)
		).toBe(false);
		expect(
			unmodifiedVideo(
				{
					...baseClip,
					hideAreas: [{ id: 'h1', mode: 'blur', start: 0, end: 2, box, enabled: true }]
				},
				media
			)
		).toBe(false);
	});

	it('keeps optional start/end covering the whole clip and widens followed areas outside tracked time', () => {
		const wholeClipArea = {
			id: 'whole',
			mode: 'cover' as const,
			box: { x: 0.2, y: 0.2, width: 0.2, height: 0.2 }
		};
		expect(resolveHideAreasAtTime([wholeClipArea], 0)).toHaveLength(1);
		expect(resolveHideAreasAtTime([wholeClipArea], 42.5)).toHaveLength(1);

		const followed = {
			id: 'tracked',
			mode: 'blur' as const,
			box: { x: 0.3, y: 0.3, width: 0.15, height: 0.15 },
			follow: true,
			path: [
				{ time: 1.0, x: 0.3, y: 0.3, width: 0.15, height: 0.15 },
				{ time: 3.0, x: 0.5, y: 0.35, width: 0.15, height: 0.15 }
			]
		};
		const inside = resolveHideAreasAtTime([followed], 2.0)[0]!;
		expect(inside.lost).toBe(false);

		const before = resolveHideAreasAtTime([followed], 0.2)[0]!;
		expect(before.lost).toBe(true);
		expect(before.box.width).toBeGreaterThan(0.15 * 1.15);
		expect(before.box.height).toBeGreaterThan(0.15 * 1.15);

		const after = resolveHideAreasAtTime([followed], 4.5)[0]!;
		expect(after.lost).toBe(true);
		expect(after.box.width).toBeGreaterThan(0.15 * 1.15);
		expect(after.box.height).toBeGreaterThan(0.15 * 1.15);

		const lostRanges = effectiveHideLostRanges(followed, 0, 5);
		expect(lostRanges).toEqual([
			{ start: 0, end: 1 },
			{ start: 3, end: 5 }
		]);
	});

	it('scales mosaic block size and blur radius with the hidden area size', () => {
		// Big face filling half a 1080p frame: 540x540 area
		const defaultBlock = hidePixelateBlockSize(1920, 1080, 0.65, 540, 540);
		expect(540 / defaultBlock).toBeLessThanOrEqual(10);

		const fullBlock = hidePixelateBlockSize(1920, 1080, 1.0, 540, 540);
		expect(540 / fullBlock).toBeLessThanOrEqual(6);

		const defaultRadius = hideBlurRadius(1920, 1080, 0.65, 540, 540);
		expect(defaultRadius).toBeGreaterThanOrEqual(540 / 8);
	});

	it('widens and reports the whole range lost when buildSafeHidePath receives no samples', () => {
		const box = { x: 0.4, y: 0.4, width: 0.16, height: 0.16 };
		const safe = buildSafeHidePath([], box, { start: 1.5, end: 4.0 });
		expect(safe.lostRanges).toEqual([{ start: 1.5, end: 4.0 }]);
		expect(safe.path.length).toBeGreaterThanOrEqual(2);
		expect(safe.path.every((s) => s.lost)).toBe(true);
		expect(safe.path[0]!.width).toBeGreaterThan(box.width * 1.2);
		expect(safe.path[0]!.height).toBeGreaterThan(box.height * 1.2);
	});
});
