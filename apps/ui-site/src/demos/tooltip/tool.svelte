<script lang="ts">
	import { Button } from '@openpost/ui/components/button';
	import { Tip } from '@openpost/ui/components/tooltip';
	import Link2 from '@lucide/svelte/icons/link-2';
	import Magnet from '@lucide/svelte/icons/magnet';
	import Scissors from '@lucide/svelte/icons/scissors';

	const tools = [
		{ name: 'Ripple trim', hint: 'Closes the gap a cut leaves.', shortcut: 'R', Icon: Scissors },
		{ name: 'Linked selection', hint: 'Moves a clip with its sound.', shortcut: 'L', Icon: Link2 },
		{ name: 'Snapping', hint: 'Clips stick to edges and markers.', shortcut: 'S', Icon: Magnet }
	];
</script>

<div class="flex gap-1 rounded-lg border border-border p-1" role="toolbar" aria-label="Timeline">
	{#each tools as { name, hint, shortcut, Icon } (name)}
		<Tip label={name} {hint} {shortcut}>
			{#snippet trigger(props)}
				<Button {...props} variant="ghost" size="icon" aria-label={name}><Icon /></Button>
			{/snippet}
		</Tip>
	{/each}
</div>
