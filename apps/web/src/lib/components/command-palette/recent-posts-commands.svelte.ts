/**
 * Posts in the command palette. With an empty search it lists the five most
 * recently updated drafts; from two characters it searches posts in every
 * status through the Posts list query, debounced and cancelled when the text
 * changes. Editors show no posts. Call `registerPostCommands()` from a component's
 * initialisation.
 */
import { goto } from '$app/navigation';
import { page } from '$app/state';
import { isEditorRoute } from '$lib/app-navigation';
import {
	activityPublicationsQueryOptions,
	type ActivityPublicationBucket
} from '@openpost/query-catalog';
import { resolveAppPath } from '$lib/app-path';
import { getLocaleTag } from '$lib/i18n';
import { m } from '$lib/paraglide/messages';
import { queryAPI } from '$lib/query/api';
import { queryClient } from '$lib/query/client';
import { workspaceCtx } from '$lib/stores/workspace.svelte';
import { commandPalette, registerCommandProvider } from './palette-store.svelte';
import {
	mostRecentlyUpdated,
	postMatchesSearch,
	postPaletteItem,
	type PalettePost,
	type PostItemOptions
} from './post-commands';

const searchMinLength = 2;
const searchDebounceMs = 200;
const searchBuckets: readonly ActivityPublicationBucket[] = [
	'scheduled',
	'draft',
	'published',
	'failed'
];
const searchResultLimit = 8;
const searchBucketLimit = 5;
const draftLimit = 5;
// The Posts list does not promise an order, so read a few extra drafts and sort them here.
const draftFetchLimit = 10;

function statusLabel(status: string): string {
	switch (status) {
		case 'scheduled':
			return m.activity_status_scheduled();
		case 'published':
			return m.activity_status_published();
		case 'failed':
			return m.activity_status_failed();
		case 'publishing':
			return m.activity_status_publishing();
		case 'ready':
			return m.activity_status_pending();
		default:
			return m.activity_status_draft();
	}
}

function formatDate(value: string): string {
	return new Date(value).toLocaleString(getLocaleTag(), {
		month: 'short',
		day: 'numeric',
		hour: '2-digit',
		minute: '2-digit',
		timeZone: workspaceCtx.settings.timezone || 'UTC'
	});
}

interface PostResults {
	/** The search text these posts answer; `''` for the drafts list. */
	query: string;
	posts: readonly PalettePost[];
}

export function registerPostCommands(): void {
	let results = $state.raw<PostResults>({ query: '', posts: [] });

	$effect(() => {
		const query = commandPalette.query;
		const term = query.trim();
		const workspaceId = workspaceCtx.currentWorkspace?.id ?? '';
		// Inside an editor the palette is for that editor's commands; posts would crowd them.
		const inEditor = isEditorRoute(page.url.pathname);
		if (
			!commandPalette.isOpen ||
			!workspaceId ||
			inEditor ||
			(term && term.length < searchMinLength)
		) {
			results = { query, posts: [] };
			return;
		}
		const searching = term.length >= searchMinLength;
		const buckets = searching ? searchBuckets : (['draft'] as const);
		const requests = buckets.map((bucket) =>
			activityPublicationsQueryOptions(queryAPI, workspaceId, bucket, {
				limit: searching ? searchBucketLimit : draftFetchLimit,
				search: searching ? term : ''
			})
		);
		let stale = false;
		const timer = setTimeout(
			() => {
				void Promise.all(requests.map((options) => queryClient.fetchQuery(options)))
					.then((pages) => {
						if (stale) return;
						// Some buckets ignore the search parameter, so keep only posts that contain it.
						const posts = mostRecentlyUpdated(
							pages
								.flatMap((page) => page.items)
								.filter((post) => !searching || postMatchesSearch(post, term)),
							searching ? searchResultLimit : draftLimit
						);
						results = { query, posts };
					})
					.catch(() => {
						// The palette stays usable without post results; a cancelled request lands here too.
						if (!stale) results = { query, posts: [] };
					});
			},
			searching ? searchDebounceMs : 0
		);
		return () => {
			stale = true;
			clearTimeout(timer);
			for (const options of requests) {
				void queryClient.cancelQueries({ queryKey: options.queryKey, exact: true });
			}
		};
	});

	$effect(() =>
		registerCommandProvider(
			'posts',
			() => {
				const query = commandPalette.query;
				if (results.query !== query || results.posts.length === 0) return [];
				const term = query.trim();
				const options: PostItemOptions = {
					untitled: m.activity_untitled_post(),
					statusLabel,
					formatDate,
					open: (href) => void goto(resolveAppPath(href)),
					query: term || undefined
				};
				return [
					{
						id: 'posts',
						heading: term ? m.command_palette_group_posts() : m.command_palette_group_drafts(),
						items: results.posts.map((post) => postPaletteItem(post, options))
					}
				];
			},
			{ order: 10 }
		)
	);
}
