<script lang="ts">
	import { StatCard } from '@openpost/ui/components/dither';

	const trend = [3, 8, 4, 4, 5, 4, 9];
</script>

<div class="grid w-[640px] grid-cols-2 gap-3">
	<StatCard label="Visibility" value="8.7K" {trend} testId="without-delta" />
	<StatCard
		label="Followers"
		value="20K"
		delta={754}
		deltaText="+754"
		deltaLabel="this period"
		{trend}
		testId="with-delta"
	/>
</div>
