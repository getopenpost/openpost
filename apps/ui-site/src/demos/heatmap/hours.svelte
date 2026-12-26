<script lang="ts">
	import { Heatmap } from '@openpost/ui/components/dither';

	const hours = ['8', '10', '12', '14', '16', '18', '20', '22'];
	const replies = [
		[2, 5, 3, 1, 2, 6, 8, 3],
		[3, 6, 4, 2, 3, 7, 9, 4],
		[1, 4, 3, 2, 2, 5, 7, 2],
		[2, 7, 5, 3, 4, 8, 9, 5],
		[4, 9, 6, 4, 5, 6, 5, 2],
		[1, 3, 6, 7, 5, 3, 2, 1],
		[0, 2, 5, 6, 4, 5, 6, 3]
	];
</script>

<Heatmap
	mode="matrix"
	matrix={replies}
	rows={['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']}
	columns={hours}
	color="--chart-5"
	cell={5}
	formatValue={(value) => `${value} replies`}
	summary="Replies by weekday and hour"
/>
