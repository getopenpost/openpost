<script lang="ts" module>
	import type { MarketingGuide } from '@openpost/social-images/marketing';

	/** Minutes to read the answer and every section at about 220 words a minute. */
	export function readingMinutes(guide: MarketingGuide) {
		const text = [
			guide.answer,
			...guide.sections.flatMap((section) => [
				section.title,
				section.text,
				...(section.items ?? []),
				...(section.table?.rows.flat() ?? [])
			])
		].join(' ');
		return Math.max(1, Math.round(text.split(/\s+/).filter(Boolean).length / 220));
	}
</script>

<script lang="ts">
	import { ditherSurface } from '@openpost/dither';
	import { ArrowRight } from '@lucide/svelte';
	import ComparisonVisual from './ComparisonVisual.svelte';
	import PlatformGlyph from '../_components/PlatformGlyph.svelte';
	let { guide, size = 'card' }: { guide: MarketingGuide; size?: 'card' | 'large' } = $props();
	// A card shows the first two section titles in full; the large visual shows up to four.
	const steps = $derived(guide.sections.slice(0, size === 'large' ? 4 : 2));
</script>

{#if guide.comparison}
	<ComparisonVisual comparison={guide.comparison} />
{:else if guide.pair}
	<div class="content-visual pair" data-dither-panel use:ditherSurface aria-hidden="true">
		<span class="network"><PlatformGlyph platform={guide.pair.from} class="size-9" /></span>
		<ArrowRight size={28} />
		<span class="network"><PlatformGlyph platform={guide.pair.to} class="size-9" /></span>
	</div>
{:else}
	<!-- The guide's own outline, so each card shows what the reader will get. -->
	<div
		class="content-visual"
		class:large={size === 'large'}
		class:update={guide.thumbnail === 'thread-splitter'}
		class:schedule={guide.thumbnail === 'best-time-to-post-calculator'}
		data-dither-panel
		use:ditherSurface
		aria-hidden="true"
	>
		<div class="sheet">
			<span class="sheet-label">Guide · {guide.sections.length} steps</span>
			<ol>
				{#each steps as step, index (step.title)}
					<li><span class="step-number">{index + 1}</span><span>{step.title}</span></li>
				{/each}
			</ol>
		</div>
	</div>
{/if}

<style>
	.content-visual {
		display: grid;
		place-items: center;
		height: 100%;
		padding: 20px;
		background: var(--marketing-mint);
		color: var(--marketing-mint-ink);
	}
	.content-visual.update {
		background: var(--marketing-lilac);
		color: var(--marketing-lilac-ink);
	}
	.content-visual.schedule {
		background: var(--marketing-blue);
		color: var(--marketing-blue-ink);
	}
	.content-visual.pair {
		grid-template-columns: auto auto auto;
		justify-content: center;
		gap: 20px;
	}
	.network {
		display: grid;
		width: 80px;
		height: 80px;
		place-items: center;
		border-radius: 16px;
		background: var(--card);
		color: var(--foreground);
	}
	.sheet {
		width: min(100%, 320px);
		padding: 16px 18px;
		border: 1px solid color-mix(in oklch, currentColor 14%, transparent);
		border-radius: 12px;
		background: var(--card);
		color: var(--foreground);
		box-shadow: 0 12px 32px color-mix(in oklch, var(--foreground) 8%, transparent);
	}
	.large .sheet {
		width: min(100%, 400px);
		padding: 22px 24px;
	}
	.sheet-label {
		display: block;
		font-size: 12px;
		font-weight: 600;
		color: var(--muted-foreground);
	}
	ol {
		display: grid;
		gap: 8px;
		margin-top: 12px;
	}
	.large ol {
		gap: 12px;
		margin-top: 16px;
	}
	li {
		display: grid;
		grid-template-columns: 22px minmax(0, 1fr);
		align-items: start;
		gap: 10px;
		font-size: 13px;
		font-weight: 550;
		line-height: 1.35;
	}
	.large li {
		font-size: 15px;
	}
	.step-number {
		display: grid;
		width: 22px;
		height: 22px;
		place-items: center;
		border-radius: 999px;
		background: color-mix(in oklch, var(--primary) 14%, transparent);
		color: var(--primary);
		font-size: 11px;
		font-weight: 700;
	}
</style>
