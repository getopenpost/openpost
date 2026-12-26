<script lang="ts">
	import { Label } from '@openpost/ui/components/label';
	import * as RadioGroup from '@openpost/ui/components/radio-group';

	const choices = [
		{ value: 'queue', label: 'Add to queue', detail: 'Goes out at the next free time.' },
		{ value: 'review', label: 'Send for review', detail: 'Waits until someone approves it.' }
	];
	let next = $state('queue');
</script>

<RadioGroup.Root
	bind:value={next}
	aria-label="When the draft is ready"
	class="w-full max-w-sm gap-2"
>
	{#each choices as { value, label, detail } (value)}
		<Label
			class="items-start gap-3 rounded-lg border border-border p-3 has-data-[state=checked]:border-ring"
		>
			<RadioGroup.Item {value} class="mt-0.5" />
			<span class="grid gap-1">
				{label}<span class="font-normal text-muted-foreground">{detail}</span>
			</span>
		</Label>
	{/each}
</RadioGroup.Root>
