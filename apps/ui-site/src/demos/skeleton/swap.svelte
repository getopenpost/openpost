<script lang="ts">
	import { Button } from '@openpost/ui/components/button';
	import { Skeleton } from '@openpost/ui/components/skeleton';

	let loading = $state(true);
</script>

<div class="grid w-full max-w-xs gap-6">
	<div class="grid gap-2 text-sm leading-5" aria-busy={loading}>
		{#if loading}
			<Skeleton class="h-5 w-44" />
			<Skeleton class="h-5 w-28" />
		{:else}
			<p class="font-medium">Print sale opens Friday</p>
			<p class="text-muted-foreground">Fri, 9:00</p>
		{/if}
	</div>
	<Button variant="outline" class="justify-self-start" onclick={() => (loading = !loading)}>
		{loading ? 'Finish loading' : 'Load again'}
	</Button>
</div>
