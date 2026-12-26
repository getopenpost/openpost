import { afterEach, beforeEach, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import {
	AudioSample,
	AudioSampleSource,
	BufferTarget,
	Mp4OutputFormat,
	Output,
	VideoSample,
	VideoSampleSource
} from 'mediabunny';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import { m } from '#lib/paraglide/messages.js';
import { demoCommands } from '../commands/demo-commands.ts';
import { multicamCommands } from '../commands/multicam-commands.ts';
import { editorCommands } from '../commands/registry.ts';
import CamerasPanel from '../components/cameras-panel.svelte';
import FocusSection from '../components/inspector/focus-section.svelte';
import { editorSession } from '../editor.svelte.ts';
import { mediaPool } from '../media/pool.svelte.ts';
import { TimelineFrameRenderer } from '../media/render-export.ts';
import { createBlankProject, createDefaultTracks } from '../project/defaults.ts';
import type { Project, TimelineItem } from '../project/types.ts';
import { sequenceStore } from '../sequences/sequence-store.svelte.ts';
import { commandHistory } from '../timeline/commands/command-store.svelte.ts';
import { timelineStore } from '../timeline/stores/timeline-store.svelte.ts';
import '../../../routes/layout.css';

let unregister = () => {};

beforeEach(() => {
	mediaPool.clear();
	timelineStore.__resetForTesting();
	sequenceStore.reset();
	commandHistory.clearHistory();
	const project = createBlankProject('Recorder Zoom');
	project.metadata = { ...project.metadata, width: 320, height: 180, fps: 30 };
	editorSession.project = project;
	sequenceStore.load(project.timeline!, project.metadata);
	unregister = editorCommands.register([...demoCommands, ...multicamCommands]);
});

afterEach(() => {
	unregister();
	document.documentElement.classList.remove('dark');
	mediaPool.clear();
	timelineStore.__resetForTesting();
	sequenceStore.reset();
	commandHistory.clearHistory();
	editorSession.project = null;
});

/** Encodes a small synthetic screen recording MP4 with a drawn moving pointer, 2 clicks, and a dead-time stretch. */
async function encodeSyntheticScreenMp4(): Promise<MediaMetadata> {
	const width = 320;
	const height = 180;
	const fps = 10;
	// Ends less than two seconds after the last click, so the middle is the only stretch to speed up.
	const duration = 10;
	const target = new BufferTarget();
	const output = new Output({ format: new Mp4OutputFormat(), target });
	const video = new VideoSampleSource({ codec: 'avc', bitrate: 600_000, keyFrameInterval: 1 });
	output.addVideoTrack(video, { frameRate: fps });
	await output.start();

	const canvas = new OffscreenCanvas(width, height);
	const ctx = canvas.getContext('2d')!;

	const pointerAt = (t: number) => {
		const lerp = (a: number, b: number, u: number) => a + (b - a) * Math.max(0, Math.min(1, u));
		if (t < 0.8) return { x: 0.5, y: 0.5 };
		if (t < 1.6) return { x: lerp(0.5, 0.22, (t - 0.8) / 0.8), y: lerp(0.5, 0.3, (t - 0.8) / 0.8) };
		if (t < 6.8) return { x: 0.22, y: 0.3 }; // Still from 2.2..6.8 (dead time!)
		if (t < 7.8)
			return { x: lerp(0.22, 0.78, (t - 6.8) / 1.0), y: lerp(0.3, 0.72, (t - 6.8) / 1.0) };
		return { x: 0.78, y: 0.72 };
	};

	for (let f = 0; f < duration * fps; f++) {
		const t = f / fps;
		ctx.fillStyle = '#f4f6f9';
		ctx.fillRect(0, 0, width, height);

		// Button 1 at (0.22, 0.30) toggles at t >= 1.8s.
		ctx.fillStyle = t >= 1.8 ? '#dc2626' : '#64748b';
		ctx.fillRect(0.22 * width - 12, 0.3 * height - 8, 24, 16);

		// Panel 2 at (0.78, 0.72) opens at t >= 8.0s.
		if (t >= 8.0) {
			ctx.fillStyle = '#1e293b';
			ctx.fillRect(0.7 * width, 0.62 * height, 56, 36);
		}

		// Click rings.
		if ((t >= 1.8 && t < 2.0) || (t >= 8.0 && t < 8.2)) {
			const c = t < 5 ? { x: 0.22, y: 0.3 } : { x: 0.78, y: 0.72 };
			ctx.fillStyle = '#f97316';
			ctx.fillRect(c.x * width - 8, c.y * height - 8, 16, 16);
		}

		// Drawn arrow pointer.
		const p = pointerAt(t);
		ctx.fillStyle = '#0f172a';
		ctx.beginPath();
		ctx.moveTo(p.x * width, p.y * height);
		ctx.lineTo(p.x * width, p.y * height + 14);
		ctx.lineTo(p.x * width + 10, p.y * height + 10);
		ctx.closePath();
		ctx.fill();

		const sample = new VideoSample(canvas, { timestamp: t, duration: 1 / fps });
		await video.add(sample);
		sample.close();
	}
	video.close();
	await output.finalize();
	const blob = new Blob([target.buffer!], { type: 'video/mp4' });
	return {
		id: 'synthetic-screen',
		storageType: 'cloud',
		remoteUrl: URL.createObjectURL(blob),
		fileName: 'synthetic-screen.mp4',
		fileSize: blob.size,
		mimeType: 'video/mp4',
		duration,
		width,
		height,
		fps,
		codec: 'avc',
		bitrate: 600_000,
		hasAudio: false,
		tags: ['video']
	};
}

/** Encodes a small video clip (optionally with stereo or mono audio). */
async function encodeAudioVideo(options: {
	id: string;
	color: string;
	seconds: number;
	channels?: number;
	sampleAt?: (second: number, channel: number) => number;
}): Promise<MediaMetadata> {
	const { id, color, seconds, channels = 0, sampleAt } = options;
	const target = new BufferTarget();
	const output = new Output({ format: new Mp4OutputFormat(), target });
	const video = new VideoSampleSource({ codec: 'avc', bitrate: 100_000 });
	output.addVideoTrack(video, { frameRate: 5 });
	const audio =
		channels > 0 && sampleAt ? new AudioSampleSource({ codec: 'opus', bitrate: 128_000 }) : null;
	if (audio) output.addAudioTrack(audio);
	await output.start();
	const canvas = new OffscreenCanvas(64, 64);
	const ctx = canvas.getContext('2d')!;
	ctx.fillStyle = color;
	ctx.fillRect(0, 0, 64, 64);
	for (let f = 0; f < seconds * 5; f++) {
		const sample = new VideoSample(canvas, { timestamp: f / 5, duration: 0.2 });
		await video.add(sample);
		sample.close();
	}
	if (audio && sampleAt) {
		const rate = 48_000;
		const total = rate * seconds;
		const data = new Float32Array(total * channels);
		for (let ch = 0; ch < channels; ch++) {
			const offset = ch * total;
			for (let i = 0; i < total; i++) {
				data[offset + i] = sampleAt(i / rate, ch);
			}
		}
		const audioSample = new AudioSample({
			data,
			format: 'f32-planar',
			numberOfChannels: channels,
			sampleRate: rate,
			timestamp: 0
		});
		await audio.add(audioSample);
		audioSample.close();
		audio.close();
	}
	video.close();
	await output.finalize();
	const blob = new Blob([target.buffer!], { type: 'video/mp4' });
	return {
		id,
		storageType: 'cloud',
		remoteUrl: URL.createObjectURL(blob),
		fileName: `${id}.mp4`,
		fileSize: blob.size,
		mimeType: 'video/mp4',
		duration: seconds,
		width: 64,
		height: 64,
		fps: 5,
		codec: 'avc',
		bitrate: 100_000,
		hasAudio: channels > 0,
		...(channels > 0 && { audioCodec: 'opus' }),
		tags: ['video']
	};
}

it(
	'zooms on clicks from an encoded screen MP4 and trims its dead time with an exported speed sign',
	{ timeout: 60_000 },
	async () => {
		const media = await encodeSyntheticScreenMp4();
		mediaPool.upsert(media, 'ready');
		const videoTrack = timelineStore.tracks.find((t) => t.kind === 'video')!;
		const item: TimelineItem = {
			id: 'clip-screen',
			trackId: videoTrack.id,
			type: 'video',
			from: 0,
			durationInFrames: 300,
			sourceStart: 0,
			sourceEnd: 100,
			sourceDuration: 100,
			sourceFps: 10,
			sourceWidth: 320,
			sourceHeight: 180,
			label: 'Screen',
			mediaId: media.id
		};
		timelineStore._setItems([item]);

		// 1. Zoom on clicks from pixels alone (no cursor JSON).
		const zoomReply = await editorCommands.invoke('focus.zoomOnClicks', { itemId: 'clip-screen' });
		expect(zoomReply).toMatchObject({ ok: true, source: 'picture' });
		if (zoomReply.ok) {
			expect(zoomReply.notice).toBe(
				m.demo_zoom_done_picture({ count: 'count' in zoomReply ? Number(zoomReply.count) : 0 })
			);
			const returnedZooms =
				'zooms' in zoomReply && Array.isArray(zoomReply.zooms) ? zoomReply.zooms : [];
			expect(returnedZooms.length).toBeGreaterThanOrEqual(2);
			for (const entry of returnedZooms) {
				expect(['high', 'medium']).toContain(entry.confidence);
			}
		}
		const zoomedItem = timelineStore.itemById.get('clip-screen')!;
		const zooms = zoomedItem.demo?.role === 'screen' ? (zoomedItem.demo.focus ?? []) : [];
		expect(zooms.length).toBeGreaterThanOrEqual(2);

		// 2. Trim the quiet, still middle stretch (2.2s..6.8s) using clip.speed ripple + corner speed sign.
		const trimReply = await editorCommands.invoke('demo.trimDeadTime', {
			itemId: 'clip-screen',
			speed: 4,
			minDeadSeconds: 2
		});
		expect(trimReply).toMatchObject({ ok: true, changed: true, trimmedCount: 1, speed: 4 });
		const badge = timelineStore.items.find((i) => i.type === 'text' && i.text === '4×');
		expect(badge).toBeDefined();

		// SAFETY: structuredClone of an editor project snapshot preserves the Project shape.
		const project = structuredClone({
			...$state.snapshot(editorSession.project!),
			timeline: $state.snapshot(sequenceStore.projectTimeline())
		}) as Project;
		const renderer = new TimelineFrameRenderer(project);
		try {
			const frameCanvas = await renderer.render(
				badge!.from + Math.floor(badge!.durationInFrames / 2)
			);
			const ctx = frameCanvas.getContext('2d')!;
			// Top-right pill padding region should be noticeably darker than the light #f4f6f9 background.
			const topRight = ctx.getImageData(260, 26, 1, 1).data;
			expect(topRight[0]!).toBeLessThan(120);
		} finally {
			renderer.dispose();
			if (media.remoteUrl) URL.revokeObjectURL(media.remoteUrl);
		}
	}
);

it(
	'switches speakers from stereo per-channel loudness with wide shot on overlap and silence, and offers wide shot on a shared mic',
	{ timeout: 60_000 },
	async () => {
		const voice = (t: number, hz: number) =>
			Math.sin(2 * Math.PI * hz * t) * (0.6 + 0.4 * Math.sin(2 * Math.PI * 4 * t));
		const stereo = await encodeAudioVideo({
			id: 'cam-a',
			color: '#b91c1c',
			seconds: 24,
			channels: 2,
			sampleAt: (t, ch) => {
				// 0..4s A (ch0), 4..8s B (ch1), 8..11.5s BOTH (wide), 11.5..15.5s A (ch0),
				// 15.5..19.5s SILENCE (wide), 19.5..24s B (ch1).
				const a = t < 4 || (t >= 8 && t < 15.5) ? 0.5 * voice(t, 210) : 0;
				const b = (t >= 4 && t < 11.5) || t >= 19.5 ? 0.5 * voice(t, 140) : 0;
				return ch === 0 ? a : b;
			}
		});
		const camB = await encodeAudioVideo({ id: 'cam-b', color: '#15803d', seconds: 24 });
		const wide = await encodeAudioVideo({ id: 'cam-wide', color: '#1d4ed8', seconds: 24 });
		const sharedA = await encodeAudioVideo({
			id: 'shared-a',
			color: '#b91c1c',
			seconds: 8,
			channels: 1,
			sampleAt: (t) => 0.4 * voice(t, 200)
		});
		const sharedB = await encodeAudioVideo({
			id: 'shared-b',
			color: '#15803d',
			seconds: 8,
			channels: 1,
			sampleAt: (t) => 0.25 * voice(t, 200)
		});

		mediaPool.loadAll([stereo, camB, wide, sharedA, sharedB]);
		try {
			const created = await editorCommands.invoke('multicam.create', {
				mediaIds: ['cam-a', 'cam-b', 'cam-wide'],
				names: ['Alice', 'Bob', 'Wide'],
				sound: 'cam-a',
				offsets: [
					{ media_id: 'cam-a', offset_seconds: 0 },
					{ media_id: 'cam-b', offset_seconds: 0 },
					{ media_id: 'cam-wide', offset_seconds: 0 }
				]
			});
			expect(created).toMatchObject({ ok: true });
			const firstId = timelineStore.items.find((i) => i.type === 'video')!.id;

			const switched = await editorCommands.invoke('multicam.autoSwitch', {
				itemId: firstId,
				mode: 'speaker',
				wideAngle: 'Wide',
				minSeconds: 2,
				overlapSeconds: 1,
				silenceSeconds: 1.5
			});
			expect(switched).toMatchObject({ ok: true });
			const shots = timelineStore.items
				.filter((i) => i.type === 'video')
				.toSorted((a, b) => a.from - b.from)
				.map((i) => i.mediaId);
			expect(shots).toEqual(['cam-a', 'cam-b', 'cam-wide', 'cam-a', 'cam-wide', 'cam-b']);

			// Shared single microphone: shows plain notice and offers "Use wide shot" in CamerasPanel.
			timelineStore.__resetForTesting();
			sequenceStore.load(
				{ tracks: createDefaultTracks(), items: [] },
				{ width: 320, height: 180, fps: 30 }
			);
			await editorCommands.invoke('multicam.create', {
				mediaIds: ['shared-a', 'shared-b'],
				names: ['Wide', 'Close'],
				sound: 'shared-a',
				offsets: [
					{ media_id: 'shared-a', offset_seconds: 0 },
					{ media_id: 'shared-b', offset_seconds: 0 }
				]
			});
			timelineStore._setCurrentFrame(0);
			await page.viewport(1280, 800);
			const mounted = await render(CamerasPanel);
			try {
				const autoBtn = page.getByRole('button', { name: m.video_editor_multicam_auto() });
				await autoBtn.click();
				await page.getByRole('menuitem', { name: m.video_editor_multicam_by_speaker() }).click();
				await expect.element(page.getByText(m.video_editor_multicam_similar())).toBeVisible();
				const wideBtn = page.getByRole('button', { name: m.video_editor_multicam_use_wide() });
				await expect.element(wideBtn).toBeVisible();
				await wideBtn.click();
				await expect.element(wideBtn).not.toBeInTheDocument();
			} finally {
				await mounted.unmount();
			}
		} finally {
			for (const entry of [stereo, camB, wide, sharedA, sharedB]) {
				if (entry.remoteUrl) URL.revokeObjectURL(entry.remoteUrl);
			}
		}
	}
);

it.each([
	{ width: 320, dark: false },
	{ width: 1280, dark: true }
])(
	'renders FocusSection cleanly at $width px (dark=$dark) without overflow',
	async ({ width, dark }) => {
		await page.viewport(width, 800);
		document.documentElement.classList.toggle('dark', dark);
		const host = document.createElement('div');
		host.style.width = `min(100%, ${width === 320 ? 320 : 340}px)`;
		host.className = 'video-editor-theme';
		host.dataset.density = 'editor';
		document.body.append(host);
		try {
			const screenClip: TimelineItem = {
				id: 'ui-screen',
				trackId: 'track-video-main',
				type: 'video',
				from: 0,
				durationInFrames: 180,
				sourceWidth: 1920,
				sourceHeight: 1080,
				label: 'Screen'
			};
			const mounted = await render(FocusSection, {
				props: { item: screenClip, defaultOpen: true },
				target: host
			});
			await expect
				.element(page.getByRole('button', { name: m.demo_zoom_on_clicks() }))
				.toBeVisible();
			await expect
				.element(page.getByRole('button', { name: m.demo_trim_dead_time() }))
				.toBeVisible();
			expect(host.scrollWidth).toBeLessThanOrEqual(host.clientWidth);
			await mounted.unmount();
		} finally {
			host.remove();
		}
	}
);

it('renders CamerasPanel wide-shot picker cleanly at 320 px with long angle names and one label', async () => {
	const makeMeta = (id: string, name: string): MediaMetadata => ({
		id,
		storageType: 'cloud',
		fileName: `${name}.mp4`,
		fileSize: 100,
		mimeType: 'video/mp4',
		duration: 8,
		width: 320,
		height: 180,
		fps: 30,
		codec: 'avc1',
		bitrate: 100_000,
		tags: ['video'],
		hasAudio: true
	});
	const longNames = [
		'Main Studio Overview Camera Wide Angle',
		'Host Close-Up Interview Desk Camera Left',
		'Guest Close-Up Interview Desk Camera Right'
	];
	mediaPool.upsert(makeMeta('cam-1', 'wide'), 'ready');
	mediaPool.upsert(makeMeta('cam-2', 'host'), 'ready');
	mediaPool.upsert(makeMeta('cam-3', 'guest'), 'ready');
	await editorCommands.invoke('multicam.create', {
		mediaIds: ['cam-1', 'cam-2', 'cam-3'],
		names: longNames,
		sound: 'cam-1',
		offsets: [
			{ media_id: 'cam-1', offset_seconds: 0 },
			{ media_id: 'cam-2', offset_seconds: 0 },
			{ media_id: 'cam-3', offset_seconds: 0 }
		]
	});
	timelineStore._setCurrentFrame(0);
	await page.viewport(320, 800);
	const host = document.createElement('div');
	host.style.width = '320px';
	host.className = 'video-editor-theme';
	host.dataset.density = 'editor';
	document.body.append(host);
	try {
		const mounted = await render(CamerasPanel, { target: host });
		await expect.element(page.getByText(m.video_editor_multicam_wide_shot())).toBeVisible();
		const wideTrigger = page.getByRole('button', { name: m.video_editor_multicam_wide_shot() });
		await expect.element(wideTrigger).toBeVisible();
		await wideTrigger.click();
		await expect.element(page.getByRole('option', { name: longNames[0]! })).toBeVisible();
		await page.getByRole('option', { name: longNames[0]! }).click();
		expect(host.scrollWidth).toBeLessThanOrEqual(host.clientWidth);
		await mounted.unmount();
	} finally {
		host.remove();
	}
});
