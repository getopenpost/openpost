<script lang="ts" module>
	export interface AppSelectOption {
		value: string;
		label: string;
		disabled?: boolean;
		/** Options sharing a group render under one heading, in order. */
		group?: string;
		/** One short sentence shown in a tooltip while the option is hovered or highlighted. */
		hint?: string;
		/** Why a disabled option cannot be chosen, shown under its label. */
		reason?: string;
	}
</script>

<script lang="ts">
	import type { FieldSize } from '@openpost/ui/components/field-styles';
	import * as Select from '@openpost/ui/components/select';
	import { Tip } from '@openpost/ui/components/tooltip';

	interface Props {
		value?: string;
		options: AppSelectOption[];
		placeholder?: string;
		id?: string;
		ariaLabel?: string;
		ariaDescribedBy?: string;
		ariaInvalid?: boolean | 'true' | 'false';
		disabled?: boolean;
		/** The shared field scale; `xs` is for editor panels. */
		size?: FieldSize;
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
		size = 'default',
		class: className = 'w-full',
		contentClass,
		onValueChange
	}: Props = $props();

	let open = $state(false);
	const selectedLabel = $derived(
		options.find((option) => option.value === value)?.label ?? placeholder
	);
	// Consecutive options with the same group become one Select.Group.
	const groups = $derived.by(() => {
		if (!open) return [];
		const result: Array<{ key: string; heading?: string; options: AppSelectOption[] }> = [];
		for (const option of options) {
			const last = result.at(-1);
			if (last && last.heading === option.group) last.options.push(option);
			else result.push({ key: option.value, heading: option.group, options: [option] });
		}
		return result;
	});
</script>

{#snippet optionLabel(option: AppSelectOption)}
	{#if option.reason}
		<div class="flex min-w-0 flex-col">
			<bdi>{option.label}</bdi>
			<span class="text-xs text-muted-foreground">{option.reason}</span>
		</div>
	{:else}
		<bdi>{option.label}</bdi>
	{/if}
{/snippet}

{#snippet item(option: AppSelectOption)}
	{#if option.hint}
		<Tip label={option.hint} side="right">
			{#snippet trigger(props)}
				<Select.Item
					{...props}
					value={option.value}
					disabled={option.disabled}
					aria-disabled={option.disabled || undefined}>{@render optionLabel(option)}</Select.Item
				>
			{/snippet}
		</Tip>
	{:else}
		<Select.Item
			value={option.value}
			disabled={option.disabled}
			aria-disabled={option.disabled || undefined}>{@render optionLabel(option)}</Select.Item
		>
	{/if}
{/snippet}

<Select.Root
	type="single"
	bind:open
	{value}
	{disabled}
	onValueChange={(nextValue) => {
		value = nextValue;
		onValueChange?.(nextValue);
	}}
>
	<Select.Trigger
		{id}
		{size}
		class={className}
		aria-label={ariaLabel}
		aria-describedby={ariaDescribedBy}
		aria-invalid={ariaInvalid}
	>
		<span class="truncate text-ui-start" dir="auto">{selectedLabel}</span>
	</Select.Trigger>
	{#if open}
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
	{/if}
</Select.Root>
