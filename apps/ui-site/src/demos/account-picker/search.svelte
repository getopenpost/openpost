<script lang="ts">
	import AccountList from '@openpost/web/lib/components/account-picker/list.svelte';
	import AccountRow from '@openpost/web/lib/components/account-picker/row.svelte';
	import { getPlatformName } from '@openpost/web/lib/utils.ts';

	const platforms = ['instagram', 'threads', 'bluesky', 'mastodon', 'linkedin'];
	const accounts = [
		...platforms.map((platform) => ({ id: platform, platform, name: 'Little Tram Studio' })),
		...['instagram', 'facebook', 'pinterest'].map((platform) => ({
			id: `books-${platform}`,
			platform,
			name: 'Little Tram Books'
		}))
	];
	let chosen = $state('instagram');
</script>

<div class="min-h-80 w-full max-w-xs">
	<AccountList
		{accounts}
		columns="single"
		searchText={({ name, platform }) => `${name} ${getPlatformName(platform)}`}
	>
		{#snippet children({ id, platform, name })}
			<AccountRow
				{name}
				{platform}
				selected={chosen === id}
				onToggle={() => (chosen = chosen === id ? '' : id)}
				checkboxPosition="end"
			/>
		{/snippet}
	</AccountList>
</div>
