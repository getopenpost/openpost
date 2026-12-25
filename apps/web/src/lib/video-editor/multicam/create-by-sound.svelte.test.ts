import { afterEach, expect, it } from 'vitest';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import { z } from 'zod';
import cameraUrl from '../audio/sync/fixtures/camera.mp4?url';
import phoneUrl from '../audio/sync/fixtures/phone.m4a?url';
import recorderUrl from '../audio/sync/fixtures/recorder.webm?url';
import { multicamCommands } from '../commands/multicam-commands';
import { editorCommands } from '../commands/registry';
import { mediaPool } from '../media/pool.svelte';
import { probeMediaFile } from '../media/probe-client';
import { createDefaultTracks } from '../project/defaults';
import { sequenceStore } from '../sequences/sequence-store.svelte';
import { timelineStore } from '../timeline/stores/timeline-store.svelte';

/*
 * The camera was held upright and hears one minute of sound from 0 s, the phone from 9.3456 s
 * and the recorder from 27.21 s.
 */
const FILES = [
	{ id: 'camera', url: cameraUrl, type: 'video/mp4' },
	{ id: 'phone', url: phoneUrl, type: 'audio/mp4' },
	{ id: 'recorder', url: recorderUrl, type: 'audio/webm' }
];
const replySchema = z.looseObject({
	ok: z.literal(true),
	angles: z.array(z.looseObject({ recorded: z.array(z.looseObject({ from: z.number() })) }))
});

let unregister = () => {};
afterEach(() => {
	unregister();
	mediaPool.clear();
	timelineStore.__resetForTesting();
	sequenceStore.reset();
});

async function load({ id, url, type }: (typeof FILES)[number]): Promise<MediaMetadata> {
	const blob = await (await fetch(url)).blob();
	const probe = await probeMediaFile(new File([blob], id, { type }));
	return {
		id,
		storageType: 'cloud',
		remoteUrl: url,
		fileName: id,
		fileSize: blob.size,
		mimeType: type,
		duration: probe.durationSeconds,
		width: probe.width,
		height: probe.height,
		rotation: probe.rotation,
		fps: probe.fps,
		codec: probe.videoCodec ?? '',
		bitrate: 0,
		hasAudio: probe.hasAudio,
		tags: [probe.kind]
	};
}

it('lines real files up by their sound and is never silent', { timeout: 60_000 }, async () => {
	mediaPool.loadAll(await Promise.all(FILES.map(load)));
	sequenceStore.load(
		{ tracks: createDefaultTracks(), items: [] },
		{ width: 1920, height: 1080, fps: 30 }
	);
	unregister = editorCommands.register(multicamCommands);
	const reply = replySchema.parse(
		await editorCommands.invoke('multicam.create', {
			mediaIds: FILES.map(({ id }) => id),
			sound: 'phone'
		})
	);
	// A recording counts from the first whole frame it covers.
	const starts = reply.angles.map(({ recorded }) => recorded[0]!.from);
	expect(starts[1]! - starts[0]!).toBeCloseTo(Math.ceil(9.3456 * 30) / 30, 2);
	expect(starts[2]! - starts[0]!).toBeCloseTo(Math.ceil(27.21 * 30) / 30, 2);

	const placed = (type: string) =>
		timelineStore.items
			.filter((item) => item.type === type)
			.toSorted((left, right) => left.from - right.from);
	expect(placed('audio').map((item) => [item.mediaId, item.from])).toEqual([
		['camera', 0],
		['phone', 281]
	]);
	// 90 x 160 after turning it upright fills the height.
	expect(placed('video')[0]!.transform).toMatchObject({ width: 608, height: 1080 });
});
