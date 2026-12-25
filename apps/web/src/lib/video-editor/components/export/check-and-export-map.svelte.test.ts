import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import { editorSession } from '../../editor.svelte';
import { editorSelection } from '../../editor-selection.svelte';
import { buildExportReceiptMap, clearExportReceiptsCache } from '../../export/export-time-map';
import { mediaPool } from '../../media/pool.svelte';
import { createDefaultTracks } from '../../project/defaults';
import type { Project } from '../../project/types';
import { sequenceStore } from '../../sequences/sequence-store.svelte';
import { commandHistory } from '../../timeline/commands/command-store.svelte';
import { timelineStore } from '../../timeline/stores/timeline-store.svelte';
import { cutCommands } from '../../commands/cut-commands';
import { editorCommands } from '../../commands/registry';
import { timelineCommands } from '../../commands/timeline-commands';
import CheckVideoSection from './check-video-section.svelte';
import OlderExportTimePopover from '../older-export-time-popover.svelte';
import '../../../../routes/layout.css';

function makeMedia(): MediaMetadata {
	return {
		id: 'm1',
		storageType: 'handle',
		fileName: 'clip.mp4',
		fileSize: 1000,
		mimeType: 'video/mp4',
		duration: 120,
		width: 1920,
		height: 1080,
		fps: 30,
		codec: 'avc',
		bitrate: 0,
		hasAudio: true,
		tags: []
	};
}

let unregister: () => void = () => {};

beforeEach(() => {
	sequenceStore.reset();
	timelineStore.__resetForTesting();
	mediaPool.clear();
	commandHistory.clearHistory();
	clearExportReceiptsCache();
	editorSelection.clear();
	unregister = editorCommands.register([...timelineCommands, ...cutCommands]);
	const tracks = createDefaultTracks();
	sequenceStore.load({ tracks, items: [] }, { width: 1920, height: 1080, fps: 30 });
	editorSession.project = {
		id: 'ui-test-proj',
		name: 'UI Test',
		description: '',
		createdAt: 0,
		updatedAt: 0,
		duration: 10,
		metadata: { width: 1920, height: 1080, fps: 30, backgroundColor: '#000000' },
		timeline: { tracks, items: [] }
	} satisfies Project;
	mediaPool.loadAll([makeMedia()]);
});

afterEach(() => {
	unregister();
	sequenceStore.reset();
	timelineStore.__resetForTesting();
	mediaPool.clear();
	commandHistory.clearHistory();
	clearExportReceiptsCache();
});

it('Check video lists findings, jumps on click, and fixes via the command registry', async () => {
	const v1 = timelineStore.tracks.find((track) => track.kind === 'video')!;
	timelineStore._addItem({
		id: 'c1',
		trackId: v1.id,
		type: 'video',
		mediaId: 'm1',
		label: 'First',
		from: 0,
		durationInFrames: 90,
		sourceStart: 0,
		sourceEnd: 90,
		sourceDuration: 3600,
		sourceFps: 30,
		volume: 1,
		sourceWidth: 1920,
		sourceHeight: 1080,
		transform: { x: 0, y: 0, width: 1920, height: 1080, rotation: 0 }
	});
	// 30-frame gap on V1 between c1 (0..90) and c2 (120..210)
	timelineStore._addItem({
		id: 'c2',
		trackId: v1.id,
		type: 'video',
		mediaId: 'm1',
		label: 'Second',
		from: 120,
		durationInFrames: 90,
		sourceStart: 90,
		sourceEnd: 180,
		sourceDuration: 3600,
		sourceFps: 30,
		volume: 1,
		sourceWidth: 1920,
		sourceHeight: 1080,
		transform: { x: 0, y: 0, width: 1920, height: 1080, rotation: 0 }
	});

	const screen = await render(CheckVideoSection);
	await screen.getByRole('button', { name: 'Check video' }).click();

	const gapRow = screen.container.querySelector('[data-check-finding="gaps"]');
	expect(gapRow).not.toBeNull();

	// Clicking the finding moves the playhead to frame 90
	const jumpButton = gapRow!.querySelector<HTMLButtonElement>('button');
	expect(jumpButton).not.toBeNull();
	jumpButton!.click();
	expect(timelineStore.currentFrame).toBe(90);

	// Clicking Fix runs gap.close; with untranscribed clips, skipped speech checks are shown quietly
	// alongside the partial-clean notice instead of showing "No issues found." alone.
	const fixButton = gapRow!.querySelector<HTMLButtonElement>('[data-check-finding-fix]');
	expect(fixButton).not.toBeNull();
	fixButton!.click();

	await expect.element(screen.getByText('No issues in the checks that ran.')).toBeVisible();
	await expect
		.element(screen.getByText('Skipped speech checks (2 clips have no transcript).'))
		.toBeVisible();
	expect(timelineStore.itemById.get('c2')!.from).toBe(90);
});

it('Check video shows "No issues found." only when nothing was skipped', async () => {
	const v1 = timelineStore.tracks.find((track) => track.kind === 'video')!;
	timelineStore._addItem({
		id: 'still-1',
		trackId: v1.id,
		type: 'image',
		mediaId: 'm1',
		label: 'Title Card',
		from: 0,
		durationInFrames: 90,
		sourceWidth: 1920,
		sourceHeight: 1080,
		transform: { x: 0, y: 0, width: 1920, height: 1080, rotation: 0 }
	});

	const screen = await render(CheckVideoSection);
	await screen.getByRole('button', { name: 'Check video' }).click();

	await expect.element(screen.getByText('No issues found.')).toBeVisible();
	expect(screen.container.querySelector('[data-check-video-skipped]')).toBeNull();
});

it('Go to a time from an older export jumps to the current frame and reports removed material', async () => {
	const v1 = timelineStore.tracks.find((track) => track.kind === 'video')!;
	const originalItems = [
		{
			id: 'intro',
			trackId: v1.id,
			type: 'video' as const,
			mediaId: 'm1',
			label: 'Intro',
			from: 0,
			durationInFrames: 300,
			sourceStart: 0,
			sourceEnd: 300,
			sourceDuration: 3600,
			sourceFps: 30,
			volume: 1
		},
		{
			id: 'main',
			trackId: v1.id,
			type: 'video' as const,
			mediaId: 'm1',
			label: 'Main',
			from: 300,
			durationInFrames: 600,
			sourceStart: 600,
			sourceEnd: 1200,
			sourceDuration: 3600,
			sourceFps: 30,
			volume: 1
		}
	];
	const receipt = buildExportReceiptMap({
		project: {
			...editorSession.project!,
			timeline: { tracks: [...timelineStore.tracks], items: originalItems }
		},
		fileName: 'cut-v1.mp4',
		savedPath: 'projects/ui-test-proj/exports/cut-v1.mp4',
		range: { startFrame: 0, endFrame: 900 },
		mediaList: mediaPool.mediaList
	});

	// Current timeline has Intro removed, so Main now starts at frame 0.
	timelineStore._addItem({ ...originalItems[1]!, from: 0 });

	const onclose = vi.fn();
	const screen = await render(OlderExportTimePopover, { receipts: [receipt], onclose });
	const input = screen.getByRole('textbox');

	// 0:05 was in Intro -> removed
	await input.fill('0:05');
	await screen.getByRole('button', { name: 'Go' }).click();
	await expect
		.element(screen.getByText('That moment was removed from the timeline.'))
		.toBeVisible();
	expect(onclose).not.toHaveBeenCalled();

	// 0:15 was 5s into Main (originally frame 450) -> now frame 150
	await input.fill('0:15');
	await screen.getByRole('button', { name: 'Go' }).click();
	expect(timelineStore.currentFrame).toBe(150);
	expect(onclose).toHaveBeenCalledTimes(1);
});
