/**
 * Media Library discovery: the filters, search, sort, layout and page the
 * reader chose, the cached queries that answer them, and the selection.
 *
 * The query cache owns the data (`@openpost/query-catalog` keys); this module
 * owns only what the reader picked. Discovery, selection and the open item
 * reset whenever the actor or Workspace changes, because they are derived from
 * that scope.
 */
import { createQuery, keepPreviousData, type CreateQueryResult } from '@tanstack/svelte-query';
import { SvelteSet } from 'svelte/reactivity';
import {
	imageEditorConfigQueryOptions,
	mediaListQueryOptions,
	mediaQueryKeys,
	mediaTagsQueryOptions,
	type ImageEditorConfig,
	type MediaListResult,
	type MediaTagList
} from '@openpost/query-catalog';
import { mediaQueryAPI } from '#lib/query/media.ts';
import { imageEditorQueryAPI } from '#lib/query/image-editor.ts';
import { clampMediaPage } from '#lib/media-pagination.ts';
import { isVideo, normalizeMediaItem, type MediaItem } from '#lib/media-presentation.ts';
import type { MediaTag } from '#lib/media-tags.ts';

export type MediaLifecycleView = 'library' | 'temporary' | 'trash';
export type MediaLayout = 'grid' | 'list';
export type MediaSort = 'newest' | 'oldest' | 'name' | 'size' | 'recently_used';

/** Filters set in the More filters dialog. Tags and favorites have their own controls. */
export interface MediaAdvancedFilters {
	usage: 'all' | 'unused';
	mediaType: string;
	source: string;
	aspect: string;
	minWidth: number;
	minHeight: number;
	maxWidth: number;
	maxHeight: number;
	dateFrom: string;
	dateTo: string;
}

export interface MediaDiscovery extends MediaAdvancedFilters {
	lifecycleView: MediaLifecycleView;
	favoritesOnly: boolean;
	sort: MediaSort;
	searchInput: string;
	appliedSearch: string;
	tagIDs: string[];
	untagged: boolean;
	layout: MediaLayout;
	page: number;
}

export interface MediaDiscoverySnapshot extends MediaDiscovery {
	actorID: string;
	workspaceID: string;
}

export const MEDIA_PAGE_SIZE = 40;
const SEARCH_DEBOUNCE_MS = 200;

export function defaultAdvancedFilters(): MediaAdvancedFilters {
	return {
		usage: 'all',
		mediaType: 'all',
		source: 'all',
		aspect: 'all',
		minWidth: 0,
		minHeight: 0,
		maxWidth: 0,
		maxHeight: 0,
		dateFrom: '',
		dateTo: ''
	};
}

export function defaultMediaDiscovery(): MediaDiscovery {
	return {
		...defaultAdvancedFilters(),
		lifecycleView: 'library',
		favoritesOnly: false,
		sort: 'newest',
		searchInput: '',
		appliedSearch: '',
		tagIDs: [],
		untagged: false,
		layout: 'grid',
		page: 0
	};
}

/** How many More filters values differ from their defaults. */
export function advancedFilterCount(filters: MediaAdvancedFilters): number {
	const defaults = defaultAdvancedFilters();
	return [
		filters.usage !== defaults.usage,
		filters.mediaType !== defaults.mediaType,
		filters.source !== defaults.source,
		filters.aspect !== defaults.aspect,
		filters.minWidth !== defaults.minWidth,
		filters.minHeight !== defaults.minHeight,
		filters.maxWidth !== defaults.maxWidth,
		filters.maxHeight !== defaults.maxHeight,
		filters.dateFrom !== defaults.dateFrom,
		filters.dateTo !== defaults.dateTo
	].filter(Boolean).length;
}

export class MediaLibrary {
	readonly #scope: () => { actorID: string; workspaceID: string };
	#searchTimer: ReturnType<typeof setTimeout> | undefined;

	readonly scopeKey = $derived.by(() => {
		const { actorID, workspaceID } = this.#scope();
		return `${actorID}\u0000${workspaceID}`;
	});
	readonly workspaceID = $derived.by(() => this.#scope().workspaceID);

	/** What the reader chose. Resets to defaults when the actor or Workspace changes. */
	discovery = $derived.by<MediaDiscovery>(() => {
		void this.scopeKey;
		return defaultMediaDiscovery();
	});

	/** Selected media IDs. Resets with the scope and whenever the visible list changes. */
	selection = $derived.by(() => {
		void this.scopeKey;
		void this.viewKey;
		return new SvelteSet<string>();
	});
	selecting = $derived.by(() => {
		void this.scopeKey;
		void this.viewKey;
		return false;
	});
	/** Anchor for Shift-click range selection. */
	#rangeAnchor = '';

	readonly #filters = $derived.by(() => {
		const d = this.discovery;
		return {
			lifecycle: d.lifecycleView,
			filter: d.lifecycleView === 'library' && d.favoritesOnly ? 'favorites' : d.usage,
			sort: d.sort,
			search: d.appliedSearch,
			type: d.mediaType,
			source: d.source,
			tagIds: d.tagIDs,
			untagged: d.untagged,
			aspect: d.aspect,
			minWidth: d.minWidth,
			minHeight: d.minHeight,
			maxWidth: d.maxWidth,
			maxHeight: d.maxHeight,
			dateFrom: d.dateFrom,
			dateTo: d.dateTo,
			limit: MEDIA_PAGE_SIZE
		};
	});

	readonly #filterKey = $derived(JSON.stringify([this.workspaceID, this.#filters]));
	readonly page = $derived(this.discovery.page);
	/** Identifies the visible list; selection resets when it changes. */
	readonly viewKey = $derived(`${this.#filterKey}\u0000${this.page}`);

	readonly list: CreateQueryResult<MediaListResult, unknown>;
	readonly tagsQuery: CreateQueryResult<MediaTagList, unknown>;
	readonly configQuery: CreateQueryResult<ImageEditorConfig, unknown>;

	// Arrow bodies: the queries are created in the constructor, after field initializers.
	readonly items = $derived.by<MediaItem[]>(() =>
		(this.list.data?.media ?? []).map((item) => normalizeMediaItem(item))
	);
	readonly total = $derived.by(() => this.list.data?.total ?? 0);
	readonly totalPages = $derived(Math.ceil(this.total / MEDIA_PAGE_SIZE));
	readonly tags = $derived.by<MediaTag[]>(() => this.tagsQuery.data?.tags ?? []);
	readonly canEdit = $derived.by(() => Boolean(this.tagsQuery.data?.can_edit));
	readonly imageEditorEnabled = $derived.by(() => this.configQuery.data?.enabled ?? true);
	/** The first load for this scope has not answered yet. */
	readonly initialLoading = $derived.by(
		() =>
			Boolean(this.workspaceID) &&
			((this.list.isPending && !this.list.isError) ||
				(this.tagsQuery.isPending && !this.tagsQuery.isError))
	);

	readonly advancedCount = $derived(advancedFilterCount(this.discovery));
	readonly activeFilterCount = $derived(
		this.advancedCount +
			(this.discovery.favoritesOnly && this.discovery.lifecycleView === 'library' ? 1 : 0) +
			this.discovery.tagIDs.length +
			(this.discovery.untagged ? 1 : 0)
	);
	readonly filtered = $derived(this.activeFilterCount > 0 || Boolean(this.discovery.appliedSearch));

	readonly allSelected = $derived(
		this.items.length > 0 && this.items.every((item) => this.selection.has(item.id))
	);

	constructor(scope: () => { actorID: string; workspaceID: string }) {
		this.#scope = scope;
		this.list = createQuery(() => {
			const workspaceID = this.workspaceID;
			const options = mediaListQueryOptions(mediaQueryAPI, workspaceID, {
				...this.#filters,
				offset: this.page * MEDIA_PAGE_SIZE
			});
			const workspacePrefix = JSON.stringify(mediaQueryKeys.lists(workspaceID)).slice(0, -1);
			return {
				...options,
				// Keep the previous page on screen while the next one loads, but never
				// across Workspaces.
				placeholderData: (
					previous: MediaListResult | undefined,
					query?: { queryKey: readonly unknown[] }
				) =>
					query && JSON.stringify(query.queryKey).startsWith(workspacePrefix)
						? keepPreviousData(previous)
						: undefined,
				refetchInterval: (query: { state: { data?: MediaListResult } }) =>
					!this.selecting &&
					(query.state.data?.media ?? []).some(
						(item) =>
							isVideo(item.mime_type) &&
							(item.processing_status === 'processing' || item.analysis_status === 'pending')
					)
						? 2500
						: false
			};
		});

		this.tagsQuery = createQuery(() => mediaTagsQueryOptions(mediaQueryAPI, this.workspaceID));
		this.configQuery = createQuery(() => imageEditorConfigQueryOptions(imageEditorQueryAPI));
	}

	/**
	 * Moves back to the last page when a mutation emptied the current one.
	 * Mutations call it after their refetch settles.
	 */
	clampPage(): void {
		const data = this.list.data;
		if (!data || this.list.isPlaceholderData) return;
		const page = clampMediaPage(this.discovery.page, data.total, MEDIA_PAGE_SIZE);
		if (page !== this.discovery.page) this.discovery = { ...this.discovery, page };
	}

	/** Applies a change; anything but layout or page also returns to the first page. */
	update(patch: Partial<MediaDiscovery>): void {
		const next = { ...this.discovery, ...patch };
		if (Object.keys(patch).some((key) => key !== 'layout' && key !== 'page')) {
			next.page = patch.page ?? 0;
		}
		this.discovery = next;
	}

	/** Filters as you type, after a short pause. */
	setSearch(value: string): void {
		this.discovery = { ...this.discovery, searchInput: value };
		clearTimeout(this.#searchTimer);
		this.#searchTimer = setTimeout(() => this.applySearch(), SEARCH_DEBOUNCE_MS);
	}

	applySearch(): void {
		clearTimeout(this.#searchTimer);
		const appliedSearch = this.discovery.searchInput.trim();
		if (appliedSearch === this.discovery.appliedSearch) return;
		this.update({ appliedSearch });
	}

	clearSearch(): void {
		clearTimeout(this.#searchTimer);
		this.update({ searchInput: '', appliedSearch: '' });
	}

	setLifecycle(view: string): void {
		if (view !== 'library' && view !== 'temporary' && view !== 'trash') return;
		this.update({ lifecycleView: view });
	}

	toggleTag(tagID: string): void {
		const tagIDs = this.discovery.tagIDs.includes(tagID)
			? this.discovery.tagIDs.filter((id) => id !== tagID)
			: [...this.discovery.tagIDs, tagID];
		this.update({ tagIDs, untagged: false });
	}

	setTagFilter(tagIDs: string[], untagged: boolean): void {
		this.update({ tagIDs, untagged });
	}

	setAdvanced(filters: MediaAdvancedFilters): void {
		this.update(filters);
	}

	resetFilters(): void {
		clearTimeout(this.#searchTimer);
		const { lifecycleView, sort, layout } = this.discovery;
		this.discovery = { ...defaultMediaDiscovery(), lifecycleView, sort, layout };
	}

	goToPage(page: number): void {
		if (page < 0 || page >= this.totalPages) return;
		this.update({ page });
	}

	/** Drops tag filters that no longer exist, for example after a tag is deleted. */
	pruneTagFilter(): void {
		const known = new Set(this.tags.map((tag) => tag.id));
		const tagIDs = this.discovery.tagIDs.filter((id) => known.has(id));
		if (tagIDs.length !== this.discovery.tagIDs.length) this.update({ tagIDs });
	}

	snapshot(actorID: string): MediaDiscoverySnapshot {
		return {
			...this.discovery,
			tagIDs: [...this.discovery.tagIDs],
			actorID,
			workspaceID: this.workspaceID
		};
	}

	restore(saved: MediaDiscoverySnapshot | undefined, actorID: string): boolean {
		if (!saved?.actorID || saved.actorID !== actorID) return false;
		if (!saved.workspaceID || saved.workspaceID !== this.workspaceID) return false;
		const { actorID: _actor, workspaceID: _workspace, ...discovery } = saved;
		this.discovery = { ...defaultMediaDiscovery(), ...discovery, tagIDs: [...discovery.tagIDs] };
		return true;
	}

	startSelecting(): void {
		this.selecting = true;
	}

	stopSelecting(): void {
		this.selection.clear();
		this.selecting = false;
		this.#rangeAnchor = '';
	}

	/** Toggles one item; with `range`, selects every item between the anchor and this one. */
	toggleSelected(mediaID: string, range = false): void {
		this.selecting = true;
		const anchorIndex = this.items.findIndex((item) => item.id === this.#rangeAnchor);
		const index = this.items.findIndex((item) => item.id === mediaID);
		if (range && anchorIndex >= 0 && index >= 0) {
			const [start, end] = anchorIndex < index ? [anchorIndex, index] : [index, anchorIndex];
			for (const item of this.items.slice(start, end + 1)) this.selection.add(item.id);
		} else if (this.selection.has(mediaID)) {
			this.selection.delete(mediaID);
		} else {
			this.selection.add(mediaID);
		}
		this.#rangeAnchor = mediaID;
	}

	toggleAll(): void {
		if (this.allSelected) {
			for (const item of this.items) this.selection.delete(item.id);
		} else {
			for (const item of this.items) this.selection.add(item.id);
		}
	}

	selectedItems(): MediaItem[] {
		return this.items.filter((item) => this.selection.has(item.id));
	}

	dispose(): void {
		clearTimeout(this.#searchTimer);
	}
}
