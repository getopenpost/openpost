<script lang="ts">
	import { getLocaleTag } from '#lib/i18n.ts';
	import { page } from '$app/state';
	import { createQuery, keepPreviousData } from '@tanstack/svelte-query';
	import { Badge } from '@openpost/ui/components/badge';
	import { Button } from '@openpost/ui/components/button';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { appBranding } from '#lib/app-branding.svelte.ts';
	import { resolveAppPath } from '#lib/app-path.ts';
	import CopyButton from '#lib/components/copy-button.svelte';
	import EmptyState from '#lib/components/empty-state.svelte';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import ObjectMenuEntries from '#lib/components/object-menu-entries.svelte';
	import OverflowMenu from '#lib/components/overflow-menu.svelte';
	import PageContainer from '#lib/components/page-container.svelte';
	import PlatformIcon from '#lib/components/platform-icon.svelte';
	import SectionHeading from '#lib/components/section-heading.svelte';
	import { errorStatus, toUserMessage } from '#lib/errors.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import { showToast } from '#lib/toast.ts';
	import ClickReport from './click-report.svelte';
	import { linkReportQuery, type TrackedLink } from '#lib/query/tracked-links.ts';
	import { currentDestination, formatMoment, linkNotes, shortLabel } from './format.ts';
	import { changeLinkStatus, linkMenuEntries } from './link-actions.ts';
	import LinkEditor from './link-editor.svelte';
	import LinkQRDialog from './link-qr-dialog.svelte';
	import type { ReportDays } from './report-labels.ts';
	import SiteIcon from './site-icon.svelte';

	let { workspaceId, linkId }: { workspaceId: string; linkId: string } = $props();

	let days = $state<ReportDays>(30);
	let editorOpen = $state(false);
	let qrOpen = $state(false);
	let changing = $state(false);

	const query = createQuery(() => ({
		...linkReportQuery(workspaceId, { link_id: linkId, days }),
		placeholderData: keepPreviousData
	}));
	const report = $derived(query.data);
	const link = $derived(report?.links.find((item) => item.id === linkId));
	const canEdit = $derived(workspaceCtx.currentWorkspace?.can_edit ?? false);
	// One post can place the same link on several accounts; list the post once.
	const posts = $derived.by(() => {
		const byPost = new Map<
			string,
			{ id: string; title: string; publishedAt: string; platforms: string[] }
		>();
		for (const placement of report?.placements ?? []) {
			const post = byPost.get(placement.publication_id) ?? {
				id: placement.publication_id,
				title: placement.title,
				publishedAt: placement.published_at,
				platforms: []
			};
			if (!post.platforms.includes(placement.platform)) post.platforms.push(placement.platform);
			byPost.set(placement.publication_id, post);
		}
		return [...byPost.values()];
	});
	const fromPost = $derived(page.url.searchParams.get('post') ?? '');
	const title = $derived(link ? link.title || shortLabel(link) : m.links_report_title());
	const percent = $derived(
		new Intl.NumberFormat(getLocaleTag(), { style: 'percent', maximumFractionDigits: 1 })
	);
	function trafficShare(weight: number, targets: { weight: number }[]) {
		return percent.format(weight / targets.reduce((sum, target) => sum + target.weight, 0));
	}
	const details = $derived(
		link
			? [
					{ label: m.workflows_utm_campaign(), value: link.campaign },
					{ label: m.common_tags(), value: link.tags.join(', ') },
					{
						label: m.settings_expires(),
						value: link.expires_at ? formatMoment(link.expires_at) : ''
					},
					{
						label: m.links_next_destination(),
						value:
							link.next_destination && link.switch_at
								? `${link.next_destination} · ${formatMoment(link.switch_at)}`
								: ''
					},
					...(link.targets ?? []).map((target, index, targets) => ({
						label: m.links_split_url({ number: index + 1 }),
						value: `${target.url} · ${trafficShare(target.weight, targets)}`
					}))
				].filter((item) => item.value)
			: []
	);

	async function setStatus(current: TrackedLink, status: TrackedLink['status']) {
		if (changing) return;
		changing = true;
		await changeLinkStatus(workspaceId, current, status);
		changing = false;
	}
</script>

<svelte:head>
	<title>{title} · {appBranding.profile.display_name}</title>
</svelte:head>

<PageContainer
	{title}
	loading={Boolean(workspaceId) && query.isPending}
	headerActionLayout="inline"
	width="wide"
>
	{#snippet actions()}
		{#if link}
			<CopyButton
				value={link.short_url}
				scopeKey={link.id}
				label={m.common_copy_link()}
				errorMessage={m.interaction_copy_failed()}
				variant="outline"
			/>
			<OverflowMenu label={m.common_actions_for({ name: shortLabel(link) })}>
				{#snippet items()}
					<ObjectMenuEntries
						kind="dropdown"
						entries={linkMenuEntries(link, {
							canEdit,
							busy: changing,
							onEdit: () => (editorOpen = true),
							onQR: () => (qrOpen = true),
							onStatus: (status) => void setStatus(link, status)
						})}
					/>
				{/snippet}
			</OverflowMenu>
		{/if}
	{/snippet}
	{#snippet navigation()}
		<div class="flex flex-wrap items-center gap-x-3 gap-y-1">
			<Button
				variant="ghost"
				size="sm"
				class="-ms-2 gap-1.5"
				href={resolveAppPath(
					fromPost ? `/publications/${encodeURIComponent(fromPost)}` : '/analytics/links'
				)}
			>
				<ThemeIcon role="arrow-left" class="size-4" />
				{fromPost ? m.common_post() : m.compose_ai_context_links()}
			</Button>
			{#if link}
				<div class="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-sm">
					<SiteIcon {link} size="sm" />
					{#if link.title}
						<p class="flex flex-wrap items-center gap-2 font-medium break-all">
							<bdi>{shortLabel(link)}</bdi>
						</p>
						<ThemeIcon role="arrow-right" class="size-3.5 text-muted-foreground" />
					{/if}
					<div class="flex min-w-0 flex-1 basis-48 items-center gap-2">
						<a
							class="min-w-0 truncate text-muted-foreground underline-offset-4 hover:underline"
							href={currentDestination(link)}
							target="_blank"
							rel="noopener noreferrer"><bdi>{currentDestination(link)}</bdi></a
						>
						{#each linkNotes(link) as note (note)}<Badge class="shrink-0">{note}</Badge>{/each}
					</div>
				</div>{/if}
		</div>
	{/snippet}

	{#if !report && errorStatus(query.error) !== 404}
		<InlineNotice tone="error" message={toUserMessage(query.error, m.links_report_failed())}>
			{#snippet actions()}
				<Button size="sm" variant="outline" onclick={() => void query.refetch()}
					>{m.common_retry()}</Button
				>
			{/snippet}
		</InlineNotice>
	{:else if !report || !link}
		<EmptyState
			themeIconRole="link"
			title={m.links_not_found()}
			actionLabel={m.compose_ai_context_links()}
			actionHref={resolveAppPath('/analytics/links')}
		/>
	{:else}
		<div class="space-y-5">
			<ClickReport
				{report}
				{days}
				ondays={(value) => (days = value)}
				error={query.isError ? query.error : undefined}
				onretry={() => void query.refetch()}
				filename={link.slug || 'link'}
			/>

			{#if posts.length}
				<section aria-labelledby="link-used-in">
					<SectionHeading id="link-used-in" class="mb-2">{m.links_used_in()}</SectionHeading>
					<ul class="divide-y border-y">
						{#each posts as post (post.id)}
							<li>
								<a
									class="flex min-h-14 items-center gap-3 py-2 hover:bg-muted/40 focus-visible:ring-2 focus-visible:ring-ring"
									href={resolveAppPath(`/publications/${encodeURIComponent(post.id)}`)}
								>
									<span class="min-w-0 flex-1">
										<span class="block truncate text-sm font-medium"
											><bdi>{post.title || m.common_untitled_post()}</bdi></span
										>
										<span class="block text-xs text-muted-foreground"
											>{formatMoment(post.publishedAt)}</span
										>
									</span>
									<span class="flex shrink-0 gap-1.5">
										{#each post.platforms as platform (platform)}
											<PlatformIcon {platform} class="size-4" />
										{/each}
									</span>
									<ThemeIcon role="chevron-right" class="size-4 shrink-0 text-muted-foreground" />
								</a>
							</li>
						{/each}
					</ul>
				</section>
			{/if}

			{#if report.versions && report.versions.length > 1}
				<details class="border-y text-sm">
					<summary class="cursor-pointer py-3 font-medium">{m.common_version_history()}</summary>
					<ol class="divide-y">
						{#each report.versions as version (version.revision)}
							<li class="space-y-1 py-3">
								<p class="text-xs text-muted-foreground">
									v{version.revision} · {formatMoment(version.changed_at)}
									{#if version.status === 'paused'}
										· {m.workflows_paused()}{:else if version.status === 'archived'}
										· {m.engagement_archived()}{/if}
								</p>
								{#if version.targets?.length}
									{#each version.targets as target (target.url)}
										<p class="break-all">
											<bdi>{target.url}</bdi> · {trafficShare(target.weight, version.targets)}
										</p>
									{/each}
								{:else}
									<p class="break-all"><bdi>{version.destination}</bdi></p>
								{/if}
								{#if version.next_destination && version.switch_at}
									<p class="break-all">
										{formatMoment(version.switch_at)} · <bdi>{version.next_destination}</bdi>
									</p>
								{/if}
							</li>
						{/each}
					</ol>
				</details>
			{/if}

			{#if details.length}
				<dl class="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-2">
					{#each details as item (item.label)}
						<div class="min-w-0">
							<dt class="text-muted-foreground">{item.label}</dt>
							<dd class="break-words"><bdi>{item.value}</bdi></dd>
						</div>
					{/each}
				</dl>
			{/if}
		</div>
	{/if}
</PageContainer>

{#if link}
	<LinkEditor
		bind:open={editorOpen}
		{workspaceId}
		{link}
		onsaved={() => showToast(m.links_saved(), 'success')}
	/>
	<LinkQRDialog bind:open={qrOpen} {workspaceId} {link} />
{/if}
