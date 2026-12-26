<script lang="ts">
	import PasswordField from '@openpost/web/lib/components/password-field.svelte';

	let password = $state('glaze');
	const short = $derived(password.length < 12);
</script>

<div class="grid w-full max-w-xs gap-2">
	<PasswordField
		id="new-password"
		label="New password"
		autocomplete="off"
		invalid={short}
		describedby={short ? 'new-password-error' : undefined}
		bind:value={password}
	/>
	{#if short}
		<p id="new-password-error" class="text-sm text-destructive">Use at least 12 characters.</p>
	{/if}
</div>
