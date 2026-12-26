<script lang="ts">
	import { Button } from '@openpost/ui/components/button';
	import SectionHeader from '@openpost/web/lib/components/section-header.svelte';
</script>

<div class="@container w-full">
	<SectionHeader title="Print shop" description="Links that sell what you post about.">
		{#snippet actions()}
			<Button variant="outline" size="sm">Add link</Button>
		{/snippet}
	</SectionHeader>
</div>
