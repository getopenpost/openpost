<script lang="ts">
	import * as Table from '@openpost/ui/components/table';

	const usage = [
		{ member: 'Marta Reis', posts: 24, storage: 1.8 },
		{ member: 'Studio assistant', posts: 11, storage: 0.6 }
	];
	const posts = usage.reduce((sum, row) => sum + row.posts, 0);
	const storage = usage.reduce((sum, row) => sum + row.storage, 0);
</script>

<Table.Root>
	<Table.Caption>October usage</Table.Caption>
	<Table.Header>
		<Table.Row>
			<Table.Head>Member</Table.Head>
			<Table.Head class="text-end">Posts</Table.Head>
			<Table.Head class="text-end">Storage</Table.Head>
		</Table.Row>
	</Table.Header>
	<Table.Body>
		{#each usage as row (row.member)}
			<Table.Row>
				<Table.Cell>{row.member}</Table.Cell>
				<Table.Cell class="text-end tabular-nums">{row.posts}</Table.Cell>
				<Table.Cell class="text-end tabular-nums">{row.storage} GB</Table.Cell>
			</Table.Row>
		{/each}
	</Table.Body>
	<Table.Footer>
		<Table.Row>
			<Table.Cell>Total</Table.Cell>
			<Table.Cell class="text-end tabular-nums">{posts}</Table.Cell>
			<Table.Cell class="text-end tabular-nums">{storage.toFixed(1)} GB</Table.Cell>
		</Table.Row>
	</Table.Footer>
</Table.Root>
