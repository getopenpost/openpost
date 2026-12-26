<script lang="ts">
	import { Button } from '@openpost/ui/components/button';
	import { Label } from '@openpost/ui/components/label';
	import * as Popover from '@openpost/ui/components/popover';
	import * as RadioGroup from '@openpost/ui/components/radio-group';
	import ListFilter from '@lucide/svelte/icons/list-filter';

	const periods = ['Any time', 'This week', 'This month'];
	let period = $state('Any time');
</script>

<Popover.Root>
	<Popover.Trigger>
		{#snippet child({ props })}
			<Button {...props} variant="outline"><ListFilter />{period}</Button>
		{/snippet}
	</Popover.Trigger>
	<Popover.Content align="start" class="w-52">
		<RadioGroup.Root bind:value={period} aria-label="Period">
			{#each periods as value (value)}
				<Label class="min-h-7 font-normal"><RadioGroup.Item {value} />{value}</Label>
			{/each}
		</RadioGroup.Root>
	</Popover.Content>
</Popover.Root>
