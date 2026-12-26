<script lang="ts">
	import { Input } from '@openpost/ui/components/input';
	import SettingRow from '@openpost/web/lib/components/setting-row.svelte';

	let address = $state('Little Tram');
	const error = $derived(/^[a-z-]+$/.test(address) ? '' : 'Use small letters and hyphens.');
</script>

<div class="@container w-full">
	<SettingRow
		for="profile-address"
		label="Profile address"
		description="Old links stop working when it changes."
		{error}
	>
		<Input
			id="profile-address"
			aria-invalid={Boolean(error)}
			aria-describedby="profile-address-description{error ? ' profile-address-error' : ''}"
			bind:value={address}
		/>
	</SettingRow>
</div>
