/**
 * Tests `prepareDamageJob` piece planning and software vs hardware encoder selection.
 */
import { describe, expect, it, vi } from 'vitest';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import { partialEncoderDescription } from '../export/avc/partial-encoder.ts';
import type { Project, TimelineItem } from '../project/types.ts';
import { prepareDamageJob } from './damage-job.ts';
import type { VideoSegmentSettings } from './render-segments.ts';

const W = 1920;
const H = 1080;

const baseSettings: VideoSegmentSettings = {
	format: 'mp4',
	codec: 'avc',
	bitrate: 8_000_000,
	width: W,
	height: H,
	startFrame: 0,
	burnSubtitles: true,
	quality: 'high'
};

function makeProject(items: TimelineItem[], fps = 30): Project {
	const total = Math.max(...items.map((i) => i.from + i.durationInFrames));
	return {
		id: 'dj-test',
		name: 'dj-test',
		description: '',
		createdAt: 0,
		updatedAt: 0,
		duration: total / fps,
		metadata: { width: W, height: H, fps, backgroundColor: '#000000' },
		timeline: {
			tracks: [
				{
					id: 'v2',
					name: 'Top',
					kind: 'video',
					order: 0,
					height: 64,
					visible: true,
					muted: false,
					locked: false,
					solo: false
				},
				{
					id: 'v1',
					name: 'Base',
					kind: 'video',
					order: 1,
					height: 64,
					visible: true,
					muted: false,
					locked: false,
					solo: false
				}
			],
			items,
			transitions: []
		}
	};
}

function makeMedia(id: string, kind: 'video' | 'image', fps = 30): MediaMetadata {
	return {
		id,
		fileName: `${id}.${kind === 'video' ? 'mp4' : 'jpg'}`,
		fileSize: 1_000_000,
		mimeType: kind === 'video' ? 'video/mp4' : 'image/jpeg',
		duration: 40,
		width: W,
		height: H,
		fps,
		bitrate: 5_000_000,
		codec: kind === 'video' ? 'avc' : '',
		videoCodecSupported: true,
		audioCodecSupported: true,
		hasAudio: false,
		tags: [kind],
		storageType: 'cloud',
		fileLastModified: 0
	};
}

describe('prepareDamageJob', () => {
	const fakeEncoderDesc = partialEncoderDescription(W, H);

	it('skips describeEncoder completely on full-motion zooming photo timelines', async () => {
		const describeEncoder = vi.fn().mockResolvedValue(fakeEncoderDesc);
		const project = makeProject([
			{
				id: 'p1',
				type: 'image',
				trackId: 'v1',
				mediaId: 'photo1',
				label: 'Photo',
				from: 0,
				durationInFrames: 180,
				transform: { x: 0, y: 0, width: W, height: H, rotation: 0, opacity: 1 },
				keyframes: {
					width: { frames: [0, 180], values: [W * 1.05, W * 1.25] }
				}
			}
		]);
		const job = await prepareDamageJob({
			project,
			media: [makeMedia('photo1', 'image', 0)],
			settings: baseSettings,
			quality: 'high',
			totalFrames: 180,
			existing: null,
			describeEncoder,
			encodesFromMemory: async () => true
		});
		expect(job).toBeNull();
		expect(describeEncoder).not.toHaveBeenCalled();
	});

	it('enables partial damage on software encoders but keeps GPU encoding on hardware encoders', async () => {
		const project = makeProject([
			{
				id: 'bg',
				type: 'image',
				trackId: 'v1',
				mediaId: 'photo1',
				label: 'Photo',
				from: 0,
				durationInFrames: 300,
				transform: { x: 0, y: 0, width: W, height: H, rotation: 0, opacity: 1 }
			},
			{
				id: 'cam',
				type: 'video',
				trackId: 'v2',
				mediaId: 'cam1',
				label: 'Cam',
				from: 0,
				durationInFrames: 300,
				sourceStart: 0,
				sourceEnd: 300,
				sourceFps: 30,
				transform: { x: 400, y: 0, width: 480, height: 270, rotation: 0, opacity: 1 }
			}
		]);
		const media = [makeMedia('photo1', 'image', 0), makeMedia('cam1', 'video', 30)];

		const swJob = await prepareDamageJob({
			project,
			media,
			settings: baseSettings,
			quality: 'high',
			totalFrames: 300,
			existing: null,
			describeEncoder: vi.fn().mockResolvedValue(fakeEncoderDesc),
			encodesFromMemory: async () => true
		});
		expect(swJob).not.toBeNull();
		expect(swJob!.pieces.some((p) => p.damage === 'partial')).toBe(true);
		expect(swJob!.partialInput).toBe(1);

		const hwDescribe = vi.fn().mockResolvedValue(fakeEncoderDesc);
		const hwJob = await prepareDamageJob({
			project,
			media,
			settings: baseSettings,
			quality: 'high',
			totalFrames: 300,
			existing: null,
			describeEncoder: hwDescribe,
			encodesFromMemory: async () => false
		});
		// On a hardware encoder, moving partial scenes leave GPU encoding untouched.
		expect(hwJob).toBeNull();
		expect(hwDescribe).not.toHaveBeenCalled();
	});

	it('keeps static holds and sub-fps repeats enabled on hardware encoders', async () => {
		const titleProject = makeProject([
			{
				id: 'bg',
				type: 'background',
				trackId: 'v1',
				label: 'Card',
				from: 0,
				durationInFrames: 300,
				background: {
					kind: 'mesh-gradient',
					colors: ['#1b2838', '#263a52', '#172230', '#2c4159'],
					smoothness: 0.7,
					rotation: 0,
					scale: 1,
					offsetX: 0,
					offsetY: 0
				},
				transform: { x: 0, y: 0, width: W, height: H, rotation: 0, opacity: 1 }
			}
		]);
		const staticJob = await prepareDamageJob({
			project: titleProject,
			media: [],
			settings: baseSettings,
			quality: 'high',
			totalFrames: 300,
			existing: null,
			describeEncoder: vi.fn().mockResolvedValue(fakeEncoderDesc),
			encodesFromMemory: async () => false
		});
		expect(staticJob).not.toBeNull();
		expect(staticJob!.pieces[0]!.damage).toBe('static');
		expect(staticJob!.partialInput).toBe(1);

		const fps30in60 = makeProject(
			[
				{
					id: 'clip',
					type: 'video',
					trackId: 'v1',
					mediaId: 'cam30',
					label: 'Cam 30',
					from: 0,
					durationInFrames: 300,
					sourceStart: 0,
					sourceEnd: 150,
					sourceFps: 30,
					transform: { x: 0, y: 0, width: W * 0.9, height: H * 0.9, rotation: 0, opacity: 1 }
				}
			],
			60
		);
		const repeatJob = await prepareDamageJob({
			project: fps30in60,
			media: [makeMedia('cam30', 'video', 30)],
			settings: baseSettings,
			quality: 'high',
			totalFrames: 300,
			existing: null,
			describeEncoder: vi.fn().mockResolvedValue(fakeEncoderDesc),
			encodesFromMemory: async () => false
		});
		expect(repeatJob).not.toBeNull();
		expect(repeatJob!.pieces[0]!.damage).toBe('repeat');
		expect(repeatJob!.partialInput).toBeUndefined();
	});

	it('preserves existing spliced pieces while classifying rendered pieces alongside them', async () => {
		const project = makeProject([
			{
				id: 'clip',
				type: 'video',
				trackId: 'v1',
				mediaId: 'cam1',
				label: 'Clip',
				from: 0,
				durationInFrames: 150,
				sourceStart: 0,
				sourceEnd: 150,
				sourceFps: 30,
				transform: { x: 0, y: 0, width: W, height: H, rotation: 0, opacity: 1 }
			},
			{
				id: 'card',
				type: 'background',
				trackId: 'v1',
				label: 'Card',
				from: 150,
				durationInFrames: 150,
				background: {
					kind: 'mesh-gradient',
					colors: ['#1b2838', '#263a52', '#172230', '#2c4159'],
					smoothness: 0.7,
					rotation: 0,
					scale: 1,
					offsetX: 0,
					offsetY: 0
				},
				transform: { x: 0, y: 0, width: W, height: H, rotation: 0, opacity: 1 }
			}
		]);
		const existing = {
			join: [fakeEncoderDesc, fakeEncoderDesc],
			pieces: [
				{
					firstFrame: 0,
					frameCount: 150,
					splice: {
						input: 1,
						mediaId: 'cam1',
						itemId: 'clip',
						groups: []
					}
				},
				{ firstFrame: 150, frameCount: 150 }
			]
		};
		const job = await prepareDamageJob({
			project,
			media: [makeMedia('cam1', 'video', 30)],
			settings: baseSettings,
			quality: 'high',
			totalFrames: 300,
			existing,
			describeEncoder: vi.fn().mockResolvedValue(fakeEncoderDesc),
			encodesFromMemory: async () => true
		});
		expect(job).not.toBeNull();
		expect(job!.pieces).toHaveLength(2);
		expect(job!.pieces[0]!.splice).toBeDefined();
		expect(job!.pieces[0]!.damage).toBeUndefined();
		expect(job!.pieces[1]!.damage).toBe('static');
		expect(job!.partialInput).toBe(2);
	});
});
