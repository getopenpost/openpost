<script lang="ts">
	import * as Select from '@openpost/ui/components/select';
	import { Label } from '@openpost/ui/components/label';

	const times = {
		next: 'Next free time',
		morning: 'Tomorrow, 9:00',
		evening: 'Tomorrow, 18:30',
		custom: 'Pick a time'
	};
	let time = $state<keyof typeof times>('next');
</script>

<div class="grid w-full max-w-xs gap-2">
	<Label for="publish-time">Publish</Label>
	<Select.Root bind:value={time}>
		<Select.Trigger id="publish-time" class="w-full">{times[time]}</Select.Trigger>
		<Select.Content>
			{#each Object.entries(times) as [value, label] (value)}
				<Select.Item {value} {label} />
			{/each}
		</Select.Content>
	</Select.Root>
</div>
