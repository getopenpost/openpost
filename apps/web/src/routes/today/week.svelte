<!-- The last seven days in one row, each number against the seven days before. -->
<script lang="ts">
	import type { Today } from '@openpost/query-catalog';
	import { Sparkline } from '@openpost/ui/components/dither';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { resolveAppPath } from '#lib/app-path.ts';
	import MediaPreviewImage from '#lib/components/media-preview-image.svelte';
	import { externalHref } from '#lib/leave-app.ts';
	import { mediaThumbSizeForCSS } from '#lib/media-thumbnail.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { formatCompactCount } from '#lib/format-number.ts';

	let { week }: { week: Today['week'] } = $props();

	const measures = $derived(
		[
			{ id: 'sent', label: m.today_posts_sent(), count: week.sent, color: 'blue' as const },
			{ id: 'reached', label: m.today_reached(), count: week.reached, color: 'orange' as const },
			{ id: 'answered', label: m.today_answered(), count: week.answered, color: 'green' as const }
		].filter(({ count }) => count)
	);
</script>

<section aria-labelledby="today-week" data-testid="today-week">
	<div class="mb-3 flex min-h-9 items-center justify-between gap-3">
		<h2 id="today-week" class="text-base font-semibold">{m.provider_health_week()}</h2>
		<div class="flex items-center gap-4">
			<a
				href={resolveAppPath('/analytics/week')}
				class="flex min-h-9 items-center gap-1 rounded-md text-sm text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none [@media(pointer:coarse)]:min-h-11"
				>{m.week_title()}</a
			>
			<a
				href={resolveAppPath('/analytics?range=7d')}
				class="flex min-h-9 items-center gap-1 rounded-md text-sm text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none [@media(pointer:coarse)]:min-h-11"
				>{m.common_analytics()}<ThemeIcon role="chevron-right" class="size-4" /></a
			>
		</div>
	</div>
	<div class="week">
		{#each measures as { id, label, count, color } (id)}
			<div class="measure">
				<p class="text-xs text-muted-foreground">{label}</p>
				<p class="text-2xl font-semibold tabular-nums">{formatCompactCount(count?.value ?? 0)}</p>
				<Sparkline data={count?.daily ?? []} {label} height={36} {color} />
				{#if count?.previous !== undefined}
					<p class="text-xs text-muted-foreground tabular-nums">
						{m.today_week_before({ count: formatCompactCount(count.previous) })}
					</p>
				{/if}
			</div>
		{/each}
		{#if week.best}
			{@const external = !week.best.publication_id}
			{@const externalUrl = externalHref(week.best.external_url)}
			<svelte:element
				this={external && !externalUrl ? 'div' : 'a'}
				href={external
					? externalUrl
					: resolveAppPath(`/publications/${encodeURIComponent(week.best.publication_id ?? '')}`)}
				target={external && externalUrl ? '_blank' : undefined}
				rel={external && externalUrl ? 'noopener noreferrer' : undefined}
				class="measure best"
			>
				<span class="text-xs text-muted-foreground">{m.today_best_post()}</span>
				<span class="flex min-w-0 items-start gap-3">
					{#if week.best.media_id && week.best.media_type === 'image'}
						<span class="size-14 shrink-0 overflow-hidden rounded-md bg-muted">
							<MediaPreviewImage
								mediaId={week.best.media_id}
								alt=""
								thumbnailSize={mediaThumbSizeForCSS(56)}
								class="size-full object-cover"
							/>
						</span>
					{/if}
					<span
						class="line-clamp-3 min-w-0 text-sm font-medium [overflow-wrap:anywhere]"
						dir="auto"
					>
						{week.best.title || m.common_untitled_post()}
					</span>
				</span>
				<span class="mt-auto text-xs text-muted-foreground tabular-nums">
					{m.today_reached()}
					{formatCompactCount(week.best.reached)}{external ? ` · ${m.external_posts_label()}` : ''}
				</span>
			</svelte:element>
		{/if}
	</div>
</section>

<style>
	.week {
		display: grid;
		grid-template-columns: repeat(3, minmax(0, 1fr));
		gap: 1.5rem 0;
	}
	.measure {
		display: flex;
		min-width: 0;
		flex-direction: column;
		gap: 0.25rem;
		padding-inline: 0.75rem;
	}
	.measure:first-child {
		padding-inline-start: 0;
	}
	.measure:nth-child(n + 2):not(.best) {
		border-inline-start: 1px solid var(--border);
	}
	.best {
		grid-column: 1 / -1;
		border-radius: var(--radius-sm);
		outline: none;
		padding-inline: 0;
	}
	a.best:hover {
		text-decoration: underline;
		text-underline-offset: 0.2em;
	}
	a.best:focus-visible {
		box-shadow: 0 0 0 2px var(--ring);
	}
	@media (min-width: 64rem) {
		.week {
			grid-template-columns: repeat(3, minmax(0, 1fr)) minmax(0, 1.5fr);
		}
		.measure {
			padding-inline: 1.25rem;
		}
		.best {
			grid-column: auto;
			border-inline-start: 1px solid var(--border);
		}
	}
</style>
