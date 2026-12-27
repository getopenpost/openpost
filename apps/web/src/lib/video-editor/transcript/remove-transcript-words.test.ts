import { beforeEach, expect, it } from 'vitest';
import { createDefaultTracks } from '../project/defaults';
import type { TimelineItem } from '../project/types';
import { timelineStore } from '../timeline/stores/timeline-store.svelte';
import { editorSelection } from '../editor-selection.svelte';
import { commandHistory } from '../timeline/commands/command-store.svelte';
import { captionDerivedSourceWords, timelineTranscriptWords } from './source-transcript-model';
import {
	removeTranscriptWords,
	timelineTranscript,
	transcriptCutSeconds
} from './timeline-transcript.svelte';

/** Words rebuilt from caption layers, as in a project without a stored transcript. */
function transcriptWords(items: readonly TimelineItem[], scope: readonly string[], fps: number) {
	return timelineTranscriptWords(items, captionDerivedSourceWords(items, fps), fps, scope);
}

beforeEach(() => {
	timelineStore.__resetForTesting();
	commandHistory.clearHistory();
	timelineStore._setTracks([
		...createDefaultTracks(),
		{
			id: 'captions',
			name: 'Captions',
			kind: 'video',
			order: 2,
			height: 64,
			visible: true,
			locked: false,
			muted: false,
			solo: false
		}
	]);
});

function fixture(): TimelineItem[] {
	return [
		{
			id: 'speech',
			originId: 'independent-lineage',
			type: 'audio',
			mediaId: 'recording',
			trackId: 'track-audio-main',
			from: 0,
			durationInFrames: 90,
			label: 'Speech',
			sourceStart: 0,
			sourceEnd: 90,
			sourceFps: 30
		},
		{
			id: 'caption',
			type: 'subtitle',
			trackId: 'captions',
			from: 0,
			durationInFrames: 90,
			label: 'Transcript',
			captionSource: {
				type: 'transcript',
				clipId: 'speech',
				mediaId: 'recording',
				sourceStartSeconds: 0,
				sourceEndSeconds: 3,
				playbackSpeed: 1
			},
			cues: [
				{
					id: 'cue',
					startFrame: 0,
					endFrame: 90,
					text: 'This works',
					words: [
						{ id: 'this', text: 'This', startFrame: 0, endFrame: 6 },
						{ id: 'works', text: 'works', startFrame: 30, endFrame: 60 }
					]
				}
			]
		}
	];
}

it('cuts a staged word from speech with an independent lineage and repairs its caption in one undo step', () => {
	const items = fixture();
	timelineStore._setItems(items);
	const words = transcriptWords(timelineStore.items, ['speech'], 30).filter(
		(word) => word.text === 'This'
	);
	expect(words).toHaveLength(1);
	removeTranscriptWords(words);
	expect(timelineStore.items.find((item) => item.type === 'audio')?.durationInFrames).toBe(84);
	expect(timelineStore.items.find((item) => item.type === 'subtitle')?.cues?.[0]?.text).toBe(
		'works'
	);
	expect(
		timelineStore.items.find((item) => item.type === 'subtitle')?.cues?.[0]?.words?.[0]?.startFrame
	).toBe(24);
	commandHistory.undo();
	expect(timelineStore.itemById.get('caption')?.cues?.[0]?.text).toBe('This works');
	expect(timelineStore.itemById.get('speech')?.durationInFrames).toBe(90);
});

it('leaves locked captions unchanged when their source is cut', () => {
	timelineStore._setItems(
		fixture().map((item) => (item.id === 'speech' ? { ...item, originId: 'speech' } : item))
	);
	timelineStore._setTracks(
		timelineStore.tracks.map((track) =>
			track.id === 'captions' ? { ...track, locked: true } : track
		)
	);
	const words = transcriptWords(timelineStore.items, ['speech'], 30).filter(
		(word) => word.text === 'This'
	);
	const before = structuredClone(timelineStore.itemById.get('caption'));
	removeTranscriptWords(words);
	expect(timelineStore.itemById.get('caption')).toEqual(before);
	expect(timelineStore.items.find((item) => item.type === 'audio')?.durationInFrames).toBe(84);
});

it('ripples unrelated clips on a caption track without cutting managed captions twice', () => {
	timelineStore._setTracks(timelineStore.tracks.map((track) => ({ ...track, syncLock: true })));
	timelineStore._setItems([
		...fixture(),
		{
			id: 'title',
			type: 'text',
			text: 'Title',
			label: 'Title',
			trackId: 'captions',
			from: 90,
			durationInFrames: 30
		}
	]);
	const words = transcriptWords(timelineStore.items, ['speech'], 30).filter(
		(word) => word.text === 'This'
	);
	removeTranscriptWords(words);
	expect(timelineStore.itemById.get('title')?.from).toBe(84);
	expect(
		transcriptWords(
			timelineStore.items,
			timelineStore.items.filter((item) => item.type === 'audio').map((item) => item.id),
			30
		).find((word) => word.text === 'works')?.timelineStartFrame
	).toBe(24);
});

it('keeps every remaining piece of the selected clip selected', () => {
	const items = fixture();
	timelineStore._setItems(items);
	editorSelection.selectItem('speech');
	const words = transcriptWords(items, ['speech'], 30);
	removeTranscriptWords([words[1]!]);

	const pieces = timelineStore.items.filter((item) => item.type === 'audio').map(({ id }) => id);
	expect(pieces.length).toBe(2);
	expect(editorSelection.ids.toSorted()).toEqual(pieces.toSorted());
	expect(editorSelection.itemId).toBe('speech');
	editorSelection.clear();
});

/** A nine second recording with one half second word starting at each second from 0 to 5. */
function sentence(): TimelineItem[] {
	return fixture().map((item) =>
		item.type === 'subtitle'
			? {
					...item,
					durationInFrames: 270,
					captionSource: {
						type: 'transcript',
						clipId: 'speech',
						mediaId: 'recording',
						sourceStartSeconds: 0,
						sourceEndSeconds: 9,
						playbackSpeed: 1
					},
					cues: [
						{
							id: 'cue',
							startFrame: 0,
							endFrame: 270,
							text: 'um we uh offer two plans',
							words: ['um', 'we', 'uh', 'offer', 'two', 'plans'].map((text, index) => ({
								id: text,
								text,
								startFrame: index * 30,
								endFrame: index * 30 + 15
							}))
						}
					]
				}
			: { ...item, durationInFrames: 270, sourceEnd: 270 }
	);
}

function keptWords(): string[] {
	return timelineTranscript().map((word) => word.text);
}

it('keeps the words between separate selections in the same clip', () => {
	timelineStore._setItems(sentence());
	const chosen = timelineTranscript().filter((word) => ['um', 'uh', 'plans'].includes(word.text));
	expect(chosen).toHaveLength(3);

	removeTranscriptWords(chosen);

	expect(keptWords()).toEqual(['we', 'offer', 'two']);
	// Three half second words, and none of the speech between them.
	const left = timelineStore.items
		.filter((item) => item.type === 'audio')
		.reduce((total, item) => total + item.durationInFrames, 0);
	expect(left).toBe(270 - 3 * 15);
});

it('cuts the pause between neighbouring words and reports the seconds that went', () => {
	timelineStore._setItems(sentence());
	const chosen = timelineTranscript().filter((word) => ['uh', 'offer'].includes(word.text));

	expect(transcriptCutSeconds(chosen)).toBe(1.5);
	removeTranscriptWords(chosen);

	expect(keptWords()).toEqual(['um', 'we', 'two', 'plans']);
	const left = timelineStore.items
		.filter((item) => item.type === 'audio')
		.reduce((total, item) => total + item.durationInFrames, 0);
	expect(left).toBe(270 - 45);
});
