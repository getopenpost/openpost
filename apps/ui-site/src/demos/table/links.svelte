<script lang="ts">
	import * as Table from '@openpost/ui/components/table';

	const links = [
		{ name: 'Print sale', clicks: 412, change: '+18%' },
		{ name: 'Studio tour', clicks: 268, change: '+4%' },
		{ name: 'Tote bags', clicks: 97, change: '-11%' }
	];
</script>

<Table.Root>
	<Table.Header>
		<Table.Row>
			<Table.Head>Link</Table.Head>
			<Table.Head class="text-end">Clicks</Table.Head>
			<Table.Head class="text-end">Change</Table.Head>
		</Table.Row>
	</Table.Header>
	<Table.Body>
		{#each links as { name, clicks, change } (name)}
			<Table.Row>
				<Table.Cell class="font-medium">{name}</Table.Cell>
				<Table.Cell class="text-end tabular-nums">{clicks}</Table.Cell>
				<Table.Cell class="text-end text-muted-foreground tabular-nums">{change}</Table.Cell>
			</Table.Row>
		{/each}
	</Table.Body>
</Table.Root>
