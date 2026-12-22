<script lang="ts">
	import Check from '@lucide/svelte/icons/check';
	import Github from '@lucide/svelte/icons/github';
	import PenLine from '@lucide/svelte/icons/pen-line';
	import { live } from '../../motion/live';
	import PostizSocialLogo from '../../PostizSocialLogo.svelte';

	/**
	 * A release becomes drafts, waits for a yes, then goes out. The Approve button works. Left alone,
	 * the run approves itself after a while so the picture keeps moving.
	 */
	const targets = [
		{ platform: 'x', time: '9:00' },
		{ platform: 'linkedin', time: '9:30' },
		{ platform: 'bluesky', time: '12:15' }
	] as const;
	/** 0 waiting, 1 release, 2 writing, 3 needs approval, 4 approved, 5 scheduled. */
	const DONE = 5;
	const holds = [500, 900, 1700, 4200, 700, 3000];
	let phase = $state(DONE);
	let timer: ReturnType<typeof setTimeout> | undefined;
	let onScreen = false;

	function go(next: number) {
		clearTimeout(timer);
		phase = next;
		if (onScreen) timer = setTimeout(() => go(phase >= DONE ? 0 : phase + 1), holds[next] ?? 1000);
	}
	function play(visible: boolean) {
		onScreen = visible;
		clearTimeout(timer);
		if (visible) go(phase >= DONE ? 0 : phase);
	}
	$effect(() => () => clearTimeout(timer));
</script>

<div class="run" use:live={play}>
	<svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
		<path class="wire" d="M12 50H37" />
		<path class="wire" d="M37 50H63" />
		<path class="wire" d="M63 50C76 50 74 20 89 20" />
		<path class="wire" d="M63 50H89" />
		<path class="wire" d="M63 50C76 50 74 80 89 80" />
		<path class="flow" class:on={phase >= 2} d="M12 50H37" />
		<path class="flow" class:on={phase >= 3} d="M37 50H63" />
		<path class="flow" class:on={phase >= 4} d="M63 50C76 50 74 20 89 20" />
		<path class="flow" class:on={phase >= 4} d="M63 50H89" />
		<path class="flow" class:on={phase >= 4} d="M63 50C76 50 74 80 89 80" />
	</svg>
	<div class="step" class:on={phase >= 1} style:--x="12%" style:--y="50%">
		<span class="node"><Github size={24} aria-hidden="true" /></span>
		<b>Release</b>
	</div>
	<div class="step" class:on={phase >= 2} class:busy={phase === 2} style:--x="37%" style:--y="50%">
		<span class="node"><PenLine size={24} aria-hidden="true" /></span>
		<b>{phase === 2 ? 'Writing' : 'Drafts'}</b>
	</div>
	<div class="step" class:on={phase >= 4} class:asks={phase === 3} style:--x="63%" style:--y="50%">
		<button type="button" class="node" disabled={phase !== 3} onclick={() => go(4)}>
			<Check size={26} strokeWidth={2.5} aria-hidden="true" />
			<span class="sr-only">Approve the sample drafts</span>
		</button>
		<b>{phase >= 4 ? 'Approved' : 'You approve'}</b>
	</div>
	{#each targets as target, index (target.platform)}
		<div
			class="step target"
			class:on={phase >= DONE}
			style:--x="89%"
			style:--y="{20 + index * 30}%"
			style:--wait="{index * 110}ms"
		>
			<span class="node"><PostizSocialLogo platform={target.platform} /></span>
			<b>{target.time}</b>
		</div>
	{/each}
</div>

<style>
	.run {
		position: relative;
		height: 100%;
	}
	svg {
		position: absolute;
		inset: 0;
		width: 100%;
		height: 100%;
	}
	path {
		fill: none;
		stroke-width: 2;
		vector-effect: non-scaling-stroke;
	}
	.wire {
		stroke: color-mix(in oklab, var(--foreground) 14%, transparent);
	}
	.flow {
		stroke: var(--primary);
		/* Longer than any wire. Lengths are in screen pixels, because the stroke does not scale. */
		stroke-dasharray: 260;
		stroke-dashoffset: 260;
		opacity: 0;
		transition: opacity 260ms ease-out;
	}
	.flow.on {
		stroke-dashoffset: 0;
		opacity: 1;
		transition: stroke-dashoffset 640ms cubic-bezier(0.5, 0, 0.2, 1);
	}
	.step {
		position: absolute;
		top: var(--y);
		left: var(--x);
		width: 0;
		height: 0;
		/* The run reads left to right in every language. */
		direction: ltr;
	}
	.node {
		position: absolute;
		display: grid;
		place-items: center;
		width: 3.5rem;
		height: 3.5rem;
		margin: -1.75rem 0 0 -1.75rem;
		border-radius: 1rem;
		background: var(--card);
		color: var(--muted-foreground);
		box-shadow:
			0 0 0 1px color-mix(in oklab, var(--foreground) 14%, transparent),
			0 0.5rem 1rem -0.5rem color-mix(in oklab, var(--art-shade) 35%, transparent);
		transition:
			background-color 260ms ease-out var(--wait, 0ms),
			color 260ms ease-out var(--wait, 0ms),
			scale 420ms cubic-bezier(0.3, 1.7, 0.5, 1) var(--wait, 0ms),
			opacity 260ms ease-out var(--wait, 0ms),
			box-shadow 260ms ease-out;
	}
	b {
		position: absolute;
		top: 2.375rem;
		left: 0;
		font-size: 0.875rem;
		font-weight: 500;
		white-space: nowrap;
		color: var(--muted-foreground);
		transform: translateX(-50%);
		transition: color 260ms ease-out;
	}
	.on b {
		color: var(--foreground);
	}
	.on .node {
		color: var(--foreground);
	}
	.busy .node {
		color: var(--primary);
	}
	.busy .node :global(svg) {
		animation: scribble 420ms ease-in-out infinite alternate;
	}
	button:not(:disabled) {
		cursor: pointer;
	}
	button:focus-visible {
		outline: 2px solid var(--ring);
		outline-offset: 3px;
	}
	.asks .node {
		background: var(--primary);
		color: var(--primary-foreground);
		animation: ask 1.4s ease-out infinite;
	}
	.asks button:hover {
		scale: 1.08;
	}
	.asks b {
		color: var(--foreground);
	}
	.on button.node {
		background: var(--primary);
		color: var(--primary-foreground);
	}
	.target .node {
		width: 2.5rem;
		height: 2.5rem;
		margin: -1.25rem 0 0 -1.25rem;
		border-radius: 0.75rem;
		scale: 0.86;
		opacity: 0.45;
	}
	.target .node :global(img) {
		width: 100%;
		height: 100%;
		border-radius: inherit;
	}
	.target.on .node {
		scale: 1;
		opacity: 1;
	}
	.target b {
		top: 1.5rem;
		font-size: 0.8125rem;
		font-variant-numeric: tabular-nums;
	}
	@keyframes ask {
		from {
			box-shadow: 0 0 0 0 color-mix(in oklab, var(--primary) 50%, transparent);
		}
		to {
			box-shadow: 0 0 0 1rem transparent;
		}
	}
	@keyframes scribble {
		from {
			rotate: -8deg;
			translate: -2px 1px;
		}
		to {
			rotate: 6deg;
			translate: 3px -1px;
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.node,
		.node :global(svg),
		.flow {
			animation: none !important;
			transition: none !important;
		}
	}
</style>
