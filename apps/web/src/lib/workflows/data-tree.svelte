<script lang="ts">
	/* oxlint-disable anti-slop/no-runtime-typeof, anti-slop/no-unknown-parameters -- The tree renders arbitrary source and step-output JSON, preserving each value's actual type. */
	import { SvelteMap } from 'svelte/reactivity';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { m } from '#lib/paraglide/messages.js';
	import type { Reference } from './fields';
	import { appendReferencePath, referenceLabel } from './reference-path';
	import { referenceExists } from './validation';
	import VariableValue from './variable-value.svelte';
	import Self from './data-tree.svelte';

	/** The values inside one object or list, each on its own line. */
	let {
		value,
		path = '',
		depth = 0,
		references
	}: {
		value: object;
		path?: string;
		depth?: number;
		/** The variables a step may use. Without them the values are only shown. */
		references?: Reference[];
	} = $props();
	const LIMIT = 50;
	const list = $derived(Array.isArray(value));
	const entries = $derived(Object.entries(value));
	const toggled = new SvelteMap<string, boolean>();
	/** Long lists and deep values start closed, so the first look stays readable. */
	const isOpen = (key: string, index: number) =>
		toggled.get(key) ?? (depth < 5 && (!list || index < 3));

	function text(child: unknown): string {
		return typeof child === 'string' ? child || '""' : (JSON.stringify(child) ?? '');
	}
	function size(child: object): string {
		const count = Object.keys(child).length;
		return count === 1 ? m.workflows_item_count_one() : m.scratchpad_day_more({ count });
	}
</script>

<ul class={depth ? 'ms-2.5 border-s ps-1.5' : ''}>
	{#each entries.slice(0, LIMIT) as [key, child], index (key)}
		{@const reference = appendReferencePath(path, key)}
		{@const nested = child !== null && typeof child === 'object' ? child : undefined}
		{@const filled = nested && Object.keys(nested).length > 0}
		{@const open = filled && isOpen(key, index)}
		<li>
			<div class="flex items-start">
				{#if filled}
					<button
						type="button"
						class="flex h-7 w-5 shrink-0 items-center justify-center rounded text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring [@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:w-9"
						aria-expanded={open}
						aria-label={key}
						onclick={() => toggled.set(key, !open)}
						><ThemeIcon role={open ? 'chevron-down' : 'chevron-right'} class="size-3.5" /></button
					>
				{:else}<span class="w-5 shrink-0 [@media(pointer:coarse)]:w-9"></span>{/if}
				{#if references && referenceExists(reference, references)}
					<VariableValue
						{reference}
						label={referenceLabel(reference, references)}
						class="min-w-0 flex-1">{@render row(key, child, nested, open)}</VariableValue
					>
				{:else}<div class="min-w-0 flex-1">{@render row(key, child, nested, open)}</div>{/if}
			</div>
			{#if open && nested}<Self
					value={nested}
					path={reference}
					depth={depth + 1}
					{references}
				/>{/if}
		</li>
	{/each}
</ul>
{#if entries.length > LIMIT}<p class="px-6 py-1 text-xs text-muted-foreground">
		{m.workflows_more_values({ count: entries.length - LIMIT })}
	</p>{/if}

{#snippet row(key: string, child: unknown, nested: object | undefined, open: boolean | undefined)}
	<div
		class="grid min-h-7 grid-cols-[minmax(0,2fr)_minmax(0,3fr)] items-start gap-x-3 px-1.5 py-1.5 text-xs leading-4 [@media(pointer:coarse)]:min-h-11 [@media(pointer:coarse)]:items-center"
	>
		<span class="font-medium break-words" class:text-muted-foreground={list} dir="auto">{key}</span>
		{#if nested}
			{#if !open}<span class="text-muted-foreground"
					>{Object.keys(nested).length ? size(nested) : text(child)}</span
				>{/if}
		{:else}<span
				class="{references
					? 'line-clamp-2'
					: 'line-clamp-6'} text-ui-start break-words text-muted-foreground"
				dir="auto">{text(child)}</span
			>{/if}
	</div>
{/snippet}
