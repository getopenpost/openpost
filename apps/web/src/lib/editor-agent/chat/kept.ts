/** Conversations with the editors, kept for this tab, the signed-in person and the Workspace. */
import { z } from 'zod';
import { KeptMap } from '#lib/kept-map.svelte.ts';
import type { ChatTurn } from './types';

const KEPT_TURNS = 20;
/** Browser storage is small, and only the latest pictures still help. */
const TURNS_WITH_PICTURES = 3;

const turn = z.object({
	id: z.string(),
	request: z.string(),
	files: z.array(z.string()),
	reply: z.string(),
	steps: z.array(
		z.object({
			id: z.string(),
			label: z.string(),
			state: z.enum(['running', 'done', 'failed']),
			place: z
				.object({
					item: z.string().optional(),
					frame: z.number().optional(),
					page: z.string().optional()
				})
				.optional(),
			before: z.string().optional(),
			after: z.string().optional(),
			making: z
				.object({
					run: z.string(),
					destination: z.object({
						sequence: z.string().optional(),
						after_item: z.string().optional(),
						frame: z.number().optional(),
						page_id: z.string().optional(),
						layer_id: z.string().optional(),
						background: z.boolean().optional()
					})
				})
				.optional(),
			problem: z.string().optional()
		})
	),
	edits: z.array(z.object({ requestID: z.string(), before: z.string(), after: z.string() })),
	state: z.enum(['working', 'done', 'stopped', 'failed']),
	problem: z.enum(['offline', 'failed', 'too_long', 'unavailable']).optional(),
	undone: z.boolean().optional()
});

const kept = z.object({
	turns: z.array(turn),
	/** A request written before the project was open. */
	first: z.string().optional()
});

export type KeptChat = z.infer<typeof kept>;

export class KeptChats {
	#map: KeptMap<KeptChat>;

	constructor(workspaceID: string) {
		this.#map = new KeptMap(workspaceID, 'editor-chat', kept);
	}

	read(kind: string, projectID: string): KeptChat {
		return this.#map.get(`${kind}:${projectID}`) ?? { turns: [] };
	}

	save(kind: string, projectID: string, turns: readonly ChatTurn[]): void {
		const key = `${kind}:${projectID}`;
		if (!turns.length) {
			this.#map.delete(key);
			return;
		}
		const latest = turns.slice(-KEPT_TURNS);
		this.#map.set(key, {
			turns: latest.map((entry, index) =>
				index >= latest.length - TURNS_WITH_PICTURES
					? entry
					: { ...entry, steps: entry.steps.map(({ before: _b, after: _a, ...step }) => step) }
			)
		});
	}

	/** Hands a request to a project that is about to open. */
	start(kind: string, projectID: string, first: string): void {
		this.#map.set(`${kind}:${projectID}`, { turns: [], first });
	}
}
