<script lang="ts">
	import { Button } from '@openpost/ui/components/button';
	import PageHeader from '@openpost/web/lib/components/page-header.svelte';
	import Plus from '@lucide/svelte/icons/plus';

	let campaigns = $state(['Autumn sale', 'Glaze workshops']);
</script>

<!-- The header sets its actions beside the title once this container is wide enough. -->
<div class="@container">
	<PageHeader title="Campaigns" description="Posts and links that share a goal.">
		{#snippet actions()}
			<Button variant="outline" onclick={() => campaigns.push(`Campaign ${campaigns.length + 1}`)}
				><Plus />New campaign</Button
			>
		{/snippet}
	</PageHeader>
	<ul class="mt-6 divide-y divide-border text-sm">
		{#each campaigns as campaign (campaign)}<li class="py-3">{campaign}</li>{/each}
	</ul>
</div>
