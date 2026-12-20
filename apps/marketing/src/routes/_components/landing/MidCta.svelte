<script lang="ts">
	import { Button } from '@openpost/ui/components/button';
	import { DitherWave } from '@openpost/ui/components/dither';
	import { managedSignupUrl, managedTrialNote } from '../../_marketing';
	import { reveal } from '../motion/reveal';
</script>

<section class="mid-cta marketing-shell" aria-labelledby="mid-cta-title">
	<div class="band" use:reveal={{ kind: 'zoom' }}>
		<div class="wave"><DitherWave /></div>
		<h2 id="mid-cta-title">Schedule your first post.</h2>
		<div class="actions">
			<Button size="lg" class="marketing-cta" href={managedSignupUrl}>Start your free trial</Button>
			<p class="note">{managedTrialNote}</p>
		</div>
	</div>
</section>

<style>
	.mid-cta {
		container-type: inline-size;
	}
	.band {
		position: relative;
		isolation: isolate;
		overflow: clip;
		display: grid;
		grid-template-columns: minmax(0, 1fr) auto;
		align-items: center;
		gap: 2rem 4rem;
		min-height: 15rem;
		padding: clamp(2rem, 5vw, 4.5rem);
		padding-bottom: calc(clamp(2rem, 5vw, 4.5rem) + 0.75rem);
		border-radius: 2rem;
		background-color: var(--marketing-mint);
		color: var(--marketing-mint-ink);
	}
	.wave {
		position: absolute;
		z-index: -1;
		inset-inline: 0;
		bottom: -0.75rem;
		height: clamp(4rem, 7vw, 6.25rem);
		opacity: 0.7;
		mask-image: linear-gradient(transparent, black 35%);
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
	@container (max-width: 44.5rem) {
		.band {
			grid-template-columns: minmax(0, 1fr);
			padding-inline: min(2rem, 12cqi);
			border-radius: 1.5rem;
		}
		.wave {
			height: 2.75rem;
			bottom: -0.5rem;
		}
		h2 {
			font-size: min(2.25rem, 17cqi);
		}
	}
</style>
