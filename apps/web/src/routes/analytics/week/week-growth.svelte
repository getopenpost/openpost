<!-- The network that gained most followers, and how the others did beside it. -->
<script lang="ts">
	import type { Week } from '@openpost/query-catalog';
	import { Tip } from '@openpost/ui/components/tooltip';
	import PlatformIcon from '#lib/components/platform-icon.svelte';
	import { networkSwatch } from '#lib/network-colors.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { getPlatformName } from '#lib/utils.ts';
	import { comparison, formatSigned, grewMost } from './week-story.ts';
	import { formatCount } from '#lib/format-number.ts';

	let { week }: { week: Week } = $props();

	const first = $derived(grewMost(week));
	const networks = $derived(week.growth?.networks ?? []);
	const most = $derived(Math.max(1, first?.gained ?? 1));
	const value = $derived(formatSigned(first?.gained ?? 0));
</script>

{#if first}
	{@const network = getPlatformName(first.platform)}
	<div class="growth">
		<div class="min-w-0">
			<p class="value" style:--digits={Math.max(value.length, 3)}>{value}</p>
			<h2 class="text-xl font-semibold text-balance sm:text-2xl">
				{first.gained === 1 ? m.week_growth_one({ network }) : m.week_growth_many({ network })}
			</h2>
			<p class="mt-1 text-muted-foreground tabular-nums">
				{comparison(
					week,
					{ value: first.gained, previous: first.previous },
					{ format: formatSigned }
				)}
			</p>
		</div>
		{#if networks.length > 1}
			<div class="min-w-0">
				<ul class="flex flex-col gap-2 sm:gap-3">
					{#each networks as { platform, gained, followers } (platform)}
						<li class="row">
							<span class="flex min-w-0 items-center gap-2">
								<PlatformIcon {platform} class="size-4 shrink-0" />
								<span class="truncate">{getPlatformName(platform)}</span>
							</span>
							<span class="font-semibold tabular-nums">{formatSigned(gained)}</span>
							<Tip label={formatCount(followers)}>
								{#snippet trigger(props)}
									<span {...props} class="rail">
										{#if gained > 0}
											<span
												style:inline-size="{(gained / most) * 100}%"
												style:background={networkSwatch(platform)}
											></span>
										{/if}
									</span>
								{/snippet}
							</Tip>
						</li>
					{/each}
				</ul>
				<p class="mt-4 text-sm text-muted-foreground tabular-nums">
					{m.week_growth_total({ count: formatSigned(week.growth?.gained ?? 0) })}
				</p>
			</div>
		{/if}
	</div>
{/if}

<style>
	.growth {
		display: grid;
		gap: 1.25rem;
		align-items: center;
	}
	.value {
		font-size: clamp(1.75rem, calc(150cqi / var(--digits)), 9rem);
		font-weight: 600;
		letter-spacing: -0.045em;
		line-height: 1;
		margin-block-end: 0.75rem;
		white-space: nowrap;
	}
	.row {
		display: grid;
		grid-template-columns: minmax(0, 1fr) auto;
		gap: 0.375rem 1rem;
	}
	.rail {
		display: block;
		grid-column: 1 / -1;
		height: 10px;
		background: var(--muted);
	}
	.rail > span {
		display: block;
		height: 100%;
		min-inline-size: 4px;
	}
	@container (min-width: 44rem) {
		.growth {
			grid-template-columns: repeat(2, minmax(0, 1fr));
			gap: 3rem;
		}
		.value {
			font-size: clamp(1.75rem, calc(74cqi / var(--digits)), 11rem);
		}
	}
</style>
