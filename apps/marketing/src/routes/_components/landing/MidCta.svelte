<script lang="ts">
	import { ditherSurface } from '@openpost/dither';
	import { Button } from '@openpost/ui/components/button';
	import ArrowRight from '@lucide/svelte/icons/arrow-right';
	import { managedSignupUrl, managedTrialNote, selfHostingDocsUrl } from '../../_marketing';
	import { reveal } from '../motion/reveal';
</script>

<section class="mid-cta marketing-shell section-pad" aria-labelledby="mid-cta-title">
	<div class="band" data-dither-panel use:ditherSurface use:reveal={{ kind: 'zoom' }}>
		<h2 id="mid-cta-title">Plan your first week today.</h2>
		<div class="actions">
			<Button size="lg" class="marketing-cta" href={managedSignupUrl}>Start your free trial</Button>
			<p class="note">{managedTrialNote}</p>
			<a class="focus-ring marketing-link" href={selfHostingDocsUrl}
				>or run it on your own server for $0 <ArrowRight size={16} aria-hidden="true" /></a
			>
		</div>
	</div>
</section>

<style>
	.band {
		display: grid;
		grid-template-columns: minmax(0, 1fr) auto;
		align-items: center;
		gap: 2rem 4rem;
		min-height: 18rem;
		padding: clamp(2rem, 5vw, 4.5rem);
		border-radius: 2rem;
		background-color: var(--marketing-mint);
		color: var(--marketing-mint-ink);
	}
	h2 {
		max-width: 14ch;
		font-size: clamp(2.25rem, 4.6vw, 4rem);
		font-weight: 550;
		line-height: 1.05;
		letter-spacing: -0.04em;
		text-wrap: balance;
	}
	.actions {
		display: grid;
		justify-items: start;
		gap: 0.75rem;
	}
	.note {
		font-size: 0.875rem;
	}
	.marketing-link {
		margin-top: 0.25rem;
		text-decoration-color: color-mix(in oklch, currentColor 40%, transparent);
	}
	@media (max-width: 760px) {
		.band {
			grid-template-columns: minmax(0, 1fr);
			border-radius: 1.5rem;
		}
	}
</style>
