import type { Today, TodayDay } from '@openpost/query-catalog';
import type { Publication } from '../publications/post-item.ts';

export type Idea =
	| { kind: 'slot'; key: string; date: string; time: string; at: string }
	| { kind: 'note'; key: string; id: string; text: string }
	| { kind: 'repeat'; key: string; publication: Publication };

/** Things worth writing, one shown at a time: an empty tomorrow, then what is already written down. */
export function ideas(today: Today): Idea[] {
	const tomorrow: TodayDay | undefined = today.days?.[1];
	const slot = tomorrow?.posts?.length ? undefined : tomorrow?.free_times?.[0];
	const notes = (today.notes ?? []).map((note): Idea => ({
		kind: 'note',
		key: note.id,
		id: note.id,
		text: note.text
	}));
	const repeats = (today.repeats ?? []).map((publication): Idea => ({
		kind: 'repeat',
		key: publication.id,
		publication
	}));
	const found: Idea[] = slot
		? [{ kind: 'slot', key: slot.at, date: slot.date, time: slot.time, at: slot.at }]
		: [];
	for (let index = 0; index < Math.max(notes.length, repeats.length); index++)
		found.push(...notes.slice(index, index + 1), ...repeats.slice(index, index + 1));
	return found;
}
