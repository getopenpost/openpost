<script lang="ts">
	import { Field } from '@openpost/ui/components/select';

	let value = $state('Europe/Lisbon');
	const cities = [
		'Europe/Lisbon',
		'Europe/Berlin',
		'America/Mexico_City',
		'Asia/Tokyo',
		'Africa/Lagos',
		'Pacific/Auckland'
	];
	const options = cities.map((value) => ({
		value,
		label: value.split('/')[1].replaceAll('_', ' '),
		icon: 'time' as const
	}));
</script>

<div class="grid w-64 max-w-full gap-1">
	<label for="time-zone">Time zone</label>
	<Field id="time-zone" bind:value searchable {options} />
</div>
