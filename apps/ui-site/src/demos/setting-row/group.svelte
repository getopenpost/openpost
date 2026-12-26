<script lang="ts">
	import AppSelect from '@openpost/web/lib/components/app-select.svelte';
	import SettingGroup from '@openpost/web/lib/components/setting-group.svelte';
	import SettingRow from '@openpost/web/lib/components/setting-row.svelte';
	import SettingSwitch from '@openpost/web/lib/components/setting-switch.svelte';

	let day = $state('monday');
	let digest = $state(true);
	let replies = $state(false);
</script>

<div class="@container w-full">
	<SettingGroup title="Email">
		<SettingSwitch
			id="weekly-digest"
			label="Weekly summary"
			description="What went out and how it did."
			bind:checked={digest}
		/>
		<SettingRow for="digest-day" label="Send it on">
			<AppSelect
				id="digest-day"
				bind:value={day}
				disabled={!digest}
				options={[
					{ value: 'monday', label: 'Monday' },
					{ value: 'friday', label: 'Friday' }
				]}
			/>
		</SettingRow>
		<SettingSwitch id="reply-email" label="New replies" bind:checked={replies} />
	</SettingGroup>
</div>
