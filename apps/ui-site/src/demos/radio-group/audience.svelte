<script lang="ts">
	import { Label } from '@openpost/ui/components/label';
	import * as RadioGroup from '@openpost/ui/components/radio-group';

	const choices = [
		{ value: 'everyone', label: 'Everyone' },
		{ value: 'followers', label: 'Followers' },
		{ value: 'mentioned', label: 'People you mention' }
	];
	let audience = $state('everyone');
</script>

<RadioGroup.Root bind:value={audience} aria-label="Who can reply">
	{#each choices as { value, label } (value)}
		<Label class="min-h-7 font-normal"><RadioGroup.Item {value} />{label}</Label>
	{/each}
</RadioGroup.Root>
