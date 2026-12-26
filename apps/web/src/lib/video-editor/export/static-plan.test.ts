import { describe, expect, it } from 'vitest';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import type { Project, TimelineItem, TimelineTrack, TimelineTransition } from '../project/types';
import { getAnimatablePropertiesForItem } from '../timeline/animated-properties';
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
				type: 'crossfade',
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
				type: 'crossfade',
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

	it('never marks a clip with active stabilization as unchanged while the pose moves', () => {
		const media = new Map([['cam', makeMedia('cam')]]);
		const samples = Array.from({ length: 120 }, (_, i) => ({
			time: i / 30,
			dx: i % 2 === 0 ? 0.015 : -0.012,
			dy: 0.008 * Math.sin(i * 0.4),
			dTheta: 0.004 * Math.cos(i * 0.3),
			dLogScale: 0,
			inliers: 40,
			cut: false
		}));
		const items: TimelineItem[] = [
			{
				id: 'stab-clip',
				type: 'video',
				trackId: 'v0',
				mediaId: 'cam',
				from: 0,
				durationInFrames: 120,
				label: 'Shaky',
				sourceStart: 0,
				sourceEnd: 120,
				sourceDuration: 120,
				sourceFps: 30,
				transform: { x: 0, y: 0, width: 1920, height: 1080 },
				stabilization: {
					enabled: true,
					strength: 0.8,
					lock: false,
					track: { version: 1, width: 1920, height: 1080, fps: 30, duration: 4, samples }
				}
			}
		];
		const analysis = analyzeTimelineStatics({
			project: makeProject(items),
			media,
			startFrame: 0,
			totalFrames: 120,
			width: 1920,
			height: 1080,
			burnSubtitles: true
		});
		expect(analysis.repeatCount).toBe(0);
		for (let i = 1; i < 119; i++) {
			expect(analysis.repeats[i]).toBe(0);
			expect(analysis.fullMotion[i]).toBe(1);
		}
		expect(planDamagePieces([{ firstFrame: 0, frameCount: 120 }], analysis)).toEqual([
			{ firstFrame: 0, frameCount: 120 }
		]);
	});

	it('never marks a clip with moving hideAreas as unchanged while the hidden box moves', () => {
		const media = new Map([
			['photo', makeMedia('photo', { mimeType: 'image/jpeg', tags: ['image'] })]
		]);
		const items: TimelineItem[] = [
			{
				id: 'hidden-clip',
				type: 'image',
				trackId: 'v0',
				mediaId: 'photo',
				from: 0,
				durationInFrames: 120,
				label: 'Photo with moving redaction',
				transform: { x: 0, y: 0, width: 1920, height: 1080 },
				hideAreas: [
					{
						id: 'h1',
						mode: 'blur',
						shape: 'rectangle',
						strength: 0.8,
						start: 0,
						end: 4,
						box: { x: 0.1, y: 0.2, width: 0.15, height: 0.15 },
						follow: true,
						path: [
							{ time: 0, x: 0.1, y: 0.2, width: 0.15, height: 0.15 },
							{ time: 4, x: 0.6, y: 0.4, width: 0.15, height: 0.15 }
						]
					}
				]
			}
		];
		const analysis = analyzeTimelineStatics({
			project: makeProject(items),
			media,
			startFrame: 0,
			totalFrames: 120,
			width: 1920,
			height: 1080,
			burnSubtitles: true
		});
		expect(analysis.repeatCount).toBe(0);
		for (let i = 1; i < 120; i++) {
			expect(analysis.repeats[i]).toBe(0);
			expect(analysis.fullMotion[i]).toBe(1);
		}
		expect(planDamagePieces([{ firstFrame: 0, frameCount: 120 }], analysis)).toEqual([
			{ firstFrame: 0, frameCount: 120 }
		]);
	});

	it('never marks a clip with a moving focus zoom as unchanged during the zoom', () => {
		const media = new Map([['screen', makeMedia('screen', { codec: 'vp9' })]]);
		const items: TimelineItem[] = [
			{
				id: 'demo-screen',
				type: 'video',
				trackId: 'v0',
				mediaId: 'screen',
				from: 0,
				durationInFrames: 150,
				label: 'Screen Demo',
				sourceStart: 0,
				sourceEnd: 150,
				sourceDuration: 150,
				sourceFps: 30,
				transform: { x: 0, y: 0, width: 1920, height: 1080 },
				demo: {
					role: 'screen',
					focus: [
						{
							id: 'z1',
							start: 1,
							end: 3,
							zoom: 2,
							target: { x: 0.3, y: 0.3 },
							motion: 'smooth'
						}
					]
				}
			}
		];
		const analysis = analyzeTimelineStatics({
			project: makeProject(items),
			media,
			startFrame: 0,
			totalFrames: 150,
			width: 1920,
			height: 1080,
			burnSubtitles: true
		});
		expect(analysis.repeatCount).toBe(0);
		// During the spring zoom-in around 1.0s..1.4s (frames 31..42), focus zoom is moving -> full motion.
		let movingZoomFrames = 0;
		for (let i = 31; i <= 45; i++) {
			expect(analysis.repeats[i]).toBe(0);
			if (analysis.fullMotion[i] === 1) movingZoomFrames++;
		}
		expect(movingZoomFrames).toBeGreaterThanOrEqual(8);
	});

	it('never marks a clip with moving keyframes as unchanged while its properties animate', () => {
		const media = new Map([
			['photo', makeMedia('photo', { mimeType: 'image/jpeg', tags: ['image'] })]
		]);
		const items: TimelineItem[] = [
			{
				id: 'kf-photo',
				type: 'image',
				trackId: 'v0',
				mediaId: 'photo',
				from: 0,
				durationInFrames: 180,
				label: 'Animated then held',
				transform: { x: 0, y: 0, width: 1920, height: 1080 },
				keyframes: {
					x: { frames: [0, 60], values: [-120, 120] }
				}
			}
		];
		const analysis = analyzeTimelineStatics({
			project: makeProject(items),
			media,
			startFrame: 0,
			totalFrames: 180,
			width: 1920,
			height: 1080,
			burnSubtitles: true
		});
		// Frames 0..60 animate x -> never unchanged and marked fullMotion.
		for (let i = 0; i <= 60; i++) {
			expect(analysis.repeats[i]).toBe(0);
			expect(analysis.fullMotion[i]).toBe(1);
		}
		// After the last keyframe holds steady (frames 61..179), the held tail can skip cleanly.
		let heldRepeats = 0;
		for (let i = 61; i < 180; i++) if (analysis.repeats[i] === 1) heldRepeats++;
		expect(heldRepeats).toBe(119);
	});

	it('does not split a 1-frame cut sliver at the start of a rendered clip after a spliced clip', () => {
		const media = new Map([['cam', makeMedia('cam')]]);
		const items: TimelineItem[] = [
			{
				id: 'clip-0',
				type: 'video',
				trackId: 'v0',
				mediaId: 'cam',
				from: 0,
				durationInFrames: 150,
				label: 'Spliced clip',
				sourceStart: 0,
				sourceEnd: 150,
				sourceDuration: 600,
				sourceFps: 30,
				transform: { x: 0, y: 0, width: 1920, height: 1080 }
			},
			{
				id: 'clip-1',
				type: 'video',
				trackId: 'v0',
				mediaId: 'cam',
				from: 150,
				durationInFrames: 150,
				label: 'Zoomed clip',
				sourceStart: 200,
				sourceEnd: 350,
				sourceDuration: 600,
				sourceFps: 30,
				transform: { x: 0, y: 40, width: 1920 * 1.15, height: 1080 * 1.15 }
			}
		];
		const analysis = analyzeTimelineStatics({
			project: makeProject(items),
			media,
			startFrame: 0,
			totalFrames: 300,
			width: 1920,
			height: 1080,
			burnSubtitles: true
		});
		const splicedPiece = {
			firstFrame: 0,
			frameCount: 150,
			splice: { input: 1, mediaId: 'cam', itemId: 'clip-0', groups: [] }
		};
		const planned = planDamagePieces(
			[splicedPiece, { firstFrame: 150, frameCount: 150 }],
			analysis
		);
		expect(planned).toEqual([splicedPiece, { firstFrame: 150, frameCount: 150, damage: 'probe' }]);
	});

	it('keeps a demo screen with a moving cursor (no focus zoom) eligible for probe without marking repeats', () => {
		const media = new Map([['scr', makeMedia('scr', { width: 1280, height: 720, fps: 30 })]]);
		const items: TimelineItem[] = [
			{
				id: 'demo-cur',
				type: 'video',
				trackId: 'v0',
				mediaId: 'scr',
				from: 0,
				durationInFrames: 150,
				label: 'Demo Cursor',
				sourceStart: 0,
				sourceEnd: 150,
				sourceDuration: 150,
				sourceFps: 30,
				transform: { x: 0, y: 0, width: 1650, height: 928 },
				demo: {
					role: 'screen',
					cursor: {
						mode: 'pointer',
						size: 1.5,
						smoothing: 'smooth',
						halo: true,
						clickRing: true,
						color: '#ffdd33',
						points: [
							{ id: 'p0', time: 0.5, x: 0.2, y: 0.3 },
							{ id: 'p1', time: 4.5, x: 0.8, y: 0.7, click: true }
						]
					}
				}
			}
		];
		const analysis = analyzeTimelineStatics({
			project: makeProject(items),
			media,
			startFrame: 0,
			totalFrames: 150,
			width: 1920,
			height: 1080,
			burnSubtitles: true
		});
		expect(analysis.repeatCount).toBe(0);
		const planned = planDamagePieces([{ firstFrame: 0, frameCount: 150 }], analysis);
		expect(planned).toEqual([{ firstFrame: 0, frameCount: 150, damage: 'probe' }]);
	});

	it('never marks animated frames as repeats for every property returned by getAnimatablePropertiesForItem (except volume)', () => {
		const media = new Map([
			['vid', makeMedia('vid')],
			['img', makeMedia('img', { mimeType: 'image/jpeg', tags: ['image'] })],
			['lot', makeMedia('lot', { mimeType: 'application/json', tags: ['lottie'] })]
		]);
		const effectFixture = {
			id: 'fx-1',
			type: 'gpu' as const,
			effectId: 'gpu-exposure',
			enabled: true,
			params: { exposure: 0 }
		};
		const baseItems: Array<{ name: string; item: TimelineItem }> = [
			{
				name: 'shape-path',
				item: {
					id: 'shp',
					type: 'shape',
					trackId: 'v0',
					from: 0,
					durationInFrames: 60,
					label: 'Path Shape',
					shapeType: 'path',
					fillEnabled: false,
					strokeEnabled: true,
					strokeColor: '#ffffff',
					strokeWidth: 8,
					trimPathStart: 0,
					trimPathEnd: 1,
					trimPathOffset: 0,
					taperStartWidth: 0,
					taperEndWidth: 0,
					taperStartLength: 0,
					taperEndLength: 0,
					pathVertices: [
						{ position: [0.1, 0.5], inHandle: [0, 0], outHandle: [0, 0] },
						{ position: [0.9, 0.5], inHandle: [0, 0], outHandle: [0, 0] }
					],
					transform: { x: 0, y: 0, width: 600, height: 200, opacity: 1 },
					effects: [effectFixture]
				}
			},
			{
				name: 'text',
				item: {
					id: 'txt',
					type: 'text',
					trackId: 'v0',
					from: 0,
					durationInFrames: 60,
					label: 'Animated Text',
					text: 'Hello World',
					fontSize: 48,
					fontWeight: 400,
					lineHeight: 1.2,
					letterSpacing: 0,
					paddingX: 8,
					paddingY: 4,
					borderRadius: 4,
					strokeWidth: 2,
					textStyleScale: 1,
					textShadow: { offsetX: 0, offsetY: 2, blur: 4, color: '#000000' },
					transform: { x: 0, y: 0, width: 600, height: 120, opacity: 1 },
					effects: [effectFixture]
				}
			},
			{
				name: 'image',
				item: {
					id: 'img-item',
					type: 'image',
					trackId: 'v0',
					mediaId: 'img',
					from: 0,
					durationInFrames: 60,
					label: 'Photo',
					sourceWidth: 1920,
					sourceHeight: 1080,
					transform: { x: 0, y: 0, width: 1920, height: 1080, opacity: 1 },
					effects: [effectFixture]
				}
			},
			{
				name: 'video',
				item: {
					id: 'vid-item',
					type: 'video',
					trackId: 'v0',
					mediaId: 'vid',
					from: 0,
					durationInFrames: 60,
					label: 'Freeze Video',
					sourceStart: 0,
					sourceEnd: 60,
					sourceDuration: 600,
					sourceFps: 30,
					speed: 0,
					volume: 1,
					sourceWidth: 1920,
					sourceHeight: 1080,
					transform: { x: 0, y: 0, width: 1920, height: 1080, opacity: 1 },
					effects: [effectFixture]
				}
			},
			{
				name: 'subtitle',
				item: {
					id: 'sub-item',
					type: 'subtitle',
					trackId: 'v0',
					from: 0,
					durationInFrames: 60,
					label: 'Subtitles',
					cues: [{ id: 'c0', startFrame: 0, endFrame: 60, text: 'Caption' }],
					transform: { x: 0, y: 300, width: 1000, height: 120, opacity: 1 },
					effects: [effectFixture]
				}
			},
			{
				name: 'lottie',
				item: {
					id: 'lot-item',
					type: 'lottie',
					trackId: 'v0',
					mediaId: 'lot',
					from: 0,
					durationInFrames: 60,
					label: 'Lottie',
					speed: 0,
					lottieTotalFrames: 60,
					lottieFrameRate: 30,
					sourceWidth: 512,
					sourceHeight: 512,
					transform: { x: 0, y: 0, width: 512, height: 512, opacity: 1 },
					effects: [effectFixture]
				}
			},
			{
				name: 'background-mesh',
				item: {
					id: 'bg-mesh',
					type: 'background',
					trackId: 'v0',
					from: 0,
					durationInFrames: 60,
					label: 'Mesh Background',
					background: {
						kind: 'mesh-gradient',
						colors: ['#112233', '#223344', '#334455', '#445566'],
						smoothness: 0.5,
						rotation: 0,
						scale: 1,
						offsetX: 0,
						offsetY: 0
					},
					transform: { x: 0, y: 0, width: 1920, height: 1080, opacity: 1 },
					effects: [effectFixture]
				}
			},
			{
				name: 'background-pattern',
				item: {
					id: 'bg-pat',
					type: 'background',
					trackId: 'v0',
					from: 0,
					durationInFrames: 60,
					label: 'Pattern Background',
					background: {
						kind: 'pattern',
						pattern: 'dots',
						foreground: '#ffffff',
						background: '#111111',
						scale: 1,
						rotation: 0,
						offsetX: 0,
						offsetY: 0,
						density: 0.5,
						foregroundOpacity: 0.5
					},
					transform: { x: 0, y: 0, width: 1920, height: 1080, opacity: 1 }
				}
			}
		];

		const valuePairFor = (prop: string): [number, number] => {
			if (prop === 'fontWeight') return [300, 800];
			if (prop === 'fontSize') return [24, 72];
			if (prop === 'width' || prop === 'height') return [200, 600];
			if (prop === 'opacity' || prop === 'backgroundForegroundOpacity') return [0.2, 0.9];
			if (prop.startsWith('trimPath') || prop.startsWith('taper')) return [0.1, 0.9];
			if (prop.startsWith('crop')) return [0, 0.25];
			if (prop.startsWith('pathVertex:')) return [0.15, 0.85];
			if (prop.startsWith('effect:')) return [-0.5, 0.5];
			if (prop === 'backgroundSmoothness' || prop === 'backgroundDensity') return [0.2, 0.8];
			return [0.2, 1.5];
		};

		const missed: string[] = [];
		for (const { name, item } of baseItems) {
			const props = getAnimatablePropertiesForItem(item);
			expect(props.length).toBeGreaterThan(0);
			for (const prop of props) {
				if (
					(name === 'background-mesh' &&
						(prop === 'backgroundDensity' || prop === 'backgroundForegroundOpacity')) ||
					(name === 'background-pattern' && prop === 'backgroundSmoothness')
				) {
					continue;
				}
				const [v0, v1] = valuePairFor(prop);
				const animatedItem: TimelineItem = {
					...item,
					keyframes: {
						[prop]: { frames: [10, 40], values: [v0, v1] }
					}
				};
				const analysis = analyzeTimelineStatics({
					project: makeProject([animatedItem]),
					media,
					startFrame: 0,
					totalFrames: 60,
					width: 1920,
					height: 1080,
					burnSubtitles: true
				});
				if (prop === 'volume') {
					// Audio-only keyframe never changes pixels, so held frames stay repeats.
					let repeatedInside = 0;
					for (let f = 11; f <= 40; f++) {
						if (analysis.repeats[f] === 1) repeatedInside++;
					}
					expect(repeatedInside).toBe(30);
					continue;
				}
				let repeatedInside = 0;
				for (let f = 11; f <= 40; f++) {
					if (analysis.repeats[f] === 1) repeatedInside++;
				}
				if (repeatedInside > 0) missed.push(`${name}:${prop}(${repeatedInside})`);
			}
		}

		expect(missed).toEqual([]);
	});

	it('fails closed on timer completion state, overlapping subtitle cues, unknown backgrounds, missing lottie length, and nested sequences', () => {
		const media = new Map([
			['lot', makeMedia('lot', { mimeType: 'application/json', tags: ['lottie'] })]
		]);

		// Numbers timer with finishHoldSeconds: finish transition and finishProgress hold must not freeze.
		const timerAnalysis = analyzeTimelineStatics({
			project: makeProject([
				{
					id: 'tmr',
					type: 'text',
					trackId: 'v0',
					from: 0,
					durationInFrames: 90,
					label: 'Timer',
					text: '',
					timer: {
						style: 'numbers',
						direction: 'down',
						format: 'seconds',
						finishHoldSeconds: 1,
						finishEffect: true
					},
					transform: { x: 0, y: 0, width: 400, height: 120 }
				}
			]),
			media,
			startFrame: 0,
			totalFrames: 90,
			width: 1920,
			height: 1080,
			burnSubtitles: true
		});
		// Hold runs over the final 30 frames (frames 60..89): finishProgress advances every frame.
		for (let f = 60; f < 90; f++) {
			expect(timerAnalysis.repeats[f]).toBe(0);
		}

		// Subtitle cues with overlapping/changing second cue or alignment tags must not repeat on change.
		const subAnalysis = analyzeTimelineStatics({
			project: makeProject([
				{
					id: 'sub',
					type: 'subtitle',
					trackId: 'v0',
					from: 0,
					durationInFrames: 60,
					label: 'Subs',
					cues: [
						{ id: 'c1', startFrame: 0, endFrame: 30, text: '{\\an2}Line one' },
						{ id: 'c2', startFrame: 15, endFrame: 45, text: '{\\an8}Top line' }
					],
					transform: { x: 0, y: 300, width: 1000, height: 120 }
				}
			]),
			media,
			startFrame: 0,
			totalFrames: 60,
			width: 1920,
			height: 1080,
			burnSubtitles: true
		});
		expect(subAnalysis.repeats[15]).toBe(0);
		expect(subAnalysis.repeats[30]).toBe(0);
		expect(subAnalysis.repeats[45]).toBe(0);

		// Unknown background kind fails closed to non-static.
		// SAFETY: JSON-parsed future background kind intentionally tests fail-closed handling.
		const unknownBg = JSON.parse('{"kind":"future-animated"}') as TimelineItem['background'];
		const bgAnalysis = analyzeTimelineStatics({
			project: makeProject([
				{
					id: 'bg-unknown',
					type: 'background',
					trackId: 'v0',
					from: 0,
					durationInFrames: 30,
					label: 'Future BG',
					background: unknownBg,
					transform: { x: 0, y: 0, width: 1920, height: 1080 }
				}
			]),
			media,
			startFrame: 0,
			totalFrames: 30,
			width: 1920,
			height: 1080,
			burnSubtitles: true
		});
		expect(bgAnalysis.repeatCount).toBe(0);

		// Lottie without positive lottieTotalFrames fails closed.
		const lotAnalysis = analyzeTimelineStatics({
			project: makeProject([
				{
					id: 'lot-missing',
					type: 'lottie',
					trackId: 'v0',
					mediaId: 'lot',
					from: 0,
					durationInFrames: 30,
					label: 'Lottie',
					speed: 0,
					transform: { x: 0, y: 0, width: 400, height: 400 }
				}
			]),
			media,
			startFrame: 0,
			totalFrames: 30,
			width: 1920,
			height: 1080,
			burnSubtitles: true
		});
		expect(lotAnalysis.repeatCount).toBe(0);

		// Nested sequence stays non-static.
		const compAnalysis = analyzeTimelineStatics({
			project: makeProject([
				{
					id: 'comp-1',
					type: 'composition',
					trackId: 'v0',
					compositionId: 'nested-1',
					from: 0,
					durationInFrames: 30,
					label: 'Nested',
					transform: { x: 0, y: 0, width: 1920, height: 1080 }
				}
			]),
			media,
			startFrame: 0,
			totalFrames: 30,
			width: 1920,
			height: 1080,
			burnSubtitles: true
		});
		expect(compAnalysis.repeatCount).toBe(0);
	});
});
