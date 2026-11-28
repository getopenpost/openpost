import { describe, expect, it } from 'vitest';
import {
	posterNeedsRegeneration,
	projectPosterFrame,
	projectPosterMediaIds,
	projectPosterSignature,
	projectPosterSize,
	type PosterSource
} from './project-poster';
import type { ProjectTimeline, TimelineItem, TimelineTrack } from './types';

function track(id: string, overrides: Partial<TimelineTrack> = {}): TimelineTrack {
	return {
		id,
		name: id,
		height: 60,
		locked: false,
		visible: true,
		muted: false,
		solo: false,
		order: 0,
		...overrides
	};
}

function item(id: string, overrides: Partial<TimelineItem> = {}): TimelineItem {
	// SAFETY: fixtures are video clips; the overrides only set fields of that variant.
	return {
		id,
		trackId: 'v1',
		from: 0,
		durationInFrames: 90,
		label: id,
		type: 'video',
		mediaId: `media-${id}`,
		...overrides
	} as TimelineItem;
}

function source(items: TimelineItem[], tracks: TimelineTrack[] = [track('v1'), track('a1')]) {
	const timeline: ProjectTimeline = { tracks, items };
	return {
		metadata: { width: 1920, height: 1080, backgroundColor: '#000000' },
		timeline
	} satisfies PosterSource;
}

describe('project poster frame', () => {
	it('is the first frame where a visible clip starts, ignoring audio, disabled clips and hidden tracks', () => {
		const timeline = source(
			[
				item('music', { type: 'audio', from: 0 }),
				item('hidden', { trackId: 'v2', from: 5 }),
				item('off', { disabled: true, from: 10 }),
				item('title', { type: 'text', from: 30, mediaId: undefined }),
				item('clip', { from: 45 })
			],
			[track('v1'), track('v2', { visible: false }), track('a1')]
		).timeline;
		expect(projectPosterFrame(timeline)).toBe(30);
	});

	it('is null when nothing is visible', () => {
		expect(projectPosterFrame(source([item('music', { type: 'audio' })]).timeline)).toBeNull();
		expect(projectPosterFrame(undefined)).toBeNull();
	});

	it('lists the sources that must be loaded before rendering', () => {
		const timeline = source([item('a'), item('b', { from: 200 })]).timeline;
		expect(projectPosterMediaIds(timeline)).toEqual(['media-a']);
	});
});

describe('project poster size', () => {
	it('fits the long edge without upscaling and keeps the aspect ratio', () => {
		expect(projectPosterSize(1920, 1080, 480)).toEqual({
			width: 480,
			height: 270
		});
		expect(projectPosterSize(1080, 1920, 480)).toEqual({
			width: 270,
			height: 480
		});
		expect(projectPosterSize(320, 180, 480)).toEqual({
			width: 320,
			height: 180
		});
	});
});

describe('project poster signature and regeneration', () => {
	const base = source([item('clip', { from: 12 }), item('later', { from: 300 })]);

	it('ignores edits away from the poster frame', () => {
		const edited = source([
			item('clip', { from: 12 }),
			item('later', { from: 300, durationInFrames: 10 }),
			item('another', { from: 500, type: 'text' })
		]);
		expect(projectPosterSignature(edited)).toBe(projectPosterSignature(base));
	});

	it('changes when the poster frame layer changes', () => {
		const trimmed = source([
			item('clip', { from: 12, sourceStart: 40 }),
			item('later', { from: 300 })
		]);
		const moved = source([item('clip', { from: 20 }), item('later', { from: 300 })]);
		const signatures = new Set(
			[base, trimmed, moved].map((value) => projectPosterSignature(value))
		);
		expect(signatures.size).toBe(3);
	});

	it('changes with the canvas size and with a layer that covers the poster frame', () => {
		const portrait = {
			...base,
			metadata: { ...base.metadata, width: 1080, height: 1920 }
		};
		const overlay = source([
			item('clip', { from: 12 }),
			item('caption', {
				type: 'text',
				from: 0,
				durationInFrames: 60,
				mediaId: undefined
			})
		]);
		expect(projectPosterSignature(portrait)).not.toBe(projectPosterSignature(base));
		expect(projectPosterSignature(overlay)).not.toBe(projectPosterSignature(base));
	});

	it('has no signature without a visible frame', () => {
		expect(projectPosterSignature(source([]))).toBeNull();
	});

	it('regenerates only when missing or stale', () => {
		const signature = 'abc';
		const needs = (storedSignature: string | null, posterExists: boolean) =>
			posterNeedsRegeneration(signature, { storedSignature, posterExists });
		expect(needs(null, false)).toBe(true);
		expect(needs(signature, false)).toBe(true);
		expect(needs('old', true)).toBe(true);
		expect(needs(signature, true)).toBe(false);
		expect(
			posterNeedsRegeneration(null, {
				storedSignature: null,
				posterExists: false
			})
		).toBe(false);
	});
});
