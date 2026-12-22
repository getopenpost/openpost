<script lang="ts">
	import Check from '@lucide/svelte/icons/check';
	import FilePenLine from '@lucide/svelte/icons/file-pen-line';
	import Github from '@lucide/svelte/icons/github';
	import Sparkles from '@lucide/svelte/icons/sparkles';
	import Split from '@lucide/svelte/icons/split';
	import { live } from '../../motion/live';
	import PostizSocialLogo from '../../PostizSocialLogo.svelte';

	/**
	 * The canvas from Workflows with one small sample on it. A big release takes the upper branch: the
	 * posts are written, wait for a yes and go out. The lower branch shows where anything else goes.
	 * The Approve button works.
	 */
	const networks = ['x', 'linkedin', 'bluesky'] as const;
	/** Wires join node centres. `wide` reads left to right and `tall` reads down, for phones. */
	const wires = [
		{ at: 1, wide: 'M9 54H33', tall: 'M50 8V30' },
		{ at: 2, wide: 'M33 54C46 54 44 26 57 26', tall: 'M50 30C50 42 25 40 25 52' },
		{ at: undefined, wide: 'M33 54C46 54 44 82 57 82', tall: 'M50 30C50 42 75 40 75 52' },
		{ at: 3, wide: 'M57 26H79', tall: 'M25 52V73' },
		{ at: 4, wide: 'M79 26C90 26 86 7 96 7', tall: 'M25 73C25 84 9 82 9 93' },
		{ at: 4, wide: 'M79 26H96', tall: 'M25 73V93' },
		{ at: 4, wide: 'M79 26C90 26 86 45 96 45', tall: 'M25 73C25 84 41 82 41 93' }
	] as const;
	/** 0 waiting, 1 released, 2 checked, 3 written, 4 approved, 5 sent. */
	const DONE = 5;
	const holds = [600, 1000, 1200, 4400, 700, 3800];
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
	<div class="run">
		{#each ['wide', 'tall'] as const as shape (shape)}
			<svg class={shape} viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
				{#each wires as wire (wire.wide)}<path class="wire" d={wire[shape]} />{/each}
				{#each wires as wire (wire.wide)}
					{#if wire.at}<path class="flow" class:on={step > wire.at} d={wire[shape]} />{/if}
				{/each}
			</svg>
		{/each}

		<div class="node source" class:on={step >= 1}>
			<span class="icon"><Github size={20} aria-hidden="true" /></span>
			<b>v3.0 is out</b>
		</div>
		<div class="node check" class:on={step >= 2}>
			<span class="icon"><Split size={20} aria-hidden="true" /></span>
			<b>Big release?</b>
		</div>
		<span class="branch yes" class:on={step >= 2}>Yes</span>
		<span class="branch no">No</span>
		<div class="node write" class:on={step >= 3}>
			<span class="icon"><Sparkles size={20} aria-hidden="true" /></span>
			<b>Write posts</b>
		</div>
		<div class="node save off">
			<span class="icon"><FilePenLine size={20} aria-hidden="true" /></span>
			<b>Save draft</b>
		</div>
		<button
			type="button"
			class="node approve"
			class:asks
			class:on={step >= 4}
			disabled={!asks}
			onclick={() => go(4)}
		>
			<span class="icon"><Check size={20} strokeWidth={2.5} aria-hidden="true" /></span>
			<b>{step >= 4 ? 'Approved' : 'Approve'}</b>
			<span class="sr-only">the sample posts</span>
		</button>
		{#each networks as platform, index (platform)}
			<div class="target t{index}" class:on={step >= DONE} style:--wait="{index * 110}ms">
				<PostizSocialLogo {platform} />
			</div>
		{/each}
	</div>
</div>

<style>
	.canvas {
		position: relative;
		height: 100%;
		/* The dotted canvas these nodes live on in the app. */
		background: radial-gradient(
				circle,
				color-mix(in oklab, var(--foreground) 16%, transparent) 1px,
				transparent 1.25px
			)
			0 0 / 18px 18px;
		container-type: inline-size;
	}
	.run {
		position: absolute;
		inset: 0.75rem 1rem;
		/* The run reads left to right in every language. */
		direction: ltr;
	}
	svg {
		position: absolute;
		inset: 0;
		width: 100%;
		height: 100%;
		overflow: visible;
	}
	path {
		fill: none;
		stroke-width: 2;
		vector-effect: non-scaling-stroke;
	}
	.wire {
		stroke: color-mix(in oklab, var(--foreground) 18%, var(--card));
	}
	.flow {
		stroke: var(--primary);
		/* Longer than any wire. Lengths are in screen pixels, because the stroke does not scale. */
		stroke-dasharray: 320;
		stroke-dashoffset: 320;
		opacity: 0;
		transition: opacity 260ms ease-out;
	}
	.flow.on {
		stroke-dashoffset: 0;
		opacity: 1;
		transition: stroke-dashoffset 700ms cubic-bezier(0.5, 0, 0.2, 1);
	}
	.node {
		--tint: var(--chart-1);
		position: absolute;
		top: var(--y);
		left: var(--x);
		display: flex;
		align-items: center;
		gap: 0.5625rem;
		width: 8.875rem;
		padding: 0.4375rem;
		border-radius: 0.75rem;
		background: var(--card);
		text-align: start;
		translate: -50% -50%;
		box-shadow:
			0 0 0 1px color-mix(in oklab, var(--foreground) 14%, transparent),
			0 0.5rem 1rem -0.5rem color-mix(in oklab, var(--art-shade) 30%, transparent);
		transition:
			box-shadow 260ms ease-out,
			opacity 260ms ease-out;
	}
	.node.on {
		box-shadow:
			0 0 0 1.5px var(--primary),
			0 0.5rem 1rem -0.5rem color-mix(in oklab, var(--art-shade) 30%, transparent);
	}
	.icon {
		display: grid;
		flex: none;
		place-items: center;
		width: 2.125rem;
		height: 2.125rem;
		border-radius: 0.5rem;
		background: color-mix(in oklab, var(--tint) 18%, var(--card));
		color: color-mix(in oklab, var(--foreground) 80%, var(--tint));
		box-shadow: inset 0 0 0 1px color-mix(in oklab, var(--tint) 40%, var(--card));
	}
	b {
		font-size: 0.875rem;
		font-weight: 600;
		white-space: nowrap;
		color: var(--foreground);
	}
	.source {
		--x: 9%;
		--y: 54%;
		width: 8.25rem;
	}
	.check {
		--x: 33%;
		--y: 54%;
		--tint: var(--chart-4);
		width: 9rem;
	}
	.write {
		--x: 57%;
		--y: 26%;
		--tint: var(--chart-3);
	}
	.save {
		--x: 57%;
		--y: 82%;
		--tint: var(--chart-2);
	}
	.approve {
		--x: 79%;
		--y: 26%;
		--tint: var(--chart-4);
		width: 8.125rem;
	}
	/* The branch this release does not take. Its words stay readable. */
	.off .icon {
		opacity: 0.55;
	}
	.off b {
		font-weight: 500;
		color: var(--muted-foreground);
	}
	.branch {
		position: absolute;
		top: var(--y);
		left: var(--x);
		padding: 0.0625rem 0.375rem;
		border-radius: 0.375rem;
		background: var(--card);
		font-size: 0.8125rem;
		color: var(--muted-foreground);
		translate: -50% -50%;
		transition: color 200ms ease-out;
	}
	.branch.on {
		font-weight: 600;
		color: var(--primary);
	}
	.yes {
		--x: 45%;
		--y: 40%;
	}
	.no {
		--x: 45%;
		--y: 68%;
	}
	button {
		cursor: pointer;
	}
	button:disabled {
		cursor: default;
	}
	button:focus-visible {
		outline: 2px solid var(--ring);
		outline-offset: 3px;
	}
	.approve.asks {
		background: var(--primary);
		animation: ask 1.5s ease-out infinite;
	}
	.approve.asks b {
		color: var(--primary-foreground);
	}
	.approve.asks .icon {
		background: color-mix(in oklab, var(--primary-foreground) 20%, transparent);
		color: var(--primary-foreground);
		box-shadow: none;
	}
	.target {
		position: absolute;
		top: var(--y);
		left: var(--x);
		filter: saturate(0.2);
		opacity: 0.55;
		scale: 0.88;
		translate: -50% -50%;
		transition:
			opacity 260ms ease-out var(--wait),
			filter 260ms ease-out var(--wait),
			scale 420ms cubic-bezier(0.3, 1.7, 0.5, 1) var(--wait);
	}
	.target.on {
		filter: none;
		opacity: 1;
		scale: 1;
	}
	.target :global(img) {
		width: 2.25rem;
		height: 2.25rem;
		border-radius: 0.625rem;
		box-shadow: 0 0 0 1px color-mix(in oklab, var(--foreground) 14%, transparent);
	}
	.t0 {
		--x: 96%;
		--y: 7%;
	}
	.t1 {
		--x: 96%;
		--y: 26%;
	}
	.t2 {
		--x: 96%;
		--y: 45%;
	}
	.tall {
		display: none;
	}
	@container (max-width: 38rem) {
		.wide {
			display: none;
		}
		.tall {
			display: block;
		}
		.run {
			inset: 1rem 0.5rem 1.5rem;
		}
		.source {
			--x: 50%;
			--y: 8%;
		}
		.check {
			--x: 50%;
			--y: 30%;
		}
		.write {
			--x: 25%;
			--y: 52%;
		}
		.save {
			--x: 75%;
			--y: 52%;
		}
		.node.write,
		.node.save {
			width: min(8.875rem, 47%);
		}
		.approve {
			--x: 25%;
			--y: 73%;
		}
		.yes {
			--x: 37%;
			--y: 41%;
		}
		.no {
			--x: 63%;
			--y: 41%;
		}
		.t0 {
			--x: 9%;
			--y: 93%;
		}
		.t1 {
			--x: 25%;
			--y: 93%;
		}
		.t2 {
			--x: 41%;
			--y: 93%;
		}
	}
	@keyframes ask {
		from {
			box-shadow: 0 0 0 0 color-mix(in oklab, var(--primary) 50%, transparent);
		}
		to {
			box-shadow: 0 0 0 0.875rem transparent;
		}
	}
	/* The smallest phones have room for the words of two branches, not for their icons. */
	@container (max-width: 17rem) {
		.write,
		.save {
			justify-content: center;
		}
		.write .icon,
		.save .icon {
			display: none;
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.node,
		.flow,
		.target {
			animation: none !important;
			transition: none !important;
		}
	}
</style>
