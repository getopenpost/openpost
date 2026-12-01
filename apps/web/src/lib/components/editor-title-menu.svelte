<!--
	The document's name as the first menu of an editor menubar, as in Figma or
	Keynote: it opens the document menu, and Rename or a double-click turns it
	into a name field in place. Place it inside EditorMenubar.
-->
<script lang="ts">
	import type { Snippet } from 'svelte';
	import * as Menubar from '#lib/components/ui/menubar/index.ts';
	import { Input } from '#lib/components/ui/input/index.ts';
	import { ThemeIcon } from '#lib/themes/icons/index.ts';
	import { cn } from '#lib/utils.ts';
	import { getEditorMenubar } from './editor-menubar.svelte';

	interface Props {
		name: string;
		/** Accessible name of the menu, announced before the document name. */
		menuLabel: string;
		/** Accessible name of the rename field. */
		nameLabel: string;
		canRename?: boolean;
		renaming?: boolean;
		onrename: (name: string) => void;
		children: Snippet;
		class?: string;
		contentClass?: string;
	}

	let {
		name,
		menuLabel,
		nameLabel,
		canRename = true,
		renaming = $bindable(false),
		onrename,
		children,
		class: className,
		contentClass
	}: Props = $props();

	const menubar = getEditorMenubar();
	let trigger = $state<HTMLButtonElement | null>(null);

	/** Starts the field from the current name, selected. */
	function startRename(node: HTMLInputElement): void {
		node.value = name;
		// A closing menu restores focus to its trigger first; take it back on the next frame.
		requestAnimationFrame(() => {
			node.focus();
			node.select();
		});
	}

	function finishRename(input: HTMLInputElement, commit: boolean): void {
		if (!renaming) return;
		const next = input.value.trim();
		renaming = false;
		if (commit && next && next !== name) onrename(next);
		requestAnimationFrame(() => trigger?.focus());
	}

	function renameFromTitle(): void {
		if (!canRename) return;
		menubar?.close();
		renaming = true;
	}
</script>

{#if renaming}
	<Input
		{@attach startRename}
		class={cn('h-8 w-56 min-w-0 px-2 text-sm font-medium md:text-sm', className)}
		aria-label={nameLabel}
		dir="auto"
		onkeydown={(event) => {
			if (event.key === 'Enter') {
				// Keep Enter from activating the trigger that replaces the field.
				event.preventDefault();
				finishRename(event.currentTarget, true);
			} else if (event.key === 'Escape') {
				event.preventDefault();
				event.stopPropagation();
				finishRename(event.currentTarget, false);
			}
		}}
		onblur={(event) => finishRename(event.currentTarget, true)}
	/>
{:else}
	<Menubar.Menu value="document">
		<Menubar.Trigger
			bind:ref={trigger}
			class={cn('h-8 max-w-56 min-w-0 gap-1 px-2 text-sm font-medium text-foreground', className)}
			aria-label={`${menuLabel}: ${name}`}
			data-document-menu
			ondblclick={renameFromTitle}
		>
			<span class="truncate" dir="auto">{name}</span>
			<ThemeIcon role="chevron-down" class="size-3.5 shrink-0 opacity-60" />
		</Menubar.Trigger>
		<Menubar.Content class={cn('min-w-56', contentClass)} align="start">
			{@render children()}
		</Menubar.Content>
	</Menubar.Menu>
{/if}
