/* oxlint-disable anti-slop/no-unsafe-dictionary-type -- Command and MCP receipts are JSON records checked against the contract. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import { resolveEditorShortcuts } from '@openpost/editor-shared/settings';
import { handleVideoAgentRequest } from '#lib/editor-agent/video-executor.svelte.ts';
import { videoAgentRevision } from '#lib/editor-agent/video-revision.svelte.ts';
import { editorSession } from '../editor.svelte.ts';
import {
	buildExportReceiptMap,
	clearExportReceiptsCache,
	saveExportReceipt
} from '../export/export-time-map.ts';
import { mediaRecovery } from '../media/media-recovery.svelte.ts';
import { mediaPool } from '../media/pool.svelte.ts';
import { createDefaultTracks } from '../project/defaults.ts';
import type { Project, TimelineItem } from '../project/types.ts';
import { sequenceStore } from '../sequences/sequence-store.svelte.ts';
import { checkTimeline, TIMELINE_CHECK_IDS } from '../timeline/check-timeline.ts';
import type { TextMeasurer } from '../typography/text-measurer.ts';
import { transitionsStore } from '../timeline/actions/transitions-store.svelte.ts';
import { commandHistory } from '../timeline/commands/command-store.svelte.ts';
import { timelineStore } from '../timeline/stores/timeline-store.svelte.ts';
import { cutCommands } from './cut-commands.ts';
import { checkTimelineCommand } from './check-commands.ts';
import { mapExportTimeCommand } from './export-map-commands.ts';
import { placeTimelineCommand } from './place-commands.ts';
import { editorCommands, EditorCommandRegistry, invokeEditorCommand } from './registry.ts';
import { timelineCommands } from './timeline-commands.ts';
import type { PlaceEntryInput } from '../timeline/actions/place-timeline.ts';

function makeFakeMeasurer(charWidthFactor = 0.55): TextMeasurer {
	return {
		measure(text, cssFont, letterSpacing) {
			const match = /(\d+(?:\.\d+)?)px/.exec(cssFont);
			const fontSize = match ? Number.parseFloat(match[1]!) : 16;
			if (!text) return 0;
			return (
				text.length * fontSize * charWidthFactor + Math.max(0, text.length - 1) * letterSpacing
			);
		},
		fontMetrics(cssFont) {
			const match = /(\d+(?:\.\d+)?)px/.exec(cssFont);
			const fontSize = match ? Number.parseFloat(match[1]!) : 16;
			return { ascent: fontSize * 0.8, descent: fontSize * 0.2 };
		}
	};
}

function makeMedia(
	patch: Partial<MediaMetadata> & { id: string; fileName: string }
): MediaMetadata {
	return {
		storageType: 'handle',
		fileSize: 1024,
		mimeType: 'video/mp4',
		duration: 3600,
		width: 1920,
		height: 1080,
		fps: 30,
		codec: 'avc',
		bitrate: 0,
		hasAudio: true,
		tags: [],
		...patch
	};
}

let unregisterGlobal: () => void = () => {};
const registry = new EditorCommandRegistry(() => resolveEditorShortcuts({}));
registry.register([
	...timelineCommands,
	...cutCommands,
	placeTimelineCommand,
	checkTimelineCommand,
	mapExportTimeCommand
]);

function resetAll(): void {
	sequenceStore.reset();
	timelineStore.__resetForTesting();
	transitionsStore.setAll([]);
	mediaPool.clear();
	mediaRecovery.reset();
	commandHistory.clearHistory();
	clearExportReceiptsCache();
	editorSession.project = null;
	editorSession.loading = false;
}

beforeEach(() => {
	resetAll();
	unregisterGlobal = editorCommands.register([
		...timelineCommands,
		...cutCommands,
		placeTimelineCommand,
		checkTimelineCommand,
		mapExportTimeCommand
	]);
	const tracks = createDefaultTracks();
	sequenceStore.load({ tracks, items: [] }, { width: 1920, height: 1080, fps: 30 });
	editorSession.project = {
		id: 'proj-agent-place',
		name: 'Agent Place Test',
		description: '',
		createdAt: 0,
		updatedAt: 0,
		duration: 0,
		metadata: { width: 1920, height: 1080, fps: 30, backgroundColor: '#000000' },
		timeline: { tracks, items: [] }
	} satisfies Project;
	editorSession.loading = false;
	mediaPool.loadAll([
		makeMedia({ id: 'm-main', fileName: 'take.mp4', sourcePath: 'day-1/take.mp4', duration: 3600 }),
		makeMedia({
			id: 'm-broll',
			fileName: 'broll.mp4',
			sourcePath: 'broll/broll.mp4',
			duration: 600
		}),
		makeMedia({
			id: 'm-lowres',
			fileName: 'tiny.mp4',
			width: 320,
			height: 180,
			duration: 120
		}),
		makeMedia({
			id: 'm-music',
			fileName: 'bed.mp3',
			mimeType: 'audio/mpeg',
			duration: 600,
			width: 0,
			height: 0,
			fps: 0,
			codec: '',
			tags: ['audio']
		}),
		makeMedia({
			id: 'm-still',
			fileName: 'card.png',
			mimeType: 'image/png',
			duration: 0,
			width: 1920,
			height: 1080,
			fps: 0,
			codec: '',
			tags: ['image']
		})
	]);
});

afterEach(() => {
	unregisterGlobal();
	resetAll();
});

async function agentEdit(actions: Record<string, unknown>[]) {
	return handleVideoAgentRequest({
		id: crypto.randomUUID(),
		operation: 'video_edit',
		status: 'running',
		arguments: {
			project_id: editorSession.project!.id,
			expected_revision: await videoAgentRevision(),
			actions
		}
	});
}

describe('timeline.place', () => {
	it('places clips by id, folder path and file name with exact ranges, tracks, speed, fades and transforms in one undo', async () => {
		const res = await invokeEditorCommand(
			placeTimelineCommand,
			{
				entries: [
					{
						ref: 'open',
						media: 'day-1/take.mp4',
						in: 10,
						out: 15,
						at: 0,
						track: 'V1',
						name: 'Opening',
						volume_db: -6,
						fade_in: 0.5,
						fill: 'fill'
					},
					{
						media: 'm-broll',
						in: 4,
						seconds: 3,
						at: { after: 'open', gap_seconds: -1 },
						track: 'V2',
						sound: false,
						rate: 2,
						transform: { x: 100, y: -50, opacity: 0.8 }
					},
					{
						media: 'bed.mp3',
						in: 2,
						seconds: 8,
						at: { frames: 0 },
						track: 'A1',
						volume_db: -12,
						fade_out: 1
					},
					{
						media: 'take.mp4',
						in: 20,
						seconds: 4,
						at: 'after:Opening',
						track: 'V1'
					}
				]
			},
			{ source: 'agent' }
		);

		expect(res.ok).toBe(true);
		if (!res.ok) return;
		expect(res.count).toBe(4);
		expect(res.entries[0]).toMatchObject({
			start: 0,
			end: 5,
			start_frame: 0,
			end_frame: 150,
			track: 'V1'
		});
		expect(res.entries[1]).toMatchObject({
			start: 4,
			end: 7,
			start_frame: 120,
			end_frame: 210,
			track: 'V2'
		});
		expect(res.entries[2]).toMatchObject({
			start: 0,
			end: 8,
			start_frame: 0,
			end_frame: 240,
			track: 'A1'
		});
		expect(res.entries[3]).toMatchObject({
			start: 5,
			end: 9,
			start_frame: 150,
			end_frame: 270,
			track: 'V1'
		});

		const openItem = timelineStore.itemById.get(res.entries[0]!.id)!;
		expect(openItem.sourceStart).toBe(300);
		expect(openItem.sourceEnd).toBe(450);
		expect(openItem.fadeIn).toBe(0.5);
		expect(openItem.volume).toBeCloseTo(0.501, 2);

		const brollItem = timelineStore.itemById.get(res.entries[1]!.id)!;
		expect(brollItem.volume).toBe(0);
		expect(brollItem.speed).toBe(2);
		expect(brollItem.sourceStart).toBe(120);
		expect(brollItem.sourceEnd).toBe(300);
		expect(brollItem.transform).toMatchObject({ x: 100, y: -50, opacity: 0.8 });

		expect(commandHistory.undoStack).toHaveLength(1);
		commandHistory.undo();
		expect(timelineStore.items).toHaveLength(0);
	});

	it('reports all problems together with entry numbers and mutates nothing on failure', async () => {
		const res = await registry.invoke('timeline.place', {
			entries: [
				{ media: 'missing.mp4', in: 0, seconds: 5, at: 0, track: 'V1' },
				{ media: 'take.mp4', in: 3598, seconds: 10, at: 0, track: 'V1' },
				{ media: 'take.mp4', in: 10, out: 5, at: 0, track: 'V1' },
				{ media: 'bed.mp3', in: 0, seconds: 5, at: 0, track: 'V1' },
				{ media: 'take.mp4', in: 0, seconds: 5, at: 0, track: 'V1', sound: false, volume_db: -3 },
				{ media: 'take.mp4', in: 0, seconds: 2, at: 0, track: 'V1', fade_in: 3 },
				{ media: 'take.mp4', in: 0, seconds: 2, at: 0, track: 'V1', fade_out: 2.5 },
				{ media: 'take.mp4', in: 0, seconds: 2, at: 0, track: 'V1', fade_in: 1.2, fade_out: 1.2 }
			]
		});
		expect(res.ok).toBe(false);
		if (res.ok) return;
		for (let i = 0; i < 8; i++) {
			expect(res.message).toContain(`entries[${i}]`);
		}
		expect(timelineStore.items).toHaveLength(0);
		expect(commandHistory.undoStack).toHaveLength(0);
	});

	it('errors on overlap on a named track unless overlap is "above"', async () => {
		const overlapping = [
			{ media: 'take.mp4', in: 0, seconds: 5, at: 0, track: 'V1', name: 'First' },
			{ media: 'broll.mp4', in: 0, seconds: 3, at: 2, track: 'V1', name: 'Second' }
		];

		const denied = await registry.invoke('timeline.place', { entries: overlapping });
		expect(denied.ok).toBe(false);
		if (!denied.ok) {
			expect(denied.message).toContain('entries[1]');
			expect(denied.message).toContain('overlaps');
		}
		expect(timelineStore.items).toHaveLength(0);

		const stacked = await invokeEditorCommand(
			placeTimelineCommand,
			{ overlap: 'above', entries: overlapping },
			{ source: 'agent' }
		);
		expect(stacked.ok).toBe(true);
		if (!stacked.ok) return;
		expect(stacked.entries[0]!.track).toBe('V1');
		expect(stacked.entries[1]!.track).toBe('V2');
	});
});

describe('150-clip synthetic timeline: place + check + seeded faults', () => {
	it('builds a clean 150-clip timeline in one call with zero false findings', async () => {
		const entries = Array.from({ length: 150 }, (_, index) => ({
			media: 'take.mp4',
			in: index * 4,
			seconds: 4,
			at: index * 4,
			track: 'V1',
			name: `Shot ${index + 1}`
		}));

		const placed = await agentEdit([{ kind: 'timeline.place', args: { entries } }]);
		expect(placed.status).toBe('committed');
		expect(timelineStore.items).toHaveLength(150);
		expect(commandHistory.undoStack).toHaveLength(1);

		// Add a background music bed underneath: must not cause overlapping_speech false positives.
		const musicPlaced = await agentEdit([
			{
				kind: 'timeline.place',
				args: {
					entries: [{ media: 'bed.mp3', in: 0, seconds: 600, at: 0, track: 'A1', volume_db: -18 }]
				}
			}
		]);
		expect(musicPlaced.status).toBe('committed');

		const checkResult = await invokeEditorCommand(checkTimelineCommand, {}, { source: 'agent' });
		expect(checkResult.ok).toBe(true);
		if (!checkResult.ok) return;
		expect(checkResult.findings).toEqual([]);
		expect(checkResult.count).toBe(0);
	});

	it('detects every seeded fault category and applies safe fixes', async () => {
		// Place 150 base clips first in one call (shifted by 15 frames to seed start black frames too).
		const baseEntries: PlaceEntryInput[] = Array.from({ length: 150 }, (_, index) => {
			const entry: PlaceEntryInput = {
				media: 'take.mp4',
				in: index * 4,
				seconds: 4,
				// Seed a gap of 30 frames between clip 10 and clip 11, and start at frame 15 (black start).
				at: { frames: 15 + index * 120 + (index > 10 ? 30 : 0) },
				track: 'V1',
				name: `Clip ${index + 1}`
			};
			// Seed a volume jump on clip 20 (-12 dB vs 0 dB neighbours)
			if (index === 20) entry.volume_db = -12;
			// Seed a silent stretch on clip 30 (4 seconds muted)
			if (index === 30) entry.sound = false;
			return entry;
		});

		const res = await registry.invoke('timeline.place', { entries: baseEntries });
		expect(res.ok).toBe(true);

		const v1Track = timelineStore.tracks.find((track) => track.kind === 'video')!;
		const v2TrackId = 'track-v2-overlay';
		const v3TrackId = 'track-v3-text';
		const a2TrackId = 'track-a2-tail';
		timelineStore._setTracks([
			{
				id: v3TrackId,
				name: 'Video 3',
				kind: 'video',
				height: 60,
				order: -2,
				visible: true,
				locked: false,
				muted: false,
				solo: false
			},
			{
				id: v2TrackId,
				name: 'Video 2',
				kind: 'video',
				height: 60,
				order: -1,
				visible: true,
				locked: false,
				muted: false,
				solo: false
			},
			...timelineStore.tracks,
			{
				id: a2TrackId,
				name: 'Audio 2',
				kind: 'audio',
				height: 48,
				order: 99,
				visible: true,
				locked: false,
				muted: false,
				solo: false
			}
		]);

		const clip5 = timelineStore.items[5]!;
		const clip40 = timelineStore.items[40]!;
		const lastClip = timelineStore.items[149]!;
		const timelineEnd = lastClip.from + lastClip.durationInFrames;

		const seededExtras: TimelineItem[] = [
			// short_clips: 2-frame flash on V2
			{
				id: 'seed-short',
				trackId: v2TrackId,
				type: 'image',
				mediaId: 'm-still',
				label: 'Flash',
				from: 300,
				durationInFrames: 2,
				sourceWidth: 1920,
				sourceHeight: 1080,
				transform: { x: 0, y: 0, width: 1920, height: 1080, rotation: 0 }
			},
			// text_overlap: two overlapping texts at frame 600
			{
				id: 'seed-text-a',
				trackId: v2TrackId,
				type: 'text',
				label: 'Headline A',
				text: 'Headline A',
				from: 600,
				durationInFrames: 90,
				fontSize: 60,
				transform: { x: 0, y: 0, width: 500, height: 120, rotation: 0 }
			},
			{
				id: 'seed-text-b',
				trackId: v3TrackId,
				type: 'text',
				label: 'Headline B',
				text: 'Headline B',
				from: 620,
				durationInFrames: 90,
				fontSize: 60,
				transform: { x: 20, y: 10, width: 500, height: 120, rotation: 0 }
			},
			// text_safe_area: text pushed into top-left edge
			{
				id: 'seed-outside-safe',
				trackId: v3TrackId,
				type: 'text',
				label: 'Edge Title',
				text: 'Edge Title',
				from: 900,
				durationInFrames: 90,
				fontSize: 48,
				transform: { x: -860, y: -500, width: 300, height: 80, rotation: 0 }
			},
			// text_readability: 80 chars in 1 second (80 cps > 20 cps)
			{
				id: 'seed-too-fast-text',
				trackId: v3TrackId,
				type: 'text',
				label: 'Fast text',
				text: 'This is a very long sentence that flashes on screen way too quickly for anyone to read.',
				from: 1200,
				durationInFrames: 30,
				fontSize: 40,
				transform: { x: 0, y: 0, width: 900, height: 120, rotation: 0 }
			},
			// overlapping_speech: second audible video on V2 over clip 5
			{
				id: 'seed-overlap-speech',
				trackId: v2TrackId,
				type: 'video',
				mediaId: 'm-broll',
				label: 'Second speaker',
				from: clip5.from,
				durationInFrames: 60,
				sourceStart: 0,
				sourceEnd: 60,
				sourceDuration: 18000,
				sourceFps: 30,
				volume: 1,
				sourceWidth: 1920,
				sourceHeight: 1080,
				transform: { x: 0, y: 0, width: 640, height: 360, rotation: 0 }
			},
			// caption_sync: subtitle drifted 45 frames away from clip 40
			{
				id: 'seed-drifted-caption',
				trackId: v3TrackId,
				type: 'subtitle',
				label: 'Drifted captions',
				from: clip40.from + 45,
				durationInFrames: clip40.durationInFrames,
				captionSource: {
					type: 'transcript',
					clipId: clip40.id,
					mediaId: 'm-main',
					sourceStartSeconds: (clip40.sourceStart ?? 0) / 30,
					sourceEndSeconds: (clip40.sourceEnd ?? 0) / 30,
					playbackSpeed: 1
				},
				cues: [{ id: 'c1', startFrame: 0, endFrame: 30, text: 'Hello' }]
			},
			// past_source_end: clip running past 120s duration of tiny.mp4
			{
				id: 'seed-past-end',
				trackId: v2TrackId,
				type: 'video',
				mediaId: 'm-lowres',
				label: 'Overrun clip',
				from: 1800,
				durationInFrames: 120,
				sourceStart: 3570,
				sourceEnd: 3690,
				sourceDuration: 3600,
				sourceFps: 30,
				volume: 0,
				sourceWidth: 320,
				sourceHeight: 180,
				transform: { x: 0, y: 0, width: 320, height: 180, rotation: 0 }
			},
			// missing_media: references unknown media id
			{
				id: 'seed-missing',
				trackId: v2TrackId,
				type: 'video',
				mediaId: 'm-deleted-asset',
				label: 'Missing clip',
				from: 2100,
				durationInFrames: 60,
				volume: 0
			},
			// upscaled_media: 320x180 enlarged to 1920x1080 (600%)
			{
				id: 'seed-upscaled',
				trackId: v2TrackId,
				type: 'video',
				mediaId: 'm-lowres',
				label: 'Low res zoomed',
				from: 2400,
				durationInFrames: 60,
				sourceStart: 0,
				sourceEnd: 60,
				sourceDuration: 3600,
				sourceFps: 30,
				volume: 0,
				sourceWidth: 320,
				sourceHeight: 180,
				transform: { x: 0, y: 0, width: 1920, height: 1080, rotation: 0 }
			},
			// black_frames (end): audio extending 60 frames past last visual frame
			{
				id: 'seed-audio-tail',
				trackId: a2TrackId,
				type: 'audio',
				mediaId: 'm-music',
				label: 'Tail music',
				from: timelineEnd - 60,
				durationInFrames: 120,
				sourceStart: 0,
				sourceEnd: 120,
				sourceDuration: 18000,
				sourceFps: 30,
				volume: 0.5
			}
		];
		for (const extra of seededExtras) timelineStore._addItem(extra);

		// Seed transcripts for m-main and m-broll:
		// - m-main has a word spanning 4.0s (mid-word cut on clip 1) and a word at 20.5s (inside clip 5).
		// - m-broll has a word at 0.5s (overlapping clip 5's word on V2).
		const mediaEntries = new Map(mediaPool.order.map((id) => [id, mediaPool.entry(id)!] as const));
		const fakeMeasurer = makeFakeMeasurer();
		const report = checkTimeline({
			items: timelineStore.items,
			tracks: timelineStore.tracks,
			fps: 30,
			canvasWidth: 1920,
			canvasHeight: 1080,
			mediaEntries,
			textMeasurer: fakeMeasurer,
			transcriptWordsByMedia: new Map([
				[
					'm-main',
					[
						{ text: 'welcome', startSeconds: 3.7, endSeconds: 4.3, confidence: 1 },
						{ text: 'talking', startSeconds: 20.2, endSeconds: 21.2, confidence: 1 }
					]
				],
				['m-broll', [{ text: 'interruption', startSeconds: 0.2, endSeconds: 1.2, confidence: 1 }]]
			])
		});

		const foundKinds = new Set(report.findings.map((finding) => finding.check));
		for (const checkId of TIMELINE_CHECK_IDS) {
			expect(foundKinds, `expected finding for ${checkId}`).toContain(checkId);
		}

		// upscaled_media must not offer a shrinking fix (shrinking full-frame media leaves black bars).
		const upscaledFinding = report.findings.find((f) => f.check === 'upscaled_media')!;
		expect(upscaledFinding.fix).toBeUndefined();

		// short_clips on an overlay track uses clip.delete.
		const overlayShortFinding = report.findings.find(
			(f) => f.check === 'short_clips' && f.item_ids.includes('seed-short')
		)!;
		expect(overlayShortFinding.fix).toEqual({
			command: 'clip.delete',
			args: { itemIds: ['seed-short'] }
		});

		// Safe-area fix moves only x/y so text lines move inside without changing width or wrap.
		const safeAreaFinding = report.findings.find((f) => f.check === 'text_safe_area')!;
		expect(safeAreaFinding.fix).toBeDefined();
		expect(safeAreaFinding.fix?.command).toBe('item.transform');
		if (safeAreaFinding.fix?.command === 'item.transform') {
			expect('width' in safeAreaFinding.fix.args.transform).toBe(false);
		}
		const fixRes = await registry.invoke(safeAreaFinding.fix!.command, safeAreaFinding.fix!.args);
		expect(fixRes.ok).toBe(true);

		const pastEndFinding = report.findings.find((f) => f.check === 'past_source_end')!;
		expect(pastEndFinding.fix).toBeDefined();
		expect((await registry.invoke(pastEndFinding.fix!.command, pastEndFinding.fix!.args)).ok).toBe(
			true
		);

		const gapFinding = report.findings.find((f) => f.check === 'gaps')!;
		expect(gapFinding.fix).toMatchObject({ command: 'gap.close', args: { trackId: v1Track.id } });
		const gapFix = await registry.invoke(gapFinding.fix!.command, gapFinding.fix!.args);
		expect(gapFix.ok).toBe(true);

		const afterFixCheck = checkTimeline({
			items: timelineStore.items,
			tracks: timelineStore.tracks,
			fps: 30,
			canvasWidth: 1920,
			canvasHeight: 1080,
			mediaEntries,
			textMeasurer: fakeMeasurer,
			checks: ['text_safe_area', 'gaps', 'past_source_end']
		});
		expect(afterFixCheck.findings).toEqual([]);
	});
});

describe('timeline.check realistic project false-alarm guard', () => {
	it('produces zero findings for centred full-width title, lower third + title, natural sound under a talk, corner logo over wide text box, cropped and transparent overlays', () => {
		const v1 = timelineStore.tracks.find((track) => track.kind === 'video')!;
		const v2Id = 'track-v2-real';
		const v3Id = 'track-v3-real';
		const v4Id = 'track-v4-real';
		const v5Id = 'track-v5-real';
		const v6Id = 'track-v6-real';
		timelineStore._setTracks([
			{
				id: v6Id,
				name: 'Video 6',
				kind: 'video',
				height: 60,
				order: -5,
				visible: true,
				locked: false,
				muted: false,
				solo: false
			},
			{
				id: v5Id,
				name: 'Video 5',
				kind: 'video',
				height: 60,
				order: -4,
				visible: true,
				locked: false,
				muted: false,
				solo: false
			},
			{
				id: v4Id,
				name: 'Video 4',
				kind: 'video',
				height: 60,
				order: -3,
				visible: true,
				locked: false,
				muted: false,
				solo: false
			},
			{
				id: v3Id,
				name: 'Video 3',
				kind: 'video',
				height: 60,
				order: -2,
				visible: true,
				locked: false,
				muted: false,
				solo: false
			},
			{
				id: v2Id,
				name: 'Video 2',
				kind: 'video',
				height: 60,
				order: -1,
				visible: true,
				locked: false,
				muted: false,
				solo: false
			},
			...timelineStore.tracks
		]);

		// Main talking-head video on V1 (transcribed)
		timelineStore._addItem({
			id: 'talk-clip',
			trackId: v1.id,
			type: 'video',
			mediaId: 'm-main',
			label: 'Interview',
			from: 0,
			durationInFrames: 300,
			sourceStart: 0,
			sourceEnd: 300,
			sourceDuration: 3600,
			sourceFps: 30,
			volume: 1,
			sourceWidth: 1920,
			sourceHeight: 1080,
			transform: { x: 0, y: 0, width: 1920, height: 1080, rotation: 0 }
		});
		// Natural sound video (untranscribed, e.g. street/ocean room tone video) underneath on V2
		// Cropped to the left half so it also never covers right-side text.
		timelineStore._addItem({
			id: 'ambient-video',
			trackId: v2Id,
			type: 'video',
			mediaId: 'm-broll',
			label: 'Street ambience',
			from: 0,
			durationInFrames: 300,
			sourceStart: 0,
			sourceEnd: 300,
			sourceDuration: 3600,
			sourceFps: 30,
			volume: 0.4,
			sourceWidth: 1920,
			sourceHeight: 1080,
			crop: { left: 0, right: 0.6, top: 0, bottom: 0 },
			transform: { x: 0, y: 0, width: 1920, height: 1080, rotation: 0 }
		});
		// 1. Centred title in a full-width box (transform has no width/height, just like default text items)
		timelineStore._addItem({
			id: 'centred-title',
			trackId: v3Id,
			type: 'text',
			label: 'Centred title',
			text: 'Episode 12',
			from: 0,
			durationInFrames: 120,
			fontSize: 64,
			textAlign: 'center',
			verticalAlign: 'middle'
		});
		// 2. Left lower third + right title, both in full-width boxes with generous safe margins
		timelineStore._addItem({
			id: 'lower-third',
			trackId: v3Id,
			type: 'text',
			label: 'Lower third',
			text: 'Alex Rivera',
			from: 130,
			durationInFrames: 150,
			fontSize: 44,
			textAlign: 'left',
			verticalAlign: 'bottom',
			paddingX: 140,
			paddingY: 100,
			transform: { x: 0, y: 0, width: 1920, height: 1080, rotation: 0 }
		});
		timelineStore._addItem({
			id: 'right-title',
			trackId: v4Id,
			type: 'text',
			label: 'Right title',
			text: 'Part 2',
			from: 130,
			durationInFrames: 150,
			fontSize: 44,
			textAlign: 'right',
			verticalAlign: 'top',
			paddingX: 140,
			paddingY: 100,
			transform: { x: 0, y: 0, width: 1920, height: 1080, rotation: 0 }
		});
		// 3. Corner logo on V5 sitting over the full-width text boxes (does not cover the real text lines)
		timelineStore._addItem({
			id: 'corner-logo',
			trackId: v5Id,
			type: 'image',
			mediaId: 'm-still',
			label: 'Logo',
			from: 0,
			durationInFrames: 300,
			sourceWidth: 1920,
			sourceHeight: 1080,
			transform: { x: -780, y: -440, width: 180, height: 80, rotation: 0 }
		});
		// 4. Semi-transparent scrim on V6 over the whole canvas (transparency leaves text visible)
		timelineStore._addItem({
			id: 'soft-scrim',
			trackId: v6Id,
			type: 'shape',
			label: 'Soft scrim',
			from: 0,
			durationInFrames: 300,
			fillColor: '#000000',
			transform: { x: 0, y: 0, width: 1920, height: 1080, rotation: 0, opacity: 0.3 }
		});

		const mediaEntries = new Map(mediaPool.order.map((id) => [id, mediaPool.entry(id)!] as const));
		const report = checkTimeline({
			items: timelineStore.items,
			tracks: timelineStore.tracks,
			fps: 30,
			canvasWidth: 1920,
			canvasHeight: 1080,
			mediaEntries,
			textMeasurer: makeFakeMeasurer(),
			transcriptWordsByMedia: new Map([
				['m-main', [{ text: 'Hello', startSeconds: 1, endSeconds: 2, confidence: 1 }]]
			])
		});

		expect(report.findings).toEqual([]);
		expect(report.count).toBe(0);
		// Untranscribed ambient video is honestly reported in skipped, never as overlapping speech.
		expect(report.skipped).toEqual([
			{
				check: 'mid_word_cut',
				reason: '1 clip has no transcript, run speech.transcribe first',
				untranscribed_count: 1
			},
			{
				check: 'overlapping_speech',
				reason: '1 clip has no transcript, run speech.transcribe first',
				untranscribed_count: 1
			}
		]);
	});

	it('includes text background in safe area, requires >=15% coverage for covered text, and uses clip.rippleDelete on main track short clips', () => {
		const v1 = timelineStore.tracks.find((track) => track.kind === 'video')!;
		const v2Id = 'track-v2-detail';
		timelineStore._setTracks([
			{
				id: v2Id,
				name: 'Video 2',
				kind: 'video',
				height: 60,
				order: -1,
				visible: true,
				locked: false,
				muted: false,
				solo: false
			},
			...timelineStore.tracks
		]);

		// Main-track 2-frame clip -> fix must be clip.rippleDelete
		timelineStore._addItem({
			id: 'main-short',
			trackId: v1.id,
			type: 'video',
			mediaId: 'm-main',
			label: 'Main flash',
			from: 0,
			durationInFrames: 2,
			sourceStart: 0,
			sourceEnd: 2,
			sourceDuration: 3600,
			sourceFps: 30,
			volume: 1,
			sourceWidth: 1920,
			sourceHeight: 1080,
			transform: { x: 0, y: 0, width: 1920, height: 1080, rotation: 0 }
		});
		// Text whose lines fit inside safe area, but whose background pill extends outside top safe margin
		timelineStore._addItem({
			id: 'bg-text',
			trackId: v1.id,
			type: 'text',
			label: 'Pill title',
			text: 'News',
			from: 2,
			durationInFrames: 90,
			fontSize: 48,
			backgroundColor: '#111111',
			backgroundFit: 'content',
			paddingX: 24,
			paddingY: 40,
			textAlign: 'center',
			verticalAlign: 'top',
			transform: { x: 0, y: 0, width: 600, height: 1000, rotation: 0 }
		});
		// Tiny opaque sticker touching < 15% of bg-text's area -> must NOT trigger text_overlap
		timelineStore._addItem({
			id: 'tiny-badge',
			trackId: v2Id,
			type: 'image',
			mediaId: 'm-still',
			label: 'Tiny badge',
			from: 2,
			durationInFrames: 90,
			sourceWidth: 1920,
			sourceHeight: 1080,
			transform: { x: -75, y: -490, width: 20, height: 20, rotation: 0 }
		});

		const mediaEntries = new Map(mediaPool.order.map((id) => [id, mediaPool.entry(id)!] as const));
		const report = checkTimeline({
			items: timelineStore.items,
			tracks: timelineStore.tracks,
			fps: 30,
			canvasWidth: 1920,
			canvasHeight: 1080,
			mediaEntries,
			textMeasurer: makeFakeMeasurer(),
			checks: ['short_clips', 'text_safe_area', 'text_overlap']
		});

		const shortFinding = report.findings.find((f) => f.check === 'short_clips');
		expect(shortFinding?.fix).toEqual({
			command: 'clip.rippleDelete',
			args: { itemIds: ['main-short'] }
		});
		const safeFinding = report.findings.find((f) => f.check === 'text_safe_area');
		expect(safeFinding?.item_ids).toEqual(['bg-text']);
		expect(safeFinding?.fix?.command).toBe('item.transform');
		if (safeFinding?.fix?.command === 'item.transform') {
			expect('width' in safeFinding.fix.args.transform).toBe(false);
		}
		expect(report.findings.filter((f) => f.check === 'text_overlap')).toEqual([]);
	});
});

describe('export receipt time map and export.mapTime', () => {
	it('maps times and ranges from an older export after cuts, ripple deletes and speed changes, and reports removed parts', async () => {
		const placed = await invokeEditorCommand(
			placeTimelineCommand,
			{
				entries: [
					{ media: 'take.mp4', in: 0, seconds: 20, at: 0, track: 'V1', name: 'Intro' },
					{ media: 'take.mp4', in: 100, seconds: 40, at: 'after', track: 'V1', name: 'Body' },
					{ media: 'take.mp4', in: 200, seconds: 20, at: 'after', track: 'V1', name: 'Outro' }
				]
			},
			{ source: 'agent' }
		);
		expect(placed.ok).toBe(true);
		if (!placed.ok) return;
		const [introId, bodyId, outroId] = placed.itemIds;

		const snapshotProject: Project = {
			...editorSession.project!,
			timeline: { tracks: [...timelineStore.tracks], items: [...timelineStore.items] }
		};
		const receipt = buildExportReceiptMap({
			project: snapshotProject,
			sequenceId: 'root',
			revision: 'rev-old-1',
			fileName: 'rough-cut.mp4',
			savedPath: 'projects/proj-agent-place/exports/rough-cut.mp4',
			range: { startFrame: 0, endFrame: 2400 },
			mediaList: mediaPool.mediaList
		});
		await saveExportReceipt(editorSession.project!.id, receipt);

		// Now edit the timeline:
		// 1. Ripple-delete Intro (20s -> shifts Body to 0..40s and Outro to 40..60s)
		await registry.invoke('clip.rippleDelete', { itemIds: [introId!] });
		// 2. Speed up Body to 2x (Body is now 0..20s, Outro shifts to 20..40s)
		await registry.invoke('clip.speed', { itemId: bodyId!, rate: 2, ripple: true });

		// List exports
		const listRes = await invokeEditorCommand(mapExportTimeCommand, {}, { source: 'agent' });
		expect(listRes.ok).toBe(true);
		if (!listRes.ok || !('exports' in listRes)) return;
		expect(listRes.exports).toHaveLength(1);

		// Map multiple times and a range in one call:
		// - 0:10 was in Intro -> now "removed"
		// - 0:30 was 10s into Body (source 110s) -> at 2x speed from frame 0, now at 5s (frame 150)!
		// - 1:10 (70s) was 10s into Outro (source 210s) -> now at 20s + 10s = 30s (frame 900)!
		const mapped = await invokeEditorCommand(
			mapExportTimeCommand,
			{
				export: 'rough-cut.mp4',
				times: ['0:10', '0:30', '1:10'],
				ranges: [{ start: '0:25', end: '0:35', note: 'tighten this' }]
			},
			{ source: 'agent' }
		);
		expect(mapped.ok).toBe(true);
		if (!mapped.ok || !('results' in mapped)) return;
		expect(mapped.results?.[0]).toMatchObject({ status: 'removed', item_id: null, frame: null });
		expect(mapped.results?.[1]).toMatchObject({ status: 'mapped', item_id: bodyId, frame: 150 });
		expect(mapped.results?.[2]).toMatchObject({ status: 'mapped', item_id: outroId, frame: 900 });
		expect(mapped.ranges?.[0]).toMatchObject({
			status: 'mapped',
			item_id: bodyId,
			start_frame: 75,
			end_frame: 225,
			note: 'tighten this'
		});
	});
});

describe('timeline_inspect scaling', () => {
	it('filters by time range, track and type, and fits 300 clips in compact mode within ~6,000 tokens', async () => {
		const entries = Array.from({ length: 300 }, (_, index) => ({
			media: index % 3 === 0 ? 'broll.mp4' : 'take.mp4',
			in: index * 2,
			seconds: 2,
			at: index * 2,
			track: index % 3 === 0 ? 'V2' : 'V1',
			name: `Shot_${index + 1}`
		}));
		const placed = await registry.invoke('timeline.place', { entries });
		expect(placed.ok).toBe(true);

		// Compact mode: all 300 clips in one call
		const compact = await handleVideoAgentRequest({
			id: crypto.randomUUID(),
			operation: 'timeline_inspect',
			status: 'running',
			arguments: { project_id: editorSession.project!.id, compact: true }
		});
		// SAFETY: compact timeline_inspect returns items as string[] per the MCP contract.
		const compactItems = compact.items as string[];
		expect(compact.compact).toBe(true);
		expect(compactItems).toHaveLength(300);
		expect(compact.has_more).toBe(false);
		const serialized = JSON.stringify(compact);
		// ~4 chars/token -> 6,000 tokens is ~24,000 chars. Assert well under 28,000 chars.
		expect(serialized.length).toBeLessThan(28_000);

		// Filtered mode: V2 clips between 60s and 120s
		const filtered = await handleVideoAgentRequest({
			id: crypto.randomUUID(),
			operation: 'timeline_inspect',
			status: 'running',
			arguments: {
				project_id: editorSession.project!.id,
				track: 'V2',
				type: 'video',
				from_seconds: 60,
				to_seconds: 120
			}
		});
		// SAFETY: default timeline_inspect returns item summary objects per the MCP contract.
		const filteredItems = filtered.items as Array<{ from_frame: number; type: string }>;
		expect(filteredItems.length).toBe(10);
		expect(filteredItems.every((item) => item.type === 'video')).toBe(true);
		expect(filteredItems.every((item) => item.from_frame >= 1800 && item.from_frame < 3600)).toBe(
			true
		);
	});
});
