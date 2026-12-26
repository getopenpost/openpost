<script lang="ts">
	import { Input } from '@openpost/ui/components/input';
	import { Label } from '@openpost/ui/components/label';
	import SettingsSaveBar from '@openpost/web/lib/components/settings-save-bar.svelte';

	let saved = $state('Little Tram');
	let name = $state('Little Tram Studio');
	let saving = $state(false);

	function save() {
		saving = true;
		setTimeout(() => {
			saved = name;
			saving = false;
		}, 1200);
	}
</script>

<div class="min-h-40 w-full">
	<div class="grid gap-2">
		<Label for="studio-name">Studio name</Label>
		<Input id="studio-name" bind:value={name} disabled={saving} autocomplete="off" />
	</div>
	<SettingsSaveBar
		dirty={name !== saved}
		{saving}
		invalidReason={name.trim() ? '' : 'Enter a name.'}
		onSave={save}
		onDiscard={() => (name = saved)}
	/>
</div>
