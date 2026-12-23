/**
 * Drafts in the command palette. With an empty search it lists the five most recently updated
 * ones, and "Plan a draft…" turns it into a picker that searches them all. Finding everything
 * else belongs to `found-commands.svelte.ts`. Editors show no drafts. Call
 * `registerDraftCommands()` from a component's initialisation.
 */
import { goto } from '$app/navigation';
import { page } from '$app/state';
import { isEditorRoute } from '#lib/app-navigation.ts';
import { activityPublicationsQueryOptions } from '@openpost/query-catalog';
import { resolveAppPath } from '#lib/app-path.ts';
import { publicationStatusLabel } from '#lib/publication-status.ts';
import { getLocaleTag } from '#lib/i18n.ts';
import { m } from '#lib/paraglide/messages.js';
import { queryAPI } from '#lib/query/api.ts';
import { createQuery } from '@tanstack/svelte-query';
import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
import { commandPalette, registerCommandProvider } from './palette-store.svelte';
import {
	mostRecentlyUpdated,
	postMatchesSearch,
	postPaletteItem,
	type PalettePost
} from './post-commands';

const searchMinLength = 2;
const searchDebounceMs = 200;
const draftLimit = 5;
const planLimit = 8;
// The Posts list does not promise an order, so read a few extra drafts and sort them here.
const draftFetchLimit = 10;

function formatDate(value: string): string {
	return new Date(value).toLocaleString(getLocaleTag(), {
		month: 'short',
		day: 'numeric',
		hour: 'numeric',
		minute: '2-digit',
		timeZone: workspaceCtx.settings.timezone || 'UTC'
	});
}

export interface DraftCommandsState {
	/** Drafts to plan are still being searched for the current text. */
	readonly searching: boolean;
	/** The drafts could not be read, so an empty list does not mean there is no match. */
	readonly failed: boolean;
}

export function registerDraftCommands(planDraft: (post: PalettePost) => void): DraftCommandsState {
	// The search text the drafts answer; it trails typing by the debounce.
	let settledQuery = $state('');
	$effect(() => {
		const query = commandPalette.query;
		const delay = query.trim().length >= searchMinLength ? searchDebounceMs : 0;
		const timer = setTimeout(() => (settledQuery = query), delay);
		return () => clearTimeout(timer);
	});

	const request = $derived.by(() => {
		const term = settledQuery.trim();
		const workspaceId = workspaceCtx.currentWorkspace?.id ?? '';
		const active =
			commandPalette.isOpen &&
			Boolean(workspaceId) &&
			// Inside an editor the palette is for that editor's commands; posts would crowd them.
			!isEditorRoute(page.url.pathname) &&
			(!term || (commandPalette.planningDraft && term.length >= searchMinLength));
		return { active, query: settledQuery, term, workspaceId };
	});

	const drafts = createQuery(() => {
		const { active, term, workspaceId } = request;
		return {
			...activityPublicationsQueryOptions(queryAPI, workspaceId, 'draft', {
				limit: draftFetchLimit,
				search: term
			}),
			enabled: active
		};
	});

	const posts = $derived.by<readonly PalettePost[]>(() => {
		const { active, term } = request;
		if (!active) return [];
		return mostRecentlyUpdated(
			(drafts.data?.items ?? []).filter((post) => !term || postMatchesSearch(post, term)),
			commandPalette.planningDraft ? planLimit : draftLimit
		);
	});

	$effect(() =>
		registerCommandProvider(
			'posts',
			() => {
				const query = commandPalette.query;
				if (request.query !== query || posts.length === 0) return [];
				const term = query.trim();
				return [
					{
						id: 'posts',
						heading: term ? m.common_posts() : m.command_palette_group_drafts(),
						items: posts.map((post) =>
							postPaletteItem(post, {
								untitled: m.common_untitled_post(),
								statusLabel: publicationStatusLabel,
								formatDate,
								open: (href) => void goto(resolveAppPath(href)),
								enterLabel: commandPalette.planningDraft
									? m.calendar_plan_draft_action()
									: m.video_editor_export_open(),
								choose: commandPalette.planningDraft ? planDraft : undefined,
								query: term || undefined
							})
						)
					}
				];
			},
			{ order: 10 }
		)
	);

	const searches = $derived(
		commandPalette.planningDraft && commandPalette.query.trim().length >= searchMinLength
	);
	return {
		get searching() {
			return searches && (settledQuery !== commandPalette.query || drafts.isPending);
		},
		get failed() {
			return searches && drafts.isError;
		}
	};
}
