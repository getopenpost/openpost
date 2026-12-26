<script lang="ts">
	import {
		functionalUpdate,
		getCoreRowModel,
		getSortedRowModel,
		type ColumnDef,
		type SortingState
	} from '@tanstack/table-core';
	import { Button } from '@openpost/ui/components/button';
	import { createSvelteTable, FlexRender } from '@openpost/ui/components/data-table';
	import * as Table from '@openpost/ui/components/table';
	import ArrowDown from '@lucide/svelte/icons/arrow-down';
	import ArrowUp from '@lucide/svelte/icons/arrow-up';

	interface Post {
		title: string;
		views: number;
		replies: number;
	}
	const data: Post[] = [
		{ title: 'Studio tour', views: 8420, replies: 37 },
		{ title: 'Ink mixing', views: 3110, replies: 52 },
		{ title: 'Tote bags', views: 1290, replies: 8 }
	];
	const columns: ColumnDef<Post>[] = [
		{ accessorKey: 'title', header: 'Post' },
		{
			accessorKey: 'views',
			header: 'Views',
			cell: ({ row }) => row.original.views.toLocaleString('en')
		},
		{ accessorKey: 'replies', header: 'Replies' }
	];
	let sorting = $state<SortingState>([{ id: 'views', desc: true }]);

	const table = createSvelteTable({
		data,
		columns,
		state: {
			get sorting() {
				return sorting;
			}
		},
		onSortingChange: (next) => (sorting = functionalUpdate(next, sorting)),
		getCoreRowModel: getCoreRowModel(),
		getSortedRowModel: getSortedRowModel()
	});
	const sorted = { asc: 'ascending', desc: 'descending' } as const;
</script>

<Table.Root>
	<Table.Header>
		{#each table.getHeaderGroups() as group (group.id)}
			<Table.Row>
				{#each group.headers as header (header.id)}
					{@const order = header.column.getIsSorted()}
					<Table.Head class="px-0" aria-sort={order ? sorted[order] : 'none'}>
						<Button variant="ghost" size="sm" onclick={header.column.getToggleSortingHandler()}>
							<FlexRender content={header.column.columnDef.header} context={header.getContext()} />
							{#if order === 'asc'}<ArrowUp />{:else if order === 'desc'}<ArrowDown />{/if}
						</Button>
					</Table.Head>
				{/each}
			</Table.Row>
		{/each}
	</Table.Header>
	<Table.Body>
		{#each table.getRowModel().rows as row (row.id)}
			<Table.Row>
				{#each row.getVisibleCells() as cell (cell.id)}
					<Table.Cell class="px-2.5 tabular-nums">
						<FlexRender content={cell.column.columnDef.cell} context={cell.getContext()} />
					</Table.Cell>
				{/each}
			</Table.Row>
		{/each}
	</Table.Body>
</Table.Root>
