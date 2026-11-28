<script lang="ts" module>
	export interface AppSelectOption {
		value: string;
		label: string;
		disabled?: boolean;
		/** Options sharing a group render under one heading, in order. */
		group?: string;
	}
</script>

<script lang="ts">
	import * as Select from '$lib/components/ui/select';

	interface Props {
		value?: string;
		options: AppSelectOption[];
		placeholder?: string;
		id?: string;
		ariaLabel?: string;
		ariaDescribedBy?: string;
		ariaInvalid?: boolean | 'true' | 'false';
		disabled?: boolean;
		class?: string;
		contentClass?: string;
		onValueChange?: (value: string) => void;
	}

	let {
		value = $bindable(''),
		options,
		placeholder = '',
		id,
		ariaLabel,
		ariaDescribedBy,
		ariaInvalid,
		disabled = false,
		class: className = 'w-full',
		contentClass,
		onValueChange
	}: Props = $props();

	const selectedLabel = $derived(
		options.find((option) => option.value === value)?.label ?? placeholder
	);
	// Consecutive options with the same group become one Select.Group.
	const groups = $derived.by(() => {
		const result: Array<{ key: string; heading?: string; options: AppSelectOption[] }> = [];
		for (const option of options) {
			const last = result.at(-1);
			if (last && last.heading === option.group) last.options.push(option);
			else result.push({ key: option.value, heading: option.group, options: [option] });
		}
		return result;
	});
</script>

{#snippet item(option: AppSelectOption)}
	<Select.Item
		value={option.value}
		disabled={option.disabled}
		aria-disabled={option.disabled || undefined}>{option.label}</Select.Item
	>
{/snippet}

<Select.Root
	type="single"
	{value}
	{disabled}
	onValueChange={(nextValue) => {
		value = nextValue;
		onValueChange?.(nextValue);
	}}
>
	<Select.Trigger
		{id}
		class={className}
		aria-label={ariaLabel}
		aria-describedby={ariaDescribedBy}
		aria-invalid={ariaInvalid}
	>
		<span class="truncate">{selectedLabel}</span>
	</Select.Trigger>
	<Select.Content class={contentClass}>
		{#each groups as group (group.key)}
			{#if group.heading}
				<Select.Group>
					<Select.GroupHeading>{group.heading}</Select.GroupHeading>
					{#each group.options as option (option.value)}{@render item(option)}{/each}
				</Select.Group>
			{:else}
				{#each group.options as option (option.value)}{@render item(option)}{/each}
			{/if}
		{/each}
	</Select.Content>
</Select.Root>
