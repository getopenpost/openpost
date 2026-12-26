<script lang="ts" generics="Id extends string">
	import type { Snippet } from 'svelte';
	import * as Select from '@openpost/ui/components/select';

	/** One choice out of a longer list. */
	interface Option {
		id: Id;
		name: string;
	}
	interface Props {
		label: string;
		value: Id | undefined;
		options: readonly Option[];
		onchoose: (id: Id) => void;
		/** Draws an option in the list and in the field, such as a font in its own face. */
		option?: Snippet<[Option]>;
		class?: string;
	}

	let {
		label,
		value,
		options,
		onchoose,
		option: draw,
		class: className = 'w-36'
	}: Props = $props();
	const chosen = $derived(options.find(({ id }) => id === value));
</script>

<Select.Root
	type="single"
	value={value ?? ''}
	onValueChange={(next) => next && onchoose(next as Id)}
>
	<Select.Trigger size="sm" class={['text-sm', className]} aria-label={label}>
		<span class="truncate"
			>{#if chosen && draw}{@render draw(chosen)}{:else}{chosen?.name ?? 'Mixed'}{/if}</span
		>
	</Select.Trigger>
	<Select.Content align="end">
		{#each options as option (option.id)}
			<Select.Item value={option.id} label={option.name}>
				{#if draw}{@render draw(option)}{:else}{option.name}{/if}
			</Select.Item>
		{/each}
	</Select.Content>
</Select.Root>
