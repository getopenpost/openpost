<script lang="ts">
	import type { Snippet } from 'svelte';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';

	/** One group of theme choices. Closed, it still says what is chosen and whether it needs a look. */
	interface Props {
		id: string;
		title: string;
		value?: string;
		/** A colour drawn beside the value. */
		swatch?: string;
		open: boolean;
		onToggle: () => void;
		children: Snippet;
	}

	let { id, title, value = '', swatch, open, onToggle, children }: Props = $props();
</script>

<section>
	<h3>
		<button
			type="button"
			id={`essentials-${id}`}
			aria-expanded={open}
			aria-controls={`essentials-${id}-body`}
			class="flex min-h-12 w-full items-center gap-2 px-4 text-start text-sm hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset"
			onclick={onToggle}
		>
			<span class="min-w-0 flex-1 truncate font-semibold">{title}</span>
			{#if !open}
				{#if swatch}
					<span
						class="size-4 shrink-0 rounded-full border border-foreground/15"
						style:background={swatch}
						aria-hidden="true"
					></span>
				{/if}
				<span class="max-w-[55%] truncate text-muted-foreground">{value}</span>
			{/if}
			<ThemeIcon
				role="chevron-down"
				class={[
					'size-4 shrink-0 text-muted-foreground transition-transform duration-150 motion-reduce:transition-none',
					open && 'rotate-180'
				]}
			/>
		</button>
	</h3>
	{#if open}
		<div id={`essentials-${id}-body`} class="space-y-2.5 px-4 pt-1 pb-5">
			{@render children()}
		</div>
	{/if}
</section>
