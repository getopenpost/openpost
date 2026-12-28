/* oxlint-disable anti-slop/no-unsafe-dictionary-type, anti-slop/no-chained-type-assertions, anti-slop/require-safety-comment-for-type-assertion, anti-slop/no-known-value-widening -- Field-coverage tests intentionally inject unknown future fields onto domain objects to verify allow-everything fingerprinting. */
import { describe, expect, it } from 'vitest';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import type { Project, TimelineItem, TimelineTrack, TimelineTransition } from '../../project/types';
import type { VideoSegment, VideoSegmentSettings } from '../../media/render-segments';
import type { AudioEncodeJob } from '../../media/export-audio';
import { definitionReference, type CustomDefinition } from '../../definitions/types';
import {
	createVideoFingerprintContext,
	fingerprintAudioJob,
	fingerprintVideoSegment,
	IGNORED_PROJECT_FIELDS,
	IGNORED_VIDEO_ITEM_FIELDS,
	IGNORED_VIDEO_TRACK_FIELDS,
	stableFontsDescriptor,
	type PieceFingerprintEnvironment
} from './fingerprint';

function makeTrack(id = 'track-v1', order = 0): TimelineTrack {
	return {
		id,
		name: 'V1',
		kind: 'video',
		order,
		height: 72,
		locked: false,
		visible: true,
		muted: false,
		solo: false
	};
}

function makeMedia(id = 'media-1'): MediaMetadata {
	return {
		id,
		storageType: 'handle',
		fileName: 'clip.mp4',
		fileSize: 12_345_678,
		fileLastModified: 1_700_000_000_000,
		contentHash: 'abc123',
		mimeType: 'video/mp4',
		duration: 30,
		width: 1920,
		height: 1080,
		fps: 30,
		codec: 'avc1.640028',
		bitrate: 8_000_000,
		audioCodec: 'mp4a.40.2',
		hasAudio: true,
		keyframeTimestamps: [0, 2, 4, 6, 8, 10],
		tags: ['video']
	};
}

function makeBaseItem(): TimelineItem {
	return {
		id: 'item-1',
		trackId: 'track-v1',
		from: 0,
		durationInFrames: 150,
		label: 'Main clip',
		type: 'video',
		mediaId: 'media-1',
		sourceStart: 30,
		sourceEnd: 180,
		sourceDuration: 900,
		sourceFps: 30,
		sourceWidth: 1920,
		sourceHeight: 1080,
		speed: 1,
		transform: {
			x: 0,
			y: 0,
			width: 1920,
			height: 1080,
			scaleX: 1,
			scaleY: 1,
			anchorX: 0.5,
			anchorY: 0.5,
			rotation: 0,
			flipHorizontal: false,
			flipVertical: false,
			opacity: 1,
			cornerRadius: 0
		}
	};
}

function makeBaseProject(items: TimelineItem[] = [makeBaseItem()]): Project {
	return {
		id: 'proj-1',
		name: 'Demo',
		description: 'desc',
		createdAt: 100,
		updatedAt: 200,
		duration: 10,
		schemaVersion: 2,
		schemaFamily: 'openpost',
		metadata: { width: 1920, height: 1080, fps: 30, backgroundColor: '#000000' },
		definitions: [],
		fontAssets: [],
		timeline: {
			tracks: [makeTrack('track-v1', 0), makeTrack('track-v2', 1)],
			items,
			transitions: [],
			compositions: [],
			pointerTracks: []
		}
	};
}

const baseSettings: VideoSegmentSettings = {
	format: 'mp4',
	codec: 'avc',
	bitrate: 8_000_000,
	width: 1920,
	height: 1080,
	startFrame: 0,
	burnSubtitles: true
};

const baseSegment: VideoSegment = {
	index: 0,
	firstFrame: 0,
	frameCount: 150,
	warmUpFrames: 0
};

const baseEnv: PieceFingerprintEnvironment = {
	quality: 'standard',
	colorHandling: 'memory-bt709-limited',
	hardware: false,
	encoderConfigKey: 'avc1.640028|01640028',
	fonts: []
};

function clone<T>(value: T): T {
	return JSON.parse(JSON.stringify(value)) as T;
}

async function keyOf(
	overrides: {
		project?: Project;
		media?: MediaMetadata[];
		settings?: VideoSegmentSettings;
		segment?: VideoSegment;
		environment?: PieceFingerprintEnvironment;
	} = {}
): Promise<string> {
	return fingerprintVideoSegment({
		project: overrides.project ?? makeBaseProject(),
		media: overrides.media ?? [makeMedia()],
		settings: overrides.settings ?? baseSettings,
		segment: overrides.segment ?? baseSegment,
		environment: overrides.environment ?? baseEnv
	});
}

describe('allow-everything piece fingerprinting', () => {
	it('exports explicit ignore lists for non-pixel fields only', () => {
		expect(IGNORED_PROJECT_FIELDS.has('id')).toBe(true);
		expect(IGNORED_PROJECT_FIELDS.has('name')).toBe(true);
		expect(IGNORED_VIDEO_ITEM_FIELDS.has('id')).toBe(true);
		expect(IGNORED_VIDEO_ITEM_FIELDS.has('label')).toBe(true);
		expect(IGNORED_VIDEO_ITEM_FIELDS.has('originId')).toBe(true);
		expect(IGNORED_VIDEO_TRACK_FIELDS.has('id')).toBe(true);
		expect(IGNORED_VIDEO_TRACK_FIELDS.has('name')).toBe(true);
	});

	// Exhaustive list of fields that MUST change the video piece fingerprint.
	const visualFieldMutations: Array<{
		name: string;
		mutate: (ctx: {
			project: Project;
			media: MediaMetadata[];
			settings: VideoSegmentSettings;
			segment: VideoSegment;
			environment: PieceFingerprintEnvironment;
		}) => void;
	}> = [
		// Project & canvas
		{ name: 'project.metadata.width', mutate: ({ project }) => (project.metadata.width = 1280) },
		{ name: 'project.metadata.height', mutate: ({ project }) => (project.metadata.height = 720) },
		{ name: 'project.metadata.fps', mutate: ({ project }) => (project.metadata.fps = 60) },
		{
			name: 'project.metadata.backgroundColor',
			mutate: ({ project }) => (project.metadata.backgroundColor = '#112233')
		},
		{
			name: 'project.definitions (custom definition code/version)',
			mutate: ({ project }) => {
				project.definitions = [
					{
						id: 'def-1',
						kind: 'effect',
						name: 'Tint',
						version: 1,
						code: 'return color;',
						params: []
					} as unknown as NonNullable<Project['definitions']>[number]
				];
			}
		},
		{
			name: 'project.fontAssets',
			mutate: ({ project }) => {
				project.fontAssets = [{ id: 'f1', family: 'Inter', weight: 700, style: 'normal' }];
			}
		},
		{
			name: 'project.unknownFutureField (allow-everything)',
			mutate: ({ project }) => {
				(project as unknown as Record<string, unknown>).colorPipeline = 'aces-cct';
			}
		},
		{
			name: 'timeline.unknownFutureField (allow-everything)',
			mutate: ({ project }) => {
				(project.timeline as unknown as Record<string, unknown>).motionBlurShutter = 180;
			}
		},
		// Track fields
		{
			name: 'track.visible',
			mutate: ({ project }) => {
				project.timeline!.tracks[0]!.visible = false;
			}
		},
		{
			name: 'track.order (relative z-order between overlapping tracks)',
			mutate: ({ project }) => {
				project.timeline!.tracks.unshift({
					id: 'v2',
					name: 'Overlay',
					kind: 'video',
					order: 0,
					height: 60,
					locked: false,
					visible: true,
					muted: false,
					solo: false
				});
				project.timeline!.tracks[1]!.order = 1;
				project.timeline!.items.push({
					...makeBaseItem(),
					id: 'ov-1',
					trackId: 'v2',
					type: 'text',
					text: 'Top'
				});
			}
		},
		{
			name: 'track.unknownFutureField (allow-everything)',
			mutate: ({ project }) => {
				(project.timeline!.tracks[0] as unknown as Record<string, unknown>).blendLayerMode =
					'screen';
			}
		},
		// Core item timing & source fields
		{ name: 'item.from', mutate: ({ project }) => (project.timeline!.items[0]!.from = 12) },
		{
			name: 'item.durationInFrames',
			mutate: ({ project }) => (project.timeline!.items[0]!.durationInFrames = 140)
		},
		{
			name: 'item.disabled',
			mutate: ({ project }) => (project.timeline!.items[0]!.disabled = true)
		},
		{
			name: 'item.sourceStart',
			mutate: ({ project }) => (project.timeline!.items[0]!.sourceStart = 45)
		},
		{
			name: 'item.sourceEnd',
			mutate: ({ project }) => (project.timeline!.items[0]!.sourceEnd = 170)
		},
		{
			name: 'item.sourceFps',
			mutate: ({ project }) => (project.timeline!.items[0]!.sourceFps = 24)
		},
		{
			name: 'item.videoStreamIndex',
			mutate: ({ project }) => (project.timeline!.items[0]!.videoStreamIndex = 1)
		},
		{ name: 'item.speed', mutate: ({ project }) => (project.timeline!.items[0]!.speed = 1.5) },
		{
			name: 'item.speedRamp',
			mutate: ({ project }) => {
				project.timeline!.items[0]!.speedRamp = [
					{ id: 'r1', sourceFrame: 0, speed: 1, easing: 'linear' },
					{ id: 'r2', sourceFrame: 60, speed: 2, easing: 'linear' }
				];
			}
		},
		{
			name: 'item.isReversed',
			mutate: ({ project }) => (project.timeline!.items[0]!.isReversed = true)
		},
		// Transform & geometry
		{
			name: 'item.transform.x',
			mutate: ({ project }) => (project.timeline!.items[0]!.transform!.x = 40)
		},
		{
			name: 'item.transform.y',
			mutate: ({ project }) => (project.timeline!.items[0]!.transform!.y = -20)
		},
		{
			name: 'item.transform.width',
			mutate: ({ project }) => (project.timeline!.items[0]!.transform!.width = 1600)
		},
		{
			name: 'item.transform.height',
			mutate: ({ project }) => (project.timeline!.items[0]!.transform!.height = 900)
		},
		{
			name: 'item.transform.scaleX',
			mutate: ({ project }) => (project.timeline!.items[0]!.transform!.scaleX = 1.2)
		},
		{
			name: 'item.transform.scaleY',
			mutate: ({ project }) => (project.timeline!.items[0]!.transform!.scaleY = 0.9)
		},
		{
			name: 'item.transform.rotation',
			mutate: ({ project }) => (project.timeline!.items[0]!.transform!.rotation = 15)
		},
		{
			name: 'item.transform.flipHorizontal',
			mutate: ({ project }) => (project.timeline!.items[0]!.transform!.flipHorizontal = true)
		},
		{
			name: 'item.transform.opacity',
			mutate: ({ project }) => (project.timeline!.items[0]!.transform!.opacity = 0.7)
		},
		{
			name: 'item.transform.cornerRadius',
			mutate: ({ project }) => (project.timeline!.items[0]!.transform!.cornerRadius = 24)
		},
		{
			name: 'item.crop',
			mutate: ({ project }) => {
				project.timeline!.items[0]!.crop = { top: 0.1, right: 0, bottom: 0, left: 0 };
			}
		},
		{
			name: 'item.cornerPin',
			mutate: ({ project }) => {
				project.timeline!.items[0]!.cornerPin = {
					topLeft: [10, 0],
					topRight: [0, 0],
					bottomRight: [0, 0],
					bottomLeft: [0, 0]
				};
			}
		},
		{ name: 'item.fadeIn', mutate: ({ project }) => (project.timeline!.items[0]!.fadeIn = 0.5) },
		{ name: 'item.fadeOut', mutate: ({ project }) => (project.timeline!.items[0]!.fadeOut = 0.5) },
		{
			name: 'item.blendMode',
			mutate: ({ project }) => (project.timeline!.items[0]!.blendMode = 'multiply')
		},
		{
			name: 'item.clipShadow',
			mutate: ({ project }) => {
				project.timeline!.items[0]!.clipShadow = {
					color: '#000000',
					blur: 12,
					offsetX: 4,
					offsetY: 4
				};
			}
		},
		// Keyframes, motion, effects
		{
			name: 'item.keyframes',
			mutate: ({ project }) => {
				project.timeline!.items[0]!.keyframes = {
					opacity: { frames: [0, 60], values: [0, 1] }
				};
			}
		},
		{
			name: 'item.vectorKeyframes',
			mutate: ({ project }) => {
				project.timeline!.items[0]!.vectorKeyframes = {
					position: [{ id: 'vk1', frame: 0, value: { x: 10, y: 20 }, easing: 'linear' }]
				};
			}
		},
		{
			name: 'item.motionLayers',
			mutate: ({ project }) => {
				project.timeline!.items[0]!.motionLayers = [
					{
						id: 'ml1',
						name: 'Bounce',
						enabled: true,
						source: 'built-in-preset',
						sourcePresetId: 'bounce',
						tracks: [
							{
								property: 'y',
								blend: 'add',
								keyframes: [{ id: 'k1', frame: 0, value: 12, easing: 'linear' }]
							}
						]
					}
				];
			}
		},
		{
			name: 'item.effects',
			mutate: ({ project }) => {
				project.timeline!.items[0]!.effects = [
					{
						id: 'fx-1',
						type: 'gpu',
						effectId: 'gpu-exposure',
						enabled: true,
						params: { exposure: 0.4 }
					}
				];
			}
		},
		// Overlays: text, timer, captions, shape, background, lottie, transition
		{
			name: 'text item content & typography',
			mutate: ({ project }) => {
				project.timeline!.items.push({
					id: 'txt-1',
					trackId: 'track-v2',
					from: 10,
					durationInFrames: 60,
					label: 'Title',
					type: 'text',
					text: 'Hello world',
					fontSize: 64,
					fontFamily: 'Geist',
					color: '#ffffff'
				});
			}
		},
		{
			name: 'timer item settings',
			mutate: ({ project }) => {
				project.timeline!.items.push({
					id: 'timer-1',
					trackId: 'track-v2',
					from: 0,
					durationInFrames: 150,
					label: 'Timer',
					type: 'text',
					timer: { style: 'disc', direction: 'down', format: 'seconds' }
				});
			}
		},
		{
			name: 'subtitle cues & karaoke',
			mutate: ({ project }) => {
				project.timeline!.items.push({
					id: 'sub-1',
					trackId: 'track-v2',
					from: 0,
					durationInFrames: 150,
					label: 'Captions',
					type: 'subtitle',
					captionHighlightMode: 'karaoke',
					cues: [{ id: 'c1', startFrame: 0, endFrame: 60, text: 'First caption' }]
				});
			}
		},
		{
			name: 'shape item & mask',
			mutate: ({ project }) => {
				project.timeline!.items.push({
					id: 'shp-1',
					trackId: 'track-v2',
					from: 0,
					durationInFrames: 150,
					label: 'Box',
					type: 'shape',
					shapeType: 'rectangle',
					fillColor: '#ff0000',
					isMask: true
				});
			}
		},
		{
			name: 'procedural background',
			mutate: ({ project }) => {
				project.timeline!.items.push({
					id: 'bg-1',
					trackId: 'track-v2',
					from: 0,
					durationInFrames: 150,
					label: 'BG',
					type: 'background',
					background: {
						kind: 'shader',
						shader: 'mesh',
						colors: ['#111', '#222', '#333', '#444'],
						speed: 1,
						phase: 0,
						detail: 1,
						rotation: 0,
						scale: 1,
						offsetX: 0,
						offsetY: 0
					}
				});
			}
		},
		{
			name: 'transition between overlapping clips',
			mutate: ({ project }) => {
				const second = { ...makeBaseItem(), id: 'item-2', from: 120, durationInFrames: 120 };
				project.timeline!.items.push(second);
				const transition: TimelineTransition = {
					id: 'tr-1',
					type: 'crossfade',
					presentation: 'fade',
					durationInFrames: 18,
					fromItemId: 'item-1',
					toItemId: 'item-2'
				};
				project.timeline!.transitions = [transition];
			}
		},
		{
			name: 'item.unknownFutureField (allow-everything)',
			mutate: ({ project }) => {
				(project.timeline!.items[0] as unknown as Record<string, unknown>).hdrToneCurve = 'pq';
			}
		},
		// Media identity
		{ name: 'media.fileSize', mutate: ({ media }) => (media[0]!.fileSize = 99_999_999) },
		{
			name: 'media.fileLastModified',
			mutate: ({ media }) => (media[0]!.fileLastModified = 1_700_000_005_000)
		},
		{ name: 'media.contentHash', mutate: ({ media }) => (media[0]!.contentHash = 'def456') },
		{ name: 'media.rotation', mutate: ({ media }) => (media[0]!.rotation = 90) },
		{
			name: 'media.unknownFutureField (allow-everything)',
			mutate: ({ media }) => {
				(media[0] as unknown as Record<string, unknown>).colorPrimariesOverride = 'bt2020';
			}
		},
		// Output, encoder, colour handling, fonts, version
		{ name: 'settings.format', mutate: ({ settings }) => (settings.format = 'mov') },
		{ name: 'settings.codec', mutate: ({ settings }) => (settings.codec = 'hevc') },
		{ name: 'settings.bitrate', mutate: ({ settings }) => (settings.bitrate = 12_000_000) },
		{ name: 'settings.width', mutate: ({ settings }) => (settings.width = 1280) },
		{ name: 'settings.height', mutate: ({ settings }) => (settings.height = 720) },
		{ name: 'settings.burnSubtitles', mutate: ({ settings }) => (settings.burnSubtitles = false) },
		{ name: 'environment.quality', mutate: ({ environment }) => (environment.quality = 'high') },
		{
			name: 'environment.colorHandling',
			mutate: ({ environment }) => (environment.colorHandling = 'canvas-gpu')
		},
		{ name: 'environment.hardware', mutate: ({ environment }) => (environment.hardware = true) },
		{
			name: 'environment.encoderConfigKey',
			mutate: ({ environment }) => (environment.encoderConfigKey = 'avc1.640028|different')
		},
		{
			name: 'environment.fonts',
			mutate: ({ environment }) => {
				environment.fonts = [
					{ family: 'CustomFont', source: 'url(/f.woff2)', descriptors: { weight: '700' } }
				];
			}
		},
		{
			name: 'environment.rendererVersion',
			mutate: ({ environment }) => (environment.rendererVersion = 2)
		},
		{ name: 'segment.frameCount', mutate: ({ segment }) => (segment.frameCount = 120) },
		{ name: 'segment.warmUpFrames', mutate: ({ segment }) => (segment.warmUpFrames = 15) }
	];

	it.each(visualFieldMutations)(
		'changes the video piece key when $name changes',
		async ({ mutate }) => {
			const baseline = await keyOf();
			const ctx = {
				project: makeBaseProject(),
				media: [makeMedia()],
				settings: clone(baseSettings),
				segment: clone(baseSegment),
				environment: clone(baseEnv)
			};
			mutate(ctx);
			const mutated = await keyOf(ctx);
			expect(mutated).not.toBe(baseline);
		}
	);

	it('ignores explicitly non-pixel metadata (ids, labels, originId, view state, expiring URLs)', async () => {
		const baseline = await keyOf();
		const project = makeBaseProject();
		project.id = 'other-project';
		project.name = 'Renamed';
		project.description = 'Different description';
		project.createdAt = 999;
		project.updatedAt = 123456;
		project.review = {
			notes: [
				{
					id: 'n1',
					sequenceId: null,
					frame: 3,
					author: 'person',
					text: 'Bigger',
					createdAt: 1,
					replies: []
				}
			],
			requests: []
		};
		project.timeline!.currentFrame = 77;
		project.timeline!.zoomLevel = 4;
		project.timeline!.scrollPosition = 500;
		project.timeline!.markers = [{ id: 'm1', frame: 30, label: 'Chapter', color: '#fff' }];
		project.timeline!.tracks[0]!.id = 'renamed-track-id';
		project.timeline!.tracks[0]!.name = 'Renamed V1';
		project.timeline!.tracks[0]!.height = 120;
		project.timeline!.tracks[0]!.locked = true;
		project.timeline!.items[0]!.id = 'renamed-item-id';
		project.timeline!.items[0]!.trackId = 'renamed-track-id';
		project.timeline!.items[0]!.label = 'Different label';
		project.timeline!.items[0]!.originId = 'different-origin';
		project.timeline!.items[0]!.linkedGroupId = 'different-group';
		project.timeline!.items[0]!.volume = 0.25; // audio-only field does not change video pixels
		const media = [
			{
				...makeMedia(),
				remoteUrl: 'https://signed.example/new-token',
				remoteThumbnailUrl: 'https://signed.example/new-thumb'
			}
		];
		expect(await keyOf({ project, media })).toBe(baseline);
	});

	it('preserves untouched piece keys when adding an empty overlay track above V1, but invalidates when overlapping tracks swap z-order', async () => {
		const base = makeBaseProject();
		const baseKey = await keyOf({ project: base });

		// Adding a caption track at order 0 (shifting V1 from 0 -> 1) whose only item sits outside
		// this piece [0, 150) must NOT invalidate [0, 150).
		const withCapTrack = makeBaseProject();
		withCapTrack.timeline!.tracks = [
			{
				id: 'cap-track',
				name: 'Captions',
				kind: 'video',
				order: 0,
				height: 60,
				locked: false,
				visible: true,
				muted: false,
				solo: false
			},
			{ ...withCapTrack.timeline!.tracks[0]!, order: 1 }
		];
		withCapTrack.timeline!.items.push({
			...makeBaseItem(),
			id: 'later-cap',
			trackId: 'cap-track',
			type: 'text',
			text: 'Later',
			from: 300,
			durationInFrames: 60
		});
		expect(await keyOf({ project: withCapTrack })).toBe(baseKey);

		// When two tracks BOTH overlap [0, 150), swapping their z-order MUST change the key.
		const overlapA = makeBaseProject();
		overlapA.timeline!.tracks = [
			{ ...overlapA.timeline!.tracks[0]!, id: 'top-track', order: 0 },
			{ ...overlapA.timeline!.tracks[0]!, id: 'bot-track', order: 1 }
		];
		overlapA.timeline!.items = [
			{ ...makeBaseItem(), id: 'top', trackId: 'top-track', type: 'text', text: 'Top' },
			{ ...makeBaseItem(), id: 'bot', trackId: 'bot-track', type: 'video' }
		];
		const overlapB = makeBaseProject();
		overlapB.timeline!.tracks = [
			{ ...overlapB.timeline!.tracks[0]!, id: 'top-track', order: 1 },
			{ ...overlapB.timeline!.tracks[0]!, id: 'bot-track', order: 0 }
		];
		overlapB.timeline!.items = [
			{ ...makeBaseItem(), id: 'top', trackId: 'top-track', type: 'text', text: 'Top' },
			{ ...makeBaseItem(), id: 'bot', trackId: 'bot-track', type: 'video' }
		];
		expect(await keyOf({ project: overlapA })).not.toBe(await keyOf({ project: overlapB }));
	});

	it('is shift-invariant when inserting clips before a piece, but respects absolute-time items', async () => {
		// 1. Plain video clip + text + transcript captions + timer shifted together by +300 frames -> SAME key!
		const p1 = makeBaseProject([
			makeBaseItem(),
			{
				id: 'cap-1',
				trackId: 'track-v2',
				from: 0,
				durationInFrames: 150,
				label: 'Cap',
				type: 'subtitle',
				captionSource: { type: 'transcript', clipId: 'item-1', mediaId: 'media-1' },
				cues: [{ id: 'c1', startFrame: 10, endFrame: 80, text: 'Hello' }]
			},
			{
				id: 't-1',
				trackId: 'track-v2',
				from: 0,
				durationInFrames: 150,
				label: 'Timer',
				type: 'text',
				timer: { style: 'numbers', direction: 'down', format: 'seconds' }
			}
		]);
		const k1 = await keyOf({
			project: p1,
			segment: { index: 0, firstFrame: 0, frameCount: 150, warmUpFrames: 0 }
		});

		const p2 = clone(p1);
		for (const item of p2.timeline!.items) item.from += 300;
		// Insert an unrelated clip at [0, 300).
		p2.timeline!.items.unshift({
			...makeBaseItem(),
			id: 'inserted-before',
			from: 0,
			durationInFrames: 300,
			sourceStart: 0
		});
		const k2 = await keyOf({
			project: p2,
			segment: { index: 2, firstFrame: 300, frameCount: 150, warmUpFrames: 0 }
		});
		expect(k2).toBe(k1);

		// 2. Imported (absolute sequence-time) subtitle whose cues did NOT shift -> DIFFERENT key!
		const pAbs = makeBaseProject([
			makeBaseItem(),
			{
				id: 'srt-1',
				trackId: 'track-v2',
				from: 0,
				durationInFrames: 600,
				label: 'SRT',
				type: 'subtitle',
				captionSource: {
					type: 'subtitle-import',
					clipId: 'item-1',
					mediaId: 'media-1',
					format: 'srt'
				},
				cues: [
					{ id: 'c1', startFrame: 0, endFrame: 150, text: 'Line 1' },
					{ id: 'c2', startFrame: 300, endFrame: 450, text: 'Line 2' }
				]
			}
		]);
		const kAbs0 = await keyOf({
			project: pAbs,
			segment: { index: 0, firstFrame: 0, frameCount: 150, warmUpFrames: 0 }
		});
		const pAbsShifted = clone(pAbs);
		pAbsShifted.timeline!.items[0]!.from = 300;
		const kAbs300 = await keyOf({
			project: pAbsShifted,
			segment: { index: 1, firstFrame: 300, frameCount: 150, warmUpFrames: 0 }
		});
		expect(kAbs300).not.toBe(kAbs0);

		// 3. Running timer anchored at frame 0 while segment moves from 0 to 150 -> DIFFERENT key!
		const pTimer = makeBaseProject([
			{ ...makeBaseItem(), durationInFrames: 600 },
			{
				id: 'run-timer',
				trackId: 'track-v2',
				from: 0,
				durationInFrames: 600,
				label: 'Running timer',
				type: 'text',
				timer: { style: 'disc', direction: 'down', format: 'seconds' }
			}
		]);
		const kTimer0 = await keyOf({
			project: pTimer,
			segment: { index: 0, firstFrame: 0, frameCount: 150, warmUpFrames: 0 }
		});
		const kTimer150 = await keyOf({
			project: pTimer,
			segment: { index: 1, firstFrame: 150, frameCount: 150, warmUpFrames: 0 }
		});
		expect(kTimer150).not.toBe(kTimer0);

		// 4. Time-based GPU effect (gpu-film-grain) shifted from 0 to 300 -> DIFFERENT key!
		const pGrain1 = makeBaseProject([
			{
				...makeBaseItem(),
				effects: [
					{
						id: 'g1',
						type: 'gpu',
						effectId: 'gpu-film-grain',
						enabled: true,
						params: { amount: 0.4, speed: 1 }
					}
				]
			}
		]);
		const pGrain2 = clone(pGrain1);
		pGrain2.timeline!.items[0]!.from = 300;
		const kGrain0 = await keyOf({
			project: pGrain1,
			segment: { index: 0, firstFrame: 0, frameCount: 150, warmUpFrames: 0 }
		});
		const kGrain300 = await keyOf({
			project: pGrain2,
			segment: { index: 1, firstFrame: 300, frameCount: 150, warmUpFrames: 0 }
		});
		expect(kGrain300).not.toBe(kGrain0);

		// 5. Time-independent color grade (gpu-color-wheels) shifted from 0 to 300 -> SAME key!
		const pGrade1 = makeBaseProject([
			{
				...makeBaseItem(),
				effects: [
					{
						id: 'cw1',
						type: 'gpu',
						effectId: 'gpu-color-wheels',
						enabled: true,
						params: { contrast: 1.2 }
					}
				]
			}
		]);
		const pGrade2 = clone(pGrade1);
		pGrade2.timeline!.items[0]!.from = 300;
		const kGrade0 = await keyOf({
			project: pGrade1,
			segment: { index: 0, firstFrame: 0, frameCount: 150, warmUpFrames: 0 }
		});
		const kGrade300 = await keyOf({
			project: pGrade2,
			segment: { index: 1, firstFrame: 300, frameCount: 150, warmUpFrames: 0 }
		});
		expect(kGrade300).toBe(kGrade0);
	});

	it('changes the audio fingerprint when music position, gain, codec, media, or unknown fields change', async () => {
		const baseJob: AudioEncodeJob = {
			durationSeconds: 10,
			codec: 'aac',
			bitrate: 192_000,
			entries: [
				{
					itemId: 'a1',
					trackId: 't-a1',
					mediaId: 'music-1',
					whenSeconds: 0,
					sourceOffsetSeconds: 0,
					durationSeconds: 10,
					playbackRate: 1,
					pitchShiftSemitones: 0,
					reversed: false,
					audioEqStages: [],
					audioEffects: [],
					noiseReduction: { enabled: false, amount: 0 },
					gainPoints: [{ whenSeconds: 0, value: 0.5 }],
					previewGainPoints: [{ whenSeconds: 0, value: 0.5 }],
					mixerTrackGain: 1,
					transitionGainSpans: []
				}
			]
		};
		const musicMedia: MediaMetadata = {
			...makeMedia('music-1'),
			mimeType: 'audio/mp4',
			tags: ['audio']
		};
		const baseKey = await fingerprintAudioJob({ job: baseJob, media: [musicMedia] });

		const mutations: Array<() => Promise<string>> = [
			// Music position
			() =>
				fingerprintAudioJob({
					job: { ...baseJob, entries: [{ ...baseJob.entries[0]!, whenSeconds: 1.5 }] },
					media: [musicMedia]
				}),
			() =>
				fingerprintAudioJob({
					job: { ...baseJob, entries: [{ ...baseJob.entries[0]!, sourceOffsetSeconds: 2 }] },
					media: [musicMedia]
				}),
			() =>
				fingerprintAudioJob({
					job: {
						...baseJob,
						entries: [{ ...baseJob.entries[0]!, gainPoints: [{ whenSeconds: 0, value: 0.8 }] }]
					},
					media: [musicMedia]
				}),
			() =>
				fingerprintAudioJob({
					job: { ...baseJob, codec: 'opus' },
					media: [musicMedia]
				}),
			() =>
				fingerprintAudioJob({
					job: { ...baseJob, bitrate: 128_000 },
					media: [musicMedia]
				}),
			() =>
				fingerprintAudioJob({
					job: baseJob,
					media: [{ ...musicMedia, fileLastModified: musicMedia.fileLastModified! + 1000 }]
				}),
			() =>
				fingerprintAudioJob({
					job: baseJob,
					media: [musicMedia],
					rendererVersion: 99
				}),
			() =>
				fingerprintAudioJob({
					job: baseJob,
					media: [musicMedia],
					appVersion: 'build-next-999'
				}),
			() =>
				fingerprintAudioJob({
					job: {
						...baseJob,
						entries: [
							{
								...baseJob.entries[0]!,
								...({ spatialPan: -0.5 } as Record<string, unknown>)
							}
						]
					},
					media: [musicMedia]
				})
		];

		for (const run of mutations) {
			expect(await run()).not.toBe(baseKey);
		}
	});

	it('includes SvelteKit app build version in every video fingerprint', async () => {
		const k1 = await keyOf({
			environment: { ...baseEnv, appVersion: 'build-1' }
		});
		const k2 = await keyOf({
			environment: { ...baseEnv, appVersion: 'build-2' }
		});
		expect(k2).not.toBe(k1);
	});

	it('ignores unrelated document.fonts loads but changes key when a worker font face changes', async () => {
		const originalFonts = Object.getOwnPropertyDescriptor(globalThis, 'fonts');
		try {
			const fakeFonts = new Set([
				{ family: 'DialogUIFont', style: 'normal', weight: '400', status: 'unloaded' }
			]);
			Object.defineProperty(globalThis, 'fonts', {
				configurable: true,
				value: fakeFonts
			});
			const before = await keyOf();

			// Opening a dialog or font picker loads an extra UI subset in document.fonts: must not invalidate.
			fakeFonts.add({ family: 'DialogUIFont', style: 'normal', weight: '700', status: 'loaded' });
			fakeFonts.add({ family: 'PickerSubset', style: 'italic', weight: '500', status: 'loaded' });
			const afterUiLoad = await keyOf();
			expect(afterUiLoad).toBe(before);

			// Changing an actual worker face from pageFontFaces() must change the key.
			const afterWorkerFaceChange = await keyOf({
				environment: {
					...baseEnv,
					fonts: [
						{
							family: 'Inter',
							source: 'url(/fonts/inter-800.woff2)',
							descriptors: { weight: '800', style: 'normal' }
						}
					]
				}
			});
			expect(afterWorkerFaceChange).not.toBe(before);
		} finally {
			if (originalFonts) Object.defineProperty(globalThis, 'fonts', originalFonts);
			else delete (globalThis as { fonts?: unknown }).fonts;
		}
	});

	it('changes the key when two overlapping items of one track swap who is on top', async () => {
		const below: TimelineItem = { ...makeBaseItem(), id: 'a', type: 'text', text: 'Below' };
		const above: TimelineItem = { ...makeBaseItem(), id: 'b', type: 'text', text: 'Above' };
		const key = (items: TimelineItem[]) => keyOf({ project: makeBaseProject(items) });
		expect(await key([below, above])).not.toBe(await key([above, below]));

		// Items that never overlap look the same in any document order.
		const later = { ...above, from: 75, durationInFrames: 75 };
		const earlier = { ...below, durationInFrames: 75 };
		expect(await key([earlier, later])).toBe(await key([later, earlier]));
	});

	it('keeps the key of a moved clip with a custom effect only when its code does not read time', async () => {
		const keyAt = (source: string, from: number) => {
			const definition: CustomDefinition = {
				id: 'glow',
				version: 2,
				kind: 'shader-effect',
				name: 'Glow',
				createdAt: 1,
				parameters: [],
				source
			};
			const project = makeBaseProject([
				{
					...makeBaseItem(),
					from,
					effects: [
						{
							id: 'fx',
							type: 'gpu',
							effectId: definitionReference(definition),
							enabled: true,
							params: {}
						}
					]
				}
			]);
			project.definitions = [definition];
			return keyOf({ project, segment: { ...baseSegment, firstFrame: from } });
		};
		const still = 'vec4 effect(vec2 uv) { return getColor(uv); }';
		const moving = 'vec4 effect(vec2 uv) { return getColor(uv + sin(time)); }';
		expect(await keyAt(still, 300)).toBe(await keyAt(still, 0));
		expect(await keyAt(moving, 300)).not.toBe(await keyAt(moving, 0));
	});

	it('produces identical hashes with a precomputed VideoFingerprintContext', async () => {
		const project = makeBaseProject();
		const media = [makeMedia()];
		const direct = await fingerprintVideoSegment({
			project,
			media,
			settings: baseSettings,
			segment: baseSegment,
			environment: baseEnv
		});
		const ctx = createVideoFingerprintContext(project, media, baseSettings.burnSubtitles);
		const withCtx = await fingerprintVideoSegment({
			project,
			media,
			settings: baseSettings,
			segment: baseSegment,
			environment: baseEnv,
			context: ctx,
			fontsDescriptor: stableFontsDescriptor(baseEnv.fonts)
		});
		expect(withCtx).toBe(direct);
	});

	it('invalidates single-layer masks when maskScope or intervening picture tracks change, but ignores audio and group rows', async () => {
		const maskItem: TimelineItem = {
			id: 'mask-1',
			trackId: 'track-v3',
			from: 0,
			durationInFrames: 150,
			label: 'Mask',
			type: 'shape',
			shapeType: 'circle',
			isMask: true,
			maskScope: 'layer'
		};
		const clipV1: TimelineItem = { ...makeBaseItem(), id: 'clip-v1', trackId: 'track-v1' };
		const makeTrack = (
			id: string,
			order: number,
			extra: Partial<TimelineTrack> = {}
		): TimelineTrack => ({
			id,
			name: id,
			kind: 'video',
			height: 64,
			locked: false,
			visible: true,
			muted: false,
			solo: false,
			order,
			...extra
		});

		const baseTracks = [makeTrack('track-v3', 0), makeTrack('track-v1', 1)];
		const withAllScopeProject = makeBaseProject([{ ...maskItem, maskScope: undefined }, clipV1]);
		withAllScopeProject.timeline!.tracks = baseTracks;

		const withLayerScopeProject = makeBaseProject([maskItem, clipV1]);
		withLayerScopeProject.timeline!.tracks = baseTracks;

		const withEmptyPictureBetween = makeBaseProject([maskItem, clipV1]);
		withEmptyPictureBetween.timeline!.tracks = [
			makeTrack('track-v3', 0),
			makeTrack('track-v2-empty', 1),
			makeTrack('track-v1', 2)
		];

		const withHiddenPictureBetween = makeBaseProject([maskItem, clipV1]);
		withHiddenPictureBetween.timeline!.tracks = [
			makeTrack('track-v3', 0),
			makeTrack('track-v2-hidden', 1, { visible: false }),
			makeTrack('track-v1', 2)
		];

		const withAudioAndGroupBetween = makeBaseProject([maskItem, clipV1]);
		withAudioAndGroupBetween.timeline!.tracks = [
			makeTrack('track-v3', 0),
			makeTrack('track-a1', 1, { kind: 'audio' }),
			makeTrack('track-group', 2, { isGroup: true, kind: undefined }),
			makeTrack('track-v1', 3)
		];

		const keyAll = await keyOf({ project: withAllScopeProject });
		const keyLayerDirect = await keyOf({ project: withLayerScopeProject });
		const keyEmptyBetween = await keyOf({ project: withEmptyPictureBetween });
		const keyHiddenBetween = await keyOf({ project: withHiddenPictureBetween });
		const keyAudioGroupBetween = await keyOf({ project: withAudioAndGroupBetween });

		expect(keyLayerDirect).not.toBe(keyAll);
		expect(keyEmptyBetween).not.toBe(keyLayerDirect);
		expect(keyHiddenBetween).not.toBe(keyLayerDirect);
		expect(keyAudioGroupBetween).toBe(keyLayerDirect);
	});

	it('invalidates video piece fingerprint when only fileLastModified changes on a handle media', async () => {
		const handleMedia: MediaMetadata = {
			...makeMedia(),
			storageType: 'handle',
			contentHash: undefined,
			fileSize: 4096,
			fileLastModified: 1_700_000_000_000
		};
		const updatedMedia: MediaMetadata = {
			...handleMedia,
			fileLastModified: 1_700_000_010_000
		};
		const first = await keyOf({ media: [handleMedia] });
		const second = await keyOf({ media: [updatedMedia] });
		expect(second).not.toBe(first);
	});
});
