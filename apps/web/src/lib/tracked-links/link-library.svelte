<script lang="ts">
	import { page } from '$app/state';
	import { afterNavigate, replaceState } from '$app/navigation';
	import { createQuery, keepPreviousData } from '@tanstack/svelte-query';
	import { downloadBlob } from '@openpost/editor-shared/download-blob';
	import { Badge } from '@openpost/ui/components/badge';
	import { Button } from '@openpost/ui/components/button';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { appBranding } from '#lib/app-branding.svelte.ts';
	import { resolveAppPath } from '#lib/app-path.ts';
	import CopyButton from '#lib/components/copy-button.svelte';
	import EmptyPicture from '#lib/components/empty-picture.svelte';
	import EmptyState from '#lib/components/empty-state.svelte';
	import FilterSwitch from '#lib/components/filter-switch.svelte';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import ItemList from '#lib/components/item-list.svelte';
	import ItemRow from '#lib/components/item-row.svelte';
	import ListSearch from '#lib/components/list-search.svelte';
	import ObjectMenuEntries, {
		type ObjectMenuEntry
	} from '#lib/components/object-menu-entries.svelte';
	import OverflowMenu from '#lib/components/overflow-menu.svelte';
	import PageContainer from '#lib/components/page-container.svelte';
	import { toUserMessage } from '#lib/errors.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import { showToast } from '#lib/toast.ts';
	import { onDestroy } from 'svelte';
	import { getLibrary, linkLibraryQuery, type TrackedLink } from '#lib/query/tracked-links.ts';
	import { linksCSV } from './csv.ts';
	import { domainChoices, formatClicks, linkStateLabel, shortLabel } from './format.ts';
	import { changeLinkStatus, copyShortLink, linkMenuEntries } from './link-actions.ts';
	import LinkDomainsDialog from './link-domains-dialog.svelte';
	import LinkEditor from './link-editor.svelte';
	import LinkImportDialog from './link-import-dialog.svelte';
	import LinkQRDialog from './link-qr-dialog.svelte';
	import LinksNavigation from './links-navigation.svelte';
	import { destinationLabel } from './utm.ts';

	let { workspaceId }: { workspaceId: string } = $props();

	const PAGE_SIZE = 50;
	type View = 'standalone' | 'post' | 'all';
	const VIEWS: { value: View; label: () => string }[] = [
		{ value: 'standalone', label: m.links_library_standalone },
		{ value: 'post', label: m.links_library_post },
		{ value: 'all', label: m.common_all }
	];
	const readView = (value: string | null): View =>
		value === 'post' || value === 'all' ? value : 'standalone';
	const originOf = (next: View) => (next === 'all' ? undefined : next);

	// Not page.url: browser Back to an entry changed by replaceState restores the URL from the
	// last real navigation there, so only the address bar holds the view, search and page.
	const initial = new URL(location.href).searchParams;
	let view = $state(readView(initial.get('origin')));
	let search = $state(initial.get('q') ?? '');
	let applied = $state(initial.get('q') ?? '');
	let offset = $state(Math.max(0, Number(initial.get('offset')) || 0));
	let editorOpen = $state(false);
	let editing = $state.raw<TrackedLink>();
	let qrOpen = $state(false);
	let qrLink = $state.raw<TrackedLink>();
	// Workspace settings link straight to domain setup.
	let domainsOpen = $state(initial.has('domains'));
	let importOpen = $state(false);
	let changing = $state('');
	let exporting = $state(false);
	let searchTimer: ReturnType<typeof setTimeout> | undefined;
	onDestroy(() => clearTimeout(searchTimer));

	// Re-sync when browser Back/Forward or a link lands back on `/analytics/links`
	// without unmounting this component (e.g. rapid double-Back through a detail route
	// or clicking the Links navigation item from a filtered view).
	afterNavigate(({ type, to, shallow }) => {
		if (shallow && type === 'goto') return;
		if (type === 'enter' || to?.route.id !== '/analytics/links') return;
		const params = new URL(location.href).searchParams;
		const nextView = readView(params.get('origin'));
		const nextSearch = params.get('q') ?? '';
		const nextOffset = Math.max(0, Number(params.get('offset')) || 0);
		clearTimeout(searchTimer);
		view = nextView;
		search = nextSearch;
		applied = nextSearch;
		offset = nextOffset;
	});

	const canEdit = $derived(workspaceCtx.currentWorkspace?.can_edit ?? false);
	const query = createQuery(() => ({
		...linkLibraryQuery(workspaceId, {
			q: applied,
			limit: PAGE_SIZE,
			offset,
			origin: originOf(view)
		}),
		placeholderData: keepPreviousData
	}));
	const library = $derived(query.data);
	const hasDomain = $derived(domainChoices(library).length > 0);
	// Once any view has links, the filter stays so switching to an empty view keeps it.
	let seenLinks = $state(false);
	$effect(() => {
		if (library?.total) seenLinks = true;
	});
	// An empty view only shows first-run guidance when the workspace has no links at all.
	const viewEmpty = $derived(
		!seenLinks &&
			view !== 'all' &&
			!applied &&
			!offset &&
			query.isSuccess &&
			!query.isPlaceholderData &&
			!library?.total
	);
	const anyQuery = createQuery(() => ({
		...linkLibraryQuery(workspaceId, { limit: 1 }),
		enabled: Boolean(workspaceId) && viewEmpty
	}));
	const hasLinks = $derived(
		seenLinks ||
			Boolean(library?.total || applied || offset) ||
			(viewEmpty && !!anyQuery.data?.total)
	);
	const initialLoading = $derived(
		Boolean(workspaceId) && (query.isPending || (viewEmpty && anyQuery.isPending))
	);

	/** Back from a link, or a reload, restores the same view, search and page. */
	function show(nextSearch: string, nextOffset: number, nextView = view) {
		applied = nextSearch;
		offset = nextOffset;
		view = nextView;
		const params = new URLSearchParams();
		if (nextView !== 'standalone') params.set('origin', nextView);
		if (nextSearch) params.set('q', nextSearch);
		if (nextOffset) params.set('offset', String(nextOffset));
		const suffix = params.size ? `?${params}` : '';
		replaceState(resolveAppPath(`/analytics/links${suffix}`), page.state);
	}

	$effect(() => {
		const next = search.trim();
		clearTimeout(searchTimer);
		if (next !== applied) searchTimer = setTimeout(() => show(next, 0), 250);
	});

	/** Links made in the library and imports are standalone, so keep them in view. */
	function showStandalone() {
		if (view === 'post') show(applied, 0, 'standalone');
	}

	function edit(link?: TrackedLink) {
		editing = link;
		editorOpen = true;
	}

	async function exportCSV() {
		if (exporting) return;
		exporting = true;
		try {
			const links: TrackedLink[] = [];
			const q = applied;
			const origin = originOf(view);
			for (;;) {
				const next = await getLibrary(workspaceId, {
					q,
					origin,
					limit: 200,
					offset: links.length
				});
				links.push(...next.links);
				if (next.links.length === 0 || links.length >= next.total) break;
			}
			downloadBlob(new Blob([linksCSV(links)], { type: 'text/csv;charset=utf-8' }), 'links.csv');
		} catch (error) {
			showToast(toUserMessage(error, m.links_export_failed()), 'error');
		} finally {
			exporting = false;
		}
	}

	async function setStatus(link: TrackedLink, status: TrackedLink['status']) {
		if (changing) return;
		changing = link.id;
		await changeLinkStatus(workspaceId, link, status);
		changing = '';
	}

	const pageEntries = $derived.by((): ObjectMenuEntry[] => {
		const entries: ObjectMenuEntry[] = [
			{
				kind: 'item',
				id: 'domains',
				label: m.links_domains(),
				icon: 'settings',
				run: () => (domainsOpen = true)
			}
		];
		if (canEdit && hasDomain)
			entries.push({
				kind: 'item',
				id: 'import',
				label: m.links_import(),
				icon: 'upload',
				run: () => {
					showStandalone();
					importOpen = true;
				}
			});
		if (library?.total)
			entries.push({
				kind: 'item',
				id: 'export',
				label: m.settings_audit_export_csv(),
				icon: 'download',
				disabled: exporting,
				reason: exporting ? m.common_loading() : undefined,
				run: () => void exportCSV()
			});
		return entries;
	});
</script>

<svelte:head>
	<title>{m.compose_ai_context_links()} · {appBranding.profile.display_name}</title>
</svelte:head>

<PageContainer
	title={m.compose_ai_context_links()}
	headerActionLayout="inline"
	loading={initialLoading}
	loadingItems={6}
>
	{#snippet actions()}
		{#if library}
			<OverflowMenu label={m.common_more_options()}>
				{#snippet items()}<ObjectMenuEntries kind="dropdown" entries={pageEntries} />{/snippet}
			</OverflowMenu>
			{#if canEdit && hasDomain}
				<Button variant="outline" onclick={() => edit()}>
					<ThemeIcon role="add" class="size-4" />
					{m.links_new()}
				</Button>
			{:else if library.links.length && library.can_administer && library.cname}
				<Button variant="outline" onclick={() => (domainsOpen = true)}>
					{m.settings_sso_add_domain()}
				</Button>
			{/if}
		{/if}
	{/snippet}
	{#snippet navigation()}<LinksNavigation active="links" />{/snippet}
	{#snippet tools()}
		{#if library && hasLinks}
			<ListSearch
				class="w-full min-w-0 @3xl:w-72"
				label={m.links_search()}
				bind:value={search}
				onclear={() => {
					search = '';
					show('', 0);
				}}
				clearLabel={m.posts_clear_search()}
			/>
		{/if}
	{/snippet}

	{#if query.isError}
		<InlineNotice
			tone="error"
			class="mb-4"
			message={toUserMessage(query.error, m.links_load_failed())}
		>
			{#snippet actions()}
				<Button size="sm" variant="outline" onclick={() => void query.refetch()}
					>{m.common_retry()}</Button
				>
			{/snippet}
		</InlineNotice>
	{/if}

	{#if library}
		{#if hasLinks}
			<div class="mb-2 flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
				<FilterSwitch
					options={VIEWS.map((option) => ({ value: option.value, label: option.label() }))}
					value={view}
					label={m.links_library_view()}
					onchange={(next) => view !== next && show(applied, 0, next)}
				/>
				{#if library.links.length}
					<p class="ms-auto text-xs text-muted-foreground" aria-hidden="true">
						{m.links_clicks_window()}
					</p>
				{/if}
			</div>
			{#if library.links.length}
				<ItemList aria-busy={query.isPlaceholderData} data-testid="link-library">
					{#each library.links as link (link.id)}
						{@const stateLabel = linkStateLabel(link)}
						<ItemRow
							href={resolveAppPath(`/analytics/links/${link.id}`)}
							busy={changing === link.id}
						>
							{#snippet title()}
								<span class={['truncate', stateLabel && 'text-muted-foreground']}
									><bdi>{link.title || shortLabel(link)}</bdi></span
								>
								{#if stateLabel}<Badge>{stateLabel}</Badge>{/if}
								{#if view === 'all' && link.origin === 'post'}<Badge>{m.common_post()}</Badge>{/if}
							{/snippet}
							{#snippet detail()}
								{#if link.title}
									{@const [domain, ...path] = shortLabel(link).split('/')}
									<!-- Every link shares the domain, so a narrow row keeps the part that differs. -->
									<bdi><span class="max-sm:hidden">{domain}</span>/{path.join('/')}</bdi>
								{:else}
									<bdi>{destinationLabel(link.destination)}</bdi>
								{/if}
								{#if link.campaign}· <bdi>{link.campaign}</bdi>{/if}
								{#if link.tags.length}
									<span class="hidden sm:inline">· <bdi>{link.tags.join(', ')}</bdi></span>
								{/if}
							{/snippet}
							{#snippet actions()}
								<CopyButton
									value={link.short_url}
									scopeKey={link.id}
									errorMessage={m.interaction_copy_failed()}
									variant="outline"
									size="sm"
									compact
								/>
							{/snippet}
							{#snippet trailing()}
								<span
									class={['min-w-[5ch] text-end', link.clicks > 0 && 'font-medium text-foreground']}
									aria-label={m.links_clicks_in_window({ count: formatClicks(link.clicks) })}
									role="img">{formatClicks(link.clicks)}</span
								>
							{/snippet}
							{#snippet menu()}
								<OverflowMenu label={m.common_actions_for({ name: shortLabel(link) })}>
									{#snippet items()}
										<ObjectMenuEntries
											kind="dropdown"
											entries={linkMenuEntries(link, {
												canEdit,
												busy: changing === link.id,
												onEdit: () => edit(link),
												onQR: () => {
													qrLink = link;
													qrOpen = true;
												},
												onStatus: (status) => void setStatus(link, status)
											})}
										/>
									{/snippet}
								</OverflowMenu>
							{/snippet}
						</ItemRow>
					{/each}
				</ItemList>
			{:else}
				<div data-testid="link-library" aria-busy={query.isPlaceholderData}>
					{#if applied || offset}
						<EmptyState themeIconRole="search" title={m.links_no_matches()} />
					{:else if view === 'post'}
						<EmptyState
							themeIconRole="link"
							title={m.links_library_post_empty()}
							description={m.links_library_post_empty_body()}
						/>
					{:else}
						<EmptyState
							themeIconRole="link"
							title={m.links_library_standalone_empty()}
							description={m.links_library_standalone_empty_body()}
						/>
					{/if}
				</div>
			{/if}
			{#if library.limit > 0}
				<p class="mt-4 text-xs text-muted-foreground tabular-nums">
					{m.links_usage({
						used: formatClicks(library.used),
						limit: formatClicks(library.limit)
					})}
				</p>
			{/if}
			{#if library.total > PAGE_SIZE || offset > 0}
				<nav class="mt-4 flex items-center justify-between gap-3" aria-label={m.links_pages()}>
					<Button
						variant="outline"
						size="sm"
						disabled={offset === 0}
						onclick={() => show(applied, Math.max(0, offset - PAGE_SIZE))}
						>{m.common_previous()}</Button
					>
					<p class="text-sm text-muted-foreground tabular-nums">
						{m.links_page_range({
							from: formatClicks(library.links.length ? offset + 1 : 0),
							to: formatClicks(offset + library.links.length),
							total: formatClicks(library.total)
						})}
					</p>
					<Button
						variant="outline"
						size="sm"
						disabled={offset + library.links.length >= library.total}
						onclick={() => show(applied, offset + PAGE_SIZE)}>{m.common_next()}</Button
					>
				</nav>
			{/if}
		{:else if !hasDomain}
			<EmptyState
				themeIconRole="link"
				size="lg"
				title={m.links_connect_domain()}
				description={!library.cname
					? m.links_domain_unavailable()
					: library.can_administer
						? m.links_connect_domain_body()
						: m.links_domain_admin_only()}
				actionLabel={library.can_administer && library.cname
					? m.settings_sso_add_domain()
					: undefined}
				onAction={() => (domainsOpen = true)}
			>
				{#snippet picture()}<EmptyPicture of="links" />{/snippet}
			</EmptyState>
		{:else}
			<EmptyState
				themeIconRole="link"
				size="lg"
				title={m.links_empty()}
				description={m.links_empty_body()}
				actionLabel={canEdit ? m.links_new() : undefined}
				onAction={() => edit()}
			>
				{#snippet picture()}<EmptyPicture of="links" />{/snippet}
			</EmptyState>
		{/if}
	{/if}
</PageContainer>

{#if library}
	<LinkEditor
		bind:open={editorOpen}
		{workspaceId}
		{library}
		link={editing}
		onsaved={(link, created) => {
			if (created) showStandalone();
			showToast(created ? m.links_created() : m.links_saved(), 'success', {
				description: shortLabel(link),
				actionLabel: created ? m.common_copy_link() : undefined,
				onAction: () => void copyShortLink(link)
			});
		}}
		onmanagedomains={() => (domainsOpen = true)}
	/>
	<LinkQRDialog bind:open={qrOpen} {workspaceId} link={qrLink} />
	<LinkDomainsDialog bind:open={domainsOpen} {workspaceId} {library} />
	<LinkImportDialog bind:open={importOpen} {workspaceId} {library} />
{/if}
