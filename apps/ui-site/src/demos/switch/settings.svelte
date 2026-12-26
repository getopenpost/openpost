<script lang="ts">
	import { Label } from '@openpost/ui/components/label';
	import { Switch } from '@openpost/ui/components/switch';

	let settings = $state([
		{ id: 'failed', label: 'Failed posts', on: true },
		{ id: 'comments', label: 'New comments', on: true },
		{ id: 'weekly', label: 'Weekly summary', on: false }
	]);
</script>

<div class="w-full max-w-xs divide-y divide-border">
	{#each settings as setting (setting.id)}
		<div class="flex min-h-11 items-center justify-between gap-6">
			<Label for={setting.id} class="flex-1">{setting.label}</Label>
			<Switch id={setting.id} bind:checked={setting.on} />
		</div>
	{/each}
</div>
