<script lang="ts">
	import { Input } from '@openpost/ui/components/input';
	import { Label } from '@openpost/ui/components/label';

	let email = $state('marta@example');
	const invalid = $derived(!/^\S+@\S+\.\S+$/.test(email));
</script>

<div class="grid w-full max-w-xs gap-2">
	<Label for="invite-email">Email</Label>
	<Input
		id="invite-email"
		type="email"
		bind:value={email}
		aria-invalid={invalid}
		aria-describedby={invalid ? 'invite-email-error' : undefined}
	/>
	{#if invalid}
		<p id="invite-email-error" class="text-sm text-destructive">Enter a full email address.</p>
	{/if}
</div>
