<script lang="ts">
	import type { SocialAccount } from '#lib/api/client.ts';
	import type { PublicationPostOption } from '#lib/post-builder/client.ts';
	import AppSelect from '#lib/components/app-select.svelte';
	import PostOptionCard from './post-option-card.svelte';
	import { formatSocialAccountLabel } from '#lib/utils.ts';
	import { m } from '#lib/paraglide/messages.js';
	let {
		resultsElement = $bindable(),
		options,
		accounts,
		workspaceId,
		sources = [],
		busy = false,
		onUse,
		onChange
	}: {
		resultsElement?: HTMLElement;
		options: PublicationPostOption[];
		accounts: SocialAccount[];
		workspaceId: string;
		sources?: NonNullable<import('#lib/post-builder/client.ts').PublicationBuildResult['sources']>;
		busy?: boolean;
		onUse: (option: PublicationPostOption) => void;
		onChange: (option: PublicationPostOption) => void;
	} = $props();
	let accountId = $state('');
	const includedAccountIds = $derived(
		new Set(options.flatMap((option) => option.destinations.map((dest) => dest.account_id)))
	);
	const account = $derived(
		accounts.find((item) => item.id === accountId) ??
			accounts.find((item) => includedAccountIds.has(item.id)) ??
			accounts[0]
	);
</script>

<section
	bind:this={resultsElement}
	tabindex="-1"
	class="grid min-w-0 gap-4 outline-none"
	aria-label={options.length === 1 ? m.series_edit_post() : m.ideate_results()}
>
	<div class="flex flex-wrap items-center justify-between gap-3">
		<p class="text-sm text-muted-foreground">
			{options.length === 1 ? m.series_edit_description() : m.ideate_choose_one()}
		</p>
		<AppSelect
			value={account?.id}
			options={accounts.map((item) => {
				const base = formatSocialAccountLabel(
					item.account_username,
					item.platform,
					item.alias ?? ''
				);
				return {
					value: item.id,
					label: includedAccountIds.has(item.id)
						? base
						: `${base} (${m.ideate_account_not_included()})`
				};
			})}
			onValueChange={(value) => (accountId = value)}
			ariaLabel={m.ideate_preview_account()}
			class="min-h-11 w-full sm:w-64"
			disabled={busy}
		/>
	</div>
	<div class="grid min-w-0 items-start gap-4 lg:grid-cols-2">
		{#each options as option (option.id)}<PostOptionCard
				{option}
				{account}
				{workspaceId}
				{sources}
				{busy}
				prominent={options.length === 1}
				{onUse}
				{onChange}
			/>{/each}
	</div>
</section>
