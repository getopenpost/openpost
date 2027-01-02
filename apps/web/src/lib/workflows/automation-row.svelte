<script lang="ts" module>
	/** The one thing worth knowing about an automation right now, linked when there is something to do. */
	export type AutomationStatus = {
		text: string;
		tone: 'quiet' | 'attention' | 'failed';
		href?: string;
		/** Names the link when the text is a sentence of its own. Without it the text is the link. */
		action?: string;
	};
</script>

<script lang="ts">
	import type { Snippet } from 'svelte';
	import { Switch } from '@openpost/ui/components/switch';
	import ItemRow from '#lib/components/item-row.svelte';
	import type { ObjectMenuEntry } from '#lib/components/object-menu-entries.svelte';
	import { m } from '#lib/paraglide/messages.js';

	let {
		name,
		sentence,
		href,
		onopen,
		status,
		enabled,
		draft = false,
		canManage,
		entries = [],
		flow,
		flowOnPhones = false,
		ontoggle
	}: {
		name: string;
		sentence: string;
		href?: string;
		/** Opens it on the same page, instead of `href`. */
		onopen?: () => void;
		status?: AutomationStatus;
		enabled: boolean;
		/** Never published, so there is nothing to switch on yet. */
		draft?: boolean;
		canManage: boolean;
		entries?: ObjectMenuEntry[];
		flow: Snippet;
		/** Keeps the drawing above the words where the row has no room beside them. */
		flowOnPhones?: boolean;
		ontoggle: (enabled: boolean) => void;
	} = $props();
	const uid = $props.id();
</script>

<!-- With enlarged text the switch moves under the words instead of squeezing them. -->
<ItemRow
	{href}
	onclick={onopen}
	targetId={`${uid}-name`}
	class="py-4! [&>.flex-1]:basis-28"
	{title}
	{detail}
	leading={drawing}
	leadingFromSm
	trailing={state}
	entries={entries.length ? () => entries : undefined}
	menuLabel={m.common_actions_for({ name })}
/>

{#snippet drawing()}
	<!-- The link covers the drawing too, so a press on it opens the automation. -->
	<div
		class="pointer-events-none me-2 w-52 shrink-0 transition-opacity {enabled ? '' : 'opacity-55'}"
		aria-hidden="true"
	>
		{@render flow()}
	</div>
{/snippet}

{#snippet title()}<h2 class="text-base leading-6 font-medium wrap-anywhere">{name}</h2>{/snippet}

{#snippet detail()}
	{#if flowOnPhones}
		<span class="my-2 block sm:hidden {enabled ? '' : 'opacity-55'}">{@render flow()}</span>
	{/if}
	<span class="block text-sm leading-6 wrap-anywhere whitespace-normal">{sentence}</span>
	{#if status}
		{@const tone =
			status.tone === 'failed'
				? 'text-destructive'
				: status.tone === 'attention'
					? 'font-medium text-foreground'
					: 'text-muted-foreground'}
		<span class="mt-1.5 block wrap-anywhere whitespace-normal {tone}">
			{#if status.action}{status.text}{/if}
			{#if status.href}<a
					href={status.href}
					class="relative z-10 -my-2 inline-flex min-h-8 items-center gap-1.5 underline decoration-current/30 underline-offset-4 hover:decoration-current focus-visible:outline-2 focus-visible:outline-ring [@media(pointer:coarse)]:min-h-11"
					>{#if status.tone === 'attention'}<span
							class="size-1.5 shrink-0 rounded-full bg-primary"
							aria-hidden="true"
						></span>{/if}{status.action ?? status.text}</a
				>{:else}{status.text}{/if}
		</span>
	{/if}
{/snippet}

{#snippet state()}
	{#if draft}
		{m.activity_status_draft()}
	{:else if canManage}
		<Switch
			bind:checked={() => enabled, ontoggle}
			class="relative z-10"
			aria-label={m.workflows_active()}
			aria-describedby={`${uid}-name`}
		/>
	{:else}
		{enabled ? m.workflows_active() : m.workflows_paused()}
	{/if}
{/snippet}
