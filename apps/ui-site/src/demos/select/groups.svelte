<script lang="ts">
	import * as Select from '@openpost/ui/components/select';

	const groups = [
		{ name: 'Europe', zones: ['Lisbon', 'Berlin', 'Athens'] },
		{ name: 'Americas', zones: ['New York', 'São Paulo', 'Vancouver'] }
	];
	let zone = $state('Lisbon');
</script>

<Select.Root bind:value={zone}>
	<Select.Trigger class="w-48" aria-label="Time zone">{zone}</Select.Trigger>
	<Select.Content>
		{#each groups as group, index (group.name)}
			{#if index}<Select.Separator />{/if}
			<Select.Group>
				<Select.GroupHeading>{group.name}</Select.GroupHeading>
				{#each group.zones as value (value)}
					<Select.Item {value} label={value} />
				{/each}
			</Select.Group>
		{/each}
	</Select.Content>
</Select.Root>
