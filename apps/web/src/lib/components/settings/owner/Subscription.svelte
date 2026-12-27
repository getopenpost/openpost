<script lang="ts">
	import SubscriptionDetail from './SubscriptionDetail.svelte';
	let { organizationId, onChanged }: { organizationId: string; onChanged: () => void } = $props();
</script>

{#key organizationId}
	{#if organizationId}<SubscriptionDetail {organizationId} {onChanged} />{/if}
{/key}
