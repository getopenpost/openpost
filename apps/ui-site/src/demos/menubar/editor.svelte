<script lang="ts">
	import * as Menubar from '@openpost/ui/components/menubar';
	import { formatShortcut } from '@openpost/web/lib/shortcuts.ts';

	let guides = $state(true);
	let snapping = $state(true);
</script>

<Menubar.Root aria-label="Image Editor">
	<Menubar.Menu>
		<Menubar.Trigger>File</Menubar.Trigger>
		<Menubar.Content>
			<Menubar.Item>New design</Menubar.Item>
			<Menubar.Item>Duplicate</Menubar.Item>
			<Menubar.Separator />
			<Menubar.Sub>
				<Menubar.SubTrigger>Export</Menubar.SubTrigger>
				<Menubar.SubContent>
					<Menubar.Item>PNG</Menubar.Item>
					<Menubar.Item>JPEG</Menubar.Item>
				</Menubar.SubContent>
			</Menubar.Sub>
		</Menubar.Content>
	</Menubar.Menu>
	<Menubar.Menu>
		<Menubar.Trigger>Edit</Menubar.Trigger>
		<Menubar.Content>
			<Menubar.Item>Undo<Menubar.Shortcut>{formatShortcut('mod+z')}</Menubar.Shortcut></Menubar.Item
			>
			<Menubar.Item disabled
				>Redo<Menubar.Shortcut>{formatShortcut('mod+shift+z')}</Menubar.Shortcut></Menubar.Item
			>
		</Menubar.Content>
	</Menubar.Menu>
	<Menubar.Menu>
		<Menubar.Trigger>View</Menubar.Trigger>
		<Menubar.Content>
			<Menubar.CheckboxItem bind:checked={guides}>Guides</Menubar.CheckboxItem>
			<Menubar.CheckboxItem bind:checked={snapping}>Snapping</Menubar.CheckboxItem>
		</Menubar.Content>
	</Menubar.Menu>
</Menubar.Root>
