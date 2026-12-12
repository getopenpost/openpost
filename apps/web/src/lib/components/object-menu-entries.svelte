<!--
	Renders one object action list as either a "..." dropdown or a right-click
	menu, so the two never drift apart. Callers build the entries once.
-->
<script lang="ts" module>
	import type { ThemeIconRole } from '@openpost/ui/themes/contracts';

	export type ObjectMenuEntry =
		| {
				kind: 'item';
				id: string;
				label: string;
				icon?: ThemeIconRole;
				disabled?: boolean;
				/** Why the row is disabled. Required whenever `disabled` is set. */
				reason?: string;
				destructive?: boolean;
				run: (event: MouseEvent) => void;
		  }
		| { kind: 'separator'; id: string };

	/** Drops separators that would lead, trail or double up after entries are filtered out. */
	export function tidyMenuEntries(entries: ObjectMenuEntry[]): ObjectMenuEntry[] {
		const tidy: ObjectMenuEntry[] = [];
		for (const entry of entries) {
			if (entry.kind === 'separator' && (tidy.length === 0 || tidy.at(-1)?.kind === 'separator'))
				continue;
			tidy.push(entry);
		}
		if (tidy.at(-1)?.kind === 'separator') tidy.pop();
		return tidy;
	}
</script>

<script lang="ts">
	import * as ContextMenu from '@openpost/ui/components/context-menu';
	import * as DropdownMenu from '@openpost/ui/components/dropdown-menu';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';

	let { kind, entries }: { kind: 'dropdown' | 'context'; entries: ObjectMenuEntry[] } = $props();
	type MenuParts = typeof DropdownMenu | typeof ContextMenu;
	const parts = $derived<MenuParts>(kind === 'dropdown' ? DropdownMenu : ContextMenu);
	const tidy = $derived(tidyMenuEntries(entries));
</script>

{#snippet list(items: ObjectMenuEntry[], Menu: MenuParts)}
	{#each items as entry (entry.id)}
		{#if entry.kind === 'separator'}
			<Menu.Separator />
		{:else}
			<Menu.Item
				disabled={entry.disabled}
				reason={entry.reason}
				variant={entry.destructive ? 'destructive' : undefined}
				onclick={entry.run}
			>
				{#if entry.icon}<ThemeIcon role={entry.icon} class="size-4" aria-hidden="true" />{/if}
				{entry.label}
			</Menu.Item>
		{/if}
	{/each}
{/snippet}

{@render list(tidy, parts)}
