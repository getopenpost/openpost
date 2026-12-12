<script lang="ts">
	import * as DropdownMenu from '@openpost/ui/components/dropdown-menu';
	import * as Menubar from '@openpost/ui/components/menubar';
	import * as ContextMenu from '@openpost/ui/components/context-menu';
	import * as Popover from '@openpost/ui/components/popover';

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

<ContextMenu.Root>
	<ContextMenu.Trigger class="block h-16 w-48">Clip</ContextMenu.Trigger>
	<ContextMenu.Content><ContextMenu.Item>Split</ContextMenu.Item></ContextMenu.Content>
</ContextMenu.Root>

<Popover.Root>
	<Popover.Trigger>Color</Popover.Trigger>
	<Popover.Content>Swatches</Popover.Content>
</Popover.Root>

<!-- Editor canvases and timelines keep their drags to themselves this way. -->
<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
	data-testid="drag-surface"
	class="mt-48 h-24 w-96"
	onpointerdown={(event) => event.stopPropagation()}
></div>
