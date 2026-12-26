<script lang="ts" generics="Id extends string">
	import type { Snippet } from 'svelte';
	import { segments } from '@openpost/ui/motion';

	/** One choice out of a few, as tiles or as a segmented track. Arrow keys move and choose. */
	interface Option {
		id: Id;
		name: string;
	}
	interface Props {
		label: string;
		value: Id | undefined;
		options: readonly Option[];
		onchoose: (id: Id) => void;
		/** What a tile shows. Without it the options are words in a segmented track. */
		tile?: Snippet<[Option]>;
		class?: string;
		optionClass?: string;
	}

	let {
		label,
		value,
		options,
		onchoose,
		tile,
		class: className = '',
		optionClass = ''
	}: Props = $props();
	const rove = $derived(options.some(({ id }) => id === value) ? value : options[0]?.id);

	function move(event: KeyboardEvent & { currentTarget: HTMLElement }) {
		const forward = event.key === 'ArrowRight' || event.key === 'ArrowDown';
		if (!forward && event.key !== 'ArrowLeft' && event.key !== 'ArrowUp') return;
		event.preventDefault();
		const at = options.findIndex(({ id }) => id === rove);
		const next = options.at((at + (forward ? 1 : -1) + options.length) % options.length)!;
		onchoose(next.id);
		event.currentTarget
			.closest('[role=radiogroup]')
			?.querySelector<HTMLElement>(`[data-choice="${next.id}"]`)
			?.focus();
	}
	const track = (node: HTMLElement) => (tile ? undefined : segments(node));
</script>

<div
	role="radiogroup"
	aria-label={label}
	class={[!tile && 'segments flex gap-0.5 rounded-lg bg-muted p-0.5 before:rounded-md!', className]}
	{@attach track}
>
	{#each options as option (option.id)}
		{@const checked = option.id === value}
		<button
			type="button"
			role="radio"
			aria-checked={checked}
			aria-label={tile ? option.name : undefined}
			tabindex={option.id === rove ? 0 : -1}
			data-choice={option.id}
			class={[
				'min-w-0 transition-[color,border-color,box-shadow] outline-none focus-visible:ring-2 focus-visible:ring-ring',
				tile
					? 'overflow-hidden rounded-md border text-xs hover:border-foreground/40'
					: 'h-8 flex-1 truncate rounded-md px-2 text-sm hover:text-foreground [@media(pointer:coarse)]:h-11',
				tile && (checked ? 'border-foreground ring-1 ring-foreground' : 'border-border'),
				checked ? 'text-foreground' : 'text-muted-foreground',
				optionClass
			]}
			onclick={() => onchoose(option.id)}
			onkeydown={move}
		>
			{#if tile}{@render tile(option)}{:else}{option.name}{/if}
		</button>
	{/each}
</div>
