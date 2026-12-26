<script lang="ts">
	import { Slider } from '@openpost/ui/components/slider';

	let volume = $state(65);
</script>

<div class="grid w-full max-w-xs gap-3">
	<div class="flex justify-between text-sm">
		<span class="font-medium">Music volume</span>
		<span class="text-muted-foreground tabular-nums">{volume}%</span>
	</div>
	<Slider bind:value={volume} ariaLabel="Music volume" ariaValueText={`${volume}%`} />
</div>
