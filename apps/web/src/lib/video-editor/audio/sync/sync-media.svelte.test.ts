import '../../../../routes/layout.css';
import { afterEach, describe, expect, it } from 'vitest';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import { editorCommands } from '../../commands/registry';
import { syncCommands } from '../../commands/sync-commands';
import { mediaPool } from '../../media/pool.svelte';
import { mediaTasks } from '../../media/media-tasks.svelte';
import { probeMediaFile } from '../../media/probe-client';
import { insertMediaAtFrame } from '../../timeline/actions/insert-media';
import { timelineStore } from '../../timeline/stores/timeline-store.svelte';
import { createDefaultTracks } from '../../project/defaults';
import { readFeatures } from './feature-cache';
import { syncMediaBySound } from './sync-media';
import cameraUrl from './fixtures/camera.mp4?url';
import phoneUrl from './fixtures/phone.m4a?url';
import recorderUrl from './fixtures/recorder.webm?url';

/*
 * One minute of generated talk-like sound, encoded by ffmpeg. The camera hears
 * it from 0 s, the muffled and noisy phone from 9.3456 s, and the recorder,
 * which never overlaps the camera, from 27.21 s.
 */
const files = [
	{ id: 'camera', url: cameraUrl, type: 'video/mp4' },
	{ id: 'phone', url: phoneUrl, type: 'audio/mp4' },
	{ id: 'recorder', url: recorderUrl, type: 'audio/webm' }
];

async function addFiles(): Promise<Map<string, MediaMetadata>> {
	const run = crypto.randomUUID();
	const added = new Map<string, MediaMetadata>();
	for (const { id, url, type } of files) {
		const blob = await (await fetch(url)).blob();
		const probe = await probeMediaFile(new File([blob], url, { type }));
		const media: MediaMetadata = {
			id: `${id}-${run}`,
			storageType: 'cloud',
			remoteUrl: url,
			fileName: `${id}`,
			fileSize: blob.size,
			mimeType: type,
			duration: probe.durationSeconds,
			width: probe.width,
			height: probe.height,
			rotation: probe.rotation,
			recordedAt: probe.recordedAt,
			fps: probe.fps,
			codec: probe.videoCodec ?? '',
			bitrate: 0,
			hasAudio: probe.hasAudio,
			tags: [probe.kind]
		};
		mediaPool.upsert(media, 'ready');
		added.set(id, media);
	}
	return added;
}

let unregister: () => void = () => undefined;
afterEach(() => unregister());

describe('sync by sound with real files', () => {
	it('reads recording facts, chains files on one clock and lines up their clips', async () => {
		const media = await addFiles();
		const camera = media.get('camera')!;
		const phone = media.get('phone')!;
		const recorder = media.get('recorder')!;
		expect(camera).toMatchObject({
			recordedAt: '2026-03-01T10:20:30.000Z',
			width: 90,
			height: 160
		});
		expect([90, 270]).toContain(camera.rotation);
		// The phone's clock was never set.
		expect(phone.recordedAt).toBeUndefined();

		const ids = [camera.id, phone.id, recorder.id];
		const progress: number[] = [];
		const result = await syncMediaBySound({
			mediaIds: ids,
			onProgress: (value) => progress.push(value)
		});
		expect(result.sources.map(({ status }) => status)).toEqual(['matched', 'matched', 'matched']);
		const [cameraAt, phoneAt, recorderAt] = result.sources.map((source) => source.offsetSeconds);
		expect(Math.abs(phoneAt! - cameraAt! - 9.3456)).toBeLessThan(0.002);
		expect(Math.abs(recorderAt! - cameraAt! - 27.21)).toBeLessThan(0.002);
		expect(progress.at(-1)).toBe(1);
		expect(progress).toEqual(progress.toSorted((left, right) => left - right));
		expect((await readFeatures(phone))?.frames).toBeGreaterThan(1000);

		unregister = editorCommands.register(syncCommands);
		timelineStore.setAll({ fps: 30, currentFrame: 0, tracks: createDefaultTracks(), items: [] });
		const clips = [camera, phone, recorder].map((item, index) =>
			insertMediaAtFrame(item, index * 900)
		);
		const answer = await editorCommands.invoke('clips.syncBySound', { itemIds: clips });
		expect(answer).toMatchObject({ ok: true, changed: true, undoable: true });
		// One camera leaves nothing to cut between.
		expect(answer).not.toHaveProperty('next');
		// Where each file's first moment falls on the timeline, whichever frame its clip starts on.
		const [cameraZero, phoneZero, recorderZero] = clips.map((id) => {
			const clip = timelineStore.itemById.get(id)!;
			return clip.from / 30 - (clip.sourceStart ?? 0) / (clip.sourceFps ?? 30);
		});
		expect(Math.abs(phoneZero! - cameraZero! - 9.3456)).toBeLessThan(0.002);
		expect(Math.abs(recorderZero! - cameraZero! - 27.21)).toBeLessThan(0.002);
		expect(mediaTasks.count).toBe(0);
	});

	it('offers to cut between two cameras it lined up', async () => {
		const camera = (await addFiles()).get('camera')!;
		const second = { ...camera, id: `second-${camera.id}` };
		mediaPool.upsert(second, 'ready');
		unregister = editorCommands.register(syncCommands);
		timelineStore.setAll({ fps: 30, currentFrame: 0, tracks: createDefaultTracks(), items: [] });

		const answer = await editorCommands.invoke('media.addSynced', {
			mediaIds: [camera.id, second.id]
		});
		expect(answer).toMatchObject({ ok: true, next: { commandId: 'multicam.create' } });
		const [first, other] = timelineStore.items;
		expect(answer).toHaveProperty('next.args.itemIds', [first!.id, other!.id]);
	});

	it('stops when cancelled from the task list', async () => {
		const media = await addFiles();
		unregister = editorCommands.register(syncCommands);
		const running = editorCommands.invoke('media.syncBySound', {
			mediaIds: [...media.values()].map(({ id }) => id)
		});
		await expect.poll(() => mediaTasks.list[0]?.kind).toBe('sound-sync');
		expect(mediaTasks.cancel(mediaTasks.list[0]!.id)).toBe(true);
		expect(await running).toMatchObject({ ok: false, code: 'aborted', silent: true });
		expect(mediaTasks.count).toBe(0);
	});
});
