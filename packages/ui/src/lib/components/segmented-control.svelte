<!-- One choice out of a few that all fit in a row, such as Unread, All and Follow-up. -->
<script lang="ts" generics="T extends string">
	import { segments } from '../motion.js';
	import { cn } from '../utils.js';
	import { Button } from './button/index.js';

	interface Option {
		value: T;
		label: string;
		count?: number;
		disabled?: boolean;
		testId?: string;
	}

	let {
		options,
		value,
		label,
		testId,
		fill = false,
		class: className,
		onchange
	}: {
		options: readonly Option[];
		/** Leave empty while something else, such as a search, decides what shows. */
		value: T | '';
		label: string;
		testId?: string;
		/** Takes the whole width instead of only what the labels need. */
		fill?: boolean;
		class?: string;
		onchange: (value: T) => void;
	} = $props();
</script>

<div
	class={cn(
		'segments inline-flex w-fit max-w-full flex-wrap gap-0.5 rounded-md bg-muted p-0.5',
		fill && 'flex w-full flex-nowrap',
		className
	)}
	{@attach segments}
	role="group"
	aria-label={label}
	data-slot="segmented-control"
	data-testid={testId}
>
	{#each options as option (option.value)}
		<Button
			variant="ghost"
			size="sm"
			class={cn(
				'max-sm:px-2.5',
				fill && 'min-w-0 flex-auto px-2',
				value === option.value ? 'text-foreground hover:bg-transparent' : 'text-muted-foreground'
			)}
			data-testid={option.testId}
			aria-pressed={value === option.value}
			disabled={option.disabled}
			onclick={() => onchange(option.value)}
			>{option.label}{#if option.count}<span class="text-xs tabular-nums">{option.count}</span
				>{/if}</Button
		>
	{/each}
</div>
