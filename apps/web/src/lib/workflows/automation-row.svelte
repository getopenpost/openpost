<script lang="ts" module>
	/** The one thing worth knowing about an automation right now, linked when there is something to do. */
	export type AutomationStatus = {
		text: string;
		tone: 'quiet' | 'attention' | 'failed';
		href?: string;
	};
</script>

<script lang="ts">
	import type { Snippet } from 'svelte';
	import { Switch } from '@openpost/ui/components/switch';
	import ObjectActionsMenu from '#lib/components/object-actions-menu.svelte';
	import type { ObjectMenuEntry } from '#lib/components/object-menu-entries.svelte';
	import { m } from '#lib/paraglide/messages.js';

	let {
		name,
		sentence,
		href,
		status,
		enabled,
		draft = false,
		canManage,
		entries = [],
		flow,
		ontoggle
	}: {
		name: string;
		sentence: string;
		href: string;
		status?: AutomationStatus;
		enabled: boolean;
		/** Never published, so there is nothing to switch on yet. */
		draft?: boolean;
		canManage: boolean;
		entries?: ObjectMenuEntry[];
		flow: Snippet;
		ontoggle: (enabled: boolean) => void;
	} = $props();
	const uid = $props.id();
</script>

<!-- The name's link covers the row; the controls sit above it. -->
<li
	class="relative flex items-center gap-4 px-2 py-5 transition-colors hover:bg-muted/50 sm:gap-6 sm:px-3"
>
	<div
		class="hidden w-52 shrink-0 transition-opacity sm:block {enabled ? '' : 'opacity-55'}"
		aria-hidden="true"
	>
		{@render flow()}
	</div>
	<div class="min-w-0 flex-1">
		<h2 class="text-base leading-6 font-medium">
			<a
				{href}
				id={`${uid}-name`}
				class="break-words after:absolute after:inset-0 focus-visible:outline-none focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-ring"
				>{name}</a
			>
		</h2>
		<p class="mt-0.5 text-sm leading-6 break-words text-muted-foreground">{sentence}</p>
		{#if status}
			{@const tone =
				status.tone === 'failed'
					? 'text-destructive'
					: status.tone === 'attention'
						? 'font-medium text-foreground'
						: 'text-muted-foreground'}
			<p class="mt-1.5 text-xs {tone}">
				{#if status.href}<a
						href={status.href}
						class="relative z-10 -my-2 inline-flex min-h-8 items-center gap-1.5 underline decoration-current/30 underline-offset-4 hover:decoration-current focus-visible:outline-2 focus-visible:outline-ring [@media(pointer:coarse)]:min-h-11"
						>{#if status.tone === 'attention'}<span
								class="size-1.5 shrink-0 rounded-full bg-primary"
								aria-hidden="true"
							></span>{/if}{status.text}</a
					>{:else}{status.text}{/if}
			</p>
		{/if}
	</div>
	<div class="relative z-10 flex shrink-0 items-center gap-2 sm:gap-3">
		{#if draft}
			<span class="text-sm text-muted-foreground">{m.activity_status_draft()}</span>
		{:else if canManage}
			<Switch
				bind:checked={() => enabled, ontoggle}
				aria-label={m.workflows_active()}
				aria-describedby={`${uid}-name`}
			/>
		{:else}
			<span class="text-sm text-muted-foreground"
				>{enabled ? m.workflows_active() : m.workflows_paused()}</span
			>
		{/if}
		{#if entries.length}<ObjectActionsMenu label={m.common_actions_for({ name })} {entries} />{/if}
	</div>
</li>
