<script lang="ts">
	import { Button } from '@openpost/ui/components/button';
	import * as DropdownMenu from '@openpost/ui/components/dropdown-menu';
</script>

<DropdownMenu.Root>
	<DropdownMenu.Trigger>
		{#snippet child({ props })}<Button {...props} variant="outline">Draft actions</Button>{/snippet}
	</DropdownMenu.Trigger>
	<DropdownMenu.Content class="w-48">
		<DropdownMenu.Item>Preview</DropdownMenu.Item>
		<DropdownMenu.Sub>
			<DropdownMenu.SubTrigger>Move to</DropdownMenu.SubTrigger>
			<DropdownMenu.SubContent class="w-40">
				<DropdownMenu.Item>Autumn sale</DropdownMenu.Item>
				<DropdownMenu.Item>Studio notes</DropdownMenu.Item>
			</DropdownMenu.SubContent>
		</DropdownMenu.Sub>
		<DropdownMenu.Item disabled reason="Choose an account first">Publish now</DropdownMenu.Item>
	</DropdownMenu.Content>
</DropdownMenu.Root>
