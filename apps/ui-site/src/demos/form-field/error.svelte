<script lang="ts">
	import { Input } from '@openpost/ui/components/input';
	import FormField from '@openpost/web/lib/components/form-field.svelte';

	let address = $state('littletram');
	let touched = $state(true);
	const error = $derived(URL.canParse(address) ? '' : 'Start with https://');
</script>

<FormField
	id="shop-address"
	label="Shop address"
	required
	{error}
	{touched}
	class="w-full max-w-xs"
>
	{#snippet children({ id, describedBy, invalid })}
		<Input
			{id}
			aria-describedby={describedBy}
			aria-invalid={invalid}
			bind:value={address}
			onblur={() => (touched = true)}
		/>
	{/snippet}
</FormField>
