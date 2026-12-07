<!--
	The visible "..." trigger for an object's menu. It opens the same entries as the
	object's right-click menu. `open` is bindable so Shift+F10 / the ContextMenu key
	can open it from the object itself; Bits returns focus to this trigger on close.
-->
<script lang="ts">
	import { Tip } from '#lib/components/ui/tooltip/index.ts';
	import { mergeProps } from 'bits-ui';
	import { m } from '#lib/paraglide/messages.js';
	import * as DropdownMenu from '#lib/components/ui/dropdown-menu/index.ts';
	import { Button } from '#lib/components/ui/button/index.ts';
	import { ThemeIcon } from '#lib/themes/icons/index.ts';
	import ObjectMenuEntries, { type ObjectMenuEntry } from './object-menu-entries.svelte';

	let {
		label,
		entries,
		open = $bindable(false),
		class: className = '',
		contentClass = 'min-w-52'
	}: {
		/** Accessible name, e.g. `m.common_actions_for({ name })`. */
		label: string;
		entries: ObjectMenuEntry[];
		open?: boolean;
		class?: string;
		contentClass?: string;
	} = $props();
</script>

<DropdownMenu.Root bind:open>
	<DropdownMenu.Trigger>
		{#snippet child({ props })}
			<Tip label={m.common_more_actions()}>
				{#snippet trigger(tipProps)}
					<Button
						{...mergeProps(tipProps, props)}
						type="button"
						variant="ghost"
						size="icon-sm"
						aria-label={label}
						class={className}
					>
						<ThemeIcon role="more-horizontal" class="size-4" aria-hidden="true" />
					</Button>
				{/snippet}
			</Tip>
		{/snippet}
	</DropdownMenu.Trigger>
	<DropdownMenu.Content align="end" class={contentClass}>
		<ObjectMenuEntries kind="dropdown" {entries} />
	</DropdownMenu.Content>
</DropdownMenu.Root>
