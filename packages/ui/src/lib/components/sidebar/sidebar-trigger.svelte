<script lang="ts">
	import { Button } from '../button/index.js';
	import { ThemeIcon } from '../../themes/icons/index.js';
	import { cn } from '../../utils.js';
	import type { ComponentProps } from 'svelte';
	import { useSidebar } from './context.svelte.js';
	import { getUiMessages } from '../../messages.js';
	const m = getUiMessages();

	let {
		ref = $bindable(null),
		class: className,
		onclick,
		children,
		...restProps
	}: ComponentProps<typeof Button> & {
		onclick?: (e: MouseEvent) => void;
	} = $props();

	const sidebar = useSidebar();
</script>

<Button
	bind:ref
	data-sidebar="trigger"
	data-slot="sidebar-trigger"
	variant="ghost"
	size="icon-sm"
	class={cn('cn-sidebar-trigger', className)}
	type="button"
	onclick={(e) => {
		onclick?.(e);
		sidebar.toggle();
	}}
	{...restProps}
>
	{#if children}{@render children()}{:else}<ThemeIcon role="menu" />{/if}
	<span class="sr-only">{m.common_toggle_sidebar()}</span>
</Button>
