<!--
	One motion preset: a glyph that shows where the layer starts and ends, and plays the motion
	on hover or focus (reduced motion keeps the still glyph). Click applies with the panel's mode;
	Alt-click adds the preset as a separate layer.
-->
<script lang="ts">
	import { Tip } from '@openpost/ui/components/tooltip';
	import type { MotionPreset } from '#lib/video-editor/timeline/motion-presets.ts';

	let {
		preset,
		label,
		title,
		disabled = false,
		onapply
	}: {
		preset: MotionPreset;
		label: string;
		title: string;
		disabled?: boolean;
		onapply: (asLayer: boolean) => void;
	} = $props();

	const kind = $derived(preset.thumbnail.kind);
	const angle = $derived(preset.thumbnail.angle ?? 0);
	/** Exits start in place and leave; entrances arrive. */
	const leaving = $derived(preset.category === 'exit');
	// Offset of the moving card for slides, in the 40x28 glyph box.
	const offset = $derived(
		kind === 'slide'
			? {
					x: angle === 0 ? -14 : angle === 180 ? 14 : 0,
					y: angle === 90 ? -9 : angle === 270 ? 9 : 0
				}
			: { x: 0, y: 0 }
	);
</script>

<Tip label={title}>
	{#snippet trigger(props)}
		<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
		<span {...props} class="flex min-w-0 *:flex-1" tabindex={disabled ? 0 : undefined}>
			<button
				type="button"
				class="motion-tile"
				{disabled}
				aria-label={title}
				data-kind={kind}
				data-leaving={leaving}
				style:--from-x={`${leaving ? 0 : offset.x}px`}
				style:--from-y={`${leaving ? 0 : offset.y}px`}
				style:--to-x={`${leaving ? -offset.x : 0}px`}
				style:--to-y={`${leaving ? -offset.y : 0}px`}
				onclick={(event) => onapply(event.altKey)}
			>
				<svg class="glyph" viewBox="-20 -14 40 28" aria-hidden="true">
					<rect class="frame" x="-19" y="-13" width="38" height="26" rx="3" />
					{#if kind === 'slide'}
						<rect
							class="ghost"
							x={-7 + (leaving ? 0 : offset.x)}
							y={-5 + (leaving ? 0 : offset.y)}
							width="14"
							height="10"
							rx="2"
						/>
					{/if}
					<g class="card">
						<rect x="-7" y="-5" width="14" height="10" rx="2" />
					</g>
				</svg>
				<span class="label">{label}</span>
			</button>
		</span>
	{/snippet}
</Tip>

<style>
	.motion-tile {
		display: flex;
		min-width: 0;
		flex-direction: column;
		align-items: stretch;
		gap: 0.125rem;
		border: 1px solid var(--video-editor-border);
		border-radius: 0.375rem;
		padding: 0.25rem 0.125rem;
		background: var(--video-editor-control);
		color: var(--video-editor-text);
		cursor: pointer;
		transition: border-color 160ms ease-out;
	}
	.motion-tile:hover:not(:disabled) {
		border-color: var(--video-editor-focus-border, var(--video-editor-focus));
	}
	.motion-tile:focus-visible {
		outline: 2px solid var(--video-editor-focus);
		outline-offset: 1px;
	}
	.motion-tile:disabled {
		cursor: not-allowed;
		opacity: 0.45;
	}
	.glyph {
		width: 2.5rem;
		height: 1.75rem;
		align-self: center;
		overflow: hidden;
	}
	.frame {
		fill: var(--video-editor-canvas, var(--video-editor-panel));
		stroke: var(--video-editor-border);
		stroke-width: 1;
	}
	.ghost {
		fill: none;
		stroke: var(--video-editor-muted);
		stroke-dasharray: 2 2;
		stroke-width: 1;
		opacity: 0.6;
	}
	.card {
		fill: var(--video-editor-primary);
		transform-box: fill-box;
		transform-origin: center;
		transform: translate(var(--to-x), var(--to-y));
	}
	/* Still pose: entrances show the card in place, exits show it about to leave. */
	.motion-tile[data-kind='fade'] .card {
		opacity: 0.85;
	}
	.motion-tile[data-kind='scale'] .card,
	.motion-tile[data-kind='pulse'] .card {
		transform: scale(0.8);
	}
	.motion-tile[data-kind='spin'] .card {
		transform: rotate(-20deg);
	}
	.label {
		overflow: hidden;
		font-size: 0.75rem;
		line-height: 1rem;
		text-align: center;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.motion-tile:is(:hover, :focus-visible):not(:disabled) .card {
		animation: 900ms cubic-bezier(0.16, 1, 0.3, 1) infinite;
	}
	.motion-tile:is(:hover, :focus-visible):not(:disabled)[data-kind='slide'] .card {
		animation-name: motion-tile-slide;
	}
	.motion-tile[data-leaving='true']:is(:hover, :focus-visible):not(:disabled)[data-kind='slide']
		.card {
		animation-name: motion-tile-slide-out;
	}
	.motion-tile:is(:hover, :focus-visible):not(:disabled)[data-kind='fade'] .card {
		animation-name: motion-tile-fade;
	}
	.motion-tile:is(:hover, :focus-visible):not(:disabled)[data-kind='scale'] .card {
		animation-name: motion-tile-scale;
	}
	.motion-tile:is(:hover, :focus-visible):not(:disabled)[data-kind='pulse'] .card {
		animation: motion-tile-pulse 700ms ease-in-out infinite alternate;
	}
	.motion-tile:is(:hover, :focus-visible):not(:disabled)[data-kind='spin'] .card {
		animation-name: motion-tile-spin;
	}
	.motion-tile:is(:hover, :focus-visible):not(:disabled)[data-kind='bounce'] .card {
		animation: motion-tile-bounce 900ms cubic-bezier(0.2, 1.5, 0.4, 1) infinite;
	}
	.motion-tile:is(:hover, :focus-visible):not(:disabled)[data-kind='shake'] .card {
		animation: motion-tile-shake 450ms ease-in-out infinite;
	}
	.motion-tile:is(:hover, :focus-visible):not(:disabled)[data-kind='wobble'] .card {
		animation: motion-tile-wobble 650ms ease-in-out infinite;
	}
	.motion-tile:is(:hover, :focus-visible):not(:disabled)[data-kind='flash'] .card {
		animation: motion-tile-flash 600ms steps(2) infinite;
	}
	/* Exits play the entrance backwards: in place, then gone. */
	.motion-tile[data-leaving='true']:is(:hover, :focus-visible):not(:disabled):not(
			[data-kind='slide']
		)
		.card {
		animation-direction: reverse;
	}
	@keyframes motion-tile-slide {
		from {
			transform: translate(var(--from-x), var(--from-y));
			opacity: 0.2;
		}
		to {
			transform: translate(var(--to-x), var(--to-y));
			opacity: 1;
		}
	}
	@keyframes motion-tile-slide-out {
		from {
			transform: translate(var(--from-x), var(--from-y));
		}
		to {
			transform: translate(var(--to-x), var(--to-y));
			opacity: 0.2;
		}
	}
	@keyframes motion-tile-fade {
		from {
			opacity: 0;
		}
		to {
			opacity: 1;
		}
	}
	@keyframes motion-tile-scale {
		from {
			transform: scale(0.2);
		}
		to {
			transform: scale(1);
		}
	}
	@keyframes motion-tile-pulse {
		to {
			transform: scale(1.15);
		}
	}
	@keyframes motion-tile-spin {
		from {
			transform: rotate(-180deg) scale(0.4);
		}
		to {
			transform: rotate(0) scale(1);
		}
	}
	@keyframes motion-tile-bounce {
		from {
			transform: translateY(-9px);
		}
		to {
			transform: translateY(0);
		}
	}
	@keyframes motion-tile-shake {
		25% {
			transform: translateX(-3px);
		}
		75% {
			transform: translateX(3px);
		}
	}
	@keyframes motion-tile-wobble {
		25% {
			transform: rotate(-8deg);
		}
		75% {
			transform: rotate(8deg);
		}
	}
	@keyframes motion-tile-flash {
		50% {
			opacity: 0.2;
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.motion-tile {
			transition: none;
		}
		.motion-tile .card {
			animation: none !important;
		}
	}
</style>
