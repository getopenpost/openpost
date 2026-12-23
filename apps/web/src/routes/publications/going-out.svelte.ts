import { createQueries } from '@tanstack/svelte-query';
import { untrack } from 'svelte';
import { SvelteMap } from 'svelte/reactivity';
import {
	departureQueryOptions,
	departures,
	FOLLOW_LIMIT
} from '#lib/departures/departures.svelte.ts';
import { postItem, type PostItem, type Publication } from './post-item.ts';
import { isGoingOut } from './post-timeline.ts';

/**
 * Follows posts from the moment they are due until every network has answered. A post stays
 * here for the rest of the visit, so its result is seen where it was waited for.
 */
export class GoingOut {
	readonly #followed = new SvelteMap<string, PostItem>();
	readonly #queries: readonly { readonly data?: Publication }[];

	constructor(workspaceId: () => string, posts: () => readonly PostItem[], now: () => number) {
		$effect(() => {
			const due = posts().filter((post) => isGoingOut(post, now()));
			untrack(() => due.forEach((post) => this.follow(post)));
		});
		$effect(() => {
			void workspaceId();
			untrack(() => this.#followed.clear());
		});
		// While they are listed here, the shell has nothing to add.
		$effect(() => {
			const hide = [...this.#followed.keys()].map((id) => untrack(() => departures.show(id)));
			return () => hide.forEach((stop) => stop());
		});
		this.#queries = createQueries(() => ({
			queries: [...this.#followed.keys()].map((id) => departureQueryOptions(workspaceId(), id))
		}));
	}

	readonly posts = $derived.by(() =>
		[...this.#followed].map(([id, seen]) => {
			const fresh = this.#queries.find((query) => query.data?.id === id)?.data;
			return fresh ? postItem(fresh) : seen;
		})
	);

	follow(post: PostItem) {
		departures.follow(post.id);
		if (this.#followed.has(post.id) || this.#followed.size >= FOLLOW_LIMIT) return;
		this.#followed.set(post.id, post);
	}

	has(id: string) {
		return this.#followed.has(id);
	}
}
