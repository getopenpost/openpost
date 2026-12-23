<script module lang="ts">
	export interface ColorPaletteOption<T extends string = string> {
		id: T;
		label: string;
	}
</script>

<script lang="ts" generics="T extends string">
	import { tick } from 'svelte';
	import { glide } from '@openpost/ui/motion';
	let {
		palettes,
		active,
		label,
		onselect
	}: {
		palettes: readonly ColorPaletteOption<T>[];
		active: T;
		label: string;
		onselect: (palette: T) => void;
	} = $props();
	let tablist: HTMLDivElement;

	$effect(() => {
		void active;
		void tick().then(() => {
			if (!tablist) return;
			tablist
				.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')
				?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
		});
	});

	function selectFromKeyboard(event: KeyboardEvent, index: number): void {
		let nextIndex = index;
		if (event.key === 'ArrowLeft') nextIndex = (index - 1 + palettes.length) % palettes.length;
		else if (event.key === 'ArrowRight') nextIndex = (index + 1) % palettes.length;
		else if (event.key === 'Home') nextIndex = 0;
		else if (event.key === 'End') nextIndex = palettes.length - 1;
		else return;

		const next = palettes[nextIndex];
		if (!next) return;
		event.preventDefault();
		onselect(next.id);
		const currentTarget = event.currentTarget;
		if (!(currentTarget instanceof HTMLElement)) return;
		const tablist = currentTarget.closest('[role="tablist"]');
		const tab = tablist?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[nextIndex];
		tab?.focus();
	}
</script>

<div class="palette-tabs-shell">
	<div
		bind:this={tablist}
		class="flex min-w-0 items-center gap-0.5 overflow-x-auto"
		role="tablist"
		aria-label={label}
		data-color-palette-tabs
		{@attach glide()}
	>
		{#each palettes as palette, index (palette.id)}
			<button
				type="button"
				class="palette-tab"
				class:palette-tab-active={active === palette.id}
				role="tab"
				aria-selected={active === palette.id}
				tabindex={active === palette.id ? 0 : -1}
				onclick={() => onselect(palette.id)}
				onkeydown={(event) => selectFromKeyboard(event, index)}
			>
				{palette.label}
			</button>
		{/each}
	</div>
</div>

<style>
	.palette-tabs-shell {
		position: relative;
		min-width: 0;
	}
	@media (max-width: 40rem) {
		.palette-tabs-shell::after {
			position: absolute;
			top: 0;
			right: 0;
			bottom: 0;
			width: 1rem;
			background: linear-gradient(to left, var(--video-editor-panel), transparent);
			content: '';
			pointer-events: none;
		}
	}
	.palette-tab {
		position: relative;
		display: flex;
		align-items: center;
		height: 2.25rem;
		flex: 0 0 auto;
		padding-inline: 0.5rem;
		font-size: 12px;
		font-weight: 500;
		color: var(--video-editor-muted);
	}
	.palette-tab:hover {
		color: var(--video-editor-text);
	}
	.palette-tab:focus-visible {
		outline: 2px solid var(--video-editor-focus);
		outline-offset: -2px;
	}
	.palette-tab::after {
		position: absolute;
		inset: auto 0 0;
		height: 2px;
		background: var(--video-editor-accent);
		content: '';
		opacity: 0;
	}
	.palette-tab-active::after {
		opacity: 1;
	}
	.palette-tab-active {
		color: var(--video-editor-text);
	}
	@media (pointer: coarse) {
		.palette-tab {
			height: 2.75rem;
			min-width: 2.75rem;
		}
	}
</style>
