<script lang="ts">
	import * as Select from '@openpost/ui/components/select';

	const accounts = ['Bluesky', 'Instagram', 'LinkedIn', 'Mastodon'];
	let chosen = $state(['Bluesky', 'Instagram']);
</script>

<Select.Root type="multiple" bind:value={chosen}>
	<Select.Trigger class="w-56" aria-label="Accounts">
		<span class="truncate">{chosen.join(', ') || 'No accounts'}</span>
	</Select.Trigger>
	<Select.Content>
		{#each accounts as value (value)}
			<Select.Item {value} label={value} />
		{/each}
	</Select.Content>
</Select.Root>
