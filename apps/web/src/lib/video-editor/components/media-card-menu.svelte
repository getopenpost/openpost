<!--
	Renders one media action list as either the card's "..." dropdown or its
	right-click menu, so the two never drift apart.
-->
<script lang="ts" module>
	import type { ThemeIconRole } from '@openpost/ui/themes/contracts';
	import type { ProtectedIconRole } from '@openpost/ui/themes/icons/index';

	export type MediaMenuIcon =
		| { kind: 'theme'; role: ThemeIconRole }
		| { kind: 'protected'; role: ProtectedIconRole; spin?: boolean };

	export type MediaMenuEntry =
		| {
				kind: 'item';
				id: string;
				label: string;
				icon?: MediaMenuIcon;
				disabled?: boolean;
				destructive?: boolean;
				title?: string;
				run: () => void;
		  }
		| { kind: 'separator'; id: string }
		| {
				kind: 'submenu';
				id: string;
				label: string;
				icon?: MediaMenuIcon;
				disabled?: boolean;
				title?: string;
				items: MediaMenuEntry[];
		  };
</script>

<script lang="ts">
	import * as ContextMenu from '@openpost/ui/components/context-menu';
	import { Tip } from '@openpost/ui/components/tooltip';
	import * as DropdownMenu from '@openpost/ui/components/dropdown-menu';
	import { ProtectedIcon, ThemeIcon } from '@openpost/ui/themes/icons/index';

	let { kind, entries }: { kind: 'dropdown' | 'context'; entries: MediaMenuEntry[] } = $props();
	type MenuParts = typeof DropdownMenu | typeof ContextMenu;
	const parts = $derived<MenuParts>(kind === 'dropdown' ? DropdownMenu : ContextMenu);
</script>

{#snippet icon(value: MediaMenuIcon | undefined)}
	{#if value?.kind === 'theme'}
		<ThemeIcon role={value.role} class="size-4" />
	{:else if value?.kind === 'protected'}
		<ProtectedIcon
			icon={value.role}
			class={value.spin ? 'size-4 animate-spin motion-reduce:animate-none' : 'size-4'}
		/>
	{/if}
{/snippet}

{#snippet list(items: MediaMenuEntry[], Menu: MenuParts)}
	{#each items as entry (entry.id)}
		{#if entry.kind === 'separator'}
			<Menu.Separator />
		{:else if entry.kind === 'submenu'}
			<Menu.Sub>
				<Tip label={entry.title ?? ''} side="right">
					{#snippet trigger(props)}
						<Menu.SubTrigger {...props} disabled={entry.disabled}>
							{@render icon(entry.icon)}
							{entry.label}
						</Menu.SubTrigger>
					{/snippet}
				</Tip>
				<Menu.SubContent class="video-editor-theme w-48">
					{@render list(entry.items, Menu)}
				</Menu.SubContent>
			</Menu.Sub>
		{:else}
			<Menu.Item
				disabled={entry.disabled}
				variant={entry.destructive ? 'destructive' : undefined}
				reason={entry.title}
				onclick={entry.run}
			>
				{@render icon(entry.icon)}
				{entry.label}
			</Menu.Item>
		{/if}
	{/each}
{/snippet}

{@render list(entries, parts)}
