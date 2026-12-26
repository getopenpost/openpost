<script lang="ts">
	import { Input } from '@openpost/ui/components/input';
	import { cn } from '#lib/utils.ts';

	interface Props {
		value: string;
		ariaLabel: string;
		disabled?: boolean;
		class?: string;
		onchange: (value: string) => void;
		onkeydown?: (event: KeyboardEvent) => void;
	}

	let {
		value,
		ariaLabel,
		disabled = false,
		class: className,
		onchange,
		onkeydown
	}: Props = $props();
</script>

<Input
	{value}
	size="sm"
	class={cn(
		'min-w-0 border-transparent bg-transparent px-2 font-medium hover:border-input focus:border-input',
		className
	)}
	aria-label={ariaLabel}
	{disabled}
	oninput={(event) => onchange(event.currentTarget.value)}
	{onkeydown}
/>
