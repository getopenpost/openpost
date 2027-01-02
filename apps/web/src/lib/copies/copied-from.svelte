<!-- Tells a post that repeats one its author published on a network themselves. -->
<script lang="ts">
	import type { components } from '#lib/api/types.js';
	import { externalHref } from '#lib/leave-app.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { getPlatformName } from '#lib/utils.ts';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';

	let { from, class: className }: { from: components['schemas']['CopiedFrom']; class?: string } =
		$props();
	const href = $derived(externalHref(from.url));
	const label = $derived(m.copies_copied_from({ network: getPlatformName(from.platform) }));
</script>

<p class={['text-sm text-muted-foreground', className]}>
	{#if href}
		<!-- eslint-disable svelte/no-navigation-without-resolve -- a post on its own network -->
		<a
			{href}
			target="_blank"
			rel="noopener noreferrer"
			class="inline-flex items-center gap-1 underline decoration-current/30 underline-offset-4 hover:decoration-current focus-visible:outline-2 focus-visible:outline-ring [@media(pointer:coarse)]:min-h-11"
			>{label}<ThemeIcon role="external-link" class="size-3.5 shrink-0" /></a
		>
		<!-- eslint-enable svelte/no-navigation-without-resolve -->
	{:else}{label}{/if}
</p>
