import { createQueries } from '@tanstack/svelte-query';
import { publicationDetailQueryOptions } from '@openpost/query-catalog';
import { untrack } from 'svelte';
import { SvelteMap } from 'svelte/reactivity';
import { queryAPI } from '#lib/query/api.ts';
import { ui } from '#lib/stores/ui.svelte.ts';
import { postItem, type PostItem, type Publication } from './post-item.ts';
import { isGoingOut } from './post-timeline.ts';

/** Following more than this at once would cost more than it tells. */
const FOLLOW_LIMIT = 10;
const LATE = 10 * 60_000;

/** How soon to look again. Quick while it is being sent, slower the longer it waits. */
export function followInterval(publication: Publication, now: number): number | false {
	if (!isGoingOut(postItem(publication), now)) return false;
	const late = now - Date.parse(publication.scheduled_at ?? '') > LATE;
	if (publication.status === 'publishing') return late ? 15_000 : 2_500;
	return late ? 60_000 : 10_000;
}

/**
 * Follows posts from the moment they are due until every network has answered. A post stays
 * here for the rest of the visit, so its result is seen where it was waited for.
 */
export class GoingOut {
	readonly #followed = new SvelteMap<string, PostItem>();
	readonly #settled = new Set<string>();
	readonly #queries: readonly { readonly data?: Publication }[];

	constructor(workspaceId: () => string, posts: () => readonly PostItem[], now: () => number) {
		$effect(() => {
			const due = posts().filter((post) => isGoingOut(post, now()));
			untrack(() => due.forEach((post) => this.follow(post)));
		});
		$effect(() => {
			void workspaceId();
			untrack(() => {
				this.#followed.clear();
				this.#settled.clear();
			});
		});
		this.#queries = createQueries(() => ({
			queries: [...this.#followed.keys()].map((id) => ({
				...publicationDetailQueryOptions(queryAPI, workspaceId(), id, 'live'),
				refetchInterval: (query: { state: { data?: Publication } }) =>
					query.state.data ? followInterval(query.state.data, Date.now()) : 5_000
			}))
		}));
		$effect(() => {
			for (const { publication } of this.posts) {
				if (isGoingOut(postItem(publication), now())) {
					this.#settled.delete(publication.id);
					continue;
				}
				if (this.#settled.has(publication.id)) continue;
				this.#settled.add(publication.id);
				untrack(() =>
					ui.invalidatePublications(
						{ workspaceId: publication.workspace_id, scopes: ['activity', 'calendar'] },
						{ immediate: true }
					)
				);
			}
		});
	}

	readonly posts = $derived.by(() =>
		[...this.#followed].map(([id, seen]) => {
			const fresh = this.#queries.find((query) => query.data?.id === id)?.data;
			return fresh ? postItem(fresh) : seen;
		})
	);

	follow(post: PostItem) {
		this.#settled.delete(post.id);
		if (this.#followed.has(post.id) || this.#followed.size >= FOLLOW_LIMIT) return;
		this.#followed.set(post.id, post);
	}

	has(id: string) {
		return this.#followed.has(id);
	}
}
