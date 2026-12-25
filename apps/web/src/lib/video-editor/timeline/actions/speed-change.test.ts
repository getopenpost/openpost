import { beforeEach, describe, expect, it } from 'vitest';
import type { TimelineItem, TimelineTrack } from '../../project/types';
import { commandHistory } from '../commands/command-store.svelte';
import { captureSnapshot } from '../commands/snapshot.svelte';
import { timelineStore } from '../stores/timeline-store.svelte';
import { transitionsStore } from './transitions-store.svelte';
import { addTransition } from './transitions.svelte';
import { setClipSpeed } from './clip-edits';
import {
	addItemsSpeedPoint,
	addMarker,
	setItemsReversed,
	setItemsSpeedLive,
	updateItemsSpeedPoint,
	updateMarker
} from './items';
import { editorCommands } from '../../commands/registry';
import { timelineCommands } from '../../commands/timeline-commands';
import { runAgentCommandSync, agentCommand } from '#lib/editor-agent/command-catalog.ts';
import { importCaptionFile } from '../../transcript/caption-files';
import { planRateStretchGesture } from '../edit-gesture';
import { applyRateStretchFromBaseline } from './speed-change';

function makeTracks(): TimelineTrack[] {
	return [
		{
			id: 'track-captions',
			name: 'Captions',
			kind: 'video',
			order: 0,
			height: 48,
			locked: false,
			syncLock: true,
			visible: true,
			muted: false,
			solo: false
		},
		{
			id: 'track-overlay',
			name: 'Overlay',
			kind: 'video',
			order: 1,
			height: 48,
			locked: false,
			syncLock: true,
			visible: true,
			muted: false,
			solo: false
		},
		{
			id: 'track-video',
			name: 'V1',
			kind: 'video',
			order: 2,
			height: 64,
			locked: false,
			syncLock: true,
			visible: true,
			muted: false,
			solo: false
		},
		{
			id: 'track-audio',
			name: 'A1',
			kind: 'audio',
			order: 3,
			height: 48,
			locked: false,
			syncLock: true,
			visible: true,
			muted: false,
			solo: false
		},
		{
			id: 'track-music',
			name: 'Music',
			kind: 'audio',
			order: 4,
			height: 48,
			locked: false,
			syncLock: false,
			visible: true,
			muted: false,
			solo: false
		}
	];
}

function videoClip(overrides: Partial<TimelineItem> = {}): TimelineItem {
	const duration = overrides.durationInFrames ?? 300;
	const sourceStart = overrides.sourceStart ?? 0;
	return {
		id: 'clip-1',
		trackId: 'track-video',
		from: 0,
		durationInFrames: duration,
		label: 'Clip',
		type: 'video',
		mediaId: 'media-1',
		sourceStart,
		sourceEnd: overrides.sourceEnd ?? sourceStart + duration,
		sourceDuration: overrides.sourceDuration ?? sourceStart + duration + 120,
		sourceFps: 30,
		speed: 1,
		...overrides
	};
}

function transcriptCaption(
	clip: TimelineItem,
	words: Array<{ text: string; startSeconds: number; endSeconds: number }>,
	overrides: Partial<TimelineItem> = {}
): TimelineItem {
	const fps = 30;
	const sourceStartSeconds = (clip.sourceStart ?? 0) / (clip.sourceFps ?? fps);
	const sourceEndSeconds = (clip.sourceEnd ?? clip.durationInFrames) / (clip.sourceFps ?? fps);
	return {
		id: `cap-${clip.id}`,
		trackId: 'track-captions',
		from: clip.from,
		durationInFrames: clip.durationInFrames,
		label: 'Captions',
		type: 'subtitle',
		captionSource: {
			type: 'transcript',
			clipId: clip.id,
			mediaId: clip.mediaId ?? 'media-1',
			sourceStartSeconds,
			sourceEndSeconds,
			playbackSpeed: clip.speed ?? 1,
			isReversed: clip.isReversed === true
		},
		cues: [
			{
				id: `cue-${clip.id}`,
				startFrame: Math.round((words[0]!.startSeconds - sourceStartSeconds) * fps),
				endFrame: Math.round((words.at(-1)!.endSeconds - sourceStartSeconds) * fps),
				text: words.map((w) => w.text).join(' '),
				words: words.map((w, idx) => ({
					id: `w-${clip.id}-${idx}`,
					startFrame: Math.round((w.startSeconds - sourceStartSeconds) * fps),
					endFrame: Math.round((w.endSeconds - sourceStartSeconds) * fps),
					text: w.text
				}))
			}
		],
		...overrides
	};
}

let unregisterCommands: (() => void) | null = null;

beforeEach(() => {
	timelineStore.__resetForTesting();
	transitionsStore.setAll([]);
	timelineStore.setAll({ tracks: makeTracks(), fps: 30 });
	commandHistory.clearHistory();
	unregisterCommands?.();
	unregisterCommands = editorCommands.register(timelineCommands);
});

describe('confirmed speed-change faults', () => {
	it('rebuilds transcript captions and ripples the next clip at 2x without a gap', () => {
		const first = videoClip({ id: 'c1', from: 0, durationInFrames: 300, mediaId: 'm1' });
		const second = videoClip({ id: 'c2', from: 300, durationInFrames: 300, mediaId: 'm2' });
		const cap1 = transcriptCaption(first, [
			{ text: 'Hello', startSeconds: 1, endSeconds: 2 },
			{ text: 'world', startSeconds: 6, endSeconds: 8 }
		]);
		const cap2 = transcriptCaption(second, [{ text: 'Next', startSeconds: 1, endSeconds: 2 }]);
		timelineStore._setItems([first, second, cap1, cap2]);

		const res = setClipSpeed({ itemId: 'c1', rate: 2 });
		expect(res.ok).toBe(true);

		// Clip 1 becomes 5 s (150 frames); Clip 2 ripples to frame 150 (no 5 s black gap).
		expect(timelineStore.itemById.get('c1')).toMatchObject({
			from: 0,
			durationInFrames: 150,
			speed: 2
		});
		expect(timelineStore.itemById.get('c2')).toMatchObject({
			from: 150,
			durationInFrames: 300
		});

		// Captions for clip 1 rebuild from source time: 1..2s -> 15..30f, 6..8s -> 90..120f.
		const updatedCap1 = timelineStore.itemById.get('cap-c1')!;
		expect(updatedCap1.from).toBe(0);
		expect(updatedCap1.durationInFrames).toBe(150);
		const words1 = updatedCap1.cues!.flatMap((cue) => cue.words ?? []);
		expect(words1.map((w) => [w.text, w.startFrame, w.endFrame])).toEqual([
			['Hello', 15, 30],
			['world', 90, 120]
		]);

		// Captions for clip 2 follow clip 2's rippled start.
		expect(timelineStore.itemById.get('cap-c2')?.from).toBe(150);
	});

	it('allows slowing a clip to 0.5x when another clip follows it by rippling later clips', () => {
		const first = videoClip({ id: 'c1', from: 0, durationInFrames: 300 });
		const second = videoClip({ id: 'c2', from: 300, durationInFrames: 300 });
		timelineStore._setItems([first, second]);

		const res = setClipSpeed({ itemId: 'c1', rate: 0.5 });
		expect(res.ok).toBe(true);
		expect(timelineStore.itemById.get('c1')).toMatchObject({
			from: 0,
			durationInFrames: 600,
			speed: 0.5
		});
		expect(timelineStore.itemById.get('c2')).toMatchObject({
			from: 600,
			durationInFrames: 300
		});
	});

	it('supports keeping other clips in place and reports the slowest fitting rate when blocked', () => {
		const first = videoClip({ id: 'c1', from: 0, durationInFrames: 300 });
		// 5 s (150 frame) gap after c1 -> max duration in place is 450 frames -> slowest fitting rate ~ 0.67x
		const second = videoClip({ id: 'c2', from: 450, durationInFrames: 300 });
		timelineStore._setItems([first, second]);

		const blocked = setClipSpeed({ itemId: 'c1', rate: 0.5, ripple: false });
		expect(blocked.ok).toBe(false);
		if (!blocked.ok) {
			expect(blocked.minFittingRate).toBeCloseTo(0.67, 2);
		}
		expect(timelineStore.itemById.get('c1')?.durationInFrames).toBe(300);
		expect(timelineStore.itemById.get('c2')?.from).toBe(450);

		// A speed that fits in place leaves later clips unmoved.
		const spedUp = setClipSpeed({ itemId: 'c1', rate: 2, ripple: false });
		expect(spedUp.ok).toBe(true);
		expect(timelineStore.itemById.get('c1')?.durationInFrames).toBe(150);
		expect(timelineStore.itemById.get('c2')?.from).toBe(450);
	});
});

describe('captions on reverse, ramps, spanning layers, detached and imported subtitles', () => {
	it('rebuilds transcript captions when reversing a clip', () => {
		const first = videoClip({ id: 'c1', from: 0, durationInFrames: 300, mediaId: 'm1' });
		const cap1 = transcriptCaption(first, [
			{ text: 'First', startSeconds: 1, endSeconds: 2 },
			{ text: 'Last', startSeconds: 7, endSeconds: 8 }
		]);
		timelineStore._setItems([first, cap1]);

		expect(setItemsReversed(['c1'], true)).toEqual(['c1']);
		const updated = timelineStore.itemById.get('cap-c1')!;
		const words = updated.cues!.flatMap((cue) => cue.words ?? []);
		// Reversed 10 s clip: source 7..8 s plays at 2..3 s (60..90 f); source 1..2 s plays at 8..9 s (240..270 f).
		expect(words.map((w) => [w.text, w.startFrame, w.endFrame])).toEqual([
			['Last', 60, 90],
			['First', 240, 270]
		]);

		commandHistory.undo();
		const restoredWords = timelineStore.itemById
			.get('cap-c1')!
			.cues!.flatMap((cue) => cue.words ?? []);
		expect(restoredWords.map((w) => [w.text, w.startFrame, w.endFrame])).toEqual([
			['First', 30, 60],
			['Last', 210, 240]
		]);
	});

	it('rebuilds transcript captions on a single caption layer spanning many clips', () => {
		const c1 = videoClip({ id: 'c1', from: 0, durationInFrames: 300, mediaId: 'm1' });
		const c2 = videoClip({ id: 'c2', from: 300, durationInFrames: 300, mediaId: 'm2' });
		const c3 = videoClip({ id: 'c3', from: 600, durationInFrames: 300, mediaId: 'm3' });
		const sharedCaption: TimelineItem = {
			id: 'cap-all',
			trackId: 'track-captions',
			from: 0,
			durationInFrames: 900,
			label: 'Captions',
			type: 'subtitle',
			captionSource: {
				type: 'transcript',
				clipId: 'c1',
				mediaId: 'm1',
				sourceStartSeconds: 0,
				sourceEndSeconds: 10,
				playbackSpeed: 1,
				isReversed: false
			},
			cues: [
				{
					id: 'q1',
					startFrame: 30,
					endFrame: 60,
					text: 'Alpha',
					words: [{ id: 'w1', startFrame: 30, endFrame: 60, text: 'Alpha' }]
				},
				{
					id: 'q2',
					startFrame: 360,
					endFrame: 420,
					text: 'Beta',
					words: [{ id: 'w2', startFrame: 360, endFrame: 420, text: 'Beta' }]
				},
				{
					id: 'q3',
					startFrame: 630,
					endFrame: 660,
					text: 'Gamma',
					words: [{ id: 'w3', startFrame: 630, endFrame: 660, text: 'Gamma' }]
				}
			]
		};
		timelineStore._setItems([c1, c2, c3, sharedCaption]);

		expect(setClipSpeed({ itemId: 'c2', rate: 2 }).ok).toBe(true);
		const updated = timelineStore.itemById.get('cap-all')!;
		expect(updated.from).toBe(0);
		expect(updated.durationInFrames).toBe(750);
		const words = updated.cues!.flatMap((cue) => cue.words ?? []);
		// Alpha untouched (30..60), Beta in c2 halved from +60..+120 -> +30..+60 (330..360), Gamma rippled by -150 (480..510).
		expect(words.map((w) => [w.text, w.startFrame, w.endFrame])).toEqual([
			['Alpha', 30, 60],
			['Beta', 330, 360],
			['Gamma', 480, 510]
		]);
	});

	it('scales detached and imported captions fully inside the clip, and leaves spanning imported captions untouched inside it', () => {
		const c1 = videoClip({ id: 'c1', from: 0, durationInFrames: 300, mediaId: 'm1' });
		const c2 = videoClip({ id: 'c2', from: 300, durationInFrames: 300, mediaId: 'm2' });
		const detachedInside = transcriptCaption(
			c1,
			[{ text: 'Edited', startSeconds: 2, endSeconds: 4 }],
			{
				id: 'cap-detached',
				from: 60,
				durationInFrames: 120,
				captionSource: {
					type: 'transcript',
					clipId: 'c1',
					mediaId: 'm1',
					detached: true
				},
				cues: [
					{
						id: 'qd',
						startFrame: 0,
						endFrame: 60,
						text: 'Edited',
						words: [{ id: 'wd', startFrame: 0, endFrame: 60, text: 'Edited' }]
					}
				]
			}
		);
		timelineStore._setItems([c1, c2, detachedInside]);
		// Imported SRT fully inside c1 (1s..5s)
		const importedInsideId = importCaptionFile('1\n00:00:01,000 --> 00:00:05,000\nInside\n', {
			fileName: 'inside.srt'
		});
		// Imported SRT spanning both c1 and c2 (2s..14s)
		const importedSpanningId = importCaptionFile(
			'1\n00:00:02,000 --> 00:00:04,000\nFirst part\n\n2\n00:00:12,000 --> 00:00:14,000\nSecond part\n',
			{ fileName: 'spanning.srt' }
		);

		expect(setClipSpeed({ itemId: 'c1', rate: 2 }).ok).toBe(true);

		// Detached caption inside c1 scales 2x: [60, 180] -> [30, 90], local cue 0..60 -> 0..30.
		const detachedAfter = timelineStore.itemById.get('cap-detached')!;
		expect(detachedAfter.from).toBe(30);
		expect(detachedAfter.durationInFrames).toBe(60);
		expect(detachedAfter.cues![0]).toMatchObject({ startFrame: 0, endFrame: 30 });

		// Imported caption fully inside c1 scales 2x: [30, 150] -> [15, 75], absolute cue 30..150 -> 15..75.
		const importedInside = timelineStore.itemById.get(importedInsideId)!;
		expect(importedInside.from).toBe(15);
		expect(importedInside.durationInFrames).toBe(60);
		expect(importedInside.cues![0]).toMatchObject({ startFrame: 15, endFrame: 75 });

		// Spanning imported caption is NOT cut and its cue inside c1's range stays as it was (60..120).
		const importedSpanning = timelineStore.itemById.get(importedSpanningId)!;
		expect(importedSpanning).toBeDefined();
		expect(importedSpanning.cues![0]).toMatchObject({
			startFrame: 60,
			endFrame: 120,
			text: 'First part'
		});
	});
});

describe('markers, overlays, transitions, live drag and agent commands', () => {
	it('moves markers, keeps contained overlays in relative position, and preserves fitting transitions', () => {
		const c1 = videoClip({
			id: 'c1',
			from: 0,
			durationInFrames: 300,
			sourceStart: 30,
			sourceEnd: 330,
			sourceDuration: 420
		});
		const c2 = videoClip({
			id: 'c2',
			from: 300,
			durationInFrames: 300,
			sourceStart: 30,
			sourceEnd: 330,
			sourceDuration: 420
		});
		const titleInside: TimelineItem = {
			id: 'title-1',
			trackId: 'track-overlay',
			from: 60,
			durationInFrames: 120,
			label: 'Lower third',
			type: 'text',
			text: 'Intro'
		};
		const titleLater: TimelineItem = {
			id: 'title-2',
			trackId: 'track-overlay',
			from: 330,
			durationInFrames: 90,
			label: 'Chapter 2',
			type: 'text',
			text: 'Part 2'
		};
		const music: TimelineItem = {
			id: 'music-1',
			trackId: 'track-music',
			from: 0,
			durationInFrames: 600,
			label: 'Bed.wav',
			type: 'audio',
			mediaId: 'music-media',
			sourceStart: 0,
			sourceEnd: 600,
			sourceDuration: 600,
			sourceFps: 30
		};
		timelineStore._setItems([c1, c2, titleInside, titleLater, music]);
		const m1 = addMarker(0);
		updateMarker(m1, { label: 'Intro' });
		const m2 = addMarker(300);
		updateMarker(m2, { label: 'Chapter 2' });
		const transitionId = addTransition('c1', 'c2', 'crossfade', 20);

		expect(setClipSpeed({ itemId: 'c1', rate: 2 }).ok).toBe(true);

		// Clip 2 rippled to 150; transition (20 frames, handles = 15 frames each at 2x >= 10) survives!
		expect(timelineStore.itemById.get('c2')?.from).toBe(150);
		expect(transitionsStore.list.some((t) => t.id === transitionId)).toBe(true);

		// Markers moved with clips.
		expect(timelineStore.markers.find((m) => m.id === m1)?.frame).toBe(0);
		expect(timelineStore.markers.find((m) => m.id === m2)?.frame).toBe(150);

		// Contained title kept relative position [20%..60%] of 150 frames -> [30..90] (dur 60).
		expect(timelineStore.itemById.get('title-1')).toMatchObject({
			from: 30,
			durationInFrames: 60
		});
		// Later title rippled by -150 -> 180.
		expect(timelineStore.itemById.get('title-2')?.from).toBe(180);

		// Independent music bed (syncLock: false) stayed intact and uncut.
		expect(timelineStore.itemById.get('music-1')).toMatchObject({
			from: 0,
			durationInFrames: 600
		});
	});

	it('updates 50 clips in one clip.speed agent call and one undo step, returning new starts and durations', () => {
		const clips: TimelineItem[] = [];
		for (let i = 0; i < 50; i++) {
			clips.push(
				videoClip({
					id: `c-${i}`,
					from: i * 120,
					durationInFrames: 120,
					mediaId: `m-${i}`,
					sourceStart: 0,
					sourceEnd: 120,
					sourceDuration: 120
				})
			);
		}
		timelineStore._setItems(clips);
		const beforeDepth = commandHistory.undoStack.length;

		const cmd = agentCommand('clip.speed');
		const result = runAgentCommandSync(
			cmd,
			{ itemIds: clips.map((c) => c.id), rate: 2, ripple: true },
			'actions[0]'
		);

		expect(commandHistory.undoStack.length).toBe(beforeDepth + 1);
		expect(timelineStore.maxItemEndFrame).toBe(3000);
		expect(Array.isArray(result.clips)).toBe(true);
		const reported = Array.isArray(result.clips) ? result.clips : [];
		expect(reported).toHaveLength(50);
		expect(reported[0]).toMatchObject({ itemId: 'c-0', from: 0, durationInFrames: 60 });
		expect(reported[49]).toMatchObject({ itemId: 'c-49', from: 49 * 60, durationInFrames: 60 });

		commandHistory.undo();
		expect(timelineStore.maxItemEndFrame).toBe(6000);
		expect(timelineStore.itemById.get('c-49')?.from).toBe(49 * 120);
	});

	it('creates a speed ramp through clip.speedRamp, ripples later clips, and rebuilds captions', () => {
		const c1 = videoClip({ id: 'c1', from: 0, durationInFrames: 300, mediaId: 'm1' });
		const c2 = videoClip({ id: 'c2', from: 300, durationInFrames: 300, mediaId: 'm2' });
		const cap1 = transcriptCaption(c1, [
			{ text: 'Slow', startSeconds: 2, endSeconds: 3 },
			{ text: 'Fast', startSeconds: 6, endSeconds: 8 }
		]);
		timelineStore._setItems([c1, c2, cap1]);

		const cmd = agentCommand('clip.speedRamp');
		const result = runAgentCommandSync(
			cmd,
			{
				itemId: 'c1',
				points: [
					{ sourceSeconds: 0, rate: 1, easing: 'hold' },
					{ sourceSeconds: 5, rate: 2, easing: 'hold' },
					{ sourceSeconds: 10, rate: 2, easing: 'hold' }
				]
			},
			'actions[0]'
		);

		// First 5s at 1x (150f) + last 5s at 2x (75f) = 225f.
		expect(timelineStore.itemById.get('c1')?.durationInFrames).toBe(225);
		expect(timelineStore.itemById.get('c2')?.from).toBe(225);
		expect(result.clips).toEqual([
			expect.objectContaining({ itemId: 'c1', from: 0, durationInFrames: 225 })
		]);

		// Captions rebuilt through nonlinear ramp:
		// Slow (2..3s in 1x half) -> 60..90f; Fast (6..8s in 2x half) -> 150 + 15..45 = 165..195f.
		const words = timelineStore.itemById.get('cap-c1')!.cues!.flatMap((cue) => cue.words ?? []);
		expect(words.map((w) => [w.text, w.startFrame, w.endFrame])).toEqual([
			['Slow', 60, 90],
			['Fast', 165, 195]
		]);
	});

	it('measures every live slider move from the state before the drag, with 300 clips', () => {
		const items: TimelineItem[] = [];
		for (let i = 0; i < 300; i++) {
			items.push(
				videoClip({
					id: `c-${i}`,
					from: i * 150,
					durationInFrames: 150,
					mediaId: `m-${i}`,
					sourceStart: 0,
					sourceEnd: 150,
					sourceDuration: 150
				})
			);
		}
		timelineStore._setItems(items);
		const baseline = captureSnapshot();

		const rates = [1.2, 1.5, 2.0, 0.75, 0.5, 1.0, 1.8, 1.25];
		for (const rate of rates) setItemsSpeedLive(['c-0'], rate, { ripple: true, baseline });

		// Final state matches 1.25x from baseline cleanly with zero drift.
		expect(timelineStore.itemById.get('c-0')?.durationInFrames).toBe(120);
		expect(timelineStore.itemById.get('c-1')?.from).toBe(120);
		expect(timelineStore.itemById.get('c-299')?.from).toBe(120 + 298 * 150);
	});
});

describe('60-clip sequence with five sped-up sections', () => {
	it('keeps captions, chapters, music and total length exact across five 1.25x to 2x sections', () => {
		const clipDur = 150; // 5 s at 30 fps
		const items: TimelineItem[] = [];
		for (let i = 0; i < 60; i++) {
			const c = videoClip({
				id: `clip-${i}`,
				from: i * clipDur,
				durationInFrames: clipDur,
				mediaId: `media-${i}`,
				sourceStart: 0,
				sourceEnd: clipDur,
				sourceDuration: clipDur + 60
			});
			items.push(
				c,
				transcriptCaption(c, [
					{ text: `WordA${i}`, startSeconds: 1, endSeconds: 2 },
					{ text: `WordB${i}`, startSeconds: 3, endSeconds: 4 }
				])
			);
		}
		// Music bed running continuously under all 60 clips on an independent music track (syncLock: false)
		const music: TimelineItem = {
			id: 'music-bed',
			trackId: 'track-music',
			from: 0,
			durationInFrames: 60 * clipDur,
			label: 'Soundtrack.wav',
			type: 'audio',
			mediaId: 'music-file',
			sourceStart: 0,
			sourceEnd: 60 * clipDur,
			sourceDuration: 60 * clipDur,
			sourceFps: 30
		};
		items.push(music);
		timelineStore._setItems(items);

		// Six chapter markers at clips 0, 10, 20, 30, 40, 50
		const chapterIndices = [0, 10, 20, 30, 40, 50];
		const chapterIds = chapterIndices.map((clipIndex, idx) => {
			const id = addMarker(clipIndex * clipDur);
			updateMarker(id, { label: `Chapter ${idx + 1}` });
			return id;
		});

		// Five sections (5 clips each) sped up from 1.25x to 2x
		const sections: Array<{ start: number; count: number; rate: number }> = [
			{ start: 2, count: 5, rate: 1.25 },
			{ start: 12, count: 5, rate: 1.5 },
			{ start: 24, count: 5, rate: 1.6 },
			{ start: 35, count: 5, rate: 1.75 },
			{ start: 48, count: 5, rate: 2.0 }
		];

		const cmd = agentCommand('clip.speed');
		for (const section of sections) {
			const ids = Array.from(
				{ length: section.count },
				(_, offset) => `clip-${section.start + offset}`
			);
			runAgentCommandSync(cmd, { itemIds: ids, rate: section.rate, ripple: true }, 'batch');
		}

		// Independently calculate expected duration and start of every clip
		const rateByIndex = new Map<number, number>();
		for (const section of sections) {
			for (let i = section.start; i < section.start + section.count; i++) {
				rateByIndex.set(i, section.rate);
			}
		}

		let expectedFrom = 0;
		for (let i = 0; i < 60; i++) {
			const rate = rateByIndex.get(i) ?? 1;
			const expectedDur = Math.floor(clipDur / rate);
			const clip = timelineStore.itemById.get(`clip-${i}`)!;
			expect(clip.from).toBe(expectedFrom);
			expect(clip.durationInFrames).toBe(expectedDur);

			const cap = timelineStore.itemById.get(`cap-clip-${i}`)!;
			expect(cap.from).toBe(expectedFrom);
			expect(cap.durationInFrames).toBe(expectedDur);
			const words = cap.cues!.flatMap((cue) => cue.words ?? []);
			expect(words.map((w) => w.text)).toEqual([`WordA${i}`, `WordB${i}`]);
			expect(words[0]!.startFrame).toBe(Math.round((1 / rate) * 30));
			expect(words[0]!.endFrame).toBe(Math.round((2 / rate) * 30));
			expect(words[1]!.startFrame).toBe(Math.round((3 / rate) * 30));
			expect(words[1]!.endFrame).toBe(Math.round((4 / rate) * 30));

			expectedFrom += expectedDur;
		}

		// Total video length is exact, with zero gaps!
		const lastClip = timelineStore.itemById.get('clip-59')!;
		expect(lastClip.from + lastClip.durationInFrames).toBe(expectedFrom);

		// Every chapter marker sits on the exact new start of its section's first clip
		chapterIndices.forEach((clipIndex, idx) => {
			const expectedMarkerFrame = timelineStore.itemById.get(`clip-${clipIndex}`)!.from;
			const marker = timelineStore.markers.find((m) => m.id === chapterIds[idx])!;
			expect(marker.frame).toBe(expectedMarkerFrame);
		});

		// Music bed stayed completely uncut and unmoved
		expect(timelineStore.itemById.get('music-bed')).toMatchObject({
			from: 0,
			durationInFrames: 60 * clipDur
		});

		// Undoing all 5 batch operations restores the original 60-clip timeline completely
		for (let step = 0; step < sections.length; step++) commandHistory.undo();
		expect(timelineStore.itemById.get('clip-59')?.from).toBe(59 * clipDur);
		expect(timelineStore.markers.find((m) => m.id === chapterIds[5])?.frame).toBe(50 * clipDur);
	});
});

describe('rate stretch, UI speed ramp points, clipSeconds ramps, sync-locked audio and transition pruning', () => {
	it('updates captions, markers, overlays and sync-locked tracks during rate stretch', () => {
		const c1 = videoClip({ id: 'c1', from: 0, durationInFrames: 300, mediaId: 'm1' });
		const c2 = videoClip({ id: 'c2', from: 300, durationInFrames: 300, mediaId: 'm2' });
		const cap1 = transcriptCaption(c1, [{ text: 'Stretch', startSeconds: 2, endSeconds: 4 }]);
		const title: TimelineItem = {
			id: 't1',
			trackId: 'track-overlay',
			from: 60,
			durationInFrames: 120,
			label: 'Title',
			type: 'text',
			text: 'Title'
		};
		timelineStore._setItems([c1, c2, cap1, title]);
		const m2 = addMarker(300);

		const baseline = captureSnapshot();
		// Drag end edge left by 150 frames -> 2x speed (150 frames)
		const plan = planRateStretchGesture(c1, 'end', -150, baseline.items, 30, [], 1, []);
		expect(plan).not.toBeNull();
		applyRateStretchFromBaseline({
			baseline,
			anchorId: 'c1',
			handle: 'end',
			anchorPatch: plan!.patch,
			linkedPatches: plan!.linkedPatches,
			moves: plan!.moves,
			ripple: true
		});

		expect(timelineStore.itemById.get('c1')?.durationInFrames).toBe(150);
		expect(timelineStore.itemById.get('c2')?.from).toBe(150);
		expect(timelineStore.markers.find((m) => m.id === m2)?.frame).toBe(150);
		expect(timelineStore.itemById.get('t1')).toMatchObject({ from: 30, durationInFrames: 60 });
		const words = timelineStore.itemById.get('cap-c1')!.cues!.flatMap((cue) => cue.words ?? []);
		expect(words.map((w) => [w.text, w.startFrame, w.endFrame])).toEqual([['Stretch', 30, 60]]);
	});

	it('supports clipSeconds points and empty points (clear) in clip.speedRamp', () => {
		const c1 = videoClip({ id: 'c1', from: 0, durationInFrames: 300, mediaId: 'm1' });
		const c2 = videoClip({ id: 'c2', from: 300, durationInFrames: 300, mediaId: 'm2' });
		timelineStore._setItems([c1, c2]);

		const cmd = agentCommand('clip.speedRamp');
		runAgentCommandSync(
			cmd,
			{
				itemId: 'c1',
				easing: 'smooth',
				points: [
					{ clipSeconds: 0, rate: 1 },
					{ clipSeconds: 5, rate: 2 },
					{ clipSeconds: 10, rate: 2 }
				]
			},
			'ramp'
		);
		const rampedDur = timelineStore.itemById.get('c1')!.durationInFrames;
		expect(rampedDur).toBeLessThan(300);
		expect(timelineStore.itemById.get('c2')!.from).toBe(rampedDur);

		// Clearing the ramp returns clip 1 to 1x (300 frames) and ripples clip 2 back to 300.
		runAgentCommandSync(cmd, { itemId: 'c1', points: [] }, 'clear');
		expect(timelineStore.itemById.get('c1')?.durationInFrames).toBe(300);
		expect(timelineStore.itemById.get('c1')?.speedRamp).toBeUndefined();
		expect(timelineStore.itemById.get('c2')?.from).toBe(300);
	});

	it('ripples UI speed-ramp point edits and blocks when ripple is false and blocked by neighbor', () => {
		const c1 = videoClip({ id: 'c1', from: 0, durationInFrames: 300, mediaId: 'm1' });
		const c2 = videoClip({ id: 'c2', from: 300, durationInFrames: 300, mediaId: 'm2' });
		timelineStore._setItems([c1, c2]);

		const added = addItemsSpeedPoint(['c1'], 150);
		expect(added.changed).toEqual(['c1']);
		const midPointId = added.pointId!;

		// Slowing middle point with ripple: false is blocked because c2 touches c1.
		const blocked = updateItemsSpeedPoint(['c1'], midPointId, { speed: 0.5 }, { ripple: false });
		expect(blocked.blocked).toBe(true);
		expect(blocked.changed).toEqual([]);

		// With ripple: true (default), slowing middle point succeeds and moves c2 right.
		const rippled = updateItemsSpeedPoint(['c1'], midPointId, { speed: 0.5 });
		expect(rippled.changed).toEqual(['c1']);
		const grownDur = timelineStore.itemById.get('c1')!.durationInFrames;
		expect(grownDur).toBeGreaterThan(300);
		expect(timelineStore.itemById.get('c2')!.from).toBe(grownDur);
	});

	it('prunes a transition that no longer fits after extreme speed-up, while keeping fitting ones', () => {
		const c1 = videoClip({
			id: 'c1',
			from: 0,
			durationInFrames: 300,
			sourceStart: 30,
			sourceEnd: 330,
			sourceDuration: 360
		});
		const c2 = videoClip({
			id: 'c2',
			from: 300,
			durationInFrames: 300,
			sourceStart: 30,
			sourceEnd: 330,
			sourceDuration: 360
		});
		timelineStore._setItems([c1, c2]);
		// 30-frame transition requires 15 frames of handle on c1's end (30 source frames available).
		// At 2x: 30 / 2 = 15 frames -> survives. At 4x: 30 / 4 = 7 frames < 15 -> pruned!
		addTransition('c1', 'c2', 'crossfade', 30);
		expect(transitionsStore.list).toHaveLength(1);

		expect(setClipSpeed({ itemId: 'c1', rate: 2 }).ok).toBe(true);
		expect(transitionsStore.list).toHaveLength(1);

		expect(setClipSpeed({ itemId: 'c1', rate: 4 }).ok).toBe(true);
		expect(transitionsStore.list).toHaveLength(0);
	});

	it.each([
		{ rate: 2, laterStart: 150, logoEnd: 450 },
		{ rate: 0.5, laterStart: 600, logoEnd: 900 }
	])(
		'keeps music whole and a logo on screen across a change to $rate x',
		({ rate, laterStart, logoEnd }) => {
			const c1 = videoClip({ id: 'c1', from: 0, durationInFrames: 300, mediaId: 'm1' });
			const c2 = videoClip({ id: 'c2', from: 300, durationInFrames: 300, mediaId: 'm2' });
			const music: TimelineItem = {
				id: 'music',
				trackId: 'track-audio',
				from: 0,
				durationInFrames: 600,
				label: 'song.wav',
				type: 'audio',
				mediaId: 'a1',
				sourceStart: 0,
				sourceEnd: 600,
				sourceDuration: 600,
				sourceFps: 30
			};
			const logo: TimelineItem = {
				id: 'logo',
				trackId: 'track-overlay',
				from: 0,
				durationInFrames: 600,
				label: 'Logo',
				type: 'image',
				mediaId: 'logo-file'
			};
			timelineStore._setItems([c1, c2, music, logo]);

			const res = setClipSpeed({ itemId: 'c1', rate });
			expect(res.ok && res.syncLockCuts).toEqual([]);
			expect(timelineStore.items).toHaveLength(4);
			expect(timelineStore.itemById.get('c2')?.from).toBe(laterStart);
			expect(timelineStore.itemById.get('music')).toEqual(music);
			expect(timelineStore.itemById.get('logo')).toMatchObject({
				from: 0,
				durationInFrames: logoEnd
			});
		}
	);

	it('moves a separate sound that belongs to a later clip', () => {
		const c1 = videoClip({ id: 'c1', from: 0, durationInFrames: 300, mediaId: 'm1' });
		const c2 = videoClip({ id: 'c2', from: 300, durationInFrames: 300, mediaId: 'm2' });
		const effect: TimelineItem = {
			id: 'effect',
			trackId: 'track-audio',
			from: 360,
			durationInFrames: 30,
			label: 'whoosh.wav',
			type: 'audio',
			mediaId: 'a1'
		};
		timelineStore._setItems([c1, c2, effect]);
		expect(setClipSpeed({ itemId: 'c1', rate: 2 }).ok).toBe(true);
		expect(timelineStore.itemById.get('effect')).toMatchObject({ from: 210, durationInFrames: 30 });
	});
});
