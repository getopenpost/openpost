import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import { mediaPool } from '../../media/pool.svelte';
import { createDefaultTracks } from '../../project/defaults';
import type { TimelineItem } from '../../project/types';
import { sequenceStore } from '../../sequences/sequence-store.svelte';
import {
	removeTranscriptWords,
	timelineDeletedWordGaps,
	timelineTranscript
} from '../../transcript/timeline-transcript.svelte';
import { transcriptionService } from '../../transcript/transcription-service.svelte';
import type { SourceTranscript } from '../../workspace-fs/source-transcripts';
import { commandHistory } from '../commands/command-store.svelte';
import { timelineStore } from '../stores/timeline-store.svelte';
import { playMediaVersion } from './media-version';

const FPS = 30;
const talk: MediaMetadata = {
	id: 'talk',
	storageType: 'workspace',
	fileName: 'talk.mp4',
	fileSize: 1,
	codec: 'avc1',
	bitrate: 1,
	mimeType: 'video/mp4',
	duration: 100,
	width: 1920,
	height: 1080,
	fps: FPS,
	hasAudio: true,
	tags: ['video']
};
const voice: MediaMetadata = {
	...talk,
	id: 'voice',
	fileName: 'voice.wav',
	mimeType: 'audio/wav',
	// ffmpeg cut the last 20 ms.
	duration: 99.98,
	width: 0,
	height: 0,
	fps: 0,
	tags: ['audio']
};
const graded: MediaMetadata = { ...talk, id: 'graded', fileName: 'graded.mp4', fps: 60 };

/** Three pieces of the talk, the last one to its very end, and music that ducks under them. */
const pieces: Array<[start: number, end: number]> = [
	[10, 14],
	[20, 21],
	[98, 100]
];

beforeEach(() => {
	sequenceStore.reset();
	timelineStore.__resetForTesting();
	commandHistory.clearHistory();
	mediaPool.loadAll([talk, voice, graded]);
	let from = 0;
	const clips = pieces.map(([start, end], index): TimelineItem => {
		const durationInFrames = (end - start) * FPS;
		const clip: TimelineItem = {
			id: `clip${index + 1}`,
			type: 'video',
			trackId: 'track-video-main',
			label: 'talk.mp4',
			mediaId: 'talk',
			from,
			durationInFrames,
			sourceStart: start * FPS,
			sourceEnd: end * FPS,
			sourceDuration: 100 * FPS,
			sourceFps: FPS,
			volume: -3
		};
		from += durationInFrames;
		return clip;
	});
	timelineStore.setAll({
		fps: FPS,
		tracks: createDefaultTracks(),
		items: [
			...clips,
			{
				id: 'music',
				type: 'audio',
				trackId: 'track-audio-main',
				label: 'music.mp3',
				mediaId: 'music',
				from: 0,
				durationInFrames: from,
				audioDucking: {
					duckOthersDb: -12,
					targetTrackIds: ['track-video-main']
				}
			}
		]
	});
});

afterEach(() => vi.restoreAllMocks());

const sourceSeconds = (item: TimelineItem) => [
	Math.round((item.sourceStart! / item.sourceFps!) * 100) / 100,
	Math.round((item.sourceEnd! / item.sourceFps!) * 100) / 100
];

it('plays another version of a recording at the same moments in every clip', () => {
	expect(playMediaVersion('talk', graded)).toMatchObject({
		ok: true,
		itemIds: ['clip1', 'clip2', 'clip3']
	});
	const clips = timelineStore.items.filter((item) => item.mediaId === 'graded');
	expect(clips.map(sourceSeconds)).toEqual(pieces);
	expect(clips.map((clip) => clip.durationInFrames)).toEqual([120, 30, 60]);
	expect(clips.every((clip) => clip.volume === -3)).toBe(true);
	commandHistory.undo();
	expect(timelineStore.items.filter((item) => item.mediaId === 'talk')).toHaveLength(3);
});

it('takes only the sound of a sound file, on one track, and undoes it in one step', () => {
	const tracks = timelineStore.tracks.length;
	expect(playMediaVersion('talk', voice)).toMatchObject({ ok: true });

	const videos = timelineStore.items.filter((item) => item.type === 'video');
	expect(videos.map((item) => [item.mediaId, item.audioDetached])).toEqual(
		pieces.map(() => ['talk', true])
	);
	const sounds = timelineStore.items.filter((item) => item.mediaId === 'voice');
	expect(sounds.map((item) => [item.type, item.from, item.volume])).toEqual([
		['audio', 0, -3],
		['audio', 120, -3],
		['audio', 150, -3]
	]);
	expect(sounds.map((item) => sourceSeconds(item)[0])).toEqual([10, 20, 98]);
	expect(sounds.at(-1)!.sourceEnd).toBeLessThanOrEqual(sounds.at(-1)!.sourceDuration!);
	for (const [index, sound] of sounds.entries())
		expect(sound.linkedGroupId).toBe(videos[index]!.linkedGroupId);
	const [soundTrack, ...others] = new Set(sounds.map((item) => item.trackId));
	expect(others).toEqual([]);
	expect(timelineStore.tracks).toHaveLength(tracks + 1);
	expect(timelineStore.itemById.get('music')!.audioDucking!.targetTrackIds).toEqual([
		'track-video-main',
		soundTrack
	]);

	commandHistory.undo();
	expect(timelineStore.tracks).toHaveLength(tracks);
	expect(timelineStore.items.filter((item) => item.type === 'video')).toMatchObject(
		pieces.map(() => ({ mediaId: 'talk' }))
	);
	expect(timelineStore.items.some((item) => item.audioDetached)).toBe(false);
});

it('has every word once after the sound changed, and cuts them from picture and sound', () => {
	// SAFETY: the timeline reads only the words of a transcript.
	const spoken = {
		words: [
			{ text: 'one', startSeconds: 10, endSeconds: 11 },
			{ text: 'two', startSeconds: 12, endSeconds: 13 },
			{ text: 'gone', startSeconds: 15, endSeconds: 16 },
			{ text: 'three', startSeconds: 20, endSeconds: 21 }
		]
	} as SourceTranscript;
	vi.spyOn(transcriptionService, 'storedTranscript').mockReturnValue(spoken);
	playMediaVersion('talk', voice);

	const words = timelineTranscript();
	expect(words.map((word) => `${word.number}:${word.text}`)).toEqual(['1:one', '2:two', '4:three']);
	expect(timelineDeletedWordGaps().map((gap) => gap.words.map((word) => word.text))).toEqual([
		['gone']
	]);

	removeTranscriptWords([words[1]!]);
	expect(timelineTranscript().map((word) => word.text)).toEqual(['one', 'three']);
	const lengths = (type: TimelineItem['type'], mediaId: string) =>
		timelineStore.items
			.filter((item) => item.type === type && item.mediaId === mediaId)
			.toSorted((left, right) => left.from - right.from)
			.map((item) => [item.from, item.durationInFrames]);
	const pictures = lengths('video', 'talk');
	expect(pictures).toHaveLength(4);
	// The sound file ends 20 ms before the picture does.
	pictures.at(-1)![1]! -= 1;
	expect(lengths('audio', 'voice')).toEqual(pictures);
});

it('replaces the sound again when the file is worked on a second time', () => {
	playMediaVersion('talk', voice);
	const again = { ...voice, id: 'voice-2', fileName: 'voice-2.wav' };
	mediaPool.upsert(again, 'ready');
	expect(playMediaVersion('voice', again)).toMatchObject({ ok: true });
	expect(timelineStore.items.filter((item) => item.mediaId === 'voice-2')).toHaveLength(3);
	expect(timelineStore.items.some((item) => item.mediaId === 'voice')).toBe(false);
});

it('changes nothing it cannot change everywhere', () => {
	expect(playMediaVersion('elsewhere', voice)).toEqual({ ok: false, reason: 'unused' });
	timelineStore._setTracks(
		timelineStore.tracks.map((track) => ({ ...track, locked: track.id === 'track-video-main' }))
	);
	expect(playMediaVersion('talk', voice)).toEqual({ ok: false, reason: 'locked' });
	expect(timelineStore.items.some((item) => item.mediaId === 'voice')).toBe(false);
});
