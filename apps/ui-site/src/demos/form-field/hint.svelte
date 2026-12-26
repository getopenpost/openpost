<script lang="ts">
	import { Input } from '@openpost/ui/components/input';
	import FormField from '@openpost/web/lib/components/form-field.svelte';

	let name = $state('Autumn print sale');
</script>

<FormField
	id="campaign-name"
	label="Campaign name"
	description="Only your team sees this."
	class="w-full max-w-xs"
>
	{#snippet children({ id, describedBy, invalid })}
		<Input {id} aria-describedby={describedBy} aria-invalid={invalid} bind:value={name} />
	{/snippet}
</FormField>
