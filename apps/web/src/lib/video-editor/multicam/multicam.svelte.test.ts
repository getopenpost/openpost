import { afterEach, beforeEach, expect, it } from 'vitest';
import { tick } from 'svelte';
import { page, userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import {
	ALL_FORMATS,
	AudioSampleSink,
	AudioSampleSource,
	AudioSample,
	BlobSource,
	BufferTarget,
	Input,
	Mp4OutputFormat,
	Output,
	VideoSample,
	VideoSampleSink,
	VideoSampleSource
} from 'mediabunny';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import CamerasPanel from '../components/cameras-panel.svelte';
import PreviewPlayer from '../components/preview-player.svelte';
import { multicamCommands } from '../commands/multicam-commands';
import { editorCommands } from '../commands/registry';
import { editorSession } from '../editor.svelte';
import { mediaPool } from '../media/pool.svelte';
import { renderMultiTrackVideoArtifact, renderTimelineAudioArtifact } from '../media/render-export';
import { createBlankProject } from '../project/defaults';
import type { Project, TimelineItem } from '../project/types';
import { sequenceStore } from '../sequences/sequence-store.svelte';
import { commandHistory } from '../timeline/commands/command-store.svelte';
import { timelineStore } from '../timeline/stores/timeline-store.svelte';
import '../../../routes/layout.css';

const FPS = 30;
const WIDTH = 640;
const HEIGHT = 360;
const BITS = 9;
const TONE_HZ = 440;

interface Angle {
	id: string;
	colour: 'red' | 'green' | 'blue';
	/** Second of the event at which the recording starts. */
	starts: number;
	seconds: number;
	fps: number;
	width: number;
	height: number;
	tone?: boolean;
}
// The event starts with blue. Green starts late and stops early.
const ANGLES: Angle[] = [
	{
		id: 'red',
		colour: 'red',
		starts: 0.3,
		seconds: 6,
		fps: 30,
		width: 640,
		height: 360,
		tone: true
	},
	{ id: 'green', colour: 'green', starts: 1, seconds: 4, fps: 25, width: 320, height: 180 },
	{ id: 'blue', colour: 'blue', starts: 0, seconds: 6.3, fps: 60, width: 360, height: 640 }
];
const PAINT = { red: '#c00000', green: '#00a000', blue: '#0000c0' };

/** A plain colour with the frame number written as nine black or white squares. */
async function record(angle: Angle): Promise<MediaMetadata> {
	const target = new BufferTarget();
	const output = new Output({ format: new Mp4OutputFormat(), target });
	const video = new VideoSampleSource({ codec: 'avc', bitrate: 1_500_000, keyFrameInterval: 1 });
	output.addVideoTrack(video, { frameRate: angle.fps });
	const audio = angle.tone ? new AudioSampleSource({ codec: 'opus', bitrate: 128_000 }) : null;
	if (audio) output.addAudioTrack(audio);
	await output.start();
	const canvas = new OffscreenCanvas(angle.width, angle.height);
	const context = canvas.getContext('2d')!;
	const cell = angle.width / BITS;
	for (let frame = 0; frame < Math.round(angle.seconds * angle.fps); frame++) {
		context.fillStyle = PAINT[angle.colour];
		context.fillRect(0, 0, angle.width, angle.height);
		for (let bit = 0; bit < BITS; bit++) {
			context.fillStyle = frame & (1 << bit) ? 'white' : 'black';
			context.fillRect(bit * cell, angle.height * 0.4, cell, angle.height * 0.2);
		}
		const sample = new VideoSample(canvas, {
			timestamp: frame / angle.fps,
			duration: 1 / angle.fps
		});
		await video.add(sample);
		sample.close();
	}
	video.close();
	if (audio) {
		const rate = 48_000;
		const data = Float32Array.from(
			{ length: rate * angle.seconds },
			(_, index) => 0.5 * Math.sin((2 * Math.PI * TONE_HZ * index) / rate)
		);
		const sample = new AudioSample({
			data,
			format: 'f32',
			numberOfChannels: 1,
			sampleRate: rate,
			timestamp: 0
		});
		await audio.add(sample);
		sample.close();
		audio.close();
	}
	await output.finalize();
	const blob = new Blob([target.buffer!], { type: 'video/mp4' });
	return {
		id: angle.id,
		storageType: 'cloud',
		remoteUrl: URL.createObjectURL(blob),
		fileName: `${angle.id}.mp4`,
		fileSize: blob.size,
		mimeType: 'video/mp4',
		duration: angle.seconds,
		width: angle.width,
		height: angle.height,
		fps: angle.fps,
		codec: 'avc',
		bitrate: 1_500_000,
		hasAudio: angle.tone === true,
		...(angle.tone && { audioCodec: 'opus' }),
		tags: ['video']
	};
}

let recordings: MediaMetadata[] = [];
let unregister = () => {};

beforeEach(async () => {
	recordings = recordings.length ? recordings : await Promise.all(ANGLES.map(record));
	mediaPool.loadAll(recordings);
	const project = createBlankProject('Cameras');
	project.metadata = { ...project.metadata, width: WIDTH, height: HEIGHT, fps: FPS };
	editorSession.project = project;
	sequenceStore.load(project.timeline!, project.metadata);
	editorSession.clock.setFps(FPS);
	unregister = editorCommands.register(multicamCommands);
});
afterEach(() => {
	unregister();
	editorSession.stopPlayback();
	mediaPool.clear();
	timelineStore.__resetForTesting();
	sequenceStore.reset();
	commandHistory.clearHistory();
	editorSession.project = null;
});

async function createGroup(): Promise<string> {
	timelineStore._setCurrentFrame(0);
	const result = await editorCommands.invoke('multicam.create', {
		mediaIds: ANGLES.map(({ id }) => id),
		names: ['Red', 'Green', 'Blue'],
		offsets: ANGLES.map(({ id, starts }) => ({ media_id: id, offset_seconds: starts }))
	});
	expect(result).toMatchObject({ ok: true });
	return timelineStore.items.find((item) => item.type === 'video')!.id;
}

function savedProject(): Project {
	// SAFETY: a snapshot of a project has the shape of that project.
	return structuredClone({
		...$state.snapshot(editorSession.project!),
		timeline: $state.snapshot(sequenceStore.projectTimeline())
	}) as Project;
}

/** Which angle a picture shows and which of its frames, read from the pixels alone. */
function read(context: OffscreenCanvasRenderingContext2D): { angle: Angle; frame: number } | null {
	const middle = context.getImageData(WIDTH / 2, HEIGHT * 0.2, 1, 1).data;
	const strongest = Math.max(middle[0]!, middle[1]!, middle[2]!);
	if (strongest < 60) return null;
	const colour = (['red', 'green', 'blue'] as const)[
		[middle[0]!, middle[1]!, middle[2]!].indexOf(strongest)
	]!;
	const angle = ANGLES.find((candidate) => candidate.colour === colour)!;
	const shownWidth = Math.min(WIDTH, (HEIGHT * angle.width) / angle.height);
	const left = (WIDTH - shownWidth) / 2;
	let frame = 0;
	for (let bit = 0; bit < BITS; bit++) {
		const x = Math.round(left + (shownWidth * (bit + 0.5)) / BITS);
		if (context.getImageData(x, HEIGHT / 2, 1, 1).data[1]! > 128) frame += 2 ** bit;
	}
	return { angle, frame };
}

async function readExport(blob: Blob) {
	const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(blob) });
	const canvas = new OffscreenCanvas(WIDTH, HEIGHT);
	const context = canvas.getContext('2d', { willReadFrequently: true })!;
	const frames: Array<ReturnType<typeof read>> = [];
	try {
		for await (const sample of new VideoSampleSink(
			(await input.getPrimaryVideoTrack())!
		).samples()) {
			sample.draw(context, 0, 0, WIDTH, HEIGHT);
			frames.push(read(context));
			sample.close();
		}
	} finally {
		input.dispose();
	}
	return frames;
}

const CUTS = [
	{ at: 0, angle: 1 },
	{ at: 1.5, angle: 2 },
	{ at: 2.4, angle: 3 },
	{ at: 3.1, angle: 1 },
	{ at: 4.5, angle: 2 }
];

/** The colour each second of the event must show, worked out by hand from ANGLES and CUTS. */
function expectedColour(second: number): Angle['colour'] {
	if (second < 0.3) return 'blue';
	if (second < 1.5) return 'red';
	if (second < 2.4) return 'green';
	if (second < 3.1) return 'blue';
	if (second < 4.5) return 'red';
	return second < 5 ? 'green' : 'red';
}

it(
	'exports every frame from the right angle at the right moment',
	{ timeout: 60_000 },
	async () => {
		const itemId = await createGroup();
		expect(await editorCommands.invoke('multicam.setAngles', { itemId, cuts: CUTS })).toMatchObject(
			{
				ok: true,
				fallbacks: [
					{ from: 0, to: 0.3, wanted: 'Red', used: 'Blue' },
					{ from: 5, to: 6.3, wanted: 'Green', used: 'Red' }
				]
			}
		);
		const project = savedProject();
		// Only the picture: not every test browser can encode the sound of an MP4.
		project.timeline!.items = project.timeline!.items.filter((item) => item.type === 'video');
		const artifact = await renderMultiTrackVideoArtifact(project, { format: 'mp4' });
		const frames = await readExport(artifact.blob);
		expect(frames).toHaveLength(Math.round(6.3 * FPS));
		const wrong = frames.flatMap((shown, index) => {
			const second = index / FPS;
			if (shown?.angle.colour !== expectedColour(second + 1e-6))
				return [`${second.toFixed(3)} s shows ${shown?.angle.colour ?? 'black'}`];
			const moment = shown.angle.starts + shown.frame / shown.angle.fps;
			// The nearest frame of the slowest camera is at most one of its frames away.
			return Math.abs(moment - second) > 1 / shown.angle.fps + 1e-6
				? [`${second.toFixed(3)} s shows ${shown.angle.colour} from ${moment.toFixed(3)} s`]
				: [];
		});
		expect(wrong).toEqual([]);

		// Plain clips with the same cuts, placed by hand, keep as much of the recorded pictures.
		const plain = await renderMultiTrackVideoArtifact(
			{ ...project, timeline: { ...project.timeline!, compositions: [], items: plainClips() } },
			{ format: 'mp4' }
		);
		expect(artifact.reencodedSeconds).toBe(plain.reencodedSeconds);
		expect(artifact.renderPath).toBe(plain.renderPath);
	}
);

/** [angle, first frame, end frame] of every shot, as someone would place them without a group. */
const SHOTS: Array<[number, number, number]> = [
	[2, 0, 9],
	[0, 9, 45],
	[1, 45, 72],
	[2, 72, 93],
	[0, 93, 135],
	[1, 135, 150],
	[0, 150, 189]
];
function plainClips(): TimelineItem[] {
	const trackId = timelineStore.tracks.find((track) => track.kind === 'video')!.id;
	return SHOTS.map(([number, from, end], index) => {
		const { id, starts, fps, width, height } = ANGLES[number]!;
		const sourceStart = Math.round((from / FPS - starts) * fps);
		return {
			id: `plain-${index}`,
			type: 'video',
			trackId,
			mediaId: id,
			label: id,
			from,
			durationInFrames: end - from,
			sourceStart,
			sourceEnd: sourceStart + Math.round(((end - from) / FPS) * fps),
			sourceFps: fps,
			sourceWidth: width,
			sourceHeight: height,
			transform: {
				x: 0,
				y: 0,
				width: Math.round(Math.min(WIDTH, (HEIGHT * width) / height)),
				height: HEIGHT,
				rotation: 0
			}
		};
	});
}

it('keeps one unbroken sound under the cuts', { timeout: 60_000 }, async () => {
	const itemId = await createGroup();
	await editorCommands.invoke('multicam.setAngles', { itemId, cuts: CUTS });
	const { blob } = await renderTimelineAudioArtifact(savedProject(), { format: 'wav' });
	const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(blob) });
	const samples: number[] = [];
	let rate = 0;
	for await (const sample of new AudioSampleSink((await input.getPrimaryAudioTrack())!).samples()) {
		rate = sample.sampleRate;
		const plane = new Float32Array(sample.numberOfFrames);
		sample.copyTo(plane, { format: 'f32-planar', planeIndex: 0 });
		for (const value of plane) samples.push(value);
		sample.close();
	}
	input.dispose();
	// Red carries the tone from 0.3 s on. A cut in the sound would break its phase or its level.
	const window = Math.round(rate * 0.05);
	const phases: number[] = [];
	for (let start = Math.round(rate * 0.4); start + window < rate * 6.2; start += window) {
		let real = 0;
		let imaginary = 0;
		for (let index = start; index < start + window; index++) {
			const turn = (2 * Math.PI * TONE_HZ * index) / rate;
			real += samples[index]! * Math.cos(turn);
			imaginary += samples[index]! * Math.sin(turn);
		}
		expect(Math.hypot(real, imaginary) / window).toBeGreaterThan(0.15);
		phases.push(Math.atan2(imaginary, real));
	}
	expect(phases.length).toBeGreaterThan(100);
	const steps = phases
		.slice(1)
		.map((phase, index) => Math.abs(Math.sin((phase - phases[index]!) / 2)));
	expect(Math.max(...steps)).toBeLessThan(0.05);
});

it('cuts live with the number keys without a black frame', { timeout: 60_000 }, async () => {
	await page.viewport(1200, 700);
	await createGroup();
	const program = await render(PreviewPlayer, { onedit: () => {} });
	program.container.style.cssText = 'display:flex;width:640px;height:420px';
	const cameras = await render(CamerasPanel);
	cameras.container.style.cssText = 'display:flex;width:420px;height:300px';
	const canvas = new OffscreenCanvas(WIDTH, HEIGHT);
	const context = canvas.getContext('2d', { willReadFrequently: true })!;
	const shown: Array<{ frame: number; colour: string }> = [];
	let sampling = true;
	/** What the visible program layers show, bottom to top. */
	const sample = async () => {
		await tick();
		if (!sampling) return;
		context.fillStyle = 'black';
		context.fillRect(0, 0, WIDTH, HEIGHT);
		for (const source of program.container.querySelectorAll<HTMLVideoElement | HTMLCanvasElement>(
			'[data-preview-item] video, [data-preview-item] canvas[data-seek-fallback]'
		)) {
			if (source.hidden) continue;
			if (!source.checkVisibility({ visibilityProperty: true, opacityProperty: true })) continue;
			// A video that is seeking still shows its last frame, so only the pixels count.
			if ((source instanceof HTMLVideoElement ? source.videoWidth : source.width) === 0) continue;
			context.drawImage(source, 0, 0, WIDTH, HEIGHT);
		}
		const [r, g, b] = context.getImageData(WIDTH / 2, HEIGHT * 0.2, 1, 1).data;
		const strongest = Math.max(r!, g!, b!);
		shown.push({
			frame: timelineStore.currentFrame,
			colour: strongest < 60 ? 'black' : ['red', 'green', 'blue'][[r!, g!, b!].indexOf(strongest)]!
		});
		requestAnimationFrame(sample);
	};
	try {
		await expect
			.poll(
				() =>
					[...document.querySelectorAll<HTMLVideoElement>('[data-camera-tile] video')].filter(
						(video) => video.readyState >= 2
					).length,
				{ timeout: 15_000 }
			)
			.toBe(3);
		await userEvent.click(program.container.querySelector('[data-program-pasteboard]')!);
		editorSession.startPlayback({ start: 0, end: 180 });
		await expect.poll(() => timelineStore.currentFrame, { timeout: 8000 }).toBeGreaterThan(15);
		requestAnimationFrame(sample);
		// The cameras play along instead of showing one still after another.
		await expect
			.poll(() =>
				[...document.querySelectorAll<HTMLVideoElement>('[data-camera-tile] video')].some(
					(video) => !video.paused
				)
			)
			.toBe(true);
		await expect.poll(() => timelineStore.currentFrame, { timeout: 8000 }).toBeGreaterThan(45);
		await userEvent.keyboard('2');
		await expect.poll(() => timelineStore.currentFrame, { timeout: 8000 }).toBeGreaterThan(75);
		await userEvent.keyboard('3');
		await expect.poll(() => timelineStore.currentFrame, { timeout: 8000 }).toBeGreaterThan(105);
		sampling = false;
		editorSession.pausePlayback();
		expect(shown.length).toBeGreaterThan(20);
		expect(shown.filter(({ colour }) => colour === 'black')).toEqual([]);
		expect(new Set(shown.map(({ colour }) => colour))).toEqual(new Set(['red', 'green', 'blue']));
		const cuts = timelineStore.items
			.filter((item) => item.type === 'video')
			.toSorted((left, right) => left.from - right.from);
		const green = cuts.find((item) => item.mediaId === 'green')!;
		const blue = cuts.filter((item) => item.mediaId === 'blue').at(-1)!;
		expect(green.from).toBeGreaterThan(45);
		expect(blue.from).toBeGreaterThan(75);
		// How long the new angle takes to appear, in timeline frames.
		const appears = (colour: string, from: number) =>
			shown.find((entry) => entry.colour === colour && entry.frame >= from)!.frame - from;
		expect(appears('green', green.from)).toBeLessThanOrEqual(6);
		expect(appears('blue', blue.from)).toBeLessThanOrEqual(6);

		// One undo per cut.
		commandHistory.undo();
		expect(timelineStore.items.some((item) => item.id === blue.id)).toBe(false);
		expect(timelineStore.items.some((item) => item.id === green.id)).toBe(true);
	} finally {
		sampling = false;
		editorSession.stopPlayback();
		await cameras.unmount();
		await program.unmount();
	}
});
