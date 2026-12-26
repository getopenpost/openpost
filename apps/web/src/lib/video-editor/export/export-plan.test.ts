import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import type { Project, TimelineTrack } from '../project/types';
import { planExportForRender, preflightExport } from './export-plan';
import * as instantSources from './instant-sources';

const V1: TimelineTrack = {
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

const V2: TimelineTrack = {
	id: 'v2',
	name: 'V2',
	kind: 'video',
	height: 64,
	locked: false,
	visible: true,
	muted: false,
	solo: false,
	order: 1
};

function makeMedia(width: number, height: number): MediaMetadata {
	return {
		id: 'm1',
		storageType: 'workspace',
		fileName: 'clip.mp4',
		fileSize: 2_000_000,
		mimeType: 'video/mp4',
		duration: 12,
		width,
		height,
		fps: 30,
		codec: 'avc',
		bitrate: 6_000_000,
		audioCodec: 'aac',
		hasAudio: true,
		tags: []
	};
}

function makeProject(withOverlay: boolean): Project {
	const items = [
		{
			id: 'c1',
			trackId: V1.id,
			from: 0,
			durationInFrames: 180,
			label: 'Clip',
			type: 'video' as const,
			mediaId: 'm1',
			sourceStart: 0,
			sourceEnd: 180,
			sourceFps: 30
		},
		...(withOverlay
			? [
					{
						id: 't1',
						trackId: V2.id,
						from: 0,
						durationInFrames: 90,
						label: 'Title',
						type: 'text' as const,
						text: 'Hello'
					}
				]
			: [])
	];
	return {
		id: 'p1',
		name: 'Reel',
		description: '',
		createdAt: 0,
		updatedAt: 0,
		duration: 6,
		metadata: { width: 1920, height: 1080, fps: 30 },
		timeline: { tracks: [V1, V2], items, transitions: [] }
	};
}

describe('planExportForRender', () => {
	beforeEach(() => {
		vi.restoreAllMocks();
	});

	it('skips probing source streams when overlays already require rendering', async () => {
		const probeSpy = vi.spyOn(instantSources, 'probeInstantSources').mockResolvedValue(new Map());
		const plan = await planExportForRender(
			makeProject(true),
			{ format: 'mp4', subtitleMode: 'burn', width: 1920, height: 1080 },
			[makeMedia(1920, 1080)]
		);
		expect(plan.kind).toBe('render');
		expect(probeSpy).not.toHaveBeenCalled();
	});

	it('skips probing source streams when media dimensions differ from canvas size', async () => {
		const probeSpy = vi.spyOn(instantSources, 'probeInstantSources').mockResolvedValue(new Map());
		const plan = await planExportForRender(
			makeProject(false),
			{ format: 'mp4', subtitleMode: 'burn', width: 1920, height: 1080 },
			[makeMedia(3840, 2160)]
		);
		expect(plan.kind).toBe('render');
		expect(probeSpy).not.toHaveBeenCalled();
	});

	it('probes source streams when structural checks allow instant export', async () => {
		const probeSpy = vi.spyOn(instantSources, 'probeInstantSources').mockResolvedValue(new Map());
		await planExportForRender(
			makeProject(false),
			{ format: 'mp4', subtitleMode: 'burn', width: 1920, height: 1080 },
			[makeMedia(1920, 1080)]
		);
		expect(probeSpy).toHaveBeenCalledTimes(1);
	});

	it('includes splice refusals and one-click fixes in preflightExport for rendered video exports', async () => {
		vi.spyOn(instantSources, 'probeInstantSources').mockResolvedValue(new Map());
		const result = await preflightExport(
			makeProject(true),
			{
				format: 'mp4',
				codec: 'avc',
				quality: 'draft',
				width: 1920,
				height: 1080,
				subtitleMode: 'none',
				range: { startFrame: 0, endFrame: 180 }
			},
			{
				media: [makeMedia(1920, 1080)],
				mediaStatuses: { m1: 'ready' },
				probeVideoCodec: async () => true,
				probeAudio: async () => true
			}
		);
		expect(result.plan.kind).toBe('render');
		expect(result.splice?.keptShare).toBe(0);
		expect(result.splice?.refusals).toContainEqual(
			expect.objectContaining({
				code: 'draft-quality',
				fix: { kind: 'use-standard-quality' }
			})
		);
	});
});
