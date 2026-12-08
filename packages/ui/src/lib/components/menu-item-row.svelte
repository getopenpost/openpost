<script lang="ts" module>
	import type { DropdownMenu } from 'bits-ui';

	/** Dropdown, context-menu and menubar items share Bits' menu item props. */
	export type MenuItemRowProps = DropdownMenu.ItemProps & {
		inset?: boolean;
		variant?: 'default' | 'destructive';
		/** Why the row is disabled. Announced and shown as a hover tooltip, never inline; a disabled row's `title` is used when absent. */
		reason?: string;
	};
</script>

<script lang="ts">
	import { cn } from '../utils.js';
	import { menuItemClass, menuItemReason } from './menu-styles.js';

	let {
		item: Item,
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
	}: MenuItemRowProps & {
		/** The owning menu family's Bits item; dropdown, context and menubar share one component. */
		item: typeof DropdownMenu.Item;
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

<Item
	bind:ref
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
	class={cn(menuItemClass, className)}
	child={blocked ? blockedRow : child}
	{children}
	{...restProps}
/>
