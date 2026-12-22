<script lang="ts">
	import * as Dialog from '@openpost/ui/components/dialog';
	import { getPlatformColor } from '#lib/utils.ts';
	import Logo from './Logo.svelte';
	import PlatformIcon from './platform-icon.svelte';

	/**
	 * OpenPost and a network with the line between them. The line fills as the form does, carries a
	 * pulse while the network answers, and breaks when a connection is refused or about to be removed.
	 */
	interface Props {
		platform: string;
		/** Share of the connection details that are filled in, from 0 to 1. */
		progress?: number;
		busy?: boolean;
		broken?: boolean;
		class?: string;
	}

	let { platform, progress = 0, busy = false, broken = false, class: className }: Props = $props();

	const filled = $derived(broken ? 0 : busy ? 1 : Math.min(1, Math.max(0, progress)));
	const state = $derived(broken ? 'broken' : busy ? 'busy' : filled === 1 ? 'ready' : 'open');
</script>

<Dialog.Stage class={className}>
	<div class="join" data-state={state}>
		<span class="tile start"><Logo width={26} height={26} decorative /></span>
		<span class="line">
			<span class="fill" style:transform={`scaleX(${filled})`}></span>
			<span class="pulse"></span>
			<span class="gap"></span>
		</span>
		<span class="tile end">
			<span class={['network', getPlatformColor(platform)]}>
				<PlatformIcon {platform} class="size-4.5" />
			</span>
		</span>
	</div>
</Dialog.Stage>

<style>
	.join {
		display: flex;
		align-items: center;
		--nudge: 0px;
	}
	.join[data-state='ready'] {
		--nudge: 5px;
	}
	.join[data-state='busy'] {
		--nudge: 9px;
	}
	.join[data-state='broken'] {
		--nudge: -5px;
	}
	.tile {
		z-index: 1;
		display: grid;
		place-items: center;
		width: 3.25rem;
		height: 3.25rem;
		border: 1px solid var(--border);
		border-radius: 0.875rem;
		background: var(--card);
		box-shadow: 0 1px 2px rgb(0 0 0 / 8%);
		transition:
			translate 320ms cubic-bezier(0.34, 1.4, 0.64, 1),
			border-color 200ms;
	}
	.start {
		translate: var(--nudge);
	}
	.end {
		translate: calc(var(--nudge) * -1);
	}
	:global([dir='rtl']) .start {
		translate: calc(var(--nudge) * -1);
	}
	:global([dir='rtl']) .end {
		translate: var(--nudge);
	}
	.join:is([data-state='ready'], [data-state='busy']) .tile {
		border-color: color-mix(in oklab, var(--action-focal) 55%, var(--border));
	}
	/* The same coloured disc the account list uses. */
	.network {
		display: grid;
		place-items: center;
		width: 2rem;
		height: 2rem;
		border-radius: 999px;
		color: white;
	}
	.line {
		position: relative;
		width: 5.5rem;
		height: 2px;
		background: repeating-linear-gradient(90deg, var(--border) 0 5px, transparent 5px 10px);
	}
	.fill {
		position: absolute;
		inset: 0;
		background: var(--action-focal);
		transform-origin: 0 50%;
		transition: transform 360ms cubic-bezier(0.16, 1, 0.3, 1);
	}
	:global([dir='rtl']) .fill {
		transform-origin: 100% 50%;
	}
	.pulse {
		position: absolute;
		inset-block-start: 50%;
		inset-inline-start: 0;
		width: 8px;
		height: 8px;
		margin-block-start: -4px;
		border-radius: 999px;
		background: var(--action-focal);
		opacity: 0;
	}
	.join[data-state='busy'] .pulse {
		opacity: 1;
		animation: travel 900ms cubic-bezier(0.65, 0, 0.35, 1) infinite alternate;
	}
	/* The line is 5.5rem long and the dot starts and stops 4px inside it. */
	@keyframes travel {
		from {
			translate: 4px;
		}
		to {
			translate: calc(5.5rem - 12px);
		}
	}
	@keyframes travel-back {
		from {
			translate: -4px;
		}
		to {
			translate: calc(12px - 5.5rem);
		}
	}
	:global([dir='rtl']) .join[data-state='busy'] .pulse {
		animation-name: travel-back;
	}
	/* The break: a piece drops out of the middle of the line. */
	.gap {
		position: absolute;
		inset-block: -4px;
		inset-inline: calc(50% - 9px);
		background: var(--background);
		scale: 0 1;
		transition: scale 200ms cubic-bezier(0.16, 1, 0.3, 1);
	}
	.join[data-state='broken'] .gap {
		scale: 1;
	}
	.join[data-state='broken'] .line {
		background: repeating-linear-gradient(90deg, var(--destructive) 0 5px, transparent 5px 10px);
	}
	@media (prefers-reduced-motion: reduce) {
		.join[data-state='busy'] .pulse {
			inset-inline-start: calc(50% - 4px);
			animation: none;
		}
	}
</style>
