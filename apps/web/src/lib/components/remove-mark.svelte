<script lang="ts">
	/**
	 * The mark beside a destructive question. While the reader is on the confirm button the bin opens,
	 * or the stop sign finishes its stroke. Pressing it shuts the bin.
	 */
	let {
		kind = 'trash',
		armed = false,
		pending = false
	}: { kind?: 'trash' | 'stop'; armed?: boolean; pending?: boolean } = $props();
</script>

<span class="mark" class:armed={armed && !pending} class:pending aria-hidden="true">
	<svg
		viewBox="0 0 24 24"
		width="22"
		height="22"
		fill="none"
		stroke="currentColor"
		stroke-width="1.75"
		stroke-linecap="round"
		stroke-linejoin="round"
	>
		{#if kind === 'trash'}
			<path d="M19 7v12.5a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V7M10 11.5v5.5M14 11.5v5.5" />
			<path
				class="lid"
				d="M3.5 6.5h17M8.5 6.5v-1.7a1.8 1.8 0 0 1 1.8-1.8h3.4a1.8 1.8 0 0 1 1.8 1.8v1.7"
			/>
		{:else}
			<circle cx="12" cy="12" r="9" />
			<path class="stroke" pathLength="1" d="m5.7 5.7 12.6 12.6" />
		{/if}
	</svg>
</span>

<style>
	.mark {
		display: grid;
		place-items: center;
		width: 2.75rem;
		height: 2.75rem;
		border-radius: 0.75rem;
		background: color-mix(in oklab, var(--destructive) 12%, transparent);
		color: var(--action-destructive-foreground, var(--destructive));
		transition: background-color 160ms;
	}
	.mark.armed {
		background: color-mix(in oklab, var(--destructive) 22%, transparent);
	}
	svg {
		overflow: visible;
	}
	.lid {
		transform-origin: 20.5px 6.5px;
		transition: transform 220ms cubic-bezier(0.34, 1.5, 0.64, 1);
	}
	.armed .lid {
		transform: translateY(-1.5px) rotate(20deg);
	}
	.stroke {
		stroke-dasharray: 1 1.2;
		stroke-dashoffset: 0.62;
		transition: stroke-dashoffset 240ms cubic-bezier(0.16, 1, 0.3, 1);
	}
	:is(.armed, .pending) .stroke {
		stroke-dashoffset: 0;
	}
	.pending .lid {
		transition: transform 120ms cubic-bezier(0.4, 0, 0.2, 1);
	}
	.pending svg:has(.lid) {
		animation: swallow 260ms 100ms cubic-bezier(0.34, 1.4, 0.64, 1);
	}
	@keyframes swallow {
		40% {
			transform: scale(1.08, 0.9);
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.lid,
		.armed .lid {
			transform: none;
		}
		.pending svg:has(.lid) {
			animation: none;
		}
	}
</style>
