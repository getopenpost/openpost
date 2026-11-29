<script lang="ts">
	import { menuItemReason, menuToggleItemClass, menuToggleIndicatorClass } from '../menu-styles.js';
	import { DropdownMenu as DropdownMenuPrimitive } from 'bits-ui';
	import { ThemeIcon } from '../../themes/icons/index.js';
	import { cn, type WithoutChildrenOrChild } from '../../utils.js';
	import type { Snippet } from 'svelte';

	let {
		ref = $bindable(null),
		checked = $bindable(false),
		indeterminate = $bindable(false),
		class: className,
		disabled = false,
		reason,
		title,
		onSelect,
		children: childrenProp,
		...restProps
	}: WithoutChildrenOrChild<DropdownMenuPrimitive.CheckboxItemProps> & {
		children?: Snippet;
		/** Why the row is disabled. Announced and shown as a hover tooltip, never inline; a disabled row's `title` is used when absent. */
		reason?: string;
	} = $props();

	const reasonId = $props.id();
	const shownReason = $derived(menuItemReason(disabled, reason, title));
	const blocked = $derived(shownReason !== '');
</script>

{#snippet indicator(checked: boolean, indeterminate: boolean)}
	<span class={menuToggleIndicatorClass} data-slot="dropdown-menu-checkbox-item-indicator">
		{#if indeterminate}
			<ThemeIcon role="remove" />
		{:else if checked}
			<ThemeIcon role="check" />
		{/if}
	</span>
{/snippet}

<!-- Bits owns aria-disabled on its own element, so a blocked row renders the element itself. -->
{#snippet blockedRow({
	props,
	checked,
	indeterminate
}: {
	props: Record<string, unknown>;
	checked: boolean;
	indeterminate: boolean;
})}
	<div {...props} aria-disabled="true" aria-describedby={reasonId} title={shownReason}>
		{@render indicator(checked, indeterminate)}
		{@render childrenProp?.()}
		<span id={reasonId} data-slot="menu-item-reason" hidden>{shownReason}</span>
	</div>
{/snippet}

<DropdownMenuPrimitive.CheckboxItem
	bind:ref
	bind:checked
	bind:indeterminate
	data-slot="dropdown-menu-checkbox-item"
	data-cuelume-toggle="toggle"
	data-blocked={blocked ? '' : undefined}
	disabled={disabled && !blocked}
	title={disabled ? undefined : title}
	onSelect={(event) => {
		if (blocked) return event.preventDefault();
		onSelect?.(event);
	}}
	child={blocked ? blockedRow : undefined}
	class={cn(menuToggleItemClass, className)}
	{...restProps}
>
	{#snippet children({ checked, indeterminate })}
		{@render indicator(checked, indeterminate)}
		{@render childrenProp?.()}
	{/snippet}
</DropdownMenuPrimitive.CheckboxItem>
