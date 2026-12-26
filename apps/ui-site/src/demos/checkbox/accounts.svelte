<script lang="ts">
	import { Checkbox } from '@openpost/ui/components/checkbox';
	import { Label } from '@openpost/ui/components/label';

	let accounts = $state([
		{ name: 'Bluesky', on: true },
		{ name: 'Instagram', on: true },
		{ name: 'LinkedIn', on: false }
	]);
	const chosen = $derived(accounts.filter(({ on }) => on).length);
</script>

<div class="grid gap-4">
	<Label>
		<Checkbox
			bind:checked={
				() => chosen === accounts.length, (on) => accounts.forEach((account) => (account.on = on))
			}
			indeterminate={chosen > 0 && chosen < accounts.length}
		/>
		All accounts
	</Label>
	{#each accounts as account (account.name)}
		<Label class="ms-6 font-normal"><Checkbox bind:checked={account.on} />{account.name}</Label>
	{/each}
</div>
