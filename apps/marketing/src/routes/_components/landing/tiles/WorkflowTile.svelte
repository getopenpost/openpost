<script lang="ts">
	import Check from '@lucide/svelte/icons/check';
	import FilePenLine from '@lucide/svelte/icons/file-pen-line';
	import Github from '@lucide/svelte/icons/github';
	import Sparkles from '@lucide/svelte/icons/sparkles';
	import Split from '@lucide/svelte/icons/split';
	import { live } from '../../motion/live';
	import PostizSocialLogo from '../../PostizSocialLogo.svelte';

	/**
	 * The canvas from Workflows with a small sample on it. A big release is written up, waits for a
	 * yes and goes out. A bug fix takes the other branch. The two take turns until someone picks one,
	 * and the Approve button works.
	 */
	const releases = [
		{ tag: 'v3.0', about: 'New editor', big: true },
		{ tag: 'v3.0.1', about: 'Bug fix', big: false }
	] as const;
	const targets = [
		{ platform: 'x', time: '9:00' },
		{ platform: 'linkedin', time: '9:30' },
		{ platform: 'bluesky', time: '12:15' }
	] as const;
	/** Wires join node centres. `wide` reads left to right and `tall` reads down, for phones. */
	const wires = [
		{ at: 1, side: 'both', wide: 'M8 50H31', tall: 'M50 8V29' },
		{ at: 2, side: 'yes', wide: 'M31 50C44 50 42 27 55 27', tall: 'M50 29C50 41 26 39 26 51' },
		{ at: 2, side: 'no', wide: 'M31 50C44 50 42 80 55 80', tall: 'M50 29C50 41 74 39 74 51' },
		{ at: 3, side: 'yes', wide: 'M55 27H78', tall: 'M26 51V71' },
		{ at: 4, side: 'yes', wide: 'M78 27C90 27 85 13 97 13', tall: 'M26 71C26 82 12 80 12 91' },
		{ at: 4, side: 'yes', wide: 'M78 27C90 27 85 41 97 41', tall: 'M26 71V91' },
		{ at: 4, side: 'yes', wide: 'M78 27C90 27 85 69 97 69', tall: 'M26 71C26 82 40 80 40 91' }
	] as const;
	/** 0 waiting, 1 release, 2 checked, 3 written (or saved), 4 approved, 5 scheduled. */
	const DONE = 5;
	const holds = [600, 1000, 1300, 4600, 700, 3200];
	let picked = $state(0);
	let step = $state(DONE);
	let timer: ReturnType<typeof setTimeout> | undefined;
	let onScreen = false;
	let touched = false;
	const release = $derived(releases[picked] ?? releases[0]);
	const last = $derived(release.big ? DONE : 3);
	const asks = $derived(release.big && step === 3);

	function go(next: number) {
		clearTimeout(timer);
		step = next;
		if (!onScreen) return;
		const wait = next === last ? 3200 : (holds[next] ?? 1000);
		timer = setTimeout(() => {
			if (step < last) return go(step + 1);
			if (touched) return;
			picked = (picked + 1) % releases.length;
			go(0);
		}, wait);
	}
	function play(visible: boolean) {
		onScreen = visible;
		clearTimeout(timer);
		if (visible) go(step >= last ? 0 : step);
	}
	function pick(index: number) {
		touched = true;
		picked = index;
		// Without motion the run is simply shown finished.
		go(onScreen ? 0 : (releases[index] ?? releases[0]).big ? DONE : 3);
	}
	$effect(() => () => clearTimeout(timer));
	const reached = (at: number, side: string) =>
		step > at && (side === 'both' || (side === 'yes') === release.big);
</script>

<div class="canvas" use:live={play}>
	<div class="picks" role="group" aria-label="Sample release">
		{#each releases as item, index (item.tag)}
			<button type="button" aria-pressed={picked === index} onclick={() => pick(index)}>
				{item.tag}
			</button>
		{/each}
	</div>
	<div class="run">
		{#each ['wide', 'tall'] as const as shape (shape)}
			<svg class={shape} viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
				{#each wires as wire (wire.wide)}<path class="wire" d={wire[shape]} />{/each}
				{#each wires as wire (wire.wide)}
					<path class="flow" class:on={reached(wire.at, wire.side)} d={wire[shape]} />
				{/each}
			</svg>
		{/each}

		<div class="node source" class:on={step >= 1}>
			<span class="icon"><Github size={20} aria-hidden="true" /></span>
			<span class="text"><b>{release.tag}</b><span>{release.about}</span></span>
		</div>
		<div class="node check" class:on={step >= 2}>
			<span class="icon"><Split size={20} aria-hidden="true" /></span>
			<span class="text"><b>Big release?</b><span>Condition</span></span>
		</div>
		<span class="branch yes" class:on={step >= 2 && release.big}>Yes</span>
		<span class="branch no" class:on={step >= 2 && !release.big}>No</span>
		<div class="node write" class:on={step >= 3 && release.big} class:off={!release.big}>
			<span class="icon"><Sparkles size={20} aria-hidden="true" /></span>
			<span class="text"><b>Write posts</b><span>One each</span></span>
		</div>
		<div class="node save" class:on={step >= 3 && !release.big} class:off={release.big}>
			<span class="icon"><FilePenLine size={20} aria-hidden="true" /></span>
			<span class="text"><b>Save draft</b><span>For later</span></span>
		</div>
		<button
			type="button"
			class="node approve"
			class:asks
			class:on={step >= 4 && release.big}
			class:off={!release.big}
			disabled={!asks}
			onclick={() => go(4)}
		>
			<span class="icon"><Check size={20} strokeWidth={2.5} aria-hidden="true" /></span>
			<span class="text">
				<b>{step >= 4 && release.big ? 'Approved' : 'Approve'}</b>
				<span class="sr-only">the sample posts</span>
			</span>
		</button>
		{#each targets as target, index (target.platform)}
			<div
				class="target t{index}"
				class:on={step >= DONE && release.big}
				class:off={!release.big}
				style:--wait="{index * 110}ms"
			>
				<PostizSocialLogo platform={target.platform} />
				<b>{target.time}</b>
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
		gap: 0.5rem;
		width: 8.375rem;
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
	/* The branch this release does not take. */
	.off > * {
		opacity: 0.4;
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
	.text {
		display: grid;
		min-width: 0;
		font-size: 0.75rem;
		line-height: 1.35;
		color: var(--muted-foreground);
	}
	b {
		font-size: 0.8125rem;
		font-weight: 600;
		white-space: nowrap;
		color: var(--foreground);
	}
	.source {
		--x: 8%;
		--y: 50%;
		width: 7.25rem;
	}
	.check {
		--x: 31%;
		--y: 50%;
		--tint: var(--chart-4);
	}
	.write {
		--x: 55%;
		--y: 27%;
		--tint: var(--chart-3);
	}
	.save {
		--x: 55%;
		--y: 80%;
		--tint: var(--chart-2);
	}
	.approve {
		--x: 78%;
		--y: 27%;
		--tint: var(--chart-4);
		width: 7.5rem;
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
		--x: 43%;
		--y: 38.5%;
	}
	.no {
		--x: 43%;
		--y: 65%;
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
		display: grid;
		justify-items: center;
		gap: 0.1875rem;
		filter: saturate(0.2);
		opacity: 0.55;
		scale: 0.88;
		translate: -50% -1.125rem;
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
	.target b {
		padding-inline: 0.25rem;
		border-radius: 0.25rem;
		background: var(--card);
		font-size: 0.75rem;
		font-weight: 500;
		font-variant-numeric: tabular-nums;
	}
	.t0 {
		--x: 97%;
		--y: 13%;
	}
	.t1 {
		--x: 97%;
		--y: 41%;
	}
	.t2 {
		--x: 97%;
		--y: 69%;
	}
	.picks {
		position: absolute;
		z-index: 1;
		inset: auto auto 0.75rem 0.75rem;
		display: flex;
		padding: 0.1875rem;
		border-radius: 0.625rem;
		background: var(--card);
		box-shadow: 0 0 0 1px color-mix(in oklab, var(--foreground) 14%, transparent);
	}
	.picks button {
		min-height: 1.875rem;
		padding-inline: 0.625rem;
		border-radius: 0.4375rem;
		font-size: 0.8125rem;
		font-weight: 550;
		font-variant-numeric: tabular-nums;
		color: var(--muted-foreground);
	}
	.picks button[aria-pressed='true'] {
		background: color-mix(in oklab, var(--foreground) 9%, transparent);
		color: var(--foreground);
	}
	@media (pointer: coarse) {
		.picks button {
			min-height: 2.75rem;
			min-width: 2.75rem;
		}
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
			--y: 29%;
		}
		.write {
			--x: 26%;
			--y: 51%;
		}
		.save {
			--x: 74%;
			--y: 51%;
		}
		.node.write,
		.node.save {
			width: min(8.75rem, 47%);
		}
		.approve {
			--x: 26%;
			--y: 71%;
		}
		.yes {
			--x: 32%;
			--y: 40%;
		}
		.no {
			--x: 68%;
			--y: 40%;
		}
		.t0 {
			--x: 12%;
			--y: 90%;
		}
		.t1 {
			--x: 26%;
			--y: 90%;
		}
		.t2 {
			--x: 40%;
			--y: 90%;
		}
		.picks {
			inset: auto 0.75rem 0.75rem auto;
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
	@media (prefers-reduced-motion: reduce) {
		.node,
		.flow,
		.target {
			animation: none !important;
			transition: none !important;
		}
	}
</style>
