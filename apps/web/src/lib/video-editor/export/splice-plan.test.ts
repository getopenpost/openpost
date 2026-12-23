import { describe, expect, it } from 'vitest';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import type { Project, ProjectTimeline, TimelineItem, TimelineTrack } from '../project/types';
import {
	planSplices,
	type ExportPiece,
	type SplicePlanInput,
	type SpliceSource
} from './splice-plan';

const FPS = 30;
const SECONDS = 60;

function track(id: string, order: number): TimelineTrack {
	return {
		id,
		name: id,
		kind: 'video',
		height: 64,
		locked: false,
		visible: true,
		muted: false,
		solo: false,
		order
	};
}

function clip(patch: Partial<TimelineItem> = {}): TimelineItem {
	return {
		id: 'clip',
		type: 'video',
		trackId: 'video',
		label: '',
		mediaId: 'cam',
		from: 0,
		durationInFrames: 300,
		sourceStart: 0,
		sourceFps: FPS,
		...patch
	};
}

function text(patch: Partial<TimelineItem> = {}): TimelineItem {
	return {
		id: 'text',
		type: 'text',
		trackId: 'top',
		label: '',
		text: 'Hello',
		from: 0,
		durationInFrames: 300,
		...patch
	};
}

const cam: MediaMetadata = {
	id: 'cam',
	storageType: 'workspace',
	fileName: 'cam.mp4',
	fileSize: 1,
	mimeType: 'video/mp4',
	duration: SECONDS,
	width: 1920,
	height: 1080,
	fps: FPS,
	codec: 'avc',
	bitrate: 1,
	tags: []
};

/** A steady source with a key frame every second. */
function source(patch: Partial<SpliceSource> = {}, rate = FPS): SpliceSource {
	return {
		input: 1,
		editable: true,
		times: Array.from({ length: SECONDS * rate }, (_, index) => index / rate),
		keyframes: Array.from({ length: SECONDS }, (_, index) => index),
		...patch
	};
}

function plan(
	items: TimelineItem[],
	{
		sources = new Map([['cam', source()]]),
		timeline,
		startFrame = 0,
		totalFrames = 300,
		burnSubtitles = true
	}: Partial<SplicePlanInput> & { timeline?: Partial<ProjectTimeline> } = {}
): ExportPiece[] {
	const project: Project = {
		id: 'p',
		name: '',
		description: '',
		createdAt: 0,
		updatedAt: 0,
		duration: 0,
		metadata: { width: 1920, height: 1080, fps: FPS },
		timeline: { tracks: [track('top', 0), track('video', 1)], items, ...timeline }
	};
	const pieces = planSplices({
		project,
		media: new Map([['cam', cam]]),
		sources,
		startFrame,
		totalFrames,
		burnSubtitles
	});
	let next = 0;
	for (const piece of pieces) {
		expect(piece.firstFrame).toBe(next);
		next += piece.frameCount;
		const spliced = piece.splice?.groups.flatMap((group) => group.advances).length;
		if (piece.splice) expect(spliced).toBe(piece.frameCount);
	}
	expect(next).toBe(totalFrames);
	return pieces;
}

/** Such as "render 0-14, splice 15-299". */
const summary = (pieces: ExportPiece[]): string =>
	pieces
		.map(
			({ firstFrame, frameCount, splice }) =>
				`${splice ? 'splice' : 'render'} ${firstFrame}-${firstFrame + frameCount - 1}`
		)
		.join(', ');

const RENDERED = 'render 0-299';

describe('planSplices', () => {
	it('copies an untouched clip from its first key frame to any end', () => {
		const pieces = plan([clip({ durationInFrames: 290 })], { totalFrames: 290 });
		expect(summary(pieces)).toBe('splice 0-289');
		const { groups } = pieces[0]!.splice!;
		expect(groups.map((group) => group.start)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
		expect(groups.at(-1)!.advances).toEqual(Array(20).fill(true));
	});

	it('renders a clip that starts between key frames up to the next one', () => {
		const pieces = plan([clip({ sourceStart: 75 })]);
		expect(summary(pieces)).toBe('render 0-14, splice 15-299');
		expect(pieces[1]!.splice!.groups[0]!.start).toBe(3);
	});

	it('counts from the start of an exported range', () => {
		const pieces = plan([clip()], { startFrame: 100, totalFrames: 100 });
		expect(summary(pieces)).toBe('render 0-19, splice 20-99');
		expect(pieces[1]!.splice!.groups[0]!.start).toBe(4);
	});

	it('renders fades and transitions, and copies what is between them', () => {
		const pieces = plan(
			[
				clip({ durationInFrames: 150, fadeIn: 0.5 }),
				clip({ id: 'next', from: 150, durationInFrames: 150, sourceStart: 300, fadeOut: 1 })
			],
			{
				timeline: {
					transitions: [
						{
							id: 't',
							type: 'crossfade',
							durationInFrames: 14,
							alignment: 0.5,
							fromItemId: 'clip',
							toItemId: 'next'
						}
					]
				}
			}
		);
		// The fades end at 15 and start after 270, the transition runs from 143 to 157.
		expect(summary(pieces)).toBe(
			'render 0-29, splice 30-142, render 143-179, splice 180-270, render 271-299'
		);
	});

	it('keeps copying while text and captions come and go', () => {
		const covers = [
			text({ from: 40, durationInFrames: 50 }),
			text({ id: 'caption', type: 'subtitle', from: 100, durationInFrames: 5 }),
			text({ id: 'logo', type: 'image', mediaId: 'logo', from: 120 })
		];
		expect(summary(plan([clip(), ...covers]))).toBe('splice 0-299');
	});

	it('copies black and white clips through their tone curve', () => {
		const effects: TimelineItem['effects'] = [
			{ id: 'e', type: 'gpu', effectId: 'gpu-grayscale', params: { amount: 1 }, enabled: true }
		];
		const items = [
			clip({ durationInFrames: 150, effects }),
			clip({ id: 'next', from: 150, durationInFrames: 150, sourceStart: 0 }),
			text()
		];
		const pieces = plan(items);
		expect(summary(pieces)).toBe('splice 0-149, splice 150-299');
		// Without colour the picture's own brightness stays, inside the range of video.
		expect(pieces[0]!.splice!.tone!.luma[100]).toBe(100);
		expect(pieces[1]!.splice!.tone).toBeUndefined();

		const sources = new Map([['cam', source({ editable: false })]]);
		expect(summary(plan([items[0]!], { sources, totalFrames: 150 }))).toBe('render 0-149');
	});

	it('renders under text when the source can only be copied', () => {
		const sources = new Map([['cam', source({ editable: false })]]);
		const covered = [clip(), text({ from: 60, durationInFrames: 70 })];
		expect(summary(plan(covered, { sources }))).toBe('splice 0-59, render 60-149, splice 150-299');
		const captioned = [clip(), text({ type: 'subtitle' })];
		expect(summary(plan(captioned, { sources, burnSubtitles: false }))).toBe('splice 0-299');
	});

	it('does not copy stretches that are too short to be worth it', () => {
		expect(summary(plan([clip()], { startFrame: 5, totalFrames: 50 }))).toBe('render 0-49');
	});

	it.each<[string, TimelineItem[], Partial<ProjectTimeline>?]>([
		['a scaled clip', [clip({ transform: { x: 0, y: 0, width: 1728, height: 972 } })]],
		['a see-through clip', [clip({ transform: { x: 0, y: 0, opacity: 0.9 } })]],
		['a sped up clip', [clip({ speed: 1.5 })]],
		['a reversed clip', [clip({ isReversed: true })]],
		[
			'a clip with an effect',
			[
				clip({
					effects: [
						{
							id: 'e',
							type: 'gpu',
							effectId: 'gpu-sepia',
							params: { amount: 1 },
							enabled: true
						}
					]
				})
			]
		],
		['a blended clip', [clip({ blendMode: 'multiply' })]],
		[
			'another clip on top',
			[clip(), clip({ id: 'inset', trackId: 'top', transform: { x: 9, y: 0 } })]
		],
		['text with a shadow of the clip', [clip(), text({ blendMode: 'screen' })]],
		['a mask', [clip(), text({ type: 'shape', isMask: true })]],
		[
			'an adjustment layer',
			[
				clip(),
				text({
					type: 'adjustment',
					effects: [
						{ id: 'e', type: 'gpu', effectId: 'gpu-sepia', params: { amount: 1 }, enabled: true }
					]
				})
			]
		],
		['an unknown source', [clip({ mediaId: 'other' })]]
	])('renders %s', (_name, items, timeline) => {
		expect(summary(plan(items, { timeline }))).toBe(RENDERED);
	});

	it('repeats the last picture while a slower source has no new one', () => {
		const sources = new Map([['cam', source({}, 20)]]);
		const { groups } = plan([clip()], { sources })[0]!.splice!;
		// Output frames are due at 0, 33, 67, 100 ms and pictures at 0, 50, 100 ms.
		expect(groups[0]!.advances.slice(0, 6)).toEqual([true, false, true, true, false, true]);
	});

	it('shows a picture late instead of dropping one that others refer to', () => {
		const times = Array.from({ length: SECONDS * FPS }, (_, index) => index / FPS);
		// Two pictures are due at frame 4 and none at frame 5, then none at 7 and two at 8.
		times[5] = 4 / FPS;
		times[7] = 7.5 / FPS;
		const { groups } = plan([clip()], { sources: new Map([['cam', source({ times })]]) })[0]!
			.splice!;
		// Picture 5 waits for frame 5. From frame 8 one always waits, and the last is left out.
		expect(groups[0]!.advances).toEqual(Array.from({ length: 30 }, (_, frame) => frame !== 7));
		expect(groups[1]!.start).toBe(1);
	});

	it('leaves the last picture of a group out when the next key frame is due', () => {
		// 31 pictures in the first second.
		const times = [
			...Array.from({ length: 31 }, (_, index) => index / 31),
			...Array.from({ length: (SECONDS - 1) * FPS }, (_, index) => 1 + index / FPS)
		];
		const pieces = plan([clip()], { sources: new Map([['cam', source({ times })]]) });
		expect(summary(pieces)).toBe('splice 0-299');
		const [first, second] = pieces[0]!.splice!.groups;
		expect(first!.advances).toEqual(Array(30).fill(true));
		expect(second!.start).toBe(1);
	});

	it('renders a source with more pictures than the project shows', () => {
		const sources = new Map([['cam', source({}, 60)]]);
		expect(summary(plan([clip()], { sources }))).toBe(RENDERED);
	});
});
