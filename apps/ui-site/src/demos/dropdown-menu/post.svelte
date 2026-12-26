<script lang="ts">
	import { Button } from '@openpost/ui/components/button';
	import * as DropdownMenu from '@openpost/ui/components/dropdown-menu';
	import Copy from '@lucide/svelte/icons/copy';
	import Ellipsis from '@lucide/svelte/icons/ellipsis';
	import Pencil from '@lucide/svelte/icons/pencil';
	import Trash from '@lucide/svelte/icons/trash-2';
</script>

<div class="flex w-full max-w-xs items-center gap-3 border-y border-border py-3">
	<div class="min-w-0 flex-1">
		<p class="truncate text-sm font-medium">Print sale opens Friday</p>
		<p class="text-sm text-muted-foreground">Fri, 9:00</p>
	</div>
	<DropdownMenu.Root>
		<DropdownMenu.Trigger>
			{#snippet child({ props })}
				<Button {...props} variant="ghost" size="icon" aria-label="Post actions"
					><Ellipsis /></Button
				>
			{/snippet}
		</DropdownMenu.Trigger>
		<DropdownMenu.Content align="end" class="w-44">
			<DropdownMenu.Item><Pencil />Edit</DropdownMenu.Item>
			<DropdownMenu.Item><Copy />Duplicate</DropdownMenu.Item>
			<DropdownMenu.Separator />
			<DropdownMenu.Item variant="destructive"><Trash />Delete</DropdownMenu.Item>
		</DropdownMenu.Content>
	</DropdownMenu.Root>
</div>
