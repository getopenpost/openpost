<script lang="ts">
	import { Button } from '@openpost/ui/components/button';
	import * as Dialog from '@openpost/ui/components/dialog';
	import * as RadioGroup from '@openpost/ui/components/radio-group';
	import { Label } from '@openpost/ui/components/label';

	const week = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
	const paces = {
		daily: { label: 'Every day', days: ['Mon', 'Tue', 'Wed'] },
		spaced: { label: 'Every other day', days: ['Mon', 'Wed', 'Fri'] },
		weekend: { label: 'Up to the weekend', days: ['Fri', 'Sat', 'Sun'] }
	};
	let open = $state(false);
	let pace = $state<keyof typeof paces>('spaced');
</script>

<Dialog.Root bind:open>
	<Dialog.Trigger>
		{#snippet child({ props })}
			<Button {...props} variant="outline">Schedule 3 drafts</Button>
		{/snippet}
	</Dialog.Trigger>
	<Dialog.Content class="sm:max-w-md">
		<Dialog.Stage>
			<div class="flex gap-1.5">
				{#each week as day (day)}
					{@const planned = paces[pace].days.includes(day)}
					<div class="grid justify-items-center gap-1.5 text-xs text-muted-foreground">
						<span
							class={[
								'h-12 w-9 rounded-md border transition-colors',
								planned ? 'border-action-focal bg-action-focal' : 'border-border bg-card'
							]}
						></span>
						{day}
					</div>
				{/each}
			</div>
		</Dialog.Stage>
		<Dialog.Header>
			<Dialog.Title>Schedule 3 drafts</Dialog.Title>
			<Dialog.Description>They go out at 9:00, starting next week.</Dialog.Description>
		</Dialog.Header>
		<RadioGroup.Root bind:value={pace} aria-label="Pace">
			{#each Object.entries(paces) as [value, { label }] (value)}
				<Label class="min-h-7 font-normal"><RadioGroup.Item {value} />{label}</Label>
			{/each}
		</RadioGroup.Root>
		<Dialog.Footer>
			<Button variant="outline" onclick={() => (open = false)}>Cancel</Button>
			<Button onclick={() => (open = false)}>Schedule</Button>
		</Dialog.Footer>
	</Dialog.Content>
</Dialog.Root>
