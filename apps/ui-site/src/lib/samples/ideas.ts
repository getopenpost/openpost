import type { Samples } from './api.ts';
import { at, dayKey, iso, minutesAgo, workspaceID, type Schemas } from './world.ts';

type Note = Schemas['ScratchpadItem'];

const note = (id: string, text: string, minutes: number, more: Partial<Note> = {}): Note => ({
	id: `sample-note-${id}`,
	workspace_id: workspaceID,
	text,
	draft_text: '',
	media_ids: [],
	reference_ids: [],
	planned_date: '',
	revision: 1,
	source_author: '',
	source_excerpt: '',
	source_url: '',
	voice_profile_id: '',
	created_at: minutesAgo(minutes),
	updated_at: minutesAgo(minutes),
	...more
});

let items: Note[] = [
	note(
		'sounds',
		'Record ten seconds of the kiln cooling. It pings like a tiny xylophone. Could be the whole post.',
		75
	),
	note(
		'customers',
		'Ask people to send a photo of their cup after a year of use. Chips and tea stains welcome.',
		60 * 9,
		{ planned_date: dayKey(at(6, '12:00')) }
	),
	note(
		'names',
		'Every glaze test has a number. What if each one had a tram stop instead?',
		60 * 27
	),
	note(
		'class',
		'The best moment of Saturday class is always the first collapsed bowl. Write about that, kindly.',
		60 * 50
	),
	note('paper', 'Three papers, same print, side by side. Show how the black changes.', 60 * 74, {
		planned_date: dayKey(at(9, '12:00'))
	}),
	note(
		'invoice',
		'What we learned in our first year of selling to cafes: smaller first orders, spare handles, invoices on Mondays.',
		60 * 120
	),
	note('rain', 'It rained into the studio again. Buckets, all handmade, all leaking.', 60 * 190)
];

export const notes = () => items;

export const ideaSamples: Samples = {
	'/scratchpad': {
		get: ({ query }) => {
			const words = (query.get('search') ?? '').toLowerCase();
			const [from, to] = [query.get('planned_from'), query.get('planned_to')];
			const found = items.filter(
				(item) =>
					item.text.toLowerCase().includes(words) &&
					(!from || (item.planned_date && item.planned_date >= from)) &&
					(!to || (item.planned_date && item.planned_date <= to))
			);
			const offset = Number(query.get('offset')) || 0;
			const limit = Number(query.get('limit')) || 50;
			return { items: found.slice(offset, offset + limit), total: found.length };
		},
		post: async ({ json }) => {
			const {
				expected_revision: _,
				$schema: __,
				...input
			} = (await json()) as Schemas['ScratchpadInput'];
			const added = note(crypto.randomUUID(), input.text ?? '', 0, {
				...input,
				created_at: iso(new Date()),
				updated_at: iso(new Date())
			});
			items = [added, ...items];
			return added;
		}
	},
	'/scratchpad/{id}': {
		get: ({ params }) => items.find(({ id }) => id === params.id)!,
		put: async ({ params, json }) => {
			const {
				expected_revision: _,
				$schema: __,
				...input
			} = (await json()) as Schemas['ScratchpadInput'];
			items = items.map((item) =>
				item.id === params.id
					? { ...item, ...input, revision: item.revision + 1, updated_at: iso(new Date()) }
					: item
			);
			return items.find(({ id }) => id === params.id)!;
		},
		delete: ({ params }) => {
			items = items.filter(({ id }) => id !== params.id);
			return null;
		}
	},
	'/prompts': { get: [] },
	'/prompts/categories': { get: { categories: [] } }
};
