<script lang="ts" module>
	export type AccountPerformanceSort = 'visibility' | 'engagement' | 'followers' | 'posts';
</script>

<script lang="ts">
	import { Tip } from '#lib/components/ui/tooltip/index.ts';
	import type { components } from '#lib/api/types.js';
	import { networkSwatch } from '#lib/network-colors.ts';
	import SocialAccountIdentity from '#lib/components/social-account-identity.svelte';
	import SectionHeading from '#lib/components/section-heading.svelte';
	import { ThemeIcon } from '#lib/themes/icons/index.ts';
	import { m } from '#lib/paraglide/messages.js';
	type Performance = components['schemas']['AccountPerformance'];
	let {
		items,
		onselect,
		formatValue,
		defaultSort = 'visibility'
	}: {
		items: Performance[];
		onselect: (id: string) => void;
		formatValue: (value: number) => string;
		/** The metric the page's chart shows; the table follows it until someone picks a column. */
		defaultSort?: AccountPerformanceSort;
	} = $props();

	let chosenSort = $state<AccountPerformanceSort | null>(null);
	const sort = $derived(chosenSort ?? defaultSort);

	/** The measured value for a column, or null when the account has none. */
	function measured(item: Performance, key: AccountPerformanceSort): number | null {
		switch (key) {
			case 'visibility':
				return item.visibility.measured > 0 ? item.visibility.value : null;
			case 'engagement':
				return item.engagement.measured > 0 ? item.engagement.value : null;
			case 'followers':
				return item.followers ?? null;
			case 'posts':
				return item.publication_count;
		}
	}

	// Unmeasured accounts sort last instead of counting as zero.
	const rows = $derived(
		items.toSorted((left, right) => {
			const a = measured(left, sort);
			const b = measured(right, sort);
			if (a === null || b === null) return a === null ? (b === null ? 0 : 1) : -1;
			return b - a;
		})
	);
	const leaderID = $derived.by(() => {
		const first = rows[0];
		const second = rows[1];
		const top = first ? measured(first, sort) : null;
		if (!first || top === null || top <= 0) return '';
		const next = second ? measured(second, sort) : null;
		return next !== null && next === top ? '' : first.account_id;
	});

	const columns = $derived<{ key: AccountPerformanceSort; label: string }[]>([
		{ key: 'visibility', label: m.analytics_visibility() },
		{ key: 'engagement', label: m.analytics_summary_engagement() },
		{ key: 'followers', label: m.analytics_summary_followers() },
		{ key: 'posts', label: m.analytics_distinct_posts() }
	]);

	function display(item: Performance, key: AccountPerformanceSort) {
		const value = measured(item, key);
		return value === null ? '-' : formatValue(value);
	}
</script>

{#if items.length}
	<section aria-labelledby="analytics-performance-heading">
		<SectionHeading level={2} size="section" id="analytics-performance-heading"
			>{m.analytics_account_performance()}</SectionHeading
		>
		<!-- Phone cards prevent handle truncation and clipped columns at 390px. -->
		<div class="mt-3 space-y-2 sm:hidden" data-testid="analytics-performance-cards">
			{#each rows as item (item.account_id)}
				<button
					type="button"
					class="w-full rounded-xl border border-border bg-card p-3 text-start transition-colors hover:bg-muted/30 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
					onclick={() => onselect(item.account_id)}
				>
					<div class="flex min-w-0 items-center gap-2">
						<span
							class="size-2.5 shrink-0 rounded-sm"
							style:background={networkSwatch(item.platform)}
							aria-hidden="true"
						></span>
						<SocialAccountIdentity
							name={item.username +
								(item.status === 'inactive' ? ` · ${m.settings_member_status_inactive()}` : '')}
							platform={item.platform}
							avatarUrl={item.avatar_url}
							size="sm"
							class="min-w-0 flex-1"
						/>
						{#if leaderID === item.account_id}
							<span
								class="ms-auto shrink-0 rounded-md bg-primary/10 px-1.5 py-0.5 text-xs font-medium text-primary"
								>{m.analytics_leader_badge()}</span
							>
						{/if}
					</div>
					<dl
						class="mt-2.5 grid grid-cols-2 gap-x-4 gap-y-2 border-t border-border/60 pt-2.5 text-xs"
					>
						{#each columns as column (column.key)}
							<div class="flex items-baseline justify-between gap-2">
								<dt class="text-muted-foreground">{column.label}</dt>
								<dd
									class={[
										'tabular-nums',
										sort === column.key ? 'font-semibold text-foreground' : 'text-foreground/90'
									]}
								>
									{display(
										item,
										column.key
									)}{#if column.key === 'followers' && item.follower_delta !== undefined && item.follower_delta !== 0}<span
											class="ms-1 font-normal text-muted-foreground"
											>{item.follower_delta > 0 ? '+' : ''}{formatValue(item.follower_delta)}</span
										>{/if}
								</dd>
							</div>
						{/each}
					</dl>
				</button>
			{/each}
		</div>
		<div class="mt-3 hidden overflow-x-auto rounded-xl border border-border sm:block">
			<table class="w-full min-w-[36rem] text-sm" data-testid="analytics-performance-table">
				<thead class="border-b border-border bg-muted/30 text-xs text-muted-foreground">
					<tr>
						<th scope="col" class="w-2/5 px-3 py-2 text-start font-medium">
							{m.analytics_account_column()}
						</th>
						{#each columns as column (column.key)}
							<th
								scope="col"
								class="px-1 py-1 text-end font-medium"
								aria-sort={sort === column.key ? 'descending' : 'none'}
							>
								<button
									type="button"
									class={[
										'inline-flex min-h-9 items-center gap-1 rounded-md px-2 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none [@media(pointer:coarse)]:min-h-11',
										sort === column.key && 'text-foreground'
									]}
									onclick={() => (chosenSort = column.key)}
								>
									{column.label}
									<ThemeIcon
										role="arrow-down"
										class={['size-3.5', sort === column.key ? 'opacity-100' : 'opacity-0']}
									/>
								</button>
							</th>
						{/each}
					</tr>
				</thead>
				<tbody class="divide-y divide-border">
					{#each rows as item (item.account_id)}
						<tr data-testid="analytics-account-performance" class="align-middle">
							<td class="max-w-0 px-1 py-1.5">
								<Tip label={m.analytics_filter_to_account()}>
									{#snippet trigger(tipProps)}
										<button
											{...tipProps}
											type="button"
											class="flex w-full min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-start hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
											onclick={() => onselect(item.account_id)}
										>
											<span
												class="size-2.5 shrink-0 rounded-sm"
												style:background={networkSwatch(item.platform)}
												aria-hidden="true"
											></span>
											<SocialAccountIdentity
												name={item.username +
													(item.status === 'inactive'
														? ` · ${m.settings_member_status_inactive()}`
														: '')}
												platform={item.platform}
												avatarUrl={item.avatar_url}
												size="sm"
												class="min-w-0 flex-1"
											/>
											{#if leaderID === item.account_id}
												<span
													class="ms-auto shrink-0 rounded-md bg-primary/10 px-1.5 py-0.5 text-xs font-medium text-primary"
													>{m.analytics_leader_badge()}</span
												>
											{/if}
										</button>
									{/snippet}
								</Tip>
							</td>
							{#each columns as column (column.key)}
								<td
									class={[
										'px-3 py-1.5 text-end tabular-nums',
										sort === column.key ? 'font-semibold' : 'text-foreground/80'
									]}
								>
									{display(
										item,
										column.key
									)}{#if column.key === 'followers' && item.follower_delta !== undefined && item.follower_delta !== 0}<span
											class="ms-1 text-xs font-normal text-muted-foreground"
											>{item.follower_delta > 0 ? '+' : ''}{formatValue(item.follower_delta)}</span
										>{/if}
								</td>
							{/each}
						</tr>
					{/each}
				</tbody>
			</table>
		</div>
	</section>
{/if}
