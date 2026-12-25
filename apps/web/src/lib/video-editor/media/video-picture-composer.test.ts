import { describe, expect, it } from 'vitest';
import type { Project, TimelineItem } from '../project/types';
import { projectCanBypassCanvas } from './video-picture-composer';

function makeProject(
	items: TimelineItem[],
	overrides: {
		width?: number;
		height?: number;
		transitions?: NonNullable<Project['timeline']>['transitions'];
	} = {}
): Project {
	const width = overrides.width ?? 1920;
	const height = overrides.height ?? 1080;
	return {
		id: 'p1',
		name: 'Direct passthrough test',
		description: '',
		createdAt: 0,
		updatedAt: 0,
		duration: 10,
		metadata: { width, height, fps: 30 },
		timeline: {
			tracks: [
				{
					id: 'v1',
					name: 'Video',
					kind: 'video',
					order: 0,
					height: 64,
					locked: false,
					visible: true,
					muted: false,
					solo: false
				}
			],
			items,
			transitions: overrides.transitions ?? []
		}
	};
}

function plainVideo(overrides: Partial<TimelineItem> = {}): TimelineItem {
	return {
		id: 'clip-1',
		type: 'video',
		trackId: 'v1',
		mediaId: 'm1',
		from: 0,
		durationInFrames: 300,
		label: 'Clip',
		sourceWidth: 1920,
		sourceHeight: 1080,
		...overrides
	};
}

describe('projectCanBypassCanvas', () => {
	it('returns true for contiguous unscaled full-frame video clips with audio', () => {
		const project = makeProject([
			plainVideo({ id: 'c1', from: 0, durationInFrames: 150 }),
			plainVideo({ id: 'c2', from: 150, durationInFrames: 150 }),
			{
				id: 'a1',
				type: 'audio',
				trackId: 'a',
				mediaId: 'music',
				from: 0,
				durationInFrames: 300,
				label: 'Music'
			}
		]);
		expect(
			projectCanBypassCanvas(project, {
				width: 1920,
				height: 1080,
				startFrame: 0,
				endFrame: 300,
				burnSubtitles: true
			})
		).toBe(true);
	});

	it('returns false when captions, effects, scaling, transitions, or gaps overlap the range', () => {
		const opts = {
			width: 1920,
			height: 1080,
			startFrame: 0,
			endFrame: 300,
			burnSubtitles: true
		};

		// Text overlay
		expect(
			projectCanBypassCanvas(
				makeProject([
					plainVideo(),
					{
						id: 't1',
						type: 'text',
						trackId: 'v1',
						from: 10,
						durationInFrames: 60,
						label: 'Title',
						text: 'Hello'
					}
				]),
				opts
			)
		).toBe(false);

		// Scaled 4K source into 1080p output
		expect(
			projectCanBypassCanvas(
				makeProject([plainVideo({ sourceWidth: 3840, sourceHeight: 2160 })]),
				opts
			)
		).toBe(false);

		// Enabled GPU effect
		expect(
			projectCanBypassCanvas(
				makeProject([
					plainVideo({
						effects: [
							{ id: 'fx', type: 'gpu', effectId: 'gpu-exposure', enabled: true, params: {} }
						]
					})
				]),
				opts
			)
		).toBe(false);

		// Blank gap between clips
		expect(
			projectCanBypassCanvas(
				makeProject([
					plainVideo({ id: 'c1', from: 0, durationInFrames: 100 }),
					plainVideo({ id: 'c2', from: 120, durationInFrames: 180 })
				]),
				opts
			)
		).toBe(false);

		// Transition inside exported range
		expect(
			projectCanBypassCanvas(
				makeProject(
					[
						plainVideo({ id: 'c1', from: 0, durationInFrames: 150 }),
						plainVideo({ id: 'c2', from: 150, durationInFrames: 150 })
					],
					{
						transitions: [
							{
								id: 'tr1',
								type: 'crossfade',
								fromItemId: 'c1',
								toItemId: 'c2',
								durationInFrames: 15
							}
						]
					}
				),
				opts
			)
		).toBe(false);

		// Enabled stabilization (Steady)
		expect(
			projectCanBypassCanvas(
				makeProject([
					plainVideo({
						stabilization: { enabled: true, strength: 0.6, lock: false }
					})
				]),
				opts
			)
		).toBe(false);

		// Enabled hide redaction area (Hide)
		expect(
			projectCanBypassCanvas(
				makeProject([
					plainVideo({
						hideAreas: [
							{
								id: 'h1',
								label: 'Face',
								mode: 'blur',
								strength: 0.5,
								shape: 'rectangle',
								enabled: true,
								box: { x: 0.2, y: 0.2, width: 0.2, height: 0.2 }
							}
						]
					})
				]),
				opts
			)
		).toBe(false);

		// Mask video clip
		expect(
			projectCanBypassCanvas(makeProject([plainVideo({ isMask: true, maskType: 'alpha' })]), opts)
		).toBe(false);
	});

	it('ignores subtitles when burnSubtitles is false', () => {
		const project = makeProject([
			plainVideo(),
			{
				id: 'sub1',
				type: 'subtitle',
				trackId: 'v1',
				from: 0,
				durationInFrames: 60,
				label: 'Sub',
				text: 'Caption'
			}
		]);
		expect(
			projectCanBypassCanvas(project, {
				width: 1920,
				height: 1080,
				startFrame: 0,
				endFrame: 300,
				burnSubtitles: false
			})
		).toBe(true);
		expect(
			projectCanBypassCanvas(project, {
				width: 1920,
				height: 1080,
				startFrame: 0,
				endFrame: 300,
				burnSubtitles: true
			})
		).toBe(false);
	});
});
