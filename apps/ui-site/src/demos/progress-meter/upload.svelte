<script lang="ts">
	import { Button } from '@openpost/ui/components/button';
	import ProgressMeter from '@openpost/web/lib/components/progress-meter.svelte';

	let percent = $state(60);
</script>

<div class="grid w-full max-w-xs gap-3">
	<div class="flex justify-between gap-3 text-sm">
		<span class="truncate">studio-tour.mp4</span>
		<span class="text-muted-foreground tabular-nums">{percent}%</span>
	</div>
	<ProgressMeter fraction={percent / 100} label="Uploading studio-tour.mp4" />
	<Button
		variant="outline"
		size="sm"
		class="justify-self-start"
		onclick={() => (percent = percent === 100 ? 0 : percent + 20)}
		>{percent === 100 ? 'Start over' : 'Upload more'}</Button
	>
</div>
