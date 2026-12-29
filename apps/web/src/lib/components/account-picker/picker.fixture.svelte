<script lang="ts">
	import List from './list.svelte';
	import Row from './row.svelte';

	let {
		accounts,
		onsubmit
	}: {
		accounts: string[];
		onsubmit: () => void;
	} = $props();
	let selected = $state<string[]>([]);
</script>

<form
	onsubmit={(event) => {
		event.preventDefault();
		onsubmit();
	}}
>
	<List accounts={accounts.map((id) => ({ id }))} searchText={(account) => account.id}>
		{#snippet children(account)}
			<Row
				name={account.id}
				platform="linkedin"
				avatarUrl="data:image/png;base64,AA=="
				disabled={account.id === 'Jo'}
				selected={selected.includes(account.id)}
				onToggle={() => {
					selected = selected.includes(account.id)
						? selected.filter((id) => id !== account.id)
						: [...selected, account.id];
				}}
			/>
		{/snippet}
	</List>
</form>
