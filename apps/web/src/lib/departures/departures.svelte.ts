import { publicationDetailQueryOptions } from '@openpost/query-catalog';
import { SvelteMap } from 'svelte/reactivity';
import { z } from 'zod';
import type { components } from '#lib/api/types.js';
import { queryAPI } from '#lib/query/api.ts';
import {
	readSessionStorage,
	removeSessionStorage,
	writeSessionStorage
} from '#lib/safe-storage.ts';
import { followInterval } from './departure.ts';

type Publication = components['schemas']['PublicationResponse'];

/** Following more than this at once would cost more than it tells. */
export const FOLLOW_LIMIT = 10;
const keptIds = z.array(z.string()).max(FOLLOW_LIMIT);

/**
 * The one read behind the departure view, the shell's chip and the Posts list. They share the
 * cached post, so they always say the same, and they ask only until every network has answered.
 */
export function departureQueryOptions(workspaceId: string, publicationId: string) {
	return {
		...publicationDetailQueryOptions(queryAPI, workspaceId, publicationId, 'live'),
		refetchInterval: (query: { state: { data?: Publication } }) =>
			query.state.data ? followInterval(query.state.data, Date.now()) : 4_000
	};
}

/** Which posts are being followed on their way out. Kept for the tab, so a reload keeps them. */
class Departures {
	#key = '';
	readonly #followed = new SvelteMap<string, true>();
	/** Posts whose own view is on screen, so nothing else has to talk about them. */
	readonly #shown = new SvelteMap<string, number>();

	/** Called when the person or the Workspace changes. */
	enter(actorId: string, workspaceId: string) {
		const key = actorId && workspaceId ? `openpost:departures:${actorId}:${workspaceId}` : '';
		if (key === this.#key) return;
		this.#key = key;
		this.#followed.clear();
		if (!key) return;
		try {
			for (const id of keptIds.parse(JSON.parse(readSessionStorage(key) ?? '[]')))
				this.#followed.set(id, true);
		} catch {
			removeSessionStorage(key);
		}
	}

	get ids(): string[] {
		return [...this.#followed.keys()];
	}

	follow(id: string) {
		if (!this.#key || this.#followed.has(id) || this.#followed.size >= FOLLOW_LIMIT) return;
		this.#followed.set(id, true);
		this.#save();
	}

	forget(id: string) {
		if (this.#followed.delete(id)) this.#save();
	}

	isShown(id: string) {
		return this.#shown.has(id);
	}

	/** Marks a post's view as on screen until the returned function runs. */
	show(id: string): () => void {
		this.#shown.set(id, (this.#shown.get(id) ?? 0) + 1);
		return () => {
			const left = (this.#shown.get(id) ?? 1) - 1;
			if (left) this.#shown.set(id, left);
			else this.#shown.delete(id);
		};
	}

	#save() {
		if (this.#followed.size) writeSessionStorage(this.#key, JSON.stringify(this.ids));
		else removeSessionStorage(this.#key);
	}
}

export const departures = new Departures();
