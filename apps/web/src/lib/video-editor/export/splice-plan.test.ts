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
		timeline: {
			tracks: [track('top', 0), track('video', 1)],
			items,
			...timeline
		}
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
		if (piece.splice) {
			const spliced = piece.splice.groups.flatMap((group) => group.advances).length;
			expect(spliced).toBe(piece.frameCount);
		}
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
		const pieces = plan([clip({ durationInFrames: 290 })], {
			totalFrames: 290
		});
		expect(summary(pieces)).toBe('splice 0-289');
		const { groups } = pieces[0]!.splice!;
		expect(groups.map((group) => group.start)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
		expect(groups.at(-1)!.advances).toEqual(Array(20).fill(true));
	});

	it('starts mid-GOP clips via smart head on editable sources, and renders head on non-editable sources', () => {
		const smart = plan([clip({ sourceStart: 75 })]);
		expect(summary(smart)).toBe('splice 0-299');
		expect(smart[0]!.splice!.groups[0]!.start).toBe(2.5);
		expect(smart[0]!.splice!.groups[0]!.smartHead).toEqual({ keyStart: 2 });
		expect(smart[0]!.splice!.groups[1]!.start).toBe(3);

		const copyOnly = plan([clip({ sourceStart: 75 })], {
			sources: new Map([['cam', source({ editable: false })]])
		});
		expect(summary(copyOnly)).toBe('render 0-14, splice 15-299');
		expect(copyOnly[1]!.splice!.groups[0]!.start).toBe(3);
	});

	it('shows a picture that is due within rounding, like the decoder of a rendered clip', () => {
		// 0.05 microseconds before the key frame of the first second.
		const pieces = plan([clip({ sourceStart: FPS * (1 - 5e-8) })]);
		expect(summary(pieces)).toBe('splice 0-299');
	});

	it('counts from the start of an exported range', () => {
		const pieces = plan([clip()], { startFrame: 100, totalFrames: 100 });
		expect(summary(pieces)).toBe('splice 0-99');
		expect(pieces[0]!.splice!.groups[0]!.smartHead).toEqual({ keyStart: 3 });
		expect(pieces[0]!.splice!.groups[1]!.start).toBe(4);
	});

	it('renders fades and crossfades, then resumes via smart head on editable sources or next keyframe otherwise', () => {
		const items = [
			clip({ durationInFrames: 150, fadeIn: 0.5 }),
			clip({
				id: 'next',
				from: 150,
				durationInFrames: 150,
				sourceStart: 300,
				fadeOut: 1
			})
		];
		const timeline = {
			transitions: [
				{
					id: 't',
					type: 'crossfade' as const,
					durationInFrames: 14,
					alignment: 0.5,
					fromItemId: 'clip',
					toItemId: 'next'
				}
			]
		};
		const pieces = plan(items, { timeline });
		// Fades and crossfades render through the encoder; editable sources resume immediately via smart head.
		expect(summary(pieces)).toBe(
			'render 0-14, splice 15-142, render 143-156, splice 157-270, render 271-299'
		);
		expect(pieces[1]!.splice!.groups[0]!.smartHead).toEqual({ keyStart: 0 });
		expect(pieces[3]!.splice!.groups[0]!.smartHead).toEqual({ keyStart: 10 });

		// Non-editable sources still render fades and transitions and copy from the next keyframe.
		const copyOnly = plan(items, {
			timeline,
			sources: new Map([['cam', source({ editable: false })]])
		});
		expect(summary(copyOnly)).toBe(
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
			{
				id: 'e',
				type: 'gpu',
				effectId: 'gpu-grayscale',
				params: { amount: 1 },
				enabled: true
			}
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
		expect(summary(plan([clip()], { startFrame: 5, totalFrames: 25 }))).toBe('render 0-24');
		expect(
			summary(
				plan([clip()], {
					sources: new Map([['cam', source({ editable: false })]]),
					startFrame: 5,
					totalFrames: 50
				})
			)
		).toBe('render 0-49');
	});

	it.each<[string, TimelineItem[], Partial<ProjectTimeline>?]>([
		['a scaled clip', [clip({ transform: { x: 0, y: 0, width: 1728, height: 972 } })]],
		['a see-through clip', [clip({ transform: { x: 0, y: 0, opacity: 0.9 } })]],
		['a sped up clip', [clip({ speed: 1.5 })]],
		['a reversed clip', [clip({ isReversed: true })]],
		[
			'a clip with a spatial effect',
			[
				clip({
					effects: [
						{
							id: 'e',
							type: 'gpu',
							effectId: 'gpu-gaussian-blur',
							params: { radius: 12 },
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
			'an adjustment layer with a spatial effect',
			[
				clip(),
				text({
					type: 'adjustment',
					effects: [
						{
							id: 'e',
							type: 'gpu',
							effectId: 'gpu-gaussian-blur',
							params: { radius: 8 },
							enabled: true
						}
					]
				})
			]
		],
		['an unknown source', [clip({ mediaId: 'other' })]]
	])('renders %s', (_name, items, timeline) => {
		expect(summary(plan(items, { timeline }))).toBe(RENDERED);
	});

	it('renders colour-graded clips instead of transcoding them in WASM', () => {
		const graded: TimelineItem['effects'] = [
			{
				id: 'g1',
				type: 'gpu',
				effectId: 'gpu-color-wheels',
				params: { contrast: 1.12, saturation: 14, temperature: 6 },
				enabled: true
			},
			{
				id: 'g2',
				type: 'gpu',
				effectId: 'gpu-exposure',
				params: { exposure: 0.12 },
				enabled: true
			}
		];
		const sepia: TimelineItem['effects'] = [
			{
				id: 's1',
				type: 'gpu',
				effectId: 'gpu-sepia',
				params: { amount: 1 },
				enabled: true
			}
		];

		expect(summary(plan([clip({ effects: graded })]))).toBe(RENDERED);
		expect(summary(plan([clip({ effects: sepia })]))).toBe(RENDERED);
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
		const { groups } = plan([clip()], {
			sources: new Map([['cam', source({ times })]])
		})[0]!.splice!;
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
		const pieces = plan([clip()], {
			sources: new Map([['cam', source({ times })]])
		});
		expect(summary(pieces)).toBe('splice 0-299');
		const [first, second] = pieces[0]!.splice!.groups;
		expect(first!.advances).toEqual(Array(30).fill(true));
		expect(second!.start).toBe(1);
	});

	it('renders a source with more pictures than the project shows', () => {
		const sources = new Map([['cam', source({}, 60)]]);
		expect(summary(plan([clip()], { sources }))).toBe(RENDERED);
	});

	it('copies closed B-frame groups and trims out points back to the last closed cut', () => {
		// 30-frame GOPs with 4-frame B-pyramid mini-GOPs (I at 0, then P+3B groups of 4: 1..4, 5..8, ...).
		const times: number[] = [];
		const keyframes: number[] = [];
		const closedCuts: number[] = [];
		for (let gop = 0; gop < 4; gop++) {
			const base = gop * 30;
			if (gop > 0) closedCuts.push(base / FPS);
			keyframes.push(base / FPS);
			times.push(base / FPS);
			closedCuts.push((base + 1) / FPS);
			for (let mini = 1; mini < 30; mini += 4) {
				const end = Math.min(30, mini + 4);
				if (end - mini === 4) {
					times.push((base + mini + 3) / FPS);
					times.push((base + mini + 1) / FPS);
					times.push((base + mini) / FPS);
					times.push((base + mini + 2) / FPS);
				} else {
					for (let k = mini; k < end; k++) times.push((base + k) / FPS);
				}
				if (end < 30) closedCuts.push((base + end) / FPS);
			}
		}
		const bSource: SpliceSource = {
			input: 1,
			editable: false,
			times,
			keyframes,
			closedCuts
		};
		// GOP 2 closed cuts are at 60, 61, 65, 69, 73, 77, 81, 85, 89.
		// Source 10..86 (77 frames): 10..29 rendered, 30..59 + 60..84 copied, 85..86 rendered.
		const pieces = plan([clip({ sourceStart: 10, durationInFrames: 77 })], {
			sources: new Map([['cam', bSource]]),
			totalFrames: 77
		});
		expect(summary(pieces)).toBe('render 0-19, splice 20-74, render 75-76');
		expect(pieces[1]!.splice!.groups.map((g) => g.start)).toEqual([1, 2]);
		expect(pieces[1]!.splice!.groups[1]!.advances).toHaveLength(25);
	});

	it('skips open-GOP keyframes that have leading B-frames before them', () => {
		// GOP 0 (0..29) is closed IDR; GOP 1 starts at decode 30 with keyframe 31/30 followed by leading B 30/30.
		const times: number[] = [];
		const closedCuts: number[] = [];
		for (let i = 0; i < 30; i++) {
			if (i > 0) closedCuts.push(i / FPS);
			times.push(i / FPS);
		}
		closedCuts.push(30 / FPS);
		times.push(31 / FPS, 30 / FPS);
		for (let i = 32; i < 90; i++) {
			closedCuts.push(i / FPS);
			times.push(i / FPS);
		}
		const openSource: SpliceSource = {
			input: 1,
			editable: false,
			times,
			keyframes: [0, 31 / FPS],
			closedCuts
		};
		// Starting past frame 0 cannot start at the open-GOP keyframe at 31/30.
		expect(
			summary(
				plan([clip({ sourceStart: 5, durationInFrames: 80 })], {
					sources: new Map([['cam', openSource]]),
					totalFrames: 80
				})
			)
		).toBe('render 0-79');
		// Starting at frame 0 copies continuously from the closed IDR.
		expect(
			summary(
				plan([clip({ sourceStart: 0, durationInFrames: 80 })], {
					sources: new Map([['cam', openSource]]),
					totalFrames: 80
				})
			)
		).toBe('splice 0-79');
	});

	it('repeats frames in display order for a 25 fps B-frame source in a 30 fps project', () => {
		const rate = 25;
		const times: number[] = [];
		const keyframes: number[] = [];
		const closedCuts: number[] = [];
		for (let gop = 0; gop < 3; gop++) {
			const base = gop * rate;
			if (gop > 0) closedCuts.push(base / rate);
			keyframes.push(base / rate);
			times.push(base / rate);
			closedCuts.push((base + 1) / rate);
			for (let mini = 1; mini < rate; mini += 2) {
				const end = Math.min(rate, mini + 2);
				if (end - mini === 2) times.push((base + mini + 1) / rate, (base + mini) / rate);
				else times.push((base + mini) / rate);
				if (end < rate) closedCuts.push((base + end) / rate);
			}
		}
		const b25: SpliceSource = {
			input: 1,
			editable: false,
			times,
			keyframes,
			closedCuts
		};
		const pieces = plan([clip({ durationInFrames: 90 })], {
			sources: new Map([['cam', b25]]),
			totalFrames: 90
		});
		expect(summary(pieces)).toBe('splice 0-89');
		// 25 source frames fill 30 output frames per second: 25 advances, 5 repeats.
		const first = pieces[0]!.splice!.groups[0]!;
		expect(first.advances).toHaveLength(30);
		expect(first.advances.filter(Boolean)).toHaveLength(25);
	});

	it('renders covers over a B-frame source while opening a smart head on uncovered P-anchor cuts', () => {
		// 30-frame GOPs with 3-frame mini-GOPs (I at 0, then P(k+3), B(k+1), B(k+2)).
		const times: number[] = [];
		const keyframes: number[] = [];
		const closedCuts: number[] = [];
		for (let gop = 0; gop < 3; gop++) {
			const base = gop * 30;
			if (gop > 0) closedCuts.push(base / FPS);
			keyframes.push(base / FPS);
			times.push(base / FPS);
			closedCuts.push((base + 1) / FPS);
			for (let mini = 1; mini < 30; mini += 3) {
				const end = Math.min(30, mini + 3);
				if (end - mini === 3) {
					times.push((base + mini + 2) / FPS, (base + mini) / FPS, (base + mini + 1) / FPS);
				} else {
					for (let k = mini; k < end; k++) times.push((base + k) / FPS);
				}
				if (end < 30) closedCuts.push((base + end) / FPS);
			}
		}
		const bSource: SpliceSource = {
			input: 1,
			editable: false,
			canSmartHead: true,
			times,
			keyframes,
			closedCuts
		};
		const title = text({
			id: 'title',
			durationInFrames: 75,
			label: 'Title',
			text: 'Morning',
			transform: {
				x: 0,
				y: 0,
				width: 320,
				height: 80,
				rotation: 0,
				opacity: 1
			}
		});
		// Covered B-frame clips render rather than editing B-slices in place.
		const covered = plan([clip({ sourceStart: 6, durationInFrames: 75 }), title], {
			sources: new Map([['cam', bSource]]),
			totalFrames: 75
		});
		expect(summary(covered)).toBe('render 0-74');

		// Uncovered mid-GOP cut starting on P-anchor (frame 6) opens a smart head and trims to last closed cut (frame 79 -> 73 frames).
		const uncovered = plan([clip({ sourceStart: 6, durationInFrames: 75 })], {
			sources: new Map([['cam', bSource]]),
			totalFrames: 75
		});
		expect(summary(uncovered)).toBe('splice 0-72, render 73-74');
		expect(uncovered[0]!.splice!.groups[0]!.smartHead).toEqual({ keyStart: 0 });

		// With WebCodecs any-frame smart head + smart tail enabled, cuts starting on a B-frame
		// (frame 7) and ending on trailing B-frames (frame 80) splice end-to-end with zero slivers.
		const anyFrameSource: SpliceSource = {
			...bSource,
			smartHeadAnyFrame: true,
			maxSmartHeadDistance: 300
		};
		const bCut = plan([clip({ sourceStart: 7, durationInFrames: 74 })], {
			sources: new Map([['cam', anyFrameSource]]),
			totalFrames: 74
		});
		expect(summary(bCut)).toBe('splice 0-73');
		expect(bCut[0]!.splice!.groups[0]!.smartHead).toEqual({ keyStart: 0 });
		expect(bCut[0]!.splice!.groups.at(-1)!.smartTail).toEqual({
			endTime: 80 / FPS,
			trailingCount: 2
		});
	});

	it('drops disposable non-reference packets for a 60 fps source on a 30 fps timeline', () => {
		const rate = 60;
		const total = 180;
		const times = Array.from({ length: total }, (_, i) => i / rate);
		const keyframes = [0, 1, 2];
		const nonRef = Uint8Array.from({ length: total }, (_, i) => (i % 2 === 1 ? 1 : 0));
		const sixtyDisposable: SpliceSource = {
			input: 1,
			editable: true,
			times,
			keyframes,
			closedCuts: null,
			nonRef
		};
		const pieces = plan([clip({ durationInFrames: 90, sourceEnd: 180, sourceFps: 60 })], {
			sources: new Map([['cam', sixtyDisposable]]),
			totalFrames: 90
		});
		expect(summary(pieces)).toBe('splice 0-89');
		const first = pieces[0]!.splice!.groups[0]!;
		expect(first.dropTimes?.length).toBe(29);
		expect(first.advances.filter(Boolean)).toHaveLength(30);
	});
});
