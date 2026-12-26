<script lang="ts" generics="Id extends string">
	import type { Snippet } from 'svelte';

	/** One choice out of a few pictures. Arrow keys move and choose. */
	interface Option {
		id: Id;
		name: string;
	}
	interface Props {
		label: string;
		value: Id | undefined;
		options: readonly Option[];
		onchoose: (id: Id) => void;
		tile: Snippet<[Option]>;
		class?: string;
	}

	let { label, value, options, onchoose, tile, class: className = '' }: Props = $props();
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
</script>

<div role="radiogroup" aria-label={label} class={className}>
	{#each options as option (option.id)}
		{@const checked = option.id === value}
		<button
			type="button"
			role="radio"
			aria-checked={checked}
			aria-label={option.name}
			tabindex={option.id === rove ? 0 : -1}
			data-choice={option.id}
			class={[
				'min-w-0 overflow-hidden rounded-md border text-xs transition-[color,border-color,box-shadow] outline-none hover:border-foreground/40 focus-visible:ring-2 focus-visible:ring-ring',
				checked
					? 'border-foreground text-foreground ring-1 ring-foreground'
					: 'border-border text-muted-foreground'
			]}
			onclick={() => onchoose(option.id)}
			onkeydown={move}
		>
			{@render tile(option)}
		</button>
	{/each}
</div>
