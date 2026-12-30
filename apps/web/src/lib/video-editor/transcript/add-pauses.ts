/** Makes pauses as long as asked: finds the gaps between words and commits one undoable edit. */
import { mediaPool } from '../media/pool.svelte';
import { sequenceStore } from '../sequences/sequence-store.svelte';
import { editorSettings } from '../settings/editor-settings.svelte';
import { transitionsStore } from '../timeline/actions/transitions-store.svelte';
import { pruneInvalidTransitions } from '../timeline/actions/transitions.svelte';
import { execute } from '../timeline/commands/command-store.svelte';
import { insertTime, type AddedPause } from '../timeline/insert-time';
import type { SourceRange } from '../timeline/source-range';
import { timelineStore } from '../timeline/stores/timeline-store.svelte';
import { heardPause } from './heard-pause';
import { recordingLevels } from './recording-levels.svelte';
import { quietRanges } from './sound-levels';
import { pausePoint, type PausePoint } from './pause-point';
import { subtractSourceRanges, type TranscriptSourceWord } from './source-transcript-model';
import {
	analyzeQuietRanges,
	loadNumberedWords,
	numberedWords,
	quietRangesFor
} from './speech-workflow.svelte';
import { timelineTranscript, transcriptWordsByMedia } from './timeline-transcript.svelte';

export interface PauseChoice {
	/** How long the pause sounds in the end, with the quiet that is already there. */
	seconds?: number;
	/** Or how much longer it gets. */
	longerBySeconds?: number;
	/** Number of the word the pause follows. */
	afterWord?: string;
	atSeconds?: number;
}

export interface PlacedPause extends Partial<AddedPause> {
	/** Timeline frame of the pause once all of them are added. */
	frame: number;
	/** Frames added; 0 where the pause was long enough. */
	frames: number;
	/** Frames of quiet people hear in the end. */
	heard: number;
	/** The words around it, `… on this | Now the next`. */
	between?: string;
}

export type AddPausesResult =
	| { ok: true; pauses: PlacedPause[] }
	| { ok: false; code: 'no-words' | 'nothing-changed'; message?: string };

/** Nobody hears a pause grow by less than this, but everybody sees the footage it borrows flash by. */
const LEAST_ADDED_SECONDS = 0.15;
const NEIGHBOURS = 3;

function between(words: readonly TranscriptSourceWord[], point: PausePoint): string | undefined {
	if (!point.after && !point.before) return undefined;
	const index = point.after ? words.indexOf(point.after) + 1 : 0;
	const text = (part: readonly TranscriptSourceWord[]) => part.map((word) => word.text).join(' ');
	return `${text(words.slice(Math.max(0, index - NEIGHBOURS), index))} | ${text(words.slice(index, index + NEIGHBOURS))}`;
}

export async function addPauses(choices: readonly PauseChoice[]): Promise<AddPausesResult> {
	await loadNumberedWords();
	const { fps } = timelineStore;
	const words = timelineTranscript().toSorted(
		(left, right) => left.timelineStartFrame - right.timelineStartFrame
	);
	const speaking = new Set(words.map((word) => word.sourceItemId));
	const cuts = [
		...new Set(
			timelineStore.items
				.filter((item) => speaking.has(item.id))
				.flatMap((item) => [item.from, item.from + item.durationInFrames])
		)
	];
	const places = new Map<number, { point: PausePoint; choices: PauseChoice[] }>();
	for (const choice of choices) {
		let at: number | TranscriptSourceWord = (choice.atSeconds ?? 0) * fps;
		if (choice.afterWord !== undefined) {
			const named = numberedWords(choice.afterWord);
			if (!named.ok) return { ok: false, code: 'no-words', message: named.message };
			at = named.words.at(-1)!;
		}
		const point = pausePoint({ words, cuts, at, fps });
		const same = places.get(point.frame);
		places.set(point.frame, { point, choices: [...(same?.choices ?? []), choice] });
	}

	const mediaWords = transcriptWordsByMedia();
	const recordings = [...mediaWords.keys()].filter((id) => mediaPool.get(id)?.hasAudio !== false);
	const method = editorSettings.speechCleanupMethod;
	await analyzeQuietRanges(recordings, method);
	// The same measure of quiet that shortening pauses uses, so both agree on a pause's length.
	const measuredQuiet = new Map(
		recordings.map((mediaId) => {
			const levels = method === 'signal' ? recordingLevels(mediaId) : undefined;
			return [mediaId, levels ? quietRanges(levels) : (quietRangesFor(mediaId, method) ?? [])];
		})
	);
	const quiet = new Map<string, SourceRange[]>(
		recordings.map((mediaId) => [
			mediaId,
			subtractSourceRanges(
				measuredQuiet.get(mediaId)!,
				mediaWords.get(mediaId)!.map((word) => ({ start: word.startSeconds, end: word.endSeconds }))
			)
		])
	);

	const spoken = timelineStore.items.filter((item) => speaking.has(item.id));
	const wanted = [...places]
		.toSorted(([left], [right]) => left - right)
		.map(([frame, { point, choices }]) => {
			const measured = heardPause({
				clips: spoken,
				quiet: (mediaId) => measuredQuiet.get(mediaId),
				frame,
				fps
			});
			const gap =
				point.after && point.before
					? point.before.timelineStartFrame - point.after.timelineEndFrame
					: 0;
			// A gap too short to measure is known only from the words.
			const now = Math.round(measured || Math.max(0, gap));
			// Two pauses in one gap are one, the longest.
			const frames = Math.max(
				0,
				...choices.map((choice) => {
					if (choice.longerBySeconds !== undefined) return Math.round(choice.longerBySeconds * fps);
					const missing = Math.round((choice.seconds ?? 0) * fps - now);
					return missing < LEAST_ADDED_SECONDS * fps ? 0 : missing;
				})
			);
			return { frame, point, frames, heard: now + frames };
		});
	const longer = wanted.filter((pause) => pause.frames > 0);

	const added =
		longer.length === 0
			? []
			: execute('ADD_PAUSES', () => {
					const result = insertTime({
						items: timelineStore.items,
						tracks: timelineStore.tracks,
						transitions: transitionsStore.list,
						markers: timelineStore.markers,
						compositions: sequenceStore.compositions,
						fps,
						pauses: longer.map(({ frame, frames }) => ({ frame, frames })),
						quiet: (mediaId) => quiet.get(mediaId)
					});
					if (result.items.every((item) => timelineStore.itemById.get(item.id) === item))
						return null;
					for (const composition of result.compositions) sequenceStore.addComposition(composition);
					timelineStore._setItems(result.items);
					timelineStore._setMarkers(result.markers);
					transitionsStore.setAll(result.transitions);
					pruneInvalidTransitions();
					return result.pauses;
				});
	if (!added) return { ok: false, code: 'nothing-changed' };
	const done = [...added];
	let later = 0;
	return {
		ok: true,
		pauses: wanted.map(({ frame, point, frames, heard }) => {
			const text = between(words, point);
			const pause = frames > 0 ? done.shift() : undefined;
			const placed = {
				frame: frame + later,
				frames,
				heard,
				...pause,
				...(text && { between: text })
			};
			later += frames;
			return placed;
		})
	};
}
