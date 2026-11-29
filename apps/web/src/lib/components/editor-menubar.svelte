<script lang="ts">
	import type { Snippet } from 'svelte';
	import * as Menubar from '$lib/components/ui/menubar';
	import { cn } from '$lib/utils';

	interface Props {
		ariaLabel: string;
		children: Snippet;
		class?: string;
	}

	let { ariaLabel, children, class: className }: Props = $props();

	let root = $state<HTMLElement | null>(null);
	let lastOpened = '';
	let escaping = false;

	// Pointer-opened menus never focus their trigger, so Escape would otherwise leave focus
	// on the roving tab stop (File) or wherever it was before. Escape returns focus to the
	// trigger of the menu that was open, as native menubars do.
	function handleValueChange(next: string): void {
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
	dir="ltr"
	onValueChange={handleValueChange}
	class={cn('hidden h-8 gap-0 border-0 bg-transparent p-0 lg:flex', className)}
	aria-label={ariaLabel}
>
	{@render children()}
</Menubar.Root>
