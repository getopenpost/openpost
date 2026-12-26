<script lang="ts">
	import { Slider } from '@openpost/ui/components/slider';

	let posts = $state(3);
</script>

<div class="grid w-full max-w-xs gap-3">
	<div class="flex justify-between text-sm">
		<span class="font-medium">Posts a week</span>
		<span class="text-muted-foreground tabular-nums">{posts}</span>
	</div>
	<Slider bind:value={posts} min={1} max={7} ariaLabel="Posts a week" />
</div>
