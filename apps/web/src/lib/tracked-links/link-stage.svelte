<script lang="ts">
	import * as Dialog from '@openpost/ui/components/dialog';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { destinationLabel, parseDestination } from './utm.ts';

	interface Stop {
		url: string;
		/** Share of visitors, when they are split. */
		weight?: number;
		/** Visitors only go here after a set time. */
		later?: boolean;
	}

	/** The short link on one side, where it sends people on the other, redrawn as the form fills. */
	let {
		domain,
		ending,
		stops,
		tagged = false
	}: { domain: string; ending: string; stops: Stop[]; tagged?: boolean } = $props();

	const ROW = 30;
	const GAP = 6;
	const shown = $derived(stops.slice(0, 3));
	const total = $derived(stops.reduce((sum, stop) => sum + (stop.weight || 0), 0));
	const height = $derived(shown.length * ROW + (shown.length - 1) * GAP);
	const share = (weight: number | undefined) =>
		weight && total ? `${Math.round((weight / total) * 100)}%` : '';
</script>

<Dialog.Stage class="px-4">
	<div class="route">
		<div class="short" dir="ltr">
			<span class="domain">{domain}</span>
			<span class="ending" class:auto={!ending}>/{ending || '•••'}</span>
		</div>
		<svg viewBox={`0 0 56 ${height}`} style:height={`${height}px`} fill="none">
			{#each shown as stop, index (index)}
				{@const y = index * (ROW + GAP) + ROW / 2}
				{@const d = `M0 ${height / 2}C28 ${height / 2} 28 ${y} 56 ${y}`}
				<path class="guide" {d} />
				<path
					class="live"
					class:later={stop.later}
					class:on={Boolean(parseDestination(stop.url))}
					pathLength="1"
					{d}
				/>
			{/each}
		</svg>
		<div class="stops" dir="ltr">
			{#each shown as stop, index (index)}
				{@const valid = Boolean(parseDestination(stop.url))}
				<div class="stop" class:valid>
					<span class="truncate">{valid ? destinationLabel(stop.url) : 'https://'}</span>
					{#if stop.later}
						<ThemeIcon role="time" class="ms-auto size-3.5 shrink-0" />
					{:else if share(stop.weight)}
						<span class="ms-auto shrink-0 tabular-nums">{share(stop.weight)}</span>
					{/if}
				</div>
			{/each}
		</div>
		{#if tagged}<span class="utm" dir="ltr">?utm</span>{/if}
	</div>
</Dialog.Stage>

<style>
	.route {
		position: relative;
		display: grid;
		grid-template-columns: minmax(0, 1fr) 56px minmax(0, 1.15fr);
		align-items: center;
		width: 100%;
	}
	.short,
	.stop {
		min-width: 0;
		border: 1px solid var(--border);
		background: var(--card);
	}
	.short {
		display: grid;
		padding: 0.5rem 0.75rem;
		border-radius: 0.75rem;
	}
	.domain,
	.ending {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.domain {
		color: var(--muted-foreground);
		font-size: 0.75rem;
		line-height: 1rem;
	}
	.ending {
		font-size: 1rem;
		font-weight: 600;
		line-height: 1.375rem;
	}
	.auto {
		color: var(--muted-foreground);
	}
	svg {
		width: 56px;
	}
	:global([dir='rtl']) svg {
		scale: -1 1;
	}
	path {
		stroke-width: 2;
	}
	.guide {
		stroke: var(--border);
		stroke-dasharray: 4 4;
	}
	.live {
		stroke: var(--action-focal);
		stroke-dasharray: 1;
		stroke-dashoffset: 1;
		opacity: 0;
		transition:
			stroke-dashoffset 420ms cubic-bezier(0.16, 1, 0.3, 1),
			opacity 120ms;
	}
	.live.on {
		stroke-dashoffset: 0;
		opacity: 1;
	}
	.live.later.on {
		opacity: 0.45;
	}
	.stops {
		display: grid;
		gap: 6px;
		min-width: 0;
	}
	.stop {
		display: flex;
		align-items: center;
		gap: 0.5rem;
		height: 30px;
		padding-inline: 0.625rem;
		border-radius: 0.5rem;
		color: var(--muted-foreground);
		font-size: 0.75rem;
		transition:
			color 160ms,
			opacity 160ms,
			translate 260ms cubic-bezier(0.16, 1, 0.3, 1);
		@starting-style {
			opacity: 0;
			translate: 0 -0.375rem;
		}
	}
	.stop.valid {
		color: var(--foreground);
	}
	/* Tracking rides on the line: it is added on the way, not to either address. */
	.utm {
		position: absolute;
		inset-inline-start: calc((100% - 56px) / 2.15 + 28px);
		top: 50%;
		padding: 0.0625rem 0.3125rem;
		border: 1px solid var(--border);
		border-radius: 999px;
		background: var(--card);
		font-size: 0.625rem;
		line-height: 0.875rem;
		transform: translate(-50%, -50%);
		transition:
			opacity 160ms,
			scale 260ms cubic-bezier(0.34, 1.4, 0.64, 1);
		@starting-style {
			opacity: 0;
			scale: 0.7;
		}
	}
	:global([dir='rtl']) .utm {
		transform: translate(50%, -50%);
	}
	@media (prefers-reduced-motion: reduce) {
		.live {
			transition: opacity 160ms;
		}
		.stop,
		.utm {
			@starting-style {
				scale: 1;
				translate: none;
			}
		}
	}
</style>
