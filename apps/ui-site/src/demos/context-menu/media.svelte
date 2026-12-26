<script lang="ts">
	import * as ContextMenu from '@openpost/ui/components/context-menu';
	import Download from '@lucide/svelte/icons/download';
	import FileImage from '@lucide/svelte/icons/file-image';
	import SquarePen from '@lucide/svelte/icons/square-pen';
	import Trash from '@lucide/svelte/icons/trash-2';
</script>

<ContextMenu.Root>
	<ContextMenu.Trigger>
		{#snippet child({ props })}
			<div
				{...props}
				class="flex w-full max-w-xs items-center gap-3 rounded-lg border border-border p-3 select-none"
			>
				<span class="grid size-10 place-items-center rounded-md bg-muted text-muted-foreground">
					<FileImage class="size-5" />
				</span>
				<span class="grid text-sm">
					<span class="font-medium">test-print.png</span>
					<span class="text-muted-foreground">Right-click or hold</span>
				</span>
			</div>
		{/snippet}
	</ContextMenu.Trigger>
	<ContextMenu.Content class="w-44">
		<ContextMenu.Item><SquarePen />Write post</ContextMenu.Item>
		<ContextMenu.Item><Download />Download</ContextMenu.Item>
		<ContextMenu.Separator />
		<ContextMenu.Item variant="destructive"><Trash />Delete</ContextMenu.Item>
	</ContextMenu.Content>
</ContextMenu.Root>
