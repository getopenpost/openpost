<script lang="ts">
	import { Label } from '@openpost/ui/components/label';
	import { NativeSelect } from '@openpost/ui/components/native-select';

	let day = $state('monday');
</script>

<div class="grid w-full max-w-xs gap-2">
	<Label for="week-start">Week starts on</Label>
	<NativeSelect id="week-start" bind:value={day}>
		<option value="monday">Monday</option>
		<option value="saturday">Saturday</option>
		<option value="sunday">Sunday</option>
	</NativeSelect>
</div>
