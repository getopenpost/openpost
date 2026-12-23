<script lang="ts">
	import { m } from '#lib/paraglide/messages.js';
	import { formatRecordDate, formatRecordTime } from '#lib/relative-time.ts';

	let { value, includeTime = false }: { value: string; includeTime?: boolean } = $props();

	const formatted = $derived.by(() => {
		return (includeTime ? formatRecordTime(value) : formatRecordDate(value)) || m.settings_never();
	});
</script>

{#if value}
	<time datetime={value} class="text-xs text-muted-foreground">{formatted}</time>
{:else}
	<span class="text-xs text-muted-foreground">{formatted}</span>
{/if}
