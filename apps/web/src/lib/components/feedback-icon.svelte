<script lang="ts">
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { ui } from '#lib/stores/ui.svelte.ts';
	import { m } from '#lib/paraglide/messages.js';
	let { class: className }: { class: string } = $props();
</script>

<span class="relative">
	<ThemeIcon role="feedback" class={className} />
	{#if ui.hasUnreadFounderMessage}
		<span class="absolute -end-1 -top-1 size-2 rounded-full bg-primary ring-2 ring-background"
			><span class="sr-only">{m.founder_unread()}</span></span
		>
	{/if}
</span>
