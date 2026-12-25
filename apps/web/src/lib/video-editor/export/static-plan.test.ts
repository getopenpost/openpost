import { describe, expect, it } from 'vitest';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import type { Project, TimelineItem, TimelineTrack, TimelineTransition } from '../project/types';
import { analyzeTimelineStatics, planDamagePieces } from './static-plan';

function makeTrack(id: string, order: number): TimelineTrack {
	return {
		id,
		name: id,
		kind: 'video',
		order,
		height: 80,
		visible: true,
		locked: false,
		muted: false,
		solo: false
	};
}

function makeMedia(id: string, overrides: Partial<MediaMetadata> = {}): MediaMetadata {
	return {
		id,
		storageType: 'cloud',
		fileName: `${id}.mp4`,
		fileSize: 1_000_000,
		mimeType: 'video/mp4',
		duration: 60,
		width: 1920,
		height: 1080,
		fps: 30,
		bitrate: 10_000_000,
		codec: 'avc',
		tags: ['video'],
		...overrides
	};
}

function makeProject(
	items: TimelineItem[],
	{
		fps = 30,
		width = 1920,
		height = 1080,
		tracks = [makeTrack('v0', 0)],
		transitions = []
	}: {
		fps?: number;
		width?: number;
		height?: number;
		tracks?: TimelineTrack[];
		transitions?: TimelineTransition[];
	} = {}
): Project {
	const frames = Math.max(1, ...items.map((i) => i.from + i.durationInFrames));
	return {
		id: 'test',
		name: 'Test',
		description: '',
		createdAt: 0,
		updatedAt: 0,
		duration: frames / fps,
		metadata: { width, height, fps },
		timeline: { tracks, items, transitions }
	};
}

describe('static-plan', () => {
	it('marks title-card holds as statically identical repeats', () => {
		const tracks = [makeTrack('text', 0), makeTrack('bg', 1)];
		const items: TimelineItem[] = [
			{
				id: 'bg-0',
				type: 'background',
				trackId: 'bg',
				from: 0,
				durationInFrames: 300,
				label: 'BG 1',
				background: {
					kind: 'mesh-gradient',
					colors: ['#1b2838', '#263a52', '#172230', '#2c4159'],
					smoothness: 0.7,
					rotation: 0,
					scale: 1,
					offsetX: 0,
					offsetY: 0
				},
				transform: { x: 0, y: 0, width: 1920, height: 1080 }
			},
			{
				id: 't-0',
				type: 'text',
				trackId: 'text',
				from: 0,
				durationInFrames: 300,
				label: 'Card 1',
				text: 'Chapter 1',
				transform: { x: 0, y: 0, width: 1200, height: 200 }
			},
			{
				id: 'bg-1',
				type: 'background',
				trackId: 'bg',
				from: 300,
				durationInFrames: 300,
				label: 'BG 2',
				background: {
					kind: 'mesh-gradient',
					colors: ['#2a1f3d', '#3e2d5a', '#211830', '#48346a'],
					smoothness: 0.7,
					rotation: 0,
					scale: 1,
					offsetX: 0,
					offsetY: 0
				},
				transform: { x: 0, y: 0, width: 1920, height: 1080 }
			},
			{
				id: 't-1',
				type: 'text',
				trackId: 'text',
				from: 300,
				durationInFrames: 300,
				label: 'Card 2',
				text: 'Chapter 2',
				transform: { x: 0, y: 0, width: 1200, height: 200 }
			}
		];
		const project = makeProject(items, { tracks });
		const analysis = analyzeTimelineStatics({
			project,
			media: new Map(),
			startFrame: 0,
			totalFrames: 600,
			width: 1920,
			height: 1080,
			burnSubtitles: true
		});

		expect(analysis.repeats[0]).toBe(0);
		expect(analysis.repeats[1]).toBe(1);
		expect(analysis.repeats[299]).toBe(1);
		expect(analysis.repeats[300]).toBe(0);
		expect(analysis.repeats[301]).toBe(1);
		expect(analysis.repeatCount).toBe(598);

		const pieces = planDamagePieces([{ firstFrame: 0, frameCount: 600 }], analysis);
		expect(pieces).toEqual([{ firstFrame: 0, frameCount: 600, damage: 'static' }]);
	});

	it('splits held photos around fade transitions and leaves zooming photos alone', () => {
		const media = new Map([
			['p1', makeMedia('p1', { mimeType: 'image/jpeg', tags: ['image'] })],
			['p2', makeMedia('p2', { mimeType: 'image/jpeg', tags: ['image'] })]
		]);
		const heldItems: TimelineItem[] = [
			{
				id: 'i1',
				type: 'image',
				trackId: 'v0',
				mediaId: 'p1',
				from: 0,
				durationInFrames: 180,
				label: 'P1',
				transform: { x: 0, y: 0, width: 1920, height: 1080 }
			},
			{
				id: 'i2',
				type: 'image',
				trackId: 'v0',
				mediaId: 'p2',
				from: 180,
				durationInFrames: 180,
				label: 'P2',
				transform: { x: 0, y: 0, width: 1920, height: 1080 }
			}
		];
		const transitions: TimelineTransition[] = [
			{
				id: 'tr-1',
				type: 'fade',
				fromItemId: 'i1',
				toItemId: 'i2',
				durationInFrames: 24,
				alignment: 0.5
			}
		];
		const heldProject = makeProject(heldItems, { transitions });
		const heldAnalysis = analyzeTimelineStatics({
			project: heldProject,
			media,
			startFrame: 0,
			totalFrames: 360,
			width: 1920,
			height: 1080,
			burnSubtitles: true
		});
		const heldPieces = planDamagePieces([{ firstFrame: 0, frameCount: 360 }], heldAnalysis);
		expect(heldPieces.map((p) => p.damage)).toEqual(['static', undefined, 'static']);
		expect(heldPieces[0]!.frameCount).toBeGreaterThan(150);
		expect(heldPieces[2]!.frameCount).toBeGreaterThan(150);

		// Moving photos with Ken Burns keyframes stay untouched full-motion.
		const movingItems = heldItems.map((it) => ({
			...it,
			keyframes: {
				width: { frames: [0, 180], values: [2016, 2400] }
			}
		}));
		const movingProject = makeProject(movingItems, { transitions });
		const movingAnalysis = analyzeTimelineStatics({
			project: movingProject,
			media,
			startFrame: 0,
			totalFrames: 360,
			width: 1920,
			height: 1080,
			burnSubtitles: true
		});
		expect(movingAnalysis.repeatCount).toBe(0);
		expect(planDamagePieces([{ firstFrame: 0, frameCount: 360 }], movingAnalysis)).toEqual([
			{ firstFrame: 0, frameCount: 360 }
		]);
	});

	it('classifies podcast (still background + two small cameras) as partial and tutorial as probe', () => {
		const media = new Map([
			['bg', makeMedia('bg', { mimeType: 'image/jpeg', tags: ['image'] })],
			['cam', makeMedia('cam')],
			['screen', makeMedia('screen', { width: 2560, height: 1440, codec: 'vp9' })]
		]);

		const podcastTracks = [makeTrack('c2', 0), makeTrack('c1', 1), makeTrack('bg', 2)];
		const podcastItems: TimelineItem[] = [
			{
				id: 'bg',
				type: 'image',
				trackId: 'bg',
				mediaId: 'bg',
				from: 0,
				durationInFrames: 120,
				label: 'BG',
				transform: { x: 0, y: 0, width: 1920, height: 1080 }
			},
			{
				id: 'cam1',
				type: 'video',
				trackId: 'c1',
				mediaId: 'cam',
				from: 0,
				durationInFrames: 120,
				label: 'Host',
				sourceWidth: 1920,
				sourceHeight: 1080,
				crop: { left: 0.2, right: 0.2, top: 0, bottom: 0 },
				transform: { x: -400, y: 0, width: 640, height: 360 }
			},
			{
				id: 'cam2',
				type: 'video',
				trackId: 'c2',
				mediaId: 'cam',
				from: 0,
				durationInFrames: 120,
				label: 'Guest',
				sourceWidth: 1920,
				sourceHeight: 1080,
				crop: { left: 0.2, right: 0.2, top: 0, bottom: 0 },
				transform: { x: 400, y: 0, width: 640, height: 360 }
			}
		];
		const podcastAnalysis = analyzeTimelineStatics({
			project: makeProject(podcastItems, { tracks: podcastTracks }),
			media,
			startFrame: 0,
			totalFrames: 120,
			width: 1920,
			height: 1080,
			burnSubtitles: true
		});
		expect(planDamagePieces([{ firstFrame: 0, frameCount: 120 }], podcastAnalysis)).toEqual([
			{ firstFrame: 0, frameCount: 120, damage: 'partial' }
		]);

		const tutorialTracks = [makeTrack('cam', 0), makeTrack('scr', 1)];
		const tutorialItems: TimelineItem[] = [
			{
				id: 'scr',
				type: 'video',
				trackId: 'scr',
				mediaId: 'screen',
				from: 0,
				durationInFrames: 120,
				label: 'Screen',
				sourceWidth: 2560,
				sourceHeight: 1440,
				transform: { x: 0, y: 0, width: 1651, height: 929, cornerRadius: 24 }
			},
			{
				id: 'cam',
				type: 'video',
				trackId: 'cam',
				mediaId: 'cam',
				from: 0,
				durationInFrames: 120,
				label: 'Bubble',
				sourceWidth: 1920,
				sourceHeight: 1080,
				crop: { left: 0.22, right: 0.22, top: 0, bottom: 0 },
				transform: { x: 690, y: 324, width: 533, height: 300, cornerRadius: 150 }
			}
		];
		const tutorialAnalysis = analyzeTimelineStatics({
			project: makeProject(tutorialItems, { tracks: tutorialTracks }),
			media,
			startFrame: 0,
			totalFrames: 120,
			width: 1920,
			height: 1080,
			burnSubtitles: true
		});
		expect(planDamagePieces([{ firstFrame: 0, frameCount: 120 }], tutorialAnalysis)).toEqual([
			{ firstFrame: 0, frameCount: 120, damage: 'probe' }
		]);
	});

	it('detects freeze frames and 30 fps source repeats in a 60 fps project', () => {
		const media = new Map([['v', makeMedia('v', { fps: 30 })]]);
		const freeze: TimelineItem = {
			id: 'freeze',
			type: 'video',
			trackId: 'v0',
			mediaId: 'v',
			from: 0,
			durationInFrames: 60,
			label: 'Freeze',
			sourceStart: 100,
			sourceFps: 30,
			speed: 0
		};
		const freezeAnalysis = analyzeTimelineStatics({
			project: makeProject([freeze]),
			media,
			startFrame: 0,
			totalFrames: 60,
			width: 1920,
			height: 1080,
			burnSubtitles: true
		});
		expect(freezeAnalysis.repeatCount).toBe(59);

		// 30 fps packets inside a 60 fps timeline repeat every odd output frame.
		const packetTimes = new Map([['v', Array.from({ length: 60 }, (_, k) => k / 30)]]);
		const clip: TimelineItem = {
			id: 'c30',
			type: 'video',
			trackId: 'v0',
			mediaId: 'v',
			from: 0,
			durationInFrames: 60,
			label: '30in60',
			sourceStart: 0,
			sourceFps: 30,
			speed: 1
		};
		const subFpsAnalysis = analyzeTimelineStatics({
			project: makeProject([clip], { fps: 60 }),
			media,
			packetTimes,
			startFrame: 0,
			totalFrames: 60,
			width: 1920,
			height: 1080,
			burnSubtitles: true
		});
		expect(subFpsAnalysis.repeatCount).toBe(30);
		expect(subFpsAnalysis.repeats[0]).toBe(0);
		expect(subFpsAnalysis.repeats[1]).toBe(1);
		expect(subFpsAnalysis.repeats[2]).toBe(0);
		expect(subFpsAnalysis.repeats[3]).toBe(1);

		// Without packetTimes, a 30 fps clip in a 60 fps project is tagged `repeat` for runtime skipping.
		const withoutPackets = analyzeTimelineStatics({
			project: makeProject([clip], { fps: 60 }),
			media,
			startFrame: 0,
			totalFrames: 60,
			width: 1920,
			height: 1080,
			burnSubtitles: true
		});
		expect(planDamagePieces([{ firstFrame: 0, frameCount: 60 }], withoutPackets)).toEqual([
			{ firstFrame: 0, frameCount: 60, damage: 'repeat' }
		]);
	});

	it('bridges short full-motion transitions inside probed video timelines', () => {
		const media = new Map([['cam', makeMedia('cam')]]);
		const items: TimelineItem[] = [
			{
				id: 'v1',
				type: 'video',
				trackId: 'v0',
				mediaId: 'cam',
				from: 0,
				durationInFrames: 240,
				label: 'Clip 1',
				sourceStart: 0,
				sourceFps: 30
			},
			{
				id: 'v2',
				type: 'video',
				trackId: 'v0',
				mediaId: 'cam',
				from: 240,
				durationInFrames: 240,
				label: 'Clip 2',
				sourceStart: 300,
				sourceFps: 30
			}
		];
		const transitions: TimelineTransition[] = [
			{
				id: 'fade-1',
				type: 'fade',
				fromItemId: 'v1',
				toItemId: 'v2',
				durationInFrames: 18,
				alignment: 0.5
			}
		];
		const analysis = analyzeTimelineStatics({
			project: makeProject(items, { transitions }),
			media,
			startFrame: 0,
			totalFrames: 480,
			width: 1920,
			height: 1080,
			burnSubtitles: true
		});
		expect(planDamagePieces([{ firstFrame: 0, frameCount: 480 }], analysis)).toEqual([
			{ firstFrame: 0, frameCount: 480, damage: 'probe' }
		]);
	});

	it('classifies a numbers countdown over a static background as a single static piece', () => {
		const tracks = [makeTrack('timer', 0), makeTrack('bg', 1)];
		const items: TimelineItem[] = [
			{
				id: 'bg',
				type: 'background',
				trackId: 'bg',
				from: 0,
				durationInFrames: 300,
				label: 'BG',
				background: {
					kind: 'mesh-gradient',
					colors: ['#1b2838', '#263a52', '#172230', '#2c4159'],
					smoothness: 0.7,
					rotation: 0,
					scale: 1,
					offsetX: 0,
					offsetY: 0
				},
				transform: { x: 0, y: 0, width: 1920, height: 1080 }
			},
			{
				id: 'countdown',
				type: 'text',
				trackId: 'timer',
				from: 0,
				durationInFrames: 300,
				label: 'Countdown',
				text: '00:10',
				timer: { style: 'numbers', direction: 'down', format: 'clock' },
				transform: { x: 0, y: 0, width: 420, height: 160 }
			}
		];
		const analysis = analyzeTimelineStatics({
			project: makeProject(items, { tracks }),
			media: new Map(),
			startFrame: 0,
			totalFrames: 300,
			width: 1920,
			height: 1080,
			burnSubtitles: true
		});
		// Only 1-second tick frames change (~10 unique frames out of 300).
		expect(analysis.repeatCount).toBeGreaterThanOrEqual(285);
		expect(planDamagePieces([{ firstFrame: 0, frameCount: 300 }], analysis)).toEqual([
			{ firstFrame: 0, frameCount: 300, damage: 'static' }
		]);
	});
});
