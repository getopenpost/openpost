<script lang="ts">
	import { serverConnection } from '#lib/server-connection.svelte.ts';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { m } from '#lib/paraglide/messages.js';

	const BACK_ONLINE_MS = 2_000;
	let returned = $state(false);
	let wasAway = false;

	$effect(() => {
		if (serverConnection.status !== 'online') {
			wasAway = true;
			returned = false;
			return;
		}
		if (!wasAway) return;
		wasAway = false;
		returned = true;
		const timer = setTimeout(() => (returned = false), BACK_ONLINE_MS);
		return () => clearTimeout(timer);
	});

	const message = $derived.by(() => {
		switch (serverConnection.status) {
			case 'offline':
				return m.app_offline_line();
			case 'unreachable':
				return m.app_unreachable_line();
			case 'database':
				return m.app_database_line();
			case 'online':
				return returned ? m.app_back_online() : '';
		}
	});
</script>

<!-- Hangs from the top edge, in the space above every page header, so nothing moves or is covered. -->
<div
	class="pointer-events-none fixed inset-x-0 top-[calc(env(safe-area-inset-top)+3rem)] z-50 flex justify-center px-4 md:top-0"
	role="status"
	aria-live="polite"
	data-testid="connectivity-notice"
>
	{#if message}
		<p
			class="flex max-w-full items-center gap-2 rounded-b-md border border-t-0 bg-popover px-3 py-0.5 text-xs/4 font-medium text-popover-foreground shadow-sm"
		>
			{#if returned}
				<ThemeIcon role="check" class="size-3.5 shrink-0 text-primary" />
			{:else}
				<span class="size-1.5 shrink-0 rounded-full bg-amber-500" aria-hidden="true"></span>
			{/if}
			<span class="min-w-0">{message}</span>
		</p>
	{/if}
</div>
