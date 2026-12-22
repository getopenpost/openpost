<script lang="ts">
	import Check from '@lucide/svelte/icons/check';
	import Github from '@lucide/svelte/icons/github';
	import Sparkles from '@lucide/svelte/icons/sparkles';
	import Split from '@lucide/svelte/icons/split';
	import { live } from '../../motion/live';
	import PostizSocialLogo from '../../PostizSocialLogo.svelte';

	/**
	 * One sample workflow, read from top to bottom: a release comes out, the condition lets big ones
	 * through, the posts are written, and nothing goes out before the Approve button is pressed.
	 */
	const networks = ['x', 'linkedin', 'bluesky'] as const;
	/** 0 waiting, 1 released, 2 checked, 3 written, 4 approved. */
	const DONE = 4;
	const holds = [500, 900, 1000, 4200, 4200];
	let step = $state(DONE);
	let timer: ReturnType<typeof setTimeout> | undefined;
	let onScreen = false;
	const asks = $derived(step === 3);

	function go(next: number) {
		clearTimeout(timer);
		step = next;
		if (onScreen) timer = setTimeout(() => go((step + 1) % (DONE + 1)), holds[next]);
	}
	function play(visible: boolean) {
		onScreen = visible;
		clearTimeout(timer);
		if (visible) go(step === DONE ? 0 : step);
	}
	$effect(() => () => clearTimeout(timer));
</script>

<div class="canvas" use:live={play}>
	<ol>
		<li class:on={step >= 1}>
			<span class="icon"><Github size={20} aria-hidden="true" /></span>
			<span>v3.0 is out on GitHub</span>
		</li>
		<li class:on={step >= 2} style:--tint="var(--chart-4)">
			<span class="icon"><Split size={20} aria-hidden="true" /></span>
			<span>Is it a big release?</span>
			<b class="yes">Yes</b>
		</li>
		<li class:on={step >= 3} style:--tint="var(--chart-3)">
			<span class="icon"><Sparkles size={20} aria-hidden="true" /></span>
			<span>Write the posts</span>
			<span class="networks">
				{#each networks as platform, index (platform)}
					<span style:--wait="{index * 90}ms"><PostizSocialLogo {platform} /></span>
				{/each}
			</span>
		</li>
		<li class="last" class:on={step >= DONE}>
			<button type="button" class:asks disabled={!asks} onclick={() => go(DONE)}>
				<Check size={18} strokeWidth={2.5} aria-hidden="true" />
				{step >= DONE ? 'Approved. Out at 9:00' : 'Approve'}
				<span class="sr-only">(sample)</span>
			</button>
		</li>
	</ol>
</div>

<style>
	.canvas {
		display: grid;
		place-items: center;
		height: 100%;
		padding: 1rem;
		/* The dotted canvas workflows live on in the app. */
		background: radial-gradient(
				circle,
				color-mix(in oklab, var(--foreground) 16%, transparent) 1px,
				transparent 1.25px
			)
			0 0 / 18px 18px;
	}
	ol {
		display: grid;
		gap: 1.375rem;
		width: min(100%, 23rem);
	}
	li {
		--tint: var(--chart-1);
		position: relative;
		display: flex;
		align-items: center;
		gap: 0.75rem;
		min-height: 3.5rem;
		padding: 0.5rem 0.875rem 0.5rem 0.5rem;
		border-radius: 0.875rem;
		background: var(--card);
		font-size: 0.9375rem;
		font-weight: 550;
		box-shadow:
			0 0 0 1px color-mix(in oklab, var(--foreground) 14%, transparent),
			0 0.5rem 1rem -0.5rem color-mix(in oklab, var(--art-shade) 30%, transparent);
		transition: box-shadow 260ms ease-out;
	}
	li.on:not(.last) {
		box-shadow:
			0 0 0 1.5px var(--primary),
			0 0.5rem 1rem -0.5rem color-mix(in oklab, var(--art-shade) 30%, transparent);
	}
	/* The wire down from the step above. It fills when this step runs. */
	li + li::before {
		content: '';
		position: absolute;
		inset: -1.375rem auto auto 1.75rem;
		width: 2px;
		height: 1.375rem;
		background: linear-gradient(var(--primary) 0 0) no-repeat 0 0 / 100% 0
			color-mix(in oklab, var(--foreground) 22%, var(--card));
		transition: background-size 420ms cubic-bezier(0.5, 0, 0.2, 1);
	}
	li.on::before {
		background-size: 100% 100%;
	}
	.icon {
		display: grid;
		flex: none;
		place-items: center;
		width: 2.5rem;
		height: 2.5rem;
		border-radius: 0.5625rem;
		background: color-mix(in oklab, var(--tint) 18%, var(--card));
		color: color-mix(in oklab, var(--foreground) 80%, var(--tint));
		box-shadow: inset 0 0 0 1px color-mix(in oklab, var(--tint) 40%, var(--card));
	}
	.yes,
	.networks {
		margin-inline-start: auto;
	}
	.yes {
		padding: 0.125rem 0.5rem;
		border-radius: 0.5rem;
		background: color-mix(in oklab, var(--primary) 14%, var(--card));
		font-size: 0.875rem;
		font-weight: 600;
		color: var(--primary);
		opacity: 0;
		scale: 0.7;
		transition:
			opacity 180ms ease-out 200ms,
			scale 360ms cubic-bezier(0.3, 1.7, 0.5, 1) 200ms;
	}
	.on .yes {
		opacity: 1;
		scale: 1;
	}
	.networks {
		display: flex;
		gap: 0.3125rem;
	}
	.networks span {
		opacity: 0.35;
		filter: saturate(0);
		transition:
			opacity 220ms ease-out var(--wait),
			filter 220ms ease-out var(--wait);
	}
	.on .networks span {
		opacity: 1;
		filter: none;
	}
	.networks :global(img) {
		width: 1.75rem;
		height: 1.75rem;
		border-radius: 0.5rem;
	}
	.last {
		min-height: 0;
		padding: 0;
		box-shadow: none;
	}
	button {
		display: flex;
		align-items: center;
		justify-content: center;
		gap: 0.5rem;
		width: 100%;
		min-height: 3rem;
		border-radius: 0.875rem;
		background: color-mix(in oklab, var(--foreground) 6%, var(--card));
		color: var(--muted-foreground);
		font-weight: 600;
		transition:
			background-color 200ms ease-out,
			color 200ms ease-out;
	}
	button:disabled {
		cursor: default;
	}
	.on button {
		background: color-mix(in oklab, var(--chart-3) 20%, var(--card));
		color: var(--foreground);
	}
	button.asks {
		background: var(--primary);
		color: var(--primary-foreground);
		cursor: pointer;
		animation: ask 1.5s ease-out infinite;
	}
	button:focus-visible {
		outline: 2px solid var(--ring);
		outline-offset: 3px;
	}
	@keyframes ask {
		from {
			box-shadow: 0 0 0 0 color-mix(in oklab, var(--primary) 50%, transparent);
		}
		to {
			box-shadow: 0 0 0 0.875rem transparent;
		}
	}
	@media (prefers-reduced-motion: reduce) {
		li,
		li::before,
		.yes,
		.networks span,
		button {
			animation: none !important;
			transition: none !important;
		}
	}
</style>
