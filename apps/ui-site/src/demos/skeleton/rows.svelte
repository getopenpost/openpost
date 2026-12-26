<script lang="ts">
	import { Skeleton } from '@openpost/ui/components/skeleton';
</script>

<div class="w-full max-w-xs divide-y divide-border" aria-busy="true" aria-label="Loading posts">
	{#each ['w-40', 'w-48', 'w-32'] as width (width)}
		<div class="flex items-center gap-3 py-3">
			<Skeleton class="size-9" />
			<div class="grid flex-1 gap-2">
				<Skeleton class="h-3.5 {width}" />
				<Skeleton class="h-3 w-20" />
			</div>
		</div>
	{/each}
</div>
