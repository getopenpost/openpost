import { beforeEach, describe, expect, it } from 'vitest';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import type { Project, TimelineItem, TimelineTrack } from '../project/types';
import { editorSession } from '../editor.svelte';
import { commandHistory } from '../timeline/commands/command-store.svelte';
import { transitionsStore } from '../timeline/actions/transitions.svelte';
import { timelineStore } from '../timeline/stores/timeline-store.svelte';
import { applySourceEdit, SourceEditError } from './source-edit';

const videoTrack: TimelineTrack = {
	id: 'video',
	name: 'Video',
	kind: 'video',
	height: 96,
	locked: false,
	visible: true,
	muted: false,
	solo: false,
	order: 0
};

const audioTrack: TimelineTrack = {
	id: 'audio',
	name: 'Audio',
	kind: 'audio',
	height: 72,
	locked: false,
	visible: true,
	muted: false,
	solo: false,
	order: 1
};

const media: MediaMetadata = {
	id: 'source',
	storageType: 'workspace',
	fileName: 'source.mp4',
	fileSize: 1000,
	mimeType: 'video/mp4',
	duration: 10,
	width: 1920,
	height: 1080,
	fps: 30,
	codec: 'avc',
	bitrate: 800,
	audioCodec: 'aac',
	tags: ['video']
};

function clip(patch: Partial<TimelineItem>): TimelineItem {
	return {
		id: crypto.randomUUID(),
		trackId: videoTrack.id,
		from: 0,
		durationInFrames: 100,
		label: 'Existing',
		type: 'video',
		mediaId: 'existing',
		sourceStart: 0,
		sourceEnd: 100,
		sourceDuration: 300,
		sourceFps: 30,
		...patch
	};
}

beforeEach(() => {
	commandHistory.clearHistory();
	transitionsStore.setAll([]);
	timelineStore.__resetForTesting();
	timelineStore.setAll({
		tracks: [videoTrack, audioTrack],
		items: [],
		currentFrame: 0,
		fps: 30
	});
	editorSession.clock.seek(0);
	editorSession.project = {
		id: 'project',
		name: 'Project',
		description: '',
		createdAt: 0,
		updatedAt: 0,
		duration: 0,
		metadata: {
			width: 1920,
			height: 1080,
			fps: 30,
			backgroundColor: '#000000'
		},
		timeline: { tracks: [videoTrack, audioTrack], items: [] }
	} satisfies Project;
});

describe('source monitor edits', () => {
	it('overwrites only the covered range and keeps both surrounding tails', () => {
		timelineStore.setAll({
			items: [clip({ id: 'long', from: 0, durationInFrames: 180 })]
		});
		const result = applySourceEdit({
			media,
			inFrame: 0,
			outFrame: 60,
			insertFrame: 60,
			videoEnabled: true,
			audioEnabled: false,
			videoTarget: videoTrack.id,
			audioTarget: 'auto',
			mode: 'overwrite'
		});

		const items = timelineStore.items.toSorted((left, right) => left.from - right.from);
		expect(items.map((item) => [item.from, item.durationInFrames])).toEqual([
			[0, 60],
			[60, 60],
			[120, 60]
		]);
		expect(items.find((item) => result.itemIds.includes(item.id))?.audioDetached).toBe(true);
	});

	it('inserts one clip with embedded audio on the targeted visual track, like Place', () => {
		const result = applySourceEdit({
			media,
			inFrame: 30,
			outFrame: 90,
			insertFrame: 0,
			videoEnabled: true,
			audioEnabled: true,
			videoTarget: 'auto',
			audioTarget: 'auto',
			mode: 'insert'
		});

		expect(timelineStore.items).toHaveLength(1);
		expect(timelineStore.items[0]).toMatchObject({
			id: result.itemIds[0],
			type: 'video',
			trackId: videoTrack.id,
			sourceStart: 30,
			sourceEnd: 90
		});
		expect(timelineStore.items[0]?.audioDetached).toBeUndefined();
		expect(timelineStore.items[0]?.linkedGroupId).toBeUndefined();
	});

	it('rejects a locked explicit destination instead of silently rerouting the edit', () => {
		timelineStore.setAll({
			tracks: [
				{ ...videoTrack, locked: true },
				{ ...videoTrack, id: 'fallback', order: 2 }
			]
		});

		expect(() =>
			applySourceEdit({
				media,
				inFrame: 0,
				outFrame: 30,
				insertFrame: 0,
				videoEnabled: true,
				audioEnabled: false,
				videoTarget: videoTrack.id,
				audioTarget: 'auto',
				mode: 'insert'
			})
		).toThrowError(new SourceEditError('target-locked'));
		expect(timelineStore.items).toHaveLength(0);
	});
});
