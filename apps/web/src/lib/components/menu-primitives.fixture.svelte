<script lang="ts">
	import * as DropdownMenu from '$lib/components/ui/dropdown-menu';
	import * as Menubar from '$lib/components/ui/menubar';

	let {
		onPublish,
		onArchive,
		onToggle = () => undefined
	}: { onPublish: () => void; onArchive: () => void; onToggle?: () => void } = $props();
</script>

<DropdownMenu.Root>
	<DropdownMenu.Trigger>Post actions</DropdownMenu.Trigger>
	<DropdownMenu.Content>
		<DropdownMenu.Item onSelect={onArchive}>Archive</DropdownMenu.Item>
		<DropdownMenu.Item disabled reason="Fix 2 issues to publish" onSelect={onPublish}>
			Publish now
		</DropdownMenu.Item>
		<DropdownMenu.CheckboxItem
			checked={false}
			disabled
			reason="Connect a channel first"
			onCheckedChange={onToggle}
		>
			Auto-publish
		</DropdownMenu.CheckboxItem>
		<DropdownMenu.Item>Log out</DropdownMenu.Item>
	</DropdownMenu.Content>
</DropdownMenu.Root>

<Menubar.Root>
	<Menubar.Menu value="file">
		<Menubar.Trigger>File</Menubar.Trigger>
		<Menubar.Content><Menubar.Item>Save</Menubar.Item></Menubar.Content>
	</Menubar.Menu>
	<Menubar.Menu value="edit">
		<Menubar.Trigger>Edit</Menubar.Trigger>
		<Menubar.Content><Menubar.Item>Undo</Menubar.Item></Menubar.Content>
	</Menubar.Menu>
</Menubar.Root>
