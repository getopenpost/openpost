<script lang="ts">
	import * as ContextMenu from '@openpost/ui/components/context-menu';
	import * as DropdownMenu from '@openpost/ui/components/dropdown-menu';
	import * as Menubar from '@openpost/ui/components/menubar';

	let {
		onChoose,
		extraItems = 0,
		offsetClass = ''
	}: { onChoose: () => void; extraItems?: number; offsetClass?: string } = $props();

	const filler = $derived(Array.from({ length: extraItems }, (_, index) => `Extra ${index + 1}`));
</script>

<div class={['flex items-start gap-4', offsetClass]}>
	<DropdownMenu.Root>
		<DropdownMenu.Trigger class="h-10 w-28">Dropdown</DropdownMenu.Trigger>
		<DropdownMenu.Content>
			<DropdownMenu.Item>Copy</DropdownMenu.Item>
			<DropdownMenu.Sub>
				<DropdownMenu.SubTrigger>Arrange</DropdownMenu.SubTrigger>
				<DropdownMenu.SubContent>
					<DropdownMenu.Item onSelect={onChoose}>Bring forward</DropdownMenu.Item>
					{#each filler as label (label)}
						<DropdownMenu.Item>{label}</DropdownMenu.Item>
					{/each}
				</DropdownMenu.SubContent>
			</DropdownMenu.Sub>
			{#each filler as label (label)}
				<DropdownMenu.Item>{label}</DropdownMenu.Item>
			{/each}
		</DropdownMenu.Content>
	</DropdownMenu.Root>

	<Menubar.Root>
		<Menubar.Menu value="first">
			<Menubar.Trigger>First</Menubar.Trigger>
			<Menubar.Content><Menubar.Item>Save</Menubar.Item></Menubar.Content>
		</Menubar.Menu>
		<Menubar.Menu value="bar">
			<Menubar.Trigger class="h-10 w-28">Menu bar</Menubar.Trigger>
			<Menubar.Content>
				<Menubar.Item>Copy</Menubar.Item>
				<Menubar.Sub>
					<Menubar.SubTrigger>Arrange</Menubar.SubTrigger>
					<Menubar.SubContent>
						<Menubar.Item onSelect={onChoose}>Bring forward</Menubar.Item>
						{#each filler as label (label)}
							<Menubar.Item>{label}</Menubar.Item>
						{/each}
					</Menubar.SubContent>
				</Menubar.Sub>
				{#each filler as label (label)}
					<Menubar.Item>{label}</Menubar.Item>
				{/each}
			</Menubar.Content>
		</Menubar.Menu>
	</Menubar.Root>

	<ContextMenu.Root>
		<ContextMenu.Trigger class="block h-10 w-28">Right click</ContextMenu.Trigger>
		<ContextMenu.Content>
			<ContextMenu.Item>Copy</ContextMenu.Item>
			<ContextMenu.Sub>
				<ContextMenu.SubTrigger>Arrange</ContextMenu.SubTrigger>
				<ContextMenu.SubContent>
					<ContextMenu.Item onSelect={onChoose}>Bring forward</ContextMenu.Item>
					{#each filler as label (label)}
						<ContextMenu.Item>{label}</ContextMenu.Item>
					{/each}
				</ContextMenu.SubContent>
			</ContextMenu.Sub>
			{#each filler as label (label)}
				<ContextMenu.Item>{label}</ContextMenu.Item>
			{/each}
		</ContextMenu.Content>
	</ContextMenu.Root>
</div>
