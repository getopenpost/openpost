<script lang="ts">
	import { cn } from '../../utils.js';
	import { menuItemClass, menuItemReason } from '../menu-styles.js';
	import { DropdownMenu as DropdownMenuPrimitive } from 'bits-ui';

	let {
		ref = $bindable(null),
		class: className,
		inset,
		variant = 'default',
		disabled = false,
		reason,
		title,
		onSelect,
		onclick,
		child,
		children,
		...restProps
	}: DropdownMenuPrimitive.ItemProps & {
		inset?: boolean;
		variant?: 'default' | 'destructive';
		/** Why the row is disabled. Announced and shown as a hover tooltip, never inline; a disabled row's `title` is used when absent. */
		reason?: string;
	} = $props();

	const reasonId = $props.id();
	const shownReason = $derived(menuItemReason(disabled, reason, title));
	const blocked = $derived(shownReason !== '');
</script>

<!-- Bits owns aria-disabled on its own element, so a blocked row renders the element itself. -->
{#snippet blockedRow({ props }: { props: Record<string, unknown> })}
	<div {...props} aria-disabled="true" aria-describedby={reasonId} title={shownReason}>
		{@render children?.()}
		<span id={reasonId} data-slot="menu-item-reason" hidden>{shownReason}</span>
	</div>
{/snippet}

<DropdownMenuPrimitive.Item
	bind:ref
	data-slot="dropdown-menu-item"
	data-cuelume-toggle="select"
	data-inset={inset}
	data-variant={variant}
	data-blocked={blocked ? '' : undefined}
	disabled={disabled && !blocked}
	title={disabled ? undefined : title}
	onSelect={(event) => {
		if (blocked) return event.preventDefault();
		onSelect?.(event);
	}}
	onclick={blocked ? undefined : onclick}
	class={cn('group/dropdown-menu-item', menuItemClass, className)}
	child={blocked ? blockedRow : child}
	{children}
	{...restProps}
/>
