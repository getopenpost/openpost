<script lang="ts">
	import { Tip } from '#lib/components/ui/tooltip/index.ts';
	import { Button } from '#lib/components/ui/button/index.ts';
	import { ThemeIcon } from '#lib/themes/icons/index.ts';
	import { m } from '#lib/paraglide/messages.js';
	let {
		index,
		count,
		maximum,
		onmove,
		onduplicate,
		onremove
	}: {
		index: number;
		count: number;
		maximum: number;
		onmove?: (direction: -1 | 1) => void;
		onduplicate: () => void;
		onremove: () => void;
	} = $props();
</script>

<div class="flex items-center gap-0.5">
	{#if onmove}
		<Tip label={m.templates_move_up()}>
			{#snippet trigger(tipProps)}
				<Button
					{...tipProps}
					variant="ghost"
					size="icon-sm"
					disabled={index === 0}
					onclick={() => onmove?.(-1)}
					aria-label={m.templates_move_up()}><ThemeIcon role="arrow-up" class="size-3.5" /></Button
				>
			{/snippet}
		</Tip>
		<Tip label={m.templates_move_down()}>
			{#snippet trigger(tipProps)}
				<Button
					{...tipProps}
					variant="ghost"
					size="icon-sm"
					disabled={index === count - 1}
					onclick={() => onmove?.(1)}
					aria-label={m.templates_move_down()}
					><ThemeIcon role="arrow-down" class="size-3.5" /></Button
				>
			{/snippet}
		</Tip>
	{/if}
	<Tip label={m.templates_duplicate()} hint={count >= maximum ? m.tip_list_full() : ''}>
		{#snippet trigger(tipProps)}
			<!-- A disabled button gets no pointer events, so the wrapper carries its tooltip. -->
			<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
			<span {...tipProps} tabindex={count >= maximum ? 0 : undefined} class="inline-flex">
				<Button
					variant="ghost"
					size="icon-sm"
					disabled={count >= maximum}
					onclick={onduplicate}
					aria-label={m.templates_duplicate()}><ThemeIcon role="copy" class="size-3.5" /></Button
				>
			</span>
		{/snippet}
	</Tip>
	<Tip label={m.common_delete()} hint={count <= 1 ? m.tip_keep_one() : ''}>
		{#snippet trigger(tipProps)}
			<!-- A disabled button gets no pointer events, so the wrapper carries its tooltip. -->
			<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
			<span {...tipProps} tabindex={count <= 1 ? 0 : undefined} class="inline-flex">
				<Button
					variant="ghost"
					size="icon-sm"
					disabled={count <= 1}
					onclick={onremove}
					aria-label={m.common_delete()}><ThemeIcon role="delete" class="size-3.5" /></Button
				>
			</span>
		{/snippet}
	</Tip>
</div>
