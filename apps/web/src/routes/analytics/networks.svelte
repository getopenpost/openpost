<script lang="ts">
	import { Sparkline } from '@openpost/ui/components/dither';
	import { measureColor, signedValue, type AnalyticsMeasure } from '#lib/analytics-chart.ts';
	import type { components } from '#lib/api/types.js';
	import Disclosure from '#lib/components/disclosure.svelte';
	import SectionHeading from '#lib/components/section-heading.svelte';
	import SocialAccountIdentity from '#lib/components/social-account-identity.svelte';
	import { getLocaleTag } from '#lib/i18n.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { formatSocialAccountName, getPlatformName } from '#lib/utils.ts';
	import { NO_VALUE } from '#lib/format-number.ts';

	type Schemas = components['schemas'];
	let {
		daily = false,
		filtered = false,
		performance,
		accounts,
		values,
		measure,
		measureLabel,
		onselect,
		formatValue
	}: {
		daily?: boolean;
		filtered?: boolean;
		performance: Schemas['AccountPerformance'][];
		accounts: Schemas['AccountOverview'][];
		/** Each measured account's values on the days of the chart above. */
		values: Map<string, number[]>;
		measure: AnalyticsMeasure;
		measureLabel: string;
		onselect: (id: string) => void;
		formatValue: (value: number) => string;
	} = $props();

	const accountById = $derived(new Map(accounts.map((account) => [account.id, account])));

	/** Why an account has no number, and whether the owner can fix it. */
	function absence(item: Schemas['AccountPerformance']) {
		const account = accountById.get(item.account_id);
		if (account?.error_code === 'feature_disabled')
			return { text: m.analytics_account_off(), fix: true };
		if (item.status === 'permission_required')
			return { text: m.common_reconnect_required(), fix: true };
		if (item.status === 'failed') return { text: m.analytics_collection_failed(), fix: true };
		if (item.status === 'rate_limited') return { text: m.analytics_rate_limited(), fix: false };
		if (item.platform === 'youtube') return { text: m.analytics_account_separate(), fix: false };
		if (measure !== 'followers' && item.published === 0)
			return { text: m.analytics_account_no_posts(), fix: false };
		if (measure === 'followers' && item.followers != null)
			return { text: m.analytics_followers_first(), fix: false };
		if (item.status === 'pending') return { text: m.posts_not_measured(), fix: false };
		return {
			text: m.analytics_account_unreported({
				measure: measureLabel.toLocaleLowerCase(getLocaleTag())
			}),
			fix: false
		};
	}

	function accountDetail(account?: Schemas['AccountOverview']) {
		if (!account || account.stale || account.status !== 'ok') return '';
		const { members, authored_comments } = account.metrics;
		if (members != null) return m.analytics_members_count({ count: formatValue(members) });
		if (authored_comments != null)
			return m.analytics_comments_written({ count: formatValue(authored_comments) });
		return '';
	}

	const rows = $derived(
		performance
			.map((item) => {
				const series =
					daily || item.platform === 'youtube' ? undefined : values.get(item.account_id);
				const value = series ? series.reduce((sum, entry) => sum + entry, 0) : null;
				return { item, series, value, ranked: item.platform !== 'youtube' && value !== null };
			})
			// Accounts without a comparable number come last instead of counting as zero.
			.toSorted(
				(left, right) =>
					Number(right.ranked) - Number(left.ranked) || (right.value ?? 0) - (left.value ?? 0)
			)
	);
	// An explicit selection should never disappear behind a collapsed section.
	const past = $derived(filtered ? [] : rows.filter(({ item }) => item.status === 'inactive'));
	const groupPast = $derived(past.length > 0 && past.length < rows.length);
	const visible = $derived(
		groupPast ? rows.filter(({ item }) => item.status !== 'inactive') : rows
	);
	let pastOpen = $state(false);
	/**
	 * Each line has its own scale, so a small network still shows its shape. Below 1% of the
	 * busiest account's best day the scale stops shrinking, and a flat network looks flat.
	 */
	const floor = $derived.by(() => {
		let peak = 1;
		for (const series of values.values()) {
			for (const value of series) {
				if (Number.isFinite(value)) peak = Math.max(peak, Math.abs(value));
			}
		}
		return peak / 100;
	});
	const format = (value: number) =>
		measure === 'followers' ? signedValue(value, formatValue) : formatValue(value);
	const name = (item: Schemas['AccountPerformance']) =>
		formatSocialAccountName(item.username, item.platform) || getPlatformName(item.platform);
	const accountLabel = (item: Schemas['AccountPerformance']) =>
		item.status === 'inactive'
			? `${name(item)} · ${m.settings_member_status_inactive()}`
			: name(item);
</script>

{#snippet accountRows(items: typeof rows)}
	<ul class="mt-2 divide-y divide-border">
		{#each items as { item, series, value } (item.account_id)}
			{@const missing = !daily && value === null ? absence(item) : null}
			<li class="network" data-testid="analytics-account-performance">
				<button
					type="button"
					class="min-h-11 min-w-0 rounded-md text-start hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
					aria-label={m.analytics_only_account({
						account: `${accountLabel(item)}, ${getPlatformName(item.platform)}`
					})}
					onclick={() => onselect(item.account_id)}
				>
					<SocialAccountIdentity
						name={groupPast ? name(item) : accountLabel(item)}
						platform={item.platform}
						avatarUrl={item.avatar_url}
						detail={accountDetail(accountById.get(item.account_id))}
					/>
				</button>
				{#if series && value !== null}
					<Sparkline
						data={series}
						domain={[Math.min(0, ...series), Math.max(1, floor, ...series)]}
						label={name(item)}
						height={28}
						color={measureColor[measure]}
						{format}
						locale={getLocaleTag()}
						dot={false}
					/>
				{:else if missing}
					<span class="note text-xs text-muted-foreground">
						{missing.text}
						{#if missing.fix}
							<a
								href="/settings?tab=accounts"
								class="ms-1 text-foreground underline underline-offset-2"
							>
								{m.common_manage_accounts()}
							</a>
						{/if}
					</span>
				{/if}
				<span class="value text-sm font-medium tabular-nums">
					{daily ? formatValue(item.publication_count) : value === null ? NO_VALUE : format(value)}
					{#if !daily && measure === 'followers' && item.followers != null}
						<span class="block text-xs font-normal text-muted-foreground">
							{m.analytics_followers_now({ count: formatValue(item.followers) })}
						</span>
					{/if}
				</span>
			</li>
		{/each}
	</ul>
{/snippet}

{#if rows.length > 0}
	<section
		id="analytics-networks"
		class="networks scroll-mt-20"
		aria-labelledby="analytics-networks-heading"
	>
		<div class="flex items-baseline justify-between gap-3">
			<SectionHeading id="analytics-networks-heading">{m.analytics_by_account()}</SectionHeading>
			<span class="text-xs text-muted-foreground">{daily ? m.common_posts() : measureLabel}</span>
		</div>
		{@render accountRows(visible)}
		{#if groupPast}
			<Disclosure
				class="border-t border-border"
				summary={`${m.analytics_past_connections()} (${formatValue(past.length)})`}
				description={m.analytics_past_connections_hint()}
				bind:open={pastOpen}
			>
				{#if pastOpen}
					{@render accountRows(past)}
				{/if}
			</Disclosure>
		{/if}
		{#if !daily && performance.some((item) => item.platform === 'youtube')}
			<p class="mt-2 text-xs text-muted-foreground">{m.analytics_youtube_separate()}</p>
		{/if}
	</section>
{/if}

<style>
	.networks {
		container-type: inline-size;
	}
	.network {
		display: grid;
		grid-template-columns: minmax(0, 1fr) clamp(3.5rem, 22cqi, 6.5rem) minmax(3.25rem, auto);
		align-items: center;
		gap: 0.75rem;
		min-height: 3.5rem;
		padding-block: 0.375rem;
	}
	.value {
		grid-column: 3;
		text-align: end;
	}
	/* A reason needs more room than a sparkline, so a phone gives it its own line. */
	.note {
		grid-column: 1 / -1;
		grid-row: 2;
		padding-inline-start: 2.625rem;
		padding-block-end: 0.25rem;
	}
	@container (min-width: 40rem) {
		.network {
			grid-template-columns: minmax(0, 16rem) minmax(0, 1fr) minmax(5.5rem, auto);
			gap: 1.5rem;
		}
		.note {
			grid-column: 2;
			grid-row: auto;
			padding: 0;
		}
	}
</style>
