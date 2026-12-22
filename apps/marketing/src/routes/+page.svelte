<script lang="ts">
	import Hero from './_components/landing/Hero.svelte';
	import ChannelStrip from './_components/landing/ChannelStrip.svelte';
	import Versions from './_components/landing/Versions.svelte';
	import Features from './_components/landing/Features.svelte';
	import Voices from './_components/landing/Voices.svelte';
	import OpenSource from './_components/landing/OpenSource.svelte';
	import PricingPreview from './_components/landing/PricingPreview.svelte';
	import HomeFaq from './_components/landing/HomeFaq.svelte';
</script>

<div class="landing-page">
	<Hero />

	<ChannelStrip />

	<Versions />

	<Features />

	<Voices />

	<OpenSource />

	<PricingPreview />

	<HomeFaq />
</div>

<style>
	/* The artwork carries this page, so its controls stay flat. */
	:global(html:has(.landing-page) [data-dither-button]) {
		--dither-button-visible: none;
	}
	/* One heading scale and one distance between sections, set here for the whole page. */
	.landing-page {
		--landing-gap: clamp(5rem, 8.5vw, 7.75rem);
		padding-bottom: var(--landing-gap);
	}
	.landing-page > :global(section + section) {
		margin-top: var(--landing-gap);
	}
	.landing-page > :global(.hero + .strip) {
		margin-top: 0;
	}
	.landing-page :global(.landing-title) {
		font-size: clamp(2rem, 3.9vw, 3.375rem);
		font-weight: 550;
		line-height: 1.08;
		letter-spacing: -0.034em;
		text-wrap: balance;
	}
</style>
