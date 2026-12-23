/**
 * Posts in the command palette. With an empty search it lists the five most
 * recently updated drafts; from two characters it searches posts in every
 * status through the Posts list query, debounced and cancelled when the text
 * changes. Editors show no posts. Call `registerPostCommands()` from a component's
 * initialisation.
 */
import { goto } from '$app/navigation';
import { page } from '$app/state';
import { isEditorRoute } from '#lib/app-navigation.ts';
import {
	activityPublicationsQueryOptions,
	conversationsQueryOptions,
	type ActivityPublicationBucket
} from '@openpost/query-catalog';
import { resolveAppPath } from '#lib/app-path.ts';
import { publicationStatusLabel } from '#lib/publication-status.ts';
import { getLocaleTag } from '#lib/i18n.ts';
import { m } from '#lib/paraglide/messages.js';
import { queryAPI } from '#lib/query/api.ts';
import { inboxQueryAPI } from '#lib/query/inbox.ts';
import { createInfiniteQuery, createQueries } from '@tanstack/svelte-query';
import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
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
const planLimit = 8;
const peopleLimit = 4;
// The Posts list does not promise an order, so read a few extra drafts and sort them here.
const draftFetchLimit = 10;

const statusLabel = publicationStatusLabel;

function formatDate(value: string): string {
	return new Date(value).toLocaleString(getLocaleTag(), {
		month: 'short',
		day: 'numeric',
		hour: 'numeric',
		minute: '2-digit',
		timeZone: workspaceCtx.settings.timezone || 'UTC'
	});
}

interface PostResults {
	/** The search text these posts answer; `''` for the drafts list. */
	query: string;
	posts: readonly PalettePost[];
}

export interface PostCommandsState {
	/** Posts are still being searched for the current text. */
	readonly searching: boolean;
	/** The post search failed, so an empty list does not mean there is no match. */
	readonly failed: boolean;
}

export function registerPostCommands(planDraft: (post: PalettePost) => void): PostCommandsState {
	// The search text the post queries answer; it trails typing by the debounce.
	let settledQuery = $state('');
	$effect(() => {
		const query = commandPalette.query;
		const delay = query.trim().length >= searchMinLength ? searchDebounceMs : 0;
		const timer = setTimeout(() => (settledQuery = query), delay);
		return () => clearTimeout(timer);
	});

	const request = $derived.by(() => {
		const query = settledQuery;
		const term = query.trim();
		const workspaceId = workspaceCtx.currentWorkspace?.id ?? '';
		// Inside an editor the palette is for that editor's commands; posts would crowd them.
		const inEditor = isEditorRoute(page.url.pathname);
		const active =
			commandPalette.isOpen &&
			Boolean(workspaceId) &&
			!inEditor &&
			(!term || term.length >= searchMinLength);
		const searching = term.length >= searchMinLength;
		return { active, query, term, searching, workspaceId };
	});

	const pages = createQueries(() => {
		const { active, term, searching, workspaceId } = request;
		const buckets = !active
			? []
			: searching && !commandPalette.planningDraft
				? searchBuckets
				: (['draft'] as const);
		return {
			queries: buckets.map((bucket) =>
				activityPublicationsQueryOptions(queryAPI, workspaceId, bucket, {
					limit: searching ? searchBucketLimit : draftFetchLimit,
					search: searching ? term : ''
				})
			)
		};
	});

	// People are the conversations they started; opening one answers them.
	const people = createInfiniteQuery(() => {
		const { active, searching, term, workspaceId } = request;
		return {
			...conversationsQueryOptions(inboxQueryAPI, workspaceId, {
				search: term,
				limit: peopleLimit
			}),
			enabled: active && searching && !commandPalette.planningDraft
		};
	});

	// The palette stays usable without post results: a failed or pending bucket shows nothing.
	const results = $derived.by<PostResults>(() => {
		const { active, query, term, searching } = request;
		if (!active || pages.length === 0 || pages.some((result) => !result.data))
			return { query, posts: [] };
		// Some buckets ignore the search parameter, so keep only posts that contain it.
		const posts = mostRecentlyUpdated(
			pages
				.flatMap((result) => result.data?.items ?? [])
				.filter((post) => !searching || postMatchesSearch(post, term)),
			searching ? searchResultLimit : commandPalette.planningDraft ? planLimit : draftLimit
		);
		return { query, posts };
	});

	$effect(() =>
		registerCommandProvider(
			'posts',
			() => {
				const query = commandPalette.query;
				if (results.query !== query || results.posts.length === 0) return [];
				const term = query.trim();
				const options: PostItemOptions = {
					untitled: m.common_untitled_post(),
					statusLabel,
					formatDate,
					open: (href) => void goto(resolveAppPath(href)),
					enterLabel: commandPalette.planningDraft
						? m.calendar_plan_draft_action()
						: m.video_editor_export_open(),
					choose: commandPalette.planningDraft ? planDraft : undefined,
					query: term || undefined
				};
				return [
					{
						id: 'posts',
						heading: term ? m.common_posts() : m.command_palette_group_drafts(),
						items: results.posts.map((post) => postPaletteItem(post, options))
					}
				];
			},
			{ order: 10 }
		)
	);

	$effect(() =>
		registerCommandProvider(
			'people',
			() => {
				const { query, searching, term } = request;
				if (!searching || query !== commandPalette.query || commandPalette.planningDraft) return [];
				const conversations = people.data?.pages[0]?.items ?? [];
				if (conversations.length === 0) return [];
				return [
					{
						id: 'people',
						heading: m.settings_people(),
						items: conversations.slice(0, peopleLimit).map((conversation) => ({
							id: `conversation:${conversation.id}`,
							label: conversation.counterpart_name || conversation.counterpart_handle,
							icon: 'communications' as const,
							context: m.common_inbox(),
							keywords: [term],
							enterLabel: m.video_editor_export_open(),
							run: () =>
								goto(
									resolveAppPath(
										`/inbox/messages?conversation=${encodeURIComponent(conversation.id)}`
									)
								)
						}))
					}
				];
			},
			{ order: 5 }
		)
	);

	const wantsPosts = $derived(
		commandPalette.query.trim().length >= searchMinLength &&
			Boolean(workspaceCtx.currentWorkspace?.id) &&
			!isEditorRoute(page.url.pathname)
	);
	return {
		get searching() {
			return (
				wantsPosts &&
				(settledQuery !== commandPalette.query || pages.some((result) => result.isPending))
			);
		},
		get failed() {
			return wantsPosts && pages.some((result) => result.isError);
		}
	};
}
