<script lang="ts">
	import { Input } from '@openpost/ui/components/input';
	import { Label } from '@openpost/ui/components/label';

	let name = $state('Little Tram Studio');
</script>

<div class="grid w-full max-w-xs gap-2">
	<Label for="workspace-name">Workspace name</Label>
	<Input id="workspace-name" bind:value={name} autocomplete="off" />
</div>
