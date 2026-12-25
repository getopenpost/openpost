import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { TimelineItem, TimelineTrack } from '../project/types';
import {
	analyzeFramesLinear,
	applyColorWheelsPrimariesRgb,
	autoColorFromFrames,
	linearToSrgb,
	matchFramesLinear,
	srgbToLinear,
	whiteBalanceFromLinearPick,
	type FramePixels
} from './color-match';
import {
	autoBalanceClipsColor,
	groupClipsBySource,
	matchCameraGroupColors,
	matchClipsColor
} from './color-match-action';
import { colorMatchCommands } from '../commands/color-match-commands';
import { editorCommands } from '../commands/registry';
import { commandHistory } from '../timeline/commands/command-store.svelte';
import { timelineStore } from '../timeline/stores/timeline-store.svelte';
import { groupOf, switchCamera } from '../multicam/multicam-actions';
import { sequenceStore } from '../sequences/sequence-store.svelte';
import type { ItemEffect } from './types';

/**
 * 24-patch Macbeth-style linear RGB chart: 6 neutral grays, 2 skin tones,
 * and 16 chromatic patches.
 */
const CHART_LINEAR_PATCHES: ReadonlyArray<readonly [number, number, number]> = [
	// 6 neutral grays (dark to bright, unclipped)
	[0.03, 0.03, 0.03],
	[0.08, 0.08, 0.08],
	[0.18, 0.18, 0.18],
	[0.32, 0.32, 0.32],
	[0.5, 0.5, 0.5],
	[0.68, 0.68, 0.68],
	// 2 skin tones (dark and light skin in linear Rec.709)
	[0.19, 0.09, 0.055],
	[0.44, 0.27, 0.19],
	// 16 chromatic patches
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
	[0.04, 0.24, 0.36]
];

function renderChartFrame(options: {
	exposureEv?: number;
	wbGains?: readonly [number, number, number];
	contrastGamma?: number;
	saturation?: number;
	addClippedBorder?: boolean;
}): FramePixels {
	const cols = 6;
	const rows = 4;
	const patchSize = 16;
	const width = cols * patchSize;
	const chartHeight = rows * patchSize;
	const extraHeight = options.addClippedBorder ? 24 : 0;
	const height = chartHeight + extraHeight;
	const data = new Uint8ClampedArray(width * height * 4);
	const expGain = Math.pow(2, options.exposureEv ?? 0);
	const [gR, gG, gB] = options.wbGains ?? [1, 1, 1];
	const gamma = options.contrastGamma ?? 1;
	const sat = options.saturation ?? 1;

	for (let py = 0; py < rows; py++) {
		for (let px = 0; px < cols; px++) {
			const [baseR, baseG, baseB] = CHART_LINEAR_PATCHES[py * cols + px]!;
			const y0 = 0.2126 * baseR + 0.7152 * baseG + 0.0722 * baseB;
			let lr = Math.max(0, y0 + (baseR - y0) * sat);
			let lg = Math.max(0, y0 + (baseG - y0) * sat);
			let lb = Math.max(0, y0 + (baseB - y0) * sat);
			if (gamma !== 1) {
				lr = Math.pow(Math.max(1e-6, lr / 0.18), gamma) * 0.18;
				lg = Math.pow(Math.max(1e-6, lg / 0.18), gamma) * 0.18;
				lb = Math.pow(Math.max(1e-6, lb / 0.18), gamma) * 0.18;
			}
			lr *= expGain * gR;
			lg *= expGain * gG;
			lb *= expGain * gB;

			const r8 = Math.round(linearToSrgb(lr) * 255);
			const g8 = Math.round(linearToSrgb(lg) * 255);
			const b8 = Math.round(linearToSrgb(lb) * 255);

			for (let dy = 0; dy < patchSize; dy++) {
				for (let dx = 0; dx < patchSize; dx++) {
					const x = px * patchSize + dx;
					const y = py * patchSize + dy;
					const offset = (y * width + x) * 4;
					data[offset] = r8;
					data[offset + 1] = g8;
					data[offset + 2] = b8;
					data[offset + 3] = 255;
				}
			}
		}
	}

	if (options.addClippedBorder) {
		// Append blown-out white (255) and crushed black (0) bands beside the 24 patches.
		for (let y = chartHeight; y < chartHeight + 16; y++) {
			for (let x = 0; x < width; x++) {
				const offset = (y * width + x) * 4;
				data[offset] = 255;
				data[offset + 1] = 255;
				data[offset + 2] = 255;
				data[offset + 3] = 255;
			}
		}
		for (let y = chartHeight + 16; y < height; y++) {
			for (let x = 0; x < width; x++) {
				const offset = (y * width + x) * 4;
				data[offset] = 0;
				data[offset + 1] = 0;
				data[offset + 2] = 0;
				data[offset + 3] = 255;
			}
		}
	}

	return { data, width, height };
}

function meanAbsPatchError(
	sourceFrame: FramePixels,
	referenceFrame: FramePixels,
	adjustment: ReturnType<typeof matchFramesLinear> | null
): number {
	const count = sourceFrame.width * sourceFrame.height;
	let sum = 0;
	for (let i = 0; i < count; i++) {
		const o = i * 4;
		const sr = sourceFrame.data[o]! / 255;
		const sg = sourceFrame.data[o + 1]! / 255;
		const sb = sourceFrame.data[o + 2]! / 255;
		const [mr, mg, mb] = adjustment
			? applyColorWheelsPrimariesRgb(sr, sg, sb, adjustment)
			: [sr, sg, sb];
		const rr = referenceFrame.data[o]! / 255;
		const rg = referenceFrame.data[o + 1]! / 255;
		const rb = referenceFrame.data[o + 2]! / 255;
		sum += (Math.abs(mr - rr) + Math.abs(mg - rg) + Math.abs(mb - rb)) / 3;
	}
	return sum / count;
}

describe('linear colour matching math', () => {
	it('recovers a colour chart shifted by known exposure and warm white balance', () => {
		const reference = renderChartFrame({});
		const cameraB = renderChartFrame({
			exposureEv: -0.8,
			wbGains: [1.22, 1.0, 0.78]
		});

		const errorBefore = meanAbsPatchError(cameraB, reference, null);
		const adjustment = matchFramesLinear([cameraB], [reference]);
		const errorAfter = meanAbsPatchError(cameraB, reference, adjustment);

		expect(adjustment.exposure).toBeGreaterThan(0.25);
		expect(adjustment.temperature).toBeLessThan(-15);
		expect(errorBefore).toBeGreaterThan(0.08);
		expect(errorAfter).toBeLessThan(0.025);
	});

	it('recovers a colour chart shifted by positive exposure and green-cool tint', () => {
		const reference = renderChartFrame({});
		const cameraC = renderChartFrame({
			exposureEv: 0.55,
			wbGains: [0.88, 1.12, 1.08]
		});

		const errorBefore = meanAbsPatchError(cameraC, reference, null);
		const adjustment = matchFramesLinear([cameraC], [reference]);
		const errorAfter = meanAbsPatchError(cameraC, reference, adjustment);

		expect(adjustment.exposure).toBeLessThan(-0.15);
		expect(adjustment.tint).toBeGreaterThan(10);
		expect(errorBefore).toBeGreaterThan(0.06);
		expect(errorAfter).toBeLessThan(0.025);
	});

	it('recovers combined exposure, white balance, contrast and saturation shifts', () => {
		const reference = renderChartFrame({});
		const flatCamera = renderChartFrame({
			exposureEv: -0.5,
			wbGains: [1.15, 0.98, 0.85],
			contrastGamma: 0.78,
			saturation: 0.7
		});

		const errorBefore = meanAbsPatchError(flatCamera, reference, null);
		const adjustment = matchFramesLinear([flatCamera], [reference]);
		const errorAfter = meanAbsPatchError(flatCamera, reference, adjustment);

		expect(adjustment.contrast).toBeGreaterThan(1.05);
		expect(adjustment.saturation).toBeGreaterThan(10);
		expect(errorAfter).toBeLessThan(errorBefore * 0.45);
		expect(errorAfter).toBeLessThan(0.035);
	});

	it('keeps a person natural when the other camera films brighter clothes', () => {
		const wall = [150, 148, 144] as const;
		const skin = [196, 150, 122] as const;
		const frame = (shirt: readonly [number, number, number]): FramePixels => {
			const [width, height] = [100, 60];
			const data = new Uint8ClampedArray(width * height * 4);
			for (let y = 0; y < height; y++)
				for (let x = 0; x < width; x++) {
					const person = x >= 20 && x < 70;
					const [r, g, b] = !person ? wall : y < 20 ? skin : shirt;
					data.set([r, g, b, 255], (y * width + x) * 4);
				}
			return { data, width, height };
		};
		const adjustment = matchFramesLinear([frame([120, 118, 116])], [frame([200, 20, 30])]);
		const [r, g, b] = applyColorWheelsPrimariesRgb(
			skin[0] / 255,
			skin[1] / 255,
			skin[2] / 255,
			adjustment
		);
		// The two cameras are set the same, so the skin may move only a little.
		expect(Math.abs(r - skin[0] / 255)).toBeLessThan(0.12);
		expect(Math.abs(g - skin[1] / 255)).toBeLessThan(0.12);
		expect(Math.abs(b - skin[2] / 255)).toBeLessThan(0.12);
	});

	it('ignores clipped highlights and crushed blacks while preferring clear neutral and skin regions', () => {
		const reference = renderChartFrame({});
		const clippedSource = renderChartFrame({
			exposureEv: -0.6,
			wbGains: [1.2, 1.0, 0.82],
			addClippedBorder: true
		});
		const cleanSource = renderChartFrame({
			exposureEv: -0.6,
			wbGains: [1.2, 1.0, 0.82]
		});

		const stats = analyzeFramesLinear([clippedSource]);
		expect(stats.hasNeutral).toBe(true);
		expect(stats.hasSkin).toBe(true);
		expect(stats.unclippedPixels).toBeLessThan(stats.validPixels);

		const matchClipped = matchFramesLinear([clippedSource], [reference]);
		const matchClean = matchFramesLinear([cleanSource], [reference]);

		expect(Math.abs(matchClipped.exposure - matchClean.exposure)).toBeLessThan(0.08);
		expect(Math.abs(matchClipped.temperature - matchClean.temperature)).toBeLessThan(8);
		expect(Math.abs(matchClipped.tint - matchClean.tint)).toBeLessThan(8);
	});

	it('scales smoothly with strength from 0 (identity) to 1 (full match)', () => {
		const reference = renderChartFrame({});
		const shifted = renderChartFrame({ exposureEv: -0.7, wbGains: [1.2, 1.0, 0.8] });

		const zero = matchFramesLinear([shifted], [reference], { strength: 0 });
		const half = matchFramesLinear([shifted], [reference], { strength: 0.5 });
		const full = matchFramesLinear([shifted], [reference], { strength: 1 });

		expect(zero).toEqual({
			temperature: 0,
			tint: 0,
			exposure: 0,
			contrast: 1,
			pivot: 0.5,
			saturation: 0
		});
		expect(half.exposure).toBeCloseTo(full.exposure * 0.5, 2);
		expect(half.temperature).toBeCloseTo(full.temperature * 0.5, 1);
	});

	it('auto-balances an underexposed warm chart and neutralizes white balance picks', () => {
		const underexposedWarm = renderChartFrame({
			exposureEv: -0.9,
			wbGains: [1.22, 1.0, 0.78]
		});
		const auto = autoColorFromFrames([underexposedWarm]);
		expect(auto.exposure).toBeGreaterThan(0.2);
		expect(auto.temperature).toBeLessThan(-10);

		// Verify linear sRGB roundtrip and picker neutralization.
		expect(linearToSrgb(srgbToLinear(0.5))).toBeCloseTo(0.5, 6);
		expect(whiteBalanceFromLinearPick({ r: 0.6, g: 0.5, b: 0.4 }, 0, 0)).toEqual({
			temperature: -100,
			tint: 0
		});
	});
});

describe('color.match, color.auto and multicam.matchColors timeline actions', () => {
	const track: TimelineTrack = {
		id: 'v1',
		name: 'V1',
		kind: 'video',
		height: 64,
		locked: false,
		visible: true,
		muted: false,
		solo: false,
		order: 0
	};

	function clip(id: string, mediaId: string, from: number): TimelineItem {
		return {
			id,
			type: 'video',
			trackId: track.id,
			mediaId,
			from,
			durationInFrames: 30,
			label: id
		};
	}

	beforeEach(() => {
		timelineStore.__resetForTesting();
		sequenceStore.reset();
		commandHistory.clearHistory();
		timelineStore.setAll({ tracks: [track], items: [], fps: 30 });
	});

	it('matches 60 clips from 4 cameras in one call, sampling 4 sources with one undo', async () => {
		const ref = clip('ref', 'cam-ref', 0);
		const cameras = ['cam-1', 'cam-2', 'cam-3', 'cam-4'] as const;
		const clips: TimelineItem[] = [ref];
		for (let i = 0; i < 60; i++) {
			const cam = cameras[i % 4]!;
			clips.push(clip(`clip-${i}`, cam, (i + 1) * 30));
		}
		timelineStore._setItems(clips);
		const targetIds = clips.slice(1).map((c) => c.id);
		expect(groupClipsBySource(clips.slice(1)).size).toBe(4);

		const framesByMedia = new Map<string, FramePixels>([
			['cam-ref', renderChartFrame({})],
			['cam-1', renderChartFrame({ exposureEv: -0.8, wbGains: [1.2, 1.0, 0.8] })],
			['cam-2', renderChartFrame({ exposureEv: 0.5, wbGains: [0.85, 1.05, 1.15] })],
			['cam-3', renderChartFrame({ exposureEv: -0.4, wbGains: [1.0, 1.12, 0.92] })],
			['cam-4', renderChartFrame({ exposureEv: -0.2, wbGains: [1.1, 0.95, 0.9] })]
		]);

		const sampleFrames = vi.fn(async ({ items }: { items: readonly TimelineItem[] }) => {
			const mediaId = items[0]!.mediaId!;
			return [framesByMedia.get(mediaId)!];
		});

		const result = await matchClipsColor({
			itemIds: targetIds,
			referenceItemId: ref.id,
			strength: 1,
			sampleFrames
		});

		expect(result.ok).toBe(true);
		if (!result.ok) throw new Error('expected ok');
		// 1 reference + 4 camera sources = 5 sampler calls for 60 clips.
		expect(sampleFrames).toHaveBeenCalledTimes(5);
		expect(result.groups).toHaveLength(4);
		expect(result.itemIds).toHaveLength(60);
		expect(commandHistory.undoStack).toHaveLength(1);

		// Every clip from the same camera got identical, visible gpu-color-wheels parameters.
		const cam1ClipA = timelineStore.itemById.get('clip-0')!;
		const cam1ClipB = timelineStore.itemById.get('clip-4')!;
		const wheelsA = cam1ClipA.effects?.find((e) => e.effectId === 'gpu-color-wheels');
		const wheelsB = cam1ClipB.effects?.find((e) => e.effectId === 'gpu-color-wheels');
		expect(wheelsA?.enabled).toBe(true);
		expect(wheelsA?.params).toEqual(wheelsB?.params);
		expect(Number(wheelsA?.params.exposure)).toBeGreaterThan(0.2);

		// One undo reverts all 60 clips cleanly.
		commandHistory.undo();
		for (const id of targetIds) {
			expect(timelineStore.itemById.get(id)?.effects).toBeUndefined();
		}
	});

	it('matches all angles of a multicam group and already-cut timeline pieces to the active camera in one undo step', async () => {
		const trackA: TimelineTrack = { ...track, id: 'mc-t1', name: 'Camera 1', order: 0 };
		const trackB: TimelineTrack = { ...track, id: 'mc-t2', name: 'Camera 2', order: 1 };
		const trackC: TimelineTrack = { ...track, id: 'mc-t3', name: 'Camera 3', order: 2 };
		const angle1: TimelineItem = {
			...clip('angle-1', 'cam-a', 0),
			trackId: trackA.id,
			label: 'Camera 1'
		};
		const angle2: TimelineItem = {
			...clip('angle-2', 'cam-b', 0),
			trackId: trackB.id,
			label: 'Camera 2'
		};
		const angle3: TimelineItem = {
			...clip('angle-3', 'cam-c', 0),
			trackId: trackC.id,
			label: 'Camera 3'
		};
		sequenceStore.addComposition({
			id: 'mc-1',
			name: 'Multicam',
			multicam: {
				angles: [
					{ id: 'ang-1', name: 'Camera 1', trackId: trackA.id },
					{ id: 'ang-2', name: 'Camera 2', trackId: trackB.id },
					{ id: 'ang-3', name: 'Camera 3', trackId: trackC.id }
				],
				soundId: 'ang-1'
			},
			width: 1920,
			height: 1080,
			fps: 30,
			durationInFrames: 90,
			tracks: [trackA, trackB, trackC],
			items: [angle1, angle2, angle3],
			transitions: []
		});

		const cut1: TimelineItem = {
			...clip('cut-1', 'cam-a', 0),
			multicam: { groupId: 'mc-1', angleId: 'ang-1' }
		};
		const cut2: TimelineItem = {
			...clip('cut-2', 'cam-b', 30),
			multicam: { groupId: 'mc-1', angleId: 'ang-2' }
		};
		const cut3: TimelineItem = {
			...clip('cut-3', 'cam-c', 60),
			multicam: { groupId: 'mc-1', angleId: 'ang-3' }
		};
		timelineStore._setItems([cut1, cut2, cut3]);

		const framesByMedia = new Map<string, FramePixels>([
			['cam-a', renderChartFrame({})],
			['cam-b', renderChartFrame({ exposureEv: -0.7, wbGains: [1.2, 1.0, 0.8] })],
			['cam-c', renderChartFrame({ exposureEv: 0.4, wbGains: [0.9, 1.1, 1.05] })]
		]);

		// Active camera is cut-1 (ang-1): Camera 2 & 3 angles and cuts should match Camera 1.
		const result = await matchCameraGroupColors({
			itemId: 'cut-1',
			sampleFrames: async ({ items }) => [framesByMedia.get(items[0]!.mediaId!)!]
		});

		expect(result.ok).toBe(true);
		if (!result.ok) throw new Error('expected ok');
		expect(commandHistory.undoStack).toHaveLength(1);

		const updated = sequenceStore.compositionById.get('mc-1')!;
		expect(updated.items.find((i) => i.id === 'angle-1')?.effects).toBeUndefined();
		expect(
			updated.items
				.find((i) => i.id === 'angle-2')
				?.effects?.some((e) => e.effectId === 'gpu-color-wheels')
		).toBe(true);
		expect(
			updated.items
				.find((i) => i.id === 'angle-3')
				?.effects?.some((e) => e.effectId === 'gpu-color-wheels')
		).toBe(true);

		// Already-cut timeline pieces for Cameras 2 & 3 got the same Primaries corrections.
		expect(timelineStore.itemById.get('cut-1')?.effects).toBeUndefined();
		expect(
			timelineStore.itemById.get('cut-2')?.effects?.some((e) => e.effectId === 'gpu-color-wheels')
		).toBe(true);
		expect(
			timelineStore.itemById.get('cut-3')?.effects?.some((e) => e.effectId === 'gpu-color-wheels')
		).toBe(true);

		// One undo reverts both the group's angles and all already-cut timeline pieces.
		commandHistory.undo();
		const reverted = sequenceStore.compositionById.get('mc-1')!;
		expect(reverted.items.find((i) => i.id === 'angle-2')?.effects).toBeUndefined();
		expect(reverted.items.find((i) => i.id === 'angle-3')?.effects).toBeUndefined();
		expect(timelineStore.itemById.get('cut-2')?.effects).toBeUndefined();
		expect(timelineStore.itemById.get('cut-3')?.effects).toBeUndefined();
	});

	it("changes a camera's match with the camera and keeps the piece's own effects", () => {
		const effect = (effectId: string, exposure: number): ItemEffect => ({
			type: 'gpu',
			id: `${effectId}-${exposure}`,
			enabled: true,
			effectId,
			params: { exposure }
		});
		const tracks = [1, 2].map((n) => ({ ...track, id: `mc-t${n}`, name: `Camera ${n}`, order: n }));
		sequenceStore.addComposition({
			id: 'mc-2',
			name: 'Multicam',
			multicam: {
				angles: tracks.map(({ id, name }, index) => ({
					id: `ang-${index + 1}`,
					name,
					trackId: id
				})),
				soundId: 'ang-1'
			},
			width: 1920,
			height: 1080,
			fps: 30,
			durationInFrames: 30,
			tracks,
			items: [
				{ ...clip('angle-1', 'cam-a', 0), trackId: 'mc-t1' },
				{
					...clip('angle-2', 'cam-b', 0),
					trackId: 'mc-t2',
					effects: [effect('gpu-color-wheels', 0.5)]
				}
			],
			transitions: []
		});
		timelineStore._setItems([
			{
				...clip('piece', 'cam-a', 0),
				multicam: { groupId: 'mc-2', angleId: 'ang-1' },
				effects: [effect('gpu-vignette', 1)]
			}
		]);
		const looks = () =>
			timelineStore.itemById
				.get('piece')!
				.effects!.map(({ effectId }) => effectId)
				.toSorted();

		const angles = groupOf(timelineStore.itemById.get('piece'))!.angles;
		switchCamera('piece', angles[1]!);
		expect(looks()).toEqual(['gpu-color-wheels', 'gpu-vignette']);
		switchCamera('piece', angles[0]!);
		expect(looks()).toEqual(['gpu-vignette']);
	});

	it('auto-balances clips in one undo step and exposes color.match, color.auto and multicam.matchColors to agents', async () => {
		const a = clip('clip-a', 'cam-a', 0);
		const b = clip('clip-b', 'cam-b', 30);
		timelineStore._setItems([a, b]);

		const res = await autoBalanceClipsColor({
			itemIds: [a.id, b.id],
			sampleFrames: async () => [renderChartFrame({ exposureEv: -0.8, wbGains: [1.22, 1.0, 0.78] })]
		});
		expect(res.ok).toBe(true);
		expect(commandHistory.undoStack).toHaveLength(1);
		const wheels = timelineStore.itemById
			.get(a.id)
			?.effects?.find((e) => e.effectId === 'gpu-color-wheels');
		expect(Number(wheels?.params.exposure)).toBeGreaterThan(0.15);
		expect(Number(wheels?.params.temperature)).toBeLessThan(-10);

		const unregister = editorCommands.register(colorMatchCommands);
		try {
			const ids = editorCommands.agentCommands().map((c) => c.id);
			expect(ids).toContain('color.match');
			expect(ids).toContain('color.auto');
			expect(ids).toContain('multicam.matchColors');
		} finally {
			unregister();
		}
	});
});
