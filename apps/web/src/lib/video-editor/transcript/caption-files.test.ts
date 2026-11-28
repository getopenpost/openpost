import { beforeEach, expect, it } from 'vitest';
import { createDefaultTracks } from '../project/defaults';
import { commandHistory } from '../timeline/commands/command-store.svelte';
import { timelineStore } from '../timeline/stores/timeline-store.svelte';
import { captionFileFrameForClip, exportCaptionFile, importCaptionFile } from './caption-files';

const SRT =
	'1\n00:00:01,000 --> 00:00:02,000\nTrimmed away\n\n2\n00:00:04,000 --> 00:00:05,500\nKept';

beforeEach(() => {
	timelineStore.__resetForTesting();
	commandHistory.clearHistory();
	timelineStore.setAll({ fps: 30, tracks: createDefaultTracks(), items: [] });
});

it('lines a caption file up with a clip trimmed at its start and undoes in one step', () => {
	const clip = {
		id: 'clip',
		type: 'video' as const,
		trackId: 'track-video-main',
		mediaId: 'media',
		label: 'Talk',
		from: 30,
		durationInFrames: 300,
		sourceFps: 30,
		sourceStart: 90,
		sourceEnd: 390
	};
	timelineStore._setItems([clip]);
	// Source second 0 sits 3 s before the clip's first visible frame.
	expect(captionFileFrameForClip(clip, 30)).toBe(-60);

	const id = importCaptionFile(SRT, { fileName: 'talk.srt', atFrame: -60 });
	const caption = timelineStore.itemById.get(id)!;

	// The first cue ends before the sequence starts, so only the second one lands.
	expect(caption.cues?.map((cue) => [cue.startFrame, cue.endFrame, cue.text])).toEqual([
		[60, 105, 'Kept']
	]);
	expect(caption.captionSource).toMatchObject({ type: 'subtitle-import', format: 'srt' });
	commandHistory.undo();
	expect(timelineStore.itemById.get(id)).toBeUndefined();
});

it('exports the same cues as SRT and WebVTT', () => {
	importCaptionFile(SRT, { fileName: 'talk.vtt' });

	expect(exportCaptionFile(timelineStore.items, 30, 'srt')).toBe(
		'1\n00:00:01,000 --> 00:00:02,000\nTrimmed away\n\n2\n00:00:04,000 --> 00:00:05,500\nKept'
	);
	expect(exportCaptionFile(timelineStore.items, 30, 'vtt')).toBe(
		'WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nTrimmed away\n\n00:00:04.000 --> 00:00:05.500\nKept\n'
	);
});
