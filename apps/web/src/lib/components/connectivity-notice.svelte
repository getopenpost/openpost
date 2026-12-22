<script lang="ts">
	import { onMount } from 'svelte';
	import { observeBrowserConnection } from '#lib/browser-connection.ts';
	import AppToast from '#lib/components/app-toast.svelte';
	import { showToast } from '#lib/toast.ts';
	import { m } from '#lib/paraglide/messages.js';

	let online = $state(true);

	onMount(() =>
		observeBrowserConnection((next) => {
			if (next && !online) showToast(m.app_back_online());
			online = next;
		})
	);
</script>

{#if !online}
	<AppToast
		message={m.app_offline_title()}
		description={m.app_offline_banner_description()}
		tone="warning"
	/>
{/if}
