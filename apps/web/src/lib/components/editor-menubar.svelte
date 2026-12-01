<script lang="ts" module>
	import { getContext, setContext } from 'svelte';

	const EDITOR_MENUBAR = Symbol('editor-menubar');

	interface EditorMenubarContext {
		/** Closes whichever menu is open, as when an item replaces its own trigger. */
		close: () => void;
	}

	export function getEditorMenubar(): EditorMenubarContext | undefined {
		return getContext<EditorMenubarContext | undefined>(EDITOR_MENUBAR);
	}
</script>

<script lang="ts">
	import type { Snippet } from 'svelte';
	import * as Menubar from '#lib/components/ui/menubar/index.ts';
	import { cn } from '#lib/utils.ts';

	interface Props {
		ariaLabel: string;
		children: Snippet;
		class?: string;
	}

	let { ariaLabel, children, class: className }: Props = $props();

	let root = $state<HTMLElement | null>(null);
	let value = $state('');
	let lastOpened = '';
	let escaping = false;

	setContext<EditorMenubarContext>(EDITOR_MENUBAR, {
		close: () => {
			value = '';
			lastOpened = '';
		}
	});

	// Pointer-opened menus never focus their trigger, so Escape would otherwise leave focus
	// on the roving tab stop or wherever it was before. Escape returns focus to the
	// trigger of the menu that was open, as native menubars do.
	function handleValueChange(next: string): void {
		value = next;
		const closed = lastOpened;
		lastOpened = next;
		const returnFocus = escaping && !next && closed;
		escaping = false;
		if (!returnFocus) return;
		setTimeout(() => {
			root
				?.querySelector<HTMLElement>(`[data-menu-value="${CSS.escape(closed)}"]`)
				?.focus({ preventScroll: true });
		}, 0);
	}

	function noteEscape(event: KeyboardEvent): void {
		if (event.key !== 'Escape' || !lastOpened) return;
		escaping = true;
		// Escape inside a submenu closes only the submenu; forget it after this keypress.
		setTimeout(() => (escaping = false), 50);
	}
</script>

<svelte:window onkeydowncapture={noteEscape} />

<!-- Editor roots stay left-to-right (pixel geometry), so their menubar keys do too. -->
<Menubar.Root
	bind:ref={root}
	{value}
	dir="ltr"
	onValueChange={handleValueChange}
	class={cn('flex h-8 min-w-0 gap-0 border-0 bg-transparent p-0', className)}
	aria-label={ariaLabel}
>
	{@render children()}
</Menubar.Root>
