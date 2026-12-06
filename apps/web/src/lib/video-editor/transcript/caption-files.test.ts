import { beforeEach, expect, it, describe } from 'vitest';
import { createDefaultTracks } from '../project/defaults';
import { commandHistory } from '../timeline/commands/command-store.svelte';
import { timelineStore } from '../timeline/stores/timeline-store.svelte';
import { captionFileFrameForClip, exportCaptionFile, importCaptionFile } from './caption-files';
import { formatSrt, parseSrt } from './srt';

describe('timeline caption files', () => {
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
});

describe('parseSrt', () => {
	it('parses indexed blocks with comma timestamps', () => {
		const cues = parseSrt(
			'1\n00:00:01,000 --> 00:00:03,500\nHello world\n\n2\n00:00:04,000 --> 00:00:06,000\nSecond cue'
		);
		expect(cues.length).toBe(2);
		expect(cues[0]).toEqual({ startSeconds: 1, endSeconds: 3.5, text: 'Hello world' });
		expect(cues[1]!.startSeconds).toBe(4);
	});

	it('accepts VTT-style dots and skips header/cue-settings', () => {
		const cues = parseSrt(
			'WEBVTT\n\n00:00.000 --> 00:02.000 position:50%\nFirst\n\n00:05.000 --> 00:07.000\nSecond'
		);
		expect(cues.length).toBe(2);
		expect(cues).toEqual([
			{ startSeconds: 0, endSeconds: 2, text: 'First' },
			{ startSeconds: 5, endSeconds: 7, text: 'Second' }
		]);
	});

	it('sorts out-of-order cues and drops empty text', () => {
		const cues = parseSrt(
			'1\n00:00:05,000 --> 00:00:06,000\nlater\n\n2\n00:00:01,000 --> 00:00:02,000\n\n3\n00:00:00,500 --> 00:00:01,000\nfirst'
		);
		expect(cues.map((cue) => cue.text)).toEqual(['first', 'later']);
	});
});

describe('formatSrt', () => {
	it('serializes numbered blocks that round-trip through the parser', () => {
		const srt = formatSrt([
			{ startSeconds: 0.5, endSeconds: 2, text: 'Alpha\nBeta' },
			{ startSeconds: 61.25, endSeconds: 63, text: 'Gamma' }
		]);
		expect(srt).toBe(
			'1\n00:00:00,500 --> 00:00:02,000\nAlpha\nBeta\n\n2\n00:01:01,250 --> 00:01:03,000\nGamma'
		);
		const cues = parseSrt(srt);
		expect(cues.length).toBe(2);
		expect(cues[0]!.startSeconds).toBeCloseTo(0.5);
		expect(cues[0]!.text).toBe('Alpha\nBeta');
		expect(cues[1]!.endSeconds).toBe(63);
	});
});
