<script lang="ts">
	import { Button } from '@openpost/ui/components/button';
	import * as DropdownMenu from '@openpost/ui/components/dropdown-menu';

	let sort = $state('newest');
	let drafts = $state(true);
	let failed = $state(true);
</script>

<DropdownMenu.Root>
	<DropdownMenu.Trigger>
		{#snippet child({ props })}<Button {...props} variant="outline">View</Button>{/snippet}
	</DropdownMenu.Trigger>
	<DropdownMenu.Content class="w-48">
		<DropdownMenu.Group>
			<DropdownMenu.GroupHeading>Show</DropdownMenu.GroupHeading>
			<DropdownMenu.CheckboxItem bind:checked={drafts}>Drafts</DropdownMenu.CheckboxItem>
			<DropdownMenu.CheckboxItem bind:checked={failed}>Failed posts</DropdownMenu.CheckboxItem>
		</DropdownMenu.Group>
		<DropdownMenu.Separator />
		<DropdownMenu.RadioGroup bind:value={sort}>
			<DropdownMenu.GroupHeading>Sort by</DropdownMenu.GroupHeading>
			<DropdownMenu.RadioItem value="newest">Newest</DropdownMenu.RadioItem>
			<DropdownMenu.RadioItem value="views">Most views</DropdownMenu.RadioItem>
		</DropdownMenu.RadioGroup>
	</DropdownMenu.Content>
</DropdownMenu.Root>
