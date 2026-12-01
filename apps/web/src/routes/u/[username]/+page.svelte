<script lang="ts">
	import { appBranding } from '#lib/app-branding.svelte.ts';
	import { readQueryErrorMessage } from '#lib/query/error-message.ts';
	import { page } from '$app/state';
	import { resolve } from '$app/paths';
	import type { Attachment } from 'svelte/attachments';
	import { ArrowRight } from '@lucide/svelte';
	import Logo from '#lib/components/Logo.svelte';
	import PlatformIcon from '#lib/components/platform-icon.svelte';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import PageLoading from '#lib/components/page-loading.svelte';
	import { Button } from '#lib/components/ui/button/index.ts';
	import * as Tooltip from '#lib/components/ui/tooltip/index.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { getPlatformName } from '#lib/utils.ts';
	import { createQuery } from '@tanstack/svelte-query';
	import {
		authConfigurationQueryOptions,
		OpenPostQueryError,
		publicProfileQueryOptions,
		type PublicProfile
	} from '@openpost/query-catalog';
	import { authQueryAPI } from '#lib/query/auth.ts';
	import { publicProfileQueryAPI } from '#lib/query/public-profiles.ts';
	import { auth } from '#lib/stores/auth.ts';
	import { getLocaleTag } from '#lib/i18n.ts';

	type ActivityCell = NonNullable<PublicProfile['activity']>[number] | null;

	const username = $derived(page.params.username ?? '');
	const authConfigurationQuery = createQuery(() => authConfigurationQueryOptions(authQueryAPI));
	const profileQuery = createQuery(() =>
		publicProfileQueryOptions(publicProfileQueryAPI, username)
	);
	const profile = $derived(profileQuery.data ?? null);
	const loadState = $derived.by<'loading' | 'ready' | 'disabled' | 'not-found' | 'error'>(() => {
		if (authConfigurationQuery.isPending && !authConfigurationQuery.data) return 'loading';
		if (authConfigurationQuery.data?.public_profiles_enabled === false) return 'disabled';
		if (authConfigurationQuery.isError && !authConfigurationQuery.data) return 'error';
		if (profileQuery.error instanceof OpenPostQueryError) {
			if (profileQuery.error.status === 403) return 'disabled';
			if (profileQuery.error.status === 404) return 'not-found';
		}
		if (profile) return 'ready';
		if (profileQuery.isPending) return 'loading';
		if (profileQuery.isError) return 'error';
		return 'loading';
	});
	const backgroundError = $derived(
		loadState === 'ready'
			? (readQueryErrorMessage(authConfigurationQuery.error) ??
					readQueryErrorMessage(profileQuery.error) ??
					'')
			: loadState === 'disabled' && authConfigurationQuery.data?.public_profiles_enabled === false
				? (readQueryErrorMessage(authConfigurationQuery.error) ?? '')
				: ''
	);
	const profileName = $derived(profile?.display_name || profile?.username || 'OpenPost');
	const title = $derived(
		profile ? `${profileName} (@${profile.username})` : m.public_profile_page_title()
	);
	let activityTipOpen = $state(false);
	let hoveredDay = $state.raw<{ cell: HTMLElement; label: string } | null>(null);
	function trackActivityDay(event: PointerEvent) {
		const cell = event.target instanceof HTMLElement ? event.target : null;
		const label = cell?.dataset.activityLabel;
		hoveredDay = cell && label ? { cell, label } : null;
	}
	const activityCells = $derived.by<ActivityCell[]>(() => {
		const days = profile?.activity ?? [];
		if (days.length === 0) return [];
		const padding = new Date(`${days[0].date}T00:00:00Z`).getUTCDay();
		return [...Array<ActivityCell>(padding).fill(null), ...days];
	});
	const monthLabels = $derived.by(() => {
		const days = profile?.activity ?? [];
		if (days.length === 0) return [];
		const padding = new Date(`${days[0].date}T00:00:00Z`).getUTCDay();
		const labels: Array<{ label: string; column: number }> = [];
		let previousMonth = -1;
		for (let index = 0; index < days.length; index += 1) {
			const date = new Date(`${days[index].date}T00:00:00Z`);
			if (date.getUTCMonth() === previousMonth) continue;
			previousMonth = date.getUTCMonth();
			labels.push({
				label: new Intl.DateTimeFormat(getLocaleTag(), {
					month: 'short',
					timeZone: 'UTC'
				}).format(date),
				column: Math.floor((padding + index) / 7) + 1
			});
		}
		return labels;
	});
	const topPlatforms = $derived(profile?.top_platforms ?? []);
	const topWorkspaces = $derived(profile?.top_workspaces ?? []);
	const visibleFields = $derived(profile?.visible_fields ?? []);
	const hasPublishingStats = $derived.by(() => {
		const lifetime = profile?.lifetime_posts ?? 0;
		const peak = profile?.peak_posts ?? 0;
		const activeDays = profile?.active_days ?? 0;
		const currentStreak = profile?.current_streak ?? 0;
		const longestStreak = profile?.longest_streak ?? 0;
		return lifetime > 0 || peak > 0 || activeDays > 0 || currentStreak > 0 || longestStreak > 0;
	});
	const showsActivity = $derived(visibleFields.includes('activity') && hasPublishingStats);
	const showsPlatforms = $derived(visibleFields.includes('platforms'));
	const showsWorkspaces = $derived(visibleFields.includes('workspaces'));
	const initials = $derived.by(() => {
		const source = profile?.display_name || profile?.username || 'OP';
		return source
			.split(/[\s._-]+/)
			.filter(Boolean)
			.slice(0, 2)
			.map((part) => part[0]?.toUpperCase())
			.join('');
	});
	// The newest dates sit at the inline end. In RTL documents scrollLeft runs
	// from 0 down to negative values, so measure distance from the end instead.
	const showRecentActivity: Attachment<HTMLElement> = (node) => {
		let followsRecent = true;
		const rtl = () => getComputedStyle(node).direction === 'rtl';
		const scrollEnd = () => Math.max(0, node.scrollWidth - node.clientWidth);
		let knownScrollEnd = scrollEnd();
		const revealRecent = () => {
			knownScrollEnd = scrollEnd();
			if (followsRecent) node.scrollLeft = rtl() ? -knownScrollEnd : knownScrollEnd;
		};
		const trackScroll = () => {
			// Resize can clamp scrolling before its observer runs. That is not a request for older dates.
			if (scrollEnd() !== knownScrollEnd) return;
			followsRecent = knownScrollEnd - Math.abs(node.scrollLeft) <= 1;
		};
		const frame = requestAnimationFrame(revealRecent);
		const observer = new ResizeObserver(revealRecent);
		observer.observe(node);
		node.addEventListener('scroll', trackScroll, { passive: true });
		return () => {
			cancelAnimationFrame(frame);
			observer.disconnect();
			node.removeEventListener('scroll', trackScroll);
		};
	};

	let avatarFailed = $state(false);

	function formatNumber(value: number): string {
		return new Intl.NumberFormat(getLocaleTag(), {
			notation: value >= 10_000 ? 'compact' : 'standard'
		}).format(value);
	}

	function postsLabel(count: number): string {
		return count === 1
			? m.public_profile_posts_one()
			: m.public_profile_posts_many({ count: formatNumber(count) });
	}

	function daysLabel(count: number): string {
		return count === 1
			? m.public_profile_days_one()
			: m.public_profile_days_many({ count: formatNumber(count) });
	}

	function formatJoined(value: string): string {
		return m.public_profile_joined({
			date: new Intl.DateTimeFormat(getLocaleTag(), { month: 'long', year: 'numeric' }).format(
				new Date(value)
			)
		});
	}

	function formatDay(value: string): string {
		return new Intl.DateTimeFormat(getLocaleTag(), { dateStyle: 'medium', timeZone: 'UTC' }).format(
			new Date(`${value}T00:00:00Z`)
		);
	}

	function formatPlan(planID: string): string {
		return planID
			.split('-')
			.filter(Boolean)
			.map((part) => part[0]?.toUpperCase() + part.slice(1))
			.join(' ');
	}
</script>

<svelte:head>
	<title>{title} - {appBranding.profile.display_name}</title>
	<meta
		name="description"
		content={profile ? m.public_profile_meta_named({ name: profileName }) : m.public_profile_meta()}
	/>
	<meta name="robots" content={profile ? 'index, follow' : 'noindex'} />
</svelte:head>

<div class="profile-canvas min-h-screen bg-background text-foreground">
	<header class="border-b border-border/70">
		<div class="profile-shell flex min-h-14 items-center justify-between gap-4">
			<a
				href={resolve('/' as const)}
				class="focus-ring inline-flex min-h-11 items-center gap-2 rounded-md"
			>
				<Logo width={34} height={27} decorative />
				<span class="font-brand text-sm leading-none font-semibold tracking-[-0.02em]"
					>OpenPost</span
				>
			</a>
			{#if $auth.isAuthenticated}
				<Button href={`${resolve('/settings' as const)}?tab=profile`} variant="outline" size="sm">
					{m.settings_profile()}
					<ArrowRight data-icon="inline-end" class="rtl:-scale-x-100" />
				</Button>
			{:else if !$auth.isLoading}
				<Button href={resolve('/register' as const)} variant="outline" size="sm">
					{m.public_profile_create()}
					<ArrowRight data-icon="inline-end" class="rtl:-scale-x-100" />
				</Button>
			{/if}
		</div>
	</header>

	<main class="profile-shell py-6 sm:py-8">
		{#if loadState === 'loading'}
			<div class="min-h-[55dvh] py-4">
				<PageLoading layout="public-profile" label={m.common_loading()} items={4} />
			</div>
		{:else if loadState === 'disabled'}
			{#if backgroundError}
				<InlineNotice tone="warning" message={backgroundError} class="mb-6">
					{#snippet actions()}
						<Button
							variant="outline"
							size="sm"
							onclick={() => void authConfigurationQuery.refetch()}
						>
							{m.common_retry()}
						</Button>
					{/snippet}
				</InlineNotice>
			{/if}
			<div class="mx-auto grid min-h-[55dvh] max-w-xl place-items-center text-center">
				<div>
					<p class="text-sm font-medium text-primary">
						{m.public_profile_disabled_title()}
					</p>
					<h1 data-theme-type="title" data-app-title class="mt-4 text-balance">
						{m.public_profile_disabled_body()}
					</h1>
				</div>
			</div>
		{:else if loadState === 'not-found'}
			<div class="mx-auto grid min-h-[55dvh] max-w-xl place-items-center text-center">
				<div>
					<p class="text-sm font-medium text-primary">
						{m.public_profile_unavailable_title()}
					</p>
					<h1 data-theme-type="title" data-app-title class="mt-4 text-balance">
						{m.public_profile_unavailable_body()}
					</h1>
					<Button href={resolve('/' as const)} class="mt-8">{m.public_profile_visit()}</Button>
				</div>
			</div>
		{:else if loadState === 'error'}
			<div class="mx-auto grid min-h-[55dvh] max-w-xl place-items-center text-center">
				<div>
					<p class="text-sm font-medium text-primary">
						{m.public_profile_error_title()}
					</p>
					<h1 data-theme-type="title" data-app-title class="mt-4 text-balance">
						{m.public_profile_error_body()}
					</h1>
					<Button
						class="mt-8"
						onclick={() =>
							void Promise.all([authConfigurationQuery.refetch(), profileQuery.refetch()])}
						>{m.common_retry()}</Button
					>
				</div>
			</div>
		{:else if profile}
			{#if backgroundError}
				<InlineNotice tone="warning" message={backgroundError} class="mb-6">
					{#snippet actions()}
						<Button
							variant="outline"
							size="sm"
							onclick={() =>
								void Promise.all([authConfigurationQuery.refetch(), profileQuery.refetch()])}
						>
							{m.common_retry()}
						</Button>
					{/snippet}
				</InlineNotice>
			{/if}
			<section class="profile-intro text-center" aria-labelledby="profile-name">
				<div class="mx-auto size-20 overflow-hidden rounded-2xl border bg-muted">
					{#if profile.avatar_url && !avatarFailed}
						<img
							src={profile.avatar_url}
							alt=""
							class="size-full object-cover"
							onerror={() => (avatarFailed = true)}
						/>
					{:else}
						<div
							class="grid size-full place-items-center text-2xl font-semibold text-muted-foreground"
						>
							{initials}
						</div>
					{/if}
				</div>
				<h1 id="profile-name" data-theme-type="title" data-app-title class="mt-4">
					{profileName}
				</h1>
				<div class="mt-2 flex items-center justify-center gap-2 text-sm text-muted-foreground">
					<bdi>@{profile.username}</bdi>
					{#if profile.plan_id}
						<span aria-hidden="true">·</span>
						<span class="profile-plan">{formatPlan(profile.plan_id)}</span>
					{/if}
				</div>
			</section>

			{#if showsActivity}
				<section
					class="mt-6 overflow-hidden rounded-xl border"
					aria-label={m.public_profile_stats_label()}
				>
					<dl class="profile-stats grid grid-cols-2 sm:grid-cols-5">
						<div>
							<dt>{m.public_profile_lifetime_posts()}</dt>
							<dd>{formatNumber(profile.lifetime_posts ?? 0)}</dd>
						</div>
						<div>
							<dt>{m.public_profile_peak_posts()}</dt>
							<dd>{postsLabel(profile.peak_posts ?? 0)}</dd>
						</div>
						<div>
							<dt>{m.public_profile_active_days()}</dt>
							<dd>{formatNumber(profile.active_days ?? 0)}</dd>
						</div>
						<div>
							<dt>{m.public_profile_current_streak()}</dt>
							<dd>{daysLabel(profile.current_streak ?? 0)}</dd>
						</div>
						<div>
							<dt>{m.public_profile_longest_streak()}</dt>
							<dd>{daysLabel(profile.longest_streak ?? 0)}</dd>
						</div>
					</dl>
				</section>

				<section class="mt-8" aria-labelledby="activity-title">
					<div class="flex items-center justify-between gap-4">
						<h2 id="activity-title" class="text-lg font-semibold tracking-[-0.02em]">
							{m.public_profile_activity()}
						</h2>
						{#if profile.joined_at}
							<p class="text-xs text-muted-foreground">{formatJoined(profile.joined_at)}</p>
						{/if}
					</div>
					<p class="sr-only">{m.public_profile_activity_hint()}</p>
					<!-- svelte-ignore a11y_no_noninteractive_tabindex (Keyboard users need this scroll region to reach older activity dates.) -->
					<div
						class="activity-scroll focus-ring mt-4 overflow-x-auto rounded-sm pb-2"
						role="region"
						aria-labelledby="activity-title"
						tabindex="0"
						{@attach showRecentActivity}
					>
						<div class="activity-field">
							<div class="activity-months" aria-hidden="true">
								{#each monthLabels as month (`${month.label}-${month.column}`)}
									<span style:grid-column={month.column}>{month.label}</span>
								{/each}
							</div>
							<!-- One tooltip follows the hovered day, instead of one per cell. -->
							<Tooltip.Root
								bind:open={
									() => activityTipOpen && !!hoveredDay, (value) => (activityTipOpen = value)
								}
							>
								<Tooltip.Trigger>
									{#snippet child({ props })}
										<div
											{...props}
											tabindex={undefined}
											class="activity-grid"
											role="img"
											aria-label={m.public_profile_activity_summary({
												count: formatNumber(profile.active_days ?? 0)
											})}
											onpointerover={trackActivityDay}
											onpointerleave={() => (hoveredDay = null)}
										>
											{#each activityCells as day, index (`${day?.date ?? 'pad'}-${index}`)}
												<i
													aria-hidden="true"
													class:pad={!day}
													class:level-1={day?.level === 1}
													class:level-2={day?.level === 2}
													class:level-3={day?.level === 3}
													class:level-4={day?.level === 4}
													style:--cell-delay={`${Math.min(index, 90) * 7}ms`}
													data-activity-label={day
														? `${formatDay(day.date)}: ${postsLabel(day.count)}`
														: undefined}
												></i>
											{/each}
										</div>
									{/snippet}
								</Tooltip.Trigger>
								<Tooltip.Content side="top" customAnchor={hoveredDay?.cell ?? null}
									>{hoveredDay?.label}</Tooltip.Content
								>
							</Tooltip.Root>
						</div>
					</div>
				</section>
			{:else if profile.joined_at}
				<p class="mt-6 text-center text-sm text-muted-foreground">
					{formatJoined(profile.joined_at)}
				</p>
			{/if}

			{#if showsPlatforms || showsWorkspaces}
				<section
					class="mt-8 grid gap-8 border-t pt-6 md:grid-cols-2"
					aria-label={m.public_profile_insights_label()}
				>
					{#if showsPlatforms}
						<div>
							<h2 class="text-base font-semibold">{m.public_profile_top_platforms()}</h2>
							{#if topPlatforms.length}
								<ul class="mt-2">
									{#each topPlatforms as platform (platform.key)}
										<li class="rank-row">
											<span class="flex min-w-0 items-center gap-3 font-medium">
												<PlatformIcon platform={platform.key} class="size-5" />
												<span class="truncate">{getPlatformName(platform.key)}</span>
											</span>
											<span class="text-sm text-muted-foreground">{postsLabel(platform.count)}</span
											>
										</li>
									{/each}
								</ul>
							{:else}
								<p class="mt-5 text-sm text-muted-foreground">
									{m.public_profile_no_platforms()}
								</p>
							{/if}
						</div>
					{/if}
					{#if showsWorkspaces}
						<div>
							<h2 class="text-base font-semibold">{m.public_profile_top_workspaces()}</h2>
							{#if topWorkspaces.length}
								<ul class="mt-2">
									{#each topWorkspaces as workspace (workspace.key)}
										<li class="rank-row">
											<span class="min-w-0 truncate font-medium" dir="auto">{workspace.name}</span>
											<span class="text-sm text-muted-foreground"
												>{postsLabel(workspace.count)}</span
											>
										</li>
									{/each}
								</ul>
							{:else}
								<p class="mt-5 text-sm text-muted-foreground">{m.public_profile_no_workspaces()}</p>
							{/if}
						</div>
					{/if}
				</section>
			{/if}
		{/if}
	</main>
</div>

<style>
	.profile-shell {
		width: min(100% - 2rem, 60rem);
		margin-inline: auto;
	}

	.profile-canvas {
		--activity-0: color-mix(in oklch, var(--muted) 62%, var(--background));
		--activity-1: color-mix(in oklch, var(--primary) 25%, var(--background));
		--activity-2: color-mix(in oklch, var(--primary) 50%, var(--background));
		--activity-3: color-mix(in oklch, var(--primary) 75%, var(--background));
		--activity-4: var(--primary);
	}

	.profile-stats > div {
		display: flex;
		min-height: 4.5rem;
		flex-direction: column-reverse;
		justify-content: center;
		gap: 0.35rem;
		padding: 1rem;
		text-align: center;
	}

	.profile-stats > div + div {
		border-inline-start: 1px solid var(--border);
	}

	.profile-stats dt {
		font-size: 0.82rem;
		color: var(--muted-foreground);
	}

	.profile-stats dd {
		font-size: clamp(1rem, 2vw, 1.2rem);
		font-variant-numeric: tabular-nums;
		font-weight: 550;
		letter-spacing: -0.02em;
	}

	.activity-field {
		width: 100%;
		min-width: 48rem;
	}

	.activity-months,
	.activity-grid {
		display: grid;
		grid-auto-columns: minmax(0.72rem, 1fr);
		column-gap: 0.25rem;
	}

	.activity-months {
		height: 1.5rem;
		font-size: 0.72rem;
		color: var(--muted-foreground);
	}

	.activity-months span {
		white-space: nowrap;
	}

	.activity-grid {
		grid-auto-flow: column;
		grid-template-rows: repeat(7, auto);
		row-gap: 0.25rem;
	}

	.activity-grid i {
		width: 100%;
		aspect-ratio: 1;
		border-radius: 0.2rem;
		background: var(--activity-0);
		animation: cell-resolve 520ms cubic-bezier(0.16, 1, 0.3, 1) both;
		animation-delay: var(--cell-delay);
	}

	.activity-grid i.pad {
		visibility: hidden;
	}

	.activity-grid i.level-1 {
		background: var(--activity-1);
	}
	.activity-grid i.level-2 {
		background: var(--activity-2);
	}
	.activity-grid i.level-3 {
		background: var(--activity-3);
	}
	.activity-grid i.level-4 {
		background: var(--activity-4);
	}

	.rank-row {
		display: flex;
		min-height: 2.25rem;
		align-items: center;
		justify-content: space-between;
		gap: 1rem;
		border-bottom: 1px solid color-mix(in oklch, var(--border) 70%, transparent);
	}

	.rank-row:last-child {
		border-bottom: 0;
	}

	.profile-plan {
		border: 1px solid var(--border);
		border-radius: 999px;
		padding: 0.05rem 0.45rem;
		font-size: 0.75rem;
		line-height: 1.35rem;
		color: var(--foreground);
	}

	@keyframes cell-resolve {
		from {
			opacity: 0.45;
			transform: scale(0.72);
			filter: blur(2px);
		}
		to {
			opacity: 1;
			transform: scale(1);
			filter: blur(0);
		}
	}

	@media (max-width: 639px) {
		.profile-stats > div:nth-child(odd) {
			border-inline-start: 0;
		}
		.profile-stats > div {
			border-bottom: 1px solid var(--border);
		}
		.profile-stats > div:last-child {
			grid-column: 1 / -1;
			border-bottom: 0;
			border-inline-start: 0;
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.activity-grid i {
			animation: none;
		}
	}
</style>
