<script lang="ts" module>
	import type { ThemeIconRole } from '../../themes/contracts.js';

	export interface FieldOption {
		icon?: ThemeIconRole;
		tone?: 'muted' | 'warning' | 'success' | 'danger';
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
	import { Combobox } from 'bits-ui';
	import { flushSync } from 'svelte';
	import { cn } from '../../utils.js';
	import { fieldClass, type FieldSize } from '../field-styles.js';
	import { getUiMessages } from '../../messages.js';
	import { ThemeIcon } from '../../themes/icons/index.js';
	import { Tip } from '../tooltip/index.js';
	import { closeOnStoppedOutsidePress } from '../stopped-outside-press.svelte.js';
	import Root from './select.svelte';
	import Trigger from './select-trigger.svelte';
	import Content from './select-content.svelte';
	import Group from './select-group.svelte';
	import GroupHeading from './select-group-heading.svelte';
	import Item from './select-item.svelte';

	const m = getUiMessages();
	interface Props {
		value?: string;
		options: readonly FieldOption[];
		name?: string;
		required?: boolean;
		icon?: ThemeIconRole;
		searchable?: boolean;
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
		name,
		required,
		icon,
		searchable = false,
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
	let query = $state('');
	const selected = $derived(options.find((option) => option.value === value));
	const selectedLabel = $derived(selected?.label ?? placeholder);
	const items = $derived([...options]);
	const needle = $derived(searchable ? query.trim().toLocaleLowerCase() : '');
	function change(next: string) {
		value = next;
		onValueChange?.(next);
	}
	function toggle(next: boolean) {
		open = next;
		if (!next) query = '';
	}
	closeOnStoppedOutsidePress(
		() => searchable && open,
		() => toggle(false)
	);

	// Consecutive options with the same group become one Select.Group.
	const groups = $derived.by(() => {
		if (!open) return [];
		const result: Array<{ key: string; heading?: string; options: FieldOption[] }> = [];
		for (const option of options) {
			if (
				needle &&
				![option.label, option.value, option.group].some((text) =>
					text?.toLocaleLowerCase().includes(needle)
				)
			)
				continue;
			const last = result.at(-1);
			if (last && last.heading === option.group) last.options.push(option);
			else result.push({ key: option.value, heading: option.group, options: [option] });
		}
		return result;
	});
</script>

{#snippet mark(option?: FieldOption)}
	{@const role = option?.icon ?? icon}
	{#if role}
		<ThemeIcon
			{role}
			class={cn(
				'size-4 shrink-0',
				option?.tone === 'danger'
					? 'text-destructive'
					: option?.tone === 'success'
						? 'text-success-foreground'
						: option?.tone === 'warning'
							? 'text-warning-foreground'
							: 'text-muted-foreground'
			)}
		/>
	{/if}
{/snippet}

{#snippet optionLabel(option: FieldOption)}
	{@render mark(option)}
	{#if option.reason}
		<div class="flex min-w-0 flex-col">
			<bdi class={['min-w-0 wrap-anywhere', option.disabled && 'text-muted-foreground']}
				>{option.label}</bdi
			>
			<span class="text-xs text-muted-foreground">{option.reason}</span>
		</div>
	{:else}
		<bdi class="min-w-0 wrap-anywhere">{option.label}</bdi>
	{/if}
{/snippet}

{#snippet item(option: FieldOption)}
	{#if option.hint}
		<Tip label={option.hint} side="right">
			{#snippet trigger(props)}
				<Item
					{...props}
					value={option.value}
					label={option.label}
					disabled={option.disabled}
					aria-disabled={option.disabled || undefined}>{@render optionLabel(option)}</Item
				>
			{/snippet}
		</Tip>
	{:else}
		<!-- A reason is there to be read, so it is not faded with the option. -->
		<Item
			value={option.value}
			label={option.label}
			class={option.reason ? 'data-[disabled]:opacity-100' : undefined}
			disabled={option.disabled}
			aria-disabled={option.disabled || undefined}>{@render optionLabel(option)}</Item
		>
	{/if}
{/snippet}

{#snippet menu()}
	{#if open}
		<Content class={cn('max-w-[calc(100vw-1rem)]', contentClass)}>
			{#each groups as group (group.key)}
				{#if group.heading}
					<Group>
						<GroupHeading>{group.heading}</GroupHeading>
						{#each group.options as option (option.value)}{@render item(option)}{/each}
					</Group>
				{:else}
					{#each group.options as option (option.value)}{@render item(option)}{/each}
				{/if}
			{:else}
				<p role="status" class="px-3 py-2 text-sm text-muted-foreground">{m.select_no_results()}</p>
			{/each}
		</Content>
	{/if}
{/snippet}

{#if searchable}
	<Combobox.Root
		type="single"
		{items}
		{name}
		{required}
		{disabled}
		{value}
		{open}
		inputValue={open ? query : selectedLabel}
		allowDeselect={false}
		onOpenChange={toggle}
		onValueChange={change}
	>
		<div class={cn('relative min-w-0', className)}>
			<Combobox.Input
				{id}
				aria-label={ariaLabel}
				aria-describedby={ariaDescribedBy}
				aria-invalid={ariaInvalid}
				autocomplete="off"
				data-slot="select-trigger"
				data-size={size}
				placeholder={open ? m.select_search() : placeholder}
				class={cn(fieldClass(size), 'w-full min-w-0 truncate pe-9 aria-expanded:border-ring')}
				onfocus={(event) => event.currentTarget.select()}
				onclick={() => toggle(true)}
				oninput={(event) => {
					// Bits highlights the first visible item in this same input event.
					// Commit filtering first so Enter never targets the previous list.
					const text = event.currentTarget.value;
					flushSync(() => {
						query = text;
						toggle(true);
					});
				}}
			/>
			<Combobox.Trigger
				aria-label={m.select_search()}
				tabindex={-1}
				class="absolute inset-y-0 end-0 grid w-9 place-items-center text-muted-foreground pointer-coarse:w-11"
			>
				<ThemeIcon role={open ? 'search' : 'chevron-down'} class="pointer-events-none size-3.5" />
			</Combobox.Trigger>
		</div>
		{@render menu()}
	</Combobox.Root>
{:else}
	<Root type="single" bind:open {items} {name} {required} {value} {disabled} onValueChange={change}>
		<Trigger
			{id}
			{size}
			class={cn('min-w-0', className)}
			aria-label={ariaLabel}
			aria-describedby={ariaDescribedBy}
			aria-invalid={ariaInvalid}
		>
			<span class="flex min-w-0 items-center gap-2">
				{@render mark(selected)}
				<span class="truncate text-ui-start" dir="auto">{selectedLabel}</span>
			</span>
		</Trigger>
		{@render menu()}
	</Root>
{/if}
