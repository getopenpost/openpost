<script lang="ts">
	import { Label } from '@openpost/ui/components/label';
	import { Switch } from '@openpost/ui/components/switch';
	import type { ComponentProps } from 'svelte';
	import { cn } from '#lib/utils.ts';

	/**
	 * One setting that is on or off: the words lead, the switch sits at the end of the row and the
	 * whole row toggles it. Choices from a list and agreements stay checkboxes.
	 */
	interface Props {
		id: string;
		label: string;
		description?: string;
		checked: boolean;
		disabled?: boolean;
		/** A change is being saved. Keeps focus on the switch and ignores presses until it lands. */
		busy?: boolean;
		class?: string;
		/** Extra attributes for the switch, such as a test id. */
		control?: ComponentProps<typeof Switch>;
		onCheckedChange?: (checked: boolean) => void;
	}

	let {
		id,
		label,
		description,
		checked = $bindable(),
		disabled = false,
		busy = false,
		class: className,
		control,
		onCheckedChange
	}: Props = $props();

	function change(next: boolean) {
		if (busy) return;
		checked = next;
		onCheckedChange?.(next);
	}
</script>

<div
	data-slot="setting-row"
	class={cn('flex min-h-11 items-center justify-between gap-6 py-2.5', className)}
>
	<Label
		for={id}
		class="block min-w-0 flex-1 cursor-pointer text-sm leading-5 has-[+:disabled]:cursor-default"
	>
		<span id={`${id}-label`}>{label}</span>
		{#if description}
			<span
				id={`${id}-description`}
				class="mt-0.5 block max-w-prose font-normal text-pretty text-muted-foreground"
			>
				{description}
			</span>
		{/if}
	</Label>
	<Switch
		{...control}
		{id}
		{disabled}
		aria-busy={busy}
		aria-labelledby={`${id}-label`}
		aria-describedby={description ? `${id}-description` : control?.['aria-describedby']}
		bind:checked={() => checked, change}
	/>
</div>
