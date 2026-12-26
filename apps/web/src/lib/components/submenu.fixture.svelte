<script lang="ts">
	import * as ContextMenu from '@openpost/ui/components/context-menu';
	import * as DropdownMenu from '@openpost/ui/components/dropdown-menu';
	import * as Menubar from '@openpost/ui/components/menubar';

	let { onChoose }: { onChoose: () => void } = $props();
</script>

<div class="flex items-start gap-4">
	<DropdownMenu.Root>
		<DropdownMenu.Trigger class="h-10 w-28">Dropdown</DropdownMenu.Trigger>
		<DropdownMenu.Content>
			<DropdownMenu.Item>Copy</DropdownMenu.Item>
			<DropdownMenu.Sub>
				<DropdownMenu.SubTrigger>Arrange</DropdownMenu.SubTrigger>
				<DropdownMenu.SubContent>
					<DropdownMenu.Item onSelect={onChoose}>Bring forward</DropdownMenu.Item>
				</DropdownMenu.SubContent>
			</DropdownMenu.Sub>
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
					</Menubar.SubContent>
				</Menubar.Sub>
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
				</ContextMenu.SubContent>
			</ContextMenu.Sub>
		</ContextMenu.Content>
	</ContextMenu.Root>
</div>
