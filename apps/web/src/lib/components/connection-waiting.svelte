<script lang="ts">
	import Logo from '#lib/components/Logo.svelte';
	import { Button } from '@openpost/ui/components/button';
	import { serverConnection } from '#lib/server-connection.svelte.ts';
	import { m } from '#lib/paraglide/messages.js';

	// Shares the loading screen's logo and bar positions, so going from one to the other does not
	// move anything. It ships in the root layout because nothing can be downloaded while it shows.
	let { onRetry }: { onRetry: () => void } = $props();
	const reason = $derived.by(() => {
		switch (serverConnection.status) {
			case 'offline':
				return { title: m.app_offline_title(), body: m.app_offline_boot_body() };
			case 'database':
				return { title: m.app_database_title(), body: m.app_database_body() };
			default:
				return { title: m.app_unreachable_title(), body: m.app_unreachable_body() };
		}
	});
</script>

<main
	class="relative flex min-h-dvh flex-col items-center justify-center gap-4 px-6"
	data-testid="connection-waiting"
>
	<Logo width={52} height={40} decorative />
	<div class="h-1 w-28 overflow-hidden rounded-full bg-muted" aria-hidden="true">
		{#key serverConnection.waitMs}
			<div
				class="wait h-full w-full origin-left rounded-full bg-primary/60 rtl:origin-right"
				style:animation-duration={`${serverConnection.waitMs || 1}ms`}
			></div>
		{/key}
	</div>
	<!-- Out of the flow, so the logo and bar stay where the loading screen had them. -->
	<div
		class="absolute inset-x-6 top-1/2 mt-14 flex flex-col items-center text-center"
		role="status"
		aria-live="polite"
	>
		<h1 class="text-lg/6 font-semibold tracking-tight text-balance">
			{reason.title}
		</h1>
		<p class="mt-1.5 max-w-[40ch] text-sm/5 text-pretty text-muted-foreground">
			{reason.body}
		</p>
		<Button variant="ghost" class="mt-4" onclick={onRetry}>
			{m.app_connection_try_now()}
		</Button>
	</div>
</main>

<style>
	/* The bar is the time left until the next attempt. */
	.wait {
		animation: wait linear both;
	}

	@keyframes wait {
		from {
			transform: scaleX(0);
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.wait {
			animation: none;
		}
	}
</style>
