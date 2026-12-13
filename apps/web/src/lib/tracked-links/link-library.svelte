<script lang="ts">
	import { page } from '$app/state';
	import { replaceState } from '$app/navigation';
	import { createQuery, keepPreviousData } from '@tanstack/svelte-query';
	import { downloadBlob } from '@openpost/editor-shared/download-blob';
	import { Badge } from '@openpost/ui/components/badge';
	import { Button } from '@openpost/ui/components/button';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { appBranding } from '#lib/app-branding.svelte.ts';
	import { resolveAppPath } from '#lib/app-path.ts';
	import CopyButton from '#lib/components/copy-button.svelte';
	import EmptyState from '#lib/components/empty-state.svelte';
	import InlineNotice from '#lib/components/inline-notice.svelte';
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
	import LinkEditorDialog from './link-editor-dialog.svelte';
	import LinkImportDialog from './link-import-dialog.svelte';
	import LinkQRDialog from './link-qr-dialog.svelte';
	import LinksNavigation from './links-navigation.svelte';
	import { destinationLabel } from './utm.ts';

	let { workspaceId }: { workspaceId: string } = $props();

	const PAGE_SIZE = 50;
	let search = $state(page.url.searchParams.get('q') ?? '');
	let applied = $state(page.url.searchParams.get('q') ?? '');
	let offset = $state(Math.max(0, Number(page.url.searchParams.get('offset')) || 0));
	let editorOpen = $state(false);
	let editing = $state.raw<TrackedLink>();
	let qrOpen = $state(false);
	let qrLink = $state.raw<TrackedLink>();
	// Workspace settings link straight to domain setup.
	let domainsOpen = $state(page.url.searchParams.has('domains'));
	let importOpen = $state(false);
	let changing = $state('');
	let exporting = $state(false);
	let searchTimer: ReturnType<typeof setTimeout> | undefined;
	onDestroy(() => clearTimeout(searchTimer));

	const canEdit = $derived(workspaceCtx.currentWorkspace?.can_edit ?? false);
	const query = createQuery(() => ({
		...linkLibraryQuery(workspaceId, { q: applied, limit: PAGE_SIZE, offset }),
		placeholderData: keepPreviousData
	}));
	const library = $derived(query.data);
	const hasDomain = $derived(domainChoices(library).length > 0);
	const initialLoading = $derived(Boolean(workspaceId) && query.isPending);

	/** Back from a link restores the same search and page. */
	function show(nextSearch: string, nextOffset: number) {
		applied = nextSearch;
		offset = nextOffset;
		const params = new URLSearchParams();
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
			for (;;) {
				const next = await getLibrary(workspaceId, { q, limit: 200, offset: links.length });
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
				run: () => (importOpen = true)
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
	title={m.common_analytics()}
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
				<Button intent="primary" onclick={() => edit()}>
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
		{#if library.links.length || applied || offset}
			<div class="mb-2 flex flex-wrap items-center gap-x-4 gap-y-2">
				<ListSearch
					class="min-w-0 flex-1 basis-64"
					label={m.links_search()}
					bind:value={search}
					onclear={() => {
						search = '';
						show('', 0);
					}}
					clearLabel={m.posts_clear_search()}
				/>
				{#if library.limit > 0}
					<p class="text-sm text-muted-foreground tabular-nums">
						{m.links_usage({
							used: formatClicks(library.used),
							limit: formatClicks(library.limit)
						})}
					</p>
				{/if}
			</div>
			<p class="flex justify-end py-2 text-xs text-muted-foreground" aria-hidden="true">
				{m.links_clicks_window()}
			</p>
			<ul class="divide-y border-y" aria-busy={query.isPlaceholderData} data-testid="link-library">
				{#each library.links as link (link.id)}
					{@const stateLabel = linkStateLabel(link)}
					<li class="flex items-center gap-2 py-2.5 sm:gap-3">
						<a
							class="flex min-w-0 flex-1 items-center gap-3 rounded-sm focus-visible:ring-2 focus-visible:ring-ring"
							href={resolveAppPath(`/analytics/links/${link.id}`)}
						>
							<span class="min-w-0 flex-1">
								<span class="flex min-w-0 items-center gap-2">
									<span class="truncate text-sm font-medium"
										><bdi>{link.title || shortLabel(link)}</bdi></span
									>
									{#if stateLabel}<Badge>{stateLabel}</Badge>{/if}
								</span>
								<span class="mt-0.5 block truncate text-xs text-muted-foreground">
									<bdi>{link.title ? shortLabel(link) : destinationLabel(link.destination)}</bdi>
									{#if link.campaign}· <bdi>{link.campaign}</bdi>{/if}
									{#if link.tags.length}
										<span class="hidden sm:inline">· <bdi>{link.tags.join(', ')}</bdi></span>
									{/if}
								</span>
							</span>
							<span
								class="shrink-0 text-sm font-medium tabular-nums"
								aria-label={m.links_clicks_in_window({ count: formatClicks(link.clicks) })}
								>{formatClicks(link.clicks)}</span
							>
						</a>
						<div class="hidden shrink-0 sm:block">
							<CopyButton
								value={link.short_url}
								scopeKey={link.id}
								errorMessage={m.interaction_copy_failed()}
								variant="outline"
								size="sm"
							/>
						</div>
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
					</li>
				{:else}
					<li class="py-10 text-center text-sm text-muted-foreground">{m.links_no_matches()}</li>
				{/each}
			</ul>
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
			/>
		{:else}
			<EmptyState
				themeIconRole="link"
				title={m.links_empty()}
				description={m.links_empty_body()}
				actionLabel={canEdit ? m.links_new() : undefined}
				onAction={() => edit()}
			/>
		{/if}
	{/if}
</PageContainer>

{#if library}
	<LinkEditorDialog
		bind:open={editorOpen}
		{workspaceId}
		{library}
		link={editing}
		onsaved={(link, created) =>
			showToast(created ? m.links_created() : m.links_saved(), 'success', {
				description: shortLabel(link),
				actionLabel: created ? m.common_copy_link() : undefined,
				onAction: () => void copyShortLink(link)
			})}
		onmanagedomains={() => (domainsOpen = true)}
	/>
	<LinkQRDialog bind:open={qrOpen} {workspaceId} link={qrLink} />
	<LinkDomainsDialog bind:open={domainsOpen} {workspaceId} {library} />
	<LinkImportDialog bind:open={importOpen} {workspaceId} {library} />
{/if}
