<script lang="ts">
	import CalendarClock from '@lucide/svelte/icons/calendar-clock';
	import { DitherShader } from '@openpost/ui/components/dither';
	import Check from '@lucide/svelte/icons/check';
	import Github from '@lucide/svelte/icons/github';
	import PenLine from '@lucide/svelte/icons/pen-line';
	import { WIND } from '../scenes';
	import Tile from './Tile.svelte';

	const steps = [
		{ label: 'GitHub release', Icon: Github },
		{ label: 'Draft posts', Icon: PenLine },
		{ label: 'You approve', Icon: Check },
		{ label: 'Schedule', Icon: CalendarClock }
	];
	const LAPS = [0, 1, 2, 3, 4, 5, 6, 7];
</script>

<Tile
	id="tile-workflow"
	title="Automate the first draft."
	text="Start from a release, an RSS feed, or a schedule. Add a review step before anything goes out."
	href="https://openpo.st/docs/workflows"
	link="Build your first workflow"
	tone="green"
>
	{#snippet scene()}
		<DitherShader
			class="size-full"
			field={WIND}
			palette={['transparent', '#2f8f63', '#8df0b8']}
			matrix="bayer8"
			cell={2}
			fps={40}
			stillTime={8}
		/>
	{/snippet}
	<ol class="flow">
		{#each steps as step, index (step.label)}
			<li style:--index={index}>
				<span class="node"><step.Icon size={26} strokeWidth={1.75} aria-hidden="true" /></span>
				<span class="label">{step.label}</span>
				{#if index < steps.length - 1}
					<span class="wire" aria-hidden="true">
						{#each LAPS as lap (lap)}<i style:--lap={lap}></i>{/each}
					</span>
				{/if}
			</li>
		{/each}
	</ol>
</Tile>

<style>
	.flow {
		position: absolute;
		inset: 0 clamp(1.25rem, 2.4vw, 2rem) clamp(1.5rem, 3vw, 2.5rem);
		display: grid;
		grid-template-columns: repeat(4, minmax(0, 1fr));
		align-items: center;
		--cycle: 4.8s;
	}
	li {
		position: relative;
		display: grid;
		justify-items: center;
		gap: 0.75rem;
	}
	.node {
		position: relative;
		z-index: 1;
		display: grid;
		place-items: center;
		width: clamp(3.5rem, 6vw, 5.25rem);
		aspect-ratio: 1;
		border-radius: 1.125rem;
		background: #fffaf0;
		color: #17402f;
	}
	.label {
		padding: 0.2rem 0.5rem;
		border-radius: 0.375rem;
		background: #17402f;
		font-size: clamp(0.8125rem, 1.1vw, 0.9375rem);
		font-weight: 550;
		line-height: 1.2;
		text-align: center;
	}
	/* A dotted wire between nodes, and a packet of cells that travels along it. */
	.wire {
		position: absolute;
		inset: calc(clamp(3.5rem, 6vw, 5.25rem) / 2 - 3px) auto auto
			calc(50% + clamp(3.5rem, 6vw, 5.25rem) / 2 + 6px);
		width: calc(100% - clamp(3.5rem, 6vw, 5.25rem) - 12px);
		height: 6px;
		overflow: clip;
		background: repeating-linear-gradient(90deg, #fffaf0aa 0 3px, transparent 3px 9px) 0 1px / 100%
			3px no-repeat;
	}
	i {
		position: absolute;
		inset: 0 auto auto 0;
		width: 6px;
		height: 6px;
		background: var(--art-amber);
		opacity: 0;
	}
	:global([data-live]) .node {
		animation: receive var(--cycle) calc(var(--index) * 1.2s) infinite;
	}
	:global([data-live]) i {
		width: 100%;
		background: linear-gradient(var(--art-amber) 0 0) 0 0 / 6px 6px no-repeat;
		animation: travel var(--cycle) calc(var(--index) * 1.2s + 0.3s + var(--lap) * 45ms) infinite
			linear;
	}
	@keyframes receive {
		0% {
			background: #fffaf0;
			transform: none;
		}
		3% {
			background: var(--art-amber);
			transform: scale(1.1);
		}
		16% {
			background: #fffaf0;
			transform: none;
		}
	}
	@keyframes travel {
		0% {
			opacity: 1;
			transform: none;
		}
		17% {
			opacity: 1;
			transform: translateX(100%);
		}
		17.1%,
		100% {
			opacity: 0;
			transform: translateX(100%);
		}
	}
	@media (max-width: 480px) {
		.node :global(svg) {
			width: 22px;
		}
	}
</style>
