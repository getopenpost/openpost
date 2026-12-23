<!-- One short set of views over the same list, such as Unread, All and Follow-up. -->
<script lang="ts" generics="T extends string">
	import { segments } from '@openpost/ui/motion';
	import { Button } from '@openpost/ui/components/button';

	interface Option {
		value: T;
		label: string;
		count?: number;
		testId?: string;
	}

	let {
		options,
		value,
		label,
		testId,
		onchange
	}: {
		options: readonly Option[];
		/** Leave empty while something else, such as a search, decides what shows. */
		value: T | '';
		label: string;
		testId?: string;
		onchange: (value: T) => void;
	} = $props();
</script>

<div
	class="segments inline-flex w-fit max-w-full flex-wrap gap-0.5 rounded-md bg-muted p-0.5"
	{@attach segments}
	role="group"
	aria-label={label}
	data-testid={testId}
>
	{#each options as option (option.value)}
		<Button
			variant="ghost"
			size="sm"
			class={[
				'min-h-11 max-sm:px-2.5 sm:min-h-8 [@media(pointer:coarse)]:min-h-11',
				value === option.value ? 'text-foreground hover:bg-transparent' : 'text-muted-foreground'
			]}
			data-testid={option.testId}
			aria-pressed={value === option.value}
			onclick={() => onchange(option.value)}
			>{option.label}{#if option.count}<span class="text-xs tabular-nums">{option.count}</span
				>{/if}</Button
		>
	{/each}
</div>
