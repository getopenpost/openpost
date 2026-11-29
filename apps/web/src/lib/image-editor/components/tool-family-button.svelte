<script lang="ts">
	import type { Snippet } from 'svelte';
	import { Button } from '$lib/components/ui/button';
	import * as DropdownMenu from '$lib/components/ui/dropdown-menu';
	import { m } from '$lib/paraglide/messages';
	import IconTooltip from './icon-tooltip.svelte';

	let {
		label,
		active,
		disabled = false,
		layout = 'rail',
		shortcut = '',
		onclick,
		icon,
		menu
	}: {
		label: string;
		active: boolean;
		disabled?: boolean;
		layout?: 'rail' | 'bottom';
		shortcut?: string;
		onclick: () => void;
		icon: Snippet;
		menu: Snippet;
	} = $props();

	let open = $state(false);

	function openVariants(event: Event): void {
		event.preventDefault();
		if (!disabled) open = true;
	}

	function handleClick(event: MouseEvent): void {
		event.preventDefault();
		if (disabled) return;
		if (active) {
			open = true;
			return;
		}
		onclick();
		open = false;
	}

	function handleKeydown(event: KeyboardEvent): void {
		if (event.key !== 'ArrowRight' && event.key !== 'ArrowDown') return;
		openVariants(event);
	}
</script>

<DropdownMenu.Root bind:open>
	<IconTooltip
		{label}
		shortcut={[shortcut, m.image_editor_tool_family_hint()].filter(Boolean).join(' · ')}
		side={layout === 'bottom' ? 'top' : 'right'}
	>
		{#snippet trigger(tooltipProps)}
			<DropdownMenu.Trigger {...tooltipProps}>
				{#snippet child({ props })}
					<Button
						{...props}
						type="button"
						variant={active ? 'secondary' : 'ghost'}
						size="icon-sm"
						class={layout === 'bottom'
							? 'relative h-12 min-w-11 flex-1 flex-col gap-0 px-0 text-xs'
							: 'relative size-8 shrink-0 px-0 [@media(pointer:coarse)]:size-11'}
						data-testid="image-editor-tool-family"
						aria-label={label}
						aria-pressed={active}
						aria-haspopup="menu"
						aria-expanded={open}
						{disabled}
						onclick={handleClick}
						onkeydown={handleKeydown}
						oncontextmenu={openVariants}
					>
						{@render icon()}
						<span
							aria-hidden="true"
							class="pointer-events-none absolute end-0.5 bottom-0.5 size-0 border-s-[4px] border-t-[4px] border-s-muted-foreground/70 border-t-transparent"
						></span>
					</Button>
				{/snippet}
			</DropdownMenu.Trigger>
		{/snippet}
	</IconTooltip>
	<DropdownMenu.Content side={layout === 'bottom' ? 'top' : 'right'} align="start" class="min-w-44">
		{@render menu()}
	</DropdownMenu.Content>
</DropdownMenu.Root>
