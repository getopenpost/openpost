<script lang="ts">
	import Play from '@lucide/svelte/icons/play';
	import ArrowUpRight from '@lucide/svelte/icons/arrow-up-right';
	import ProductTour from '../ProductTour.svelte';
	import { reveal } from '../motion/reveal';
	import { demoVideoUrl } from '../../_marketing';
</script>

<section class="marketing-shell section-pad" aria-labelledby="workspace-title">
	<div class="head" use:reveal>
		<div class="section-head">
			<h2 id="workspace-title" class="section-heading">See the whole workspace</h2>
			<p class="section-lead">
				Writing, editing, planning, and results, each one click apart in the same app.
			</p>
		</div>
		<a href={demoVideoUrl} class="focus-ring marketing-link" target="_blank" rel="noreferrer"
			><Play size={16} fill="currentColor" aria-hidden="true" /> Watch the product tour
			<ArrowUpRight size={16} aria-hidden="true" /></a
		>
	</div>
	<div use:reveal={{ kind: 'fade' }}>
		<ProductTour />
	</div>
</section>

<style>
	.head {
		display: flex;
		flex-wrap: wrap;
		align-items: end;
		justify-content: space-between;
		gap: 0 32px;
		margin-bottom: clamp(2rem, 4vw, 3.5rem);
	}
	.head .section-head {
		margin-bottom: 0;
	}
	.head a {
		font-size: 16px;
		font-weight: 550;
	}
	@media (max-width: 720px) {
		.head a {
			margin-top: 12px;
		}
	}
</style>
