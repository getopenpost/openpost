<script lang="ts">
	import * as DropdownMenu from '@openpost/ui/components/dropdown-menu';

	let { onPick }: { onPick: (id: string) => void } = $props();
</script>

<DropdownMenu.Root>
	<DropdownMenu.Trigger>Open</DropdownMenu.Trigger>
	<DropdownMenu.SheetContent>
		<DropdownMenu.Item onSelect={() => onPick('first')}>First</DropdownMenu.Item>
		<DropdownMenu.Item onSelect={() => onPick('second')}>Second</DropdownMenu.Item>
	</DropdownMenu.SheetContent>
</DropdownMenu.Root>
