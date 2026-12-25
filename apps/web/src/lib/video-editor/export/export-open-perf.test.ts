import { describe, expect, it, vi } from 'vitest';
import { createBlankProject } from '../project/defaults';
import type { TimelineSnapshot } from '../timeline/commands/types';
import type { SubtitleItem, TimelineItem, VideoItem } from '../project/types';
import { createExportableSequences } from './exportable-sequences';

function makeLargeSnapshot(): {
	project: ReturnType<typeof createBlankProject>;
	snapshot: TimelineSnapshot;
} {
	const project = createBlankProject('Export Perf');
	const items: TimelineItem[] = [];
	for (let i = 0; i < 400; i++) {
		const clip: VideoItem = {
			id: `v-${i}`,
			type: 'video',
			trackId: 't-video',
			from: i * 300,
			durationInFrames: 300,
			label: `Clip ${i}`,
			mediaId: 'm1',
			sourceStart: 0,
			sourceEnd: 300,
			sourceDuration: 300,
			sourceFps: 30
		};
		items.push(clip);
	}
	const subtitle: SubtitleItem = {
		id: 'sub-1',
		type: 'subtitle',
		trackId: 't-sub',
		from: 0,
		durationInFrames: 120_000,
		label: 'Captions',
		cues: Array.from({ length: 1000 }, (_, i) => ({
			id: `c-${i}`,
			from: i * 120,
			durationInFrames: 100,
			text: `Cue number ${i} with several words`,
			words: Array.from({ length: 6 }, (_, w) => ({
				word: `word${w}`,
				startFrame: i * 120 + w * 15,
				endFrame: i * 120 + (w + 1) * 15
			}))
		}))
	};
	items.push(subtitle);

	const tracks = [
		{
			id: 't-video',
			name: 'V1',
			kind: 'video' as const,
			height: 64,
			locked: false,
			visible: true,
			muted: false,
			solo: false,
			order: 0
		},
		{
			id: 't-sub',
			name: 'S1',
			kind: 'subtitle' as const,
			height: 40,
			locked: false,
			visible: true,
			muted: false,
			solo: false,
			order: 1
		}
	];
	project.timeline = { ...project.timeline!, tracks, items };

	const snapshot: TimelineSnapshot = {
		items,
		tracks,
		transitions: [],
		markers: [],
		inPoint: null,
		outPoint: null,
		fps: 30,
		scrollPosition: 0,
		snapEnabled: true,
		currentFrame: 0,
		pointerTracks: [],
		masterVolumeDb: 0,
		masterMuted: false,
		sequenceRegistry: {
			compositions: Array.from({ length: 5 }, (_, c) => ({
				id: `comp-${c}`,
				name: `Sequence ${c}`,
				width: 1920,
				height: 1080,
				fps: 30,
				durationInFrames: 900,
				tracks,
				items: items.slice(0, 20),
				transitions: [],
				markers: [],
				inPoint: null,
				outPoint: null
			})),
			topLevelSequenceIds: [],
			rootTimeline: project.timeline!,
			rootResolution: project.metadata,
			sequenceViewById: {}
		}
	};
	return { project, snapshot };
}

describe('export dialog snapshot performance', () => {
	it('builds exportable sequences without calling structuredClone on large timelines', () => {
		const { project, snapshot } = makeLargeSnapshot();
		const cloneSpy = vi.spyOn(globalThis, 'structuredClone');
		try {
			const sequences = createExportableSequences(project, snapshot, null);
			expect(cloneSpy).not.toHaveBeenCalled();
			expect(sequences).toHaveLength(6);
			expect(sequences[0]?.project.timeline?.items).toHaveLength(401);
			// Shallow-copied array container, shared immutable item references
			expect(sequences[0]?.project.timeline?.items).not.toBe(snapshot.items);
			expect(sequences[0]?.project.timeline?.items[0]).toBe(snapshot.items[0]);
		} finally {
			cloneSpy.mockRestore();
		}
	});
});
