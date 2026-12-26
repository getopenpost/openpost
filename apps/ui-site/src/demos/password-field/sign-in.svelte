<script lang="ts">
	import PasswordField from '@openpost/web/lib/components/password-field.svelte';

	let password = $state('green-glaze-42');
</script>

<div class="w-full max-w-xs">
	<PasswordField id="studio-password" label="Password" autocomplete="off" bind:value={password} />
</div>
