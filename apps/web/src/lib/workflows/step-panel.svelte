<script lang="ts">
	import type { Snippet } from 'svelte';
	import { cubicOut } from 'svelte/easing';
	import { reducedMotion } from '@openpost/ui/motion';
	import { Button } from '@openpost/ui/components/button';
	import { Input } from '@openpost/ui/components/input';
	import * as Panel from '@openpost/ui/components/panel';
	import { ProtectedIcon, ThemeIcon } from '@openpost/ui/themes/icons/index';
	import type { ThemeIconRole } from '@openpost/ui/themes/index';
	import OverflowMenu from '#lib/components/overflow-menu.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import type { NodeCategory } from './catalog';
	import NodeIcon from './node-icon.svelte';

	/** Sets up one step beside the canvas, which stays live. A drawer on phones. */
	let {
		open,
		drawer,
		width,
		instant = false,
		element = $bindable(null),
		title,
		icon,
		kind = '',
		status = '',
		onrename,
		onclose,
		onclosed,
		onexpand,
		menu,
		notice,
		data,
		children
	}: {
		open: boolean;
		drawer: boolean;
		width: number;
		/** Opened or closed from the keyboard, or because its step went away. */
		instant?: boolean;
		element?: HTMLElement | null;
		title: string;
		icon?: { role: ThemeIconRole; category: NodeCategory };
		/** What the step does, when its own name does not say it. */
		kind?: string;
		status?: string;
		onrename?: (name: string) => void;
		onclose: () => void;
		/** Runs when the phone drawer hands focus back. */
		onclosed: () => void;
		onexpand?: () => void;
		menu?: Snippet;
		notice?: Snippet;
		data: Snippet;
		children: Snippet;
	} = $props();

	function slide(node: HTMLElement) {
		const away = getComputedStyle(node).direction === 'rtl' ? -100 : 100;
		const still = reducedMotion();
		return {
			duration: instant ? 0 : still ? 120 : 220,
			easing: cubicOut,
			css: (t: number) => (still ? `opacity:${t}` : `transform:translateX(${(1 - t) * away}%)`)
		};
	}
</script>

{#snippet content()}
	<header class="flex shrink-0 items-center gap-2 border-b px-4 py-3 max-sm:pt-5">
		{#if icon}<NodeIcon icon={icon.role} category={icon.category} size="sm" />{/if}
		<div class="min-w-0 flex-1">
			{#if onrename}
				<Input
					aria-label={m.workflows_step_name()}
					value={title}
					maxlength={100}
					dir="auto"
					class="h-7 border-transparent bg-transparent px-1.5 text-ui-start text-sm font-medium text-ellipsis shadow-none hover:border-input focus-visible:border-input [@media(pointer:coarse)]:h-9"
					oninput={(event) => onrename(event.currentTarget.value)}
				/>
			{:else}<h2 class="truncate px-1.5 text-ui-start text-sm font-medium" dir="auto">
					{title}
				</h2>{/if}
			<p class="flex min-w-0 gap-1 px-1.5 text-xs text-muted-foreground">
				{#if kind}<span class="truncate">{kind}</span>{#if status}<span aria-hidden="true">·</span
						>{/if}{/if}
				<span class="shrink-0" aria-live="polite">{status}</span>
			</p>
		</div>
		<div class="-me-1.5 flex shrink-0 items-center">
			{#if onexpand}
				<Button
					variant="ghost"
					size="icon"
					class="[@media(pointer:coarse)]:size-11"
					data-expand-step
					aria-label={m.workflows_expand_step()}
					onclick={onexpand}><ProtectedIcon icon="editor-fullscreen" class="size-4" /></Button
				>
			{/if}
			{#if menu}<OverflowMenu label={m.common_more_actions()} items={menu} />{/if}
			<Button
				variant="ghost"
				size="icon"
				class="[@media(pointer:coarse)]:size-11"
				aria-label={m.workflows_close_node()}
				onclick={onclose}><ThemeIcon role="close" class="size-4" /></Button
			>
		</div>
	</header>
	{@render notice?.()}
	<div data-slot="panel-body" class="min-h-0 flex-auto overflow-y-auto overscroll-contain p-4">
		{@render children()}
	</div>
	{@render data()}
{/snippet}

{#if drawer}
	<Panel.Root bind:open={() => open, (next) => !next && onclose()}>
		<Panel.Content
			bind:ref={element}
			data-workflow-inspector
			aria-label={title}
			onCloseAutoFocus={(event) => {
				event.preventDefault();
				onclosed();
			}}
		>
			{@render content()}
		</Panel.Content>
	</Panel.Root>
{:else if open}
	<div
		bind:this={element}
		data-workflow-inspector
		role="region"
		aria-label={title}
		tabindex="-1"
		transition:slide
		style:--step-panel={`${width}px`}
		class="absolute inset-y-0 end-0 z-20 flex w-[min(var(--step-panel),calc(100%-2rem))] flex-col border-s bg-card shadow-lg outline-none"
	>
		{@render content()}
	</div>
{/if}
