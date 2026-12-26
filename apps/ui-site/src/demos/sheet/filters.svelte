<script lang="ts">
	import { Button } from '@openpost/ui/components/button';
	import { Checkbox } from '@openpost/ui/components/checkbox';
	import { Label } from '@openpost/ui/components/label';
	import * as Sheet from '@openpost/ui/components/sheet';
	import ListFilter from '@lucide/svelte/icons/list-filter';

	const groups = {
		Status: ['Draft', 'Scheduled', 'Published', 'Failed'],
		Account: ['Bluesky', 'Instagram', 'LinkedIn']
	};
	let chosen = $state(['Scheduled']);
</script>

<Sheet.Root>
	<Sheet.Trigger>
		{#snippet child({ props })}
			<Button {...props} variant="outline">
				<ListFilter />Filters{chosen.length ? ` (${chosen.length})` : ''}
			</Button>
		{/snippet}
	</Sheet.Trigger>
	<Sheet.Content>
		<Sheet.Header>
			<Sheet.Title>Filters</Sheet.Title>
			<Sheet.Description class="sr-only">Choose which posts the list shows.</Sheet.Description>
		</Sheet.Header>
		<div class="grid gap-6 px-6">
			{#each Object.entries(groups) as [name, options] (name)}
				<fieldset class="grid gap-3">
					<legend class="mb-3 text-sm font-semibold">{name}</legend>
					{#each options as option (option)}
						<Label class="font-normal">
							<Checkbox
								bind:checked={
									() => chosen.includes(option),
									(on) =>
										(chosen = on ? [...chosen, option] : chosen.filter((name) => name !== option))
								}
							/>{option}
						</Label>
					{/each}
				</fieldset>
			{/each}
		</div>
		<Sheet.Footer>
			<Button variant="outline" disabled={!chosen.length} onclick={() => (chosen = [])}>
				Clear filters
			</Button>
		</Sheet.Footer>
	</Sheet.Content>
</Sheet.Root>
