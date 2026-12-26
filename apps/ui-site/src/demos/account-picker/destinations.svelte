<script lang="ts">
	import AccountList from '@openpost/web/lib/components/account-picker/list.svelte';
	import AccountRow from '@openpost/web/lib/components/account-picker/row.svelte';
	import SelectAll from '@openpost/web/lib/components/account-picker/select-all.svelte';

	const accounts = [
		{ id: 'instagram', name: 'littletram' },
		{ id: 'threads', name: 'littletram' },
		{ id: 'bluesky', name: 'littletram.example' },
		{ id: 'tiktok', name: 'littletram', issues: ['Add a video to post here.'] }
	];
	let chosen = $state(['instagram', 'bluesky']);

	const toggle = (id: string) =>
		(chosen = chosen.includes(id) ? chosen.filter((one) => one !== id) : [...chosen, id]);
</script>

<SelectAll
	selectedCount={chosen.length}
	totalCount={accounts.length}
	onSelectAll={() => (chosen = accounts.map(({ id }) => id))}
	onClearAll={() => (chosen = [])}
/>
<AccountList {accounts} searchText={({ name }) => name}>
	{#snippet children({ id, name, issues })}
		<AccountRow
			{name}
			platform={id}
			avatarUrl="/samples/logo.svg"
			{issues}
			selected={chosen.includes(id)}
			onToggle={() => toggle(id)}
		/>
	{/snippet}
</AccountList>
