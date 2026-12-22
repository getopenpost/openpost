<script lang="ts">
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';

	/** A small pile of files. It fans open when files hang over the drop area, ready to take them. */
	let { open = false }: { open?: boolean } = $props();
</script>

<span class="pile" class:open aria-hidden="true">
	<span class="sheet"></span>
	<span class="sheet"></span>
	<span class="sheet top"><ThemeIcon role="upload" class="size-5.5" /></span>
</span>

<style>
	.pile {
		position: relative;
		width: 3.5rem;
		height: 4rem;
		margin-bottom: 1rem;
	}
	.sheet {
		position: absolute;
		inset: 0;
		display: grid;
		place-items: center;
		border: 1px solid var(--border);
		border-radius: 0.75rem;
		background: var(--card);
		box-shadow: 0 1px 2px rgb(0 0 0 / 8%);
		transform: rotate(var(--tilt)) translateX(var(--slide));
		transform-origin: 50% 110%;
		transition:
			transform 320ms cubic-bezier(0.34, 1.4, 0.64, 1),
			border-color 160ms;
	}
	.sheet:nth-child(1) {
		--tilt: -5deg;
		--slide: -2px;
	}
	.sheet:nth-child(2) {
		--tilt: 5deg;
		--slide: 2px;
	}
	.top {
		--tilt: 0deg;
		--slide: 0px;
		color: var(--primary);
	}
	.open .sheet:nth-child(1) {
		--tilt: -18deg;
		--slide: -9px;
	}
	.open .sheet:nth-child(2) {
		--tilt: 18deg;
		--slide: 9px;
	}
	.open .sheet {
		border-color: color-mix(in oklab, var(--primary) 45%, var(--border));
	}
	.open .top {
		transform: translateY(-4px);
	}
	@media (hover: hover) {
		:global(button:enabled:hover) > .pile:not(.open) .sheet:nth-child(1) {
			--tilt: -10deg;
			--slide: -5px;
		}
		:global(button:enabled:hover) > .pile:not(.open) .sheet:nth-child(2) {
			--tilt: 10deg;
			--slide: 5px;
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.sheet {
			transition: border-color 160ms;
		}
	}
</style>
