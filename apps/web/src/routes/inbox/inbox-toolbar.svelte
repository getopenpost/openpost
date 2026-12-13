<script lang="ts">
	import type { ComponentProps, Snippet } from 'svelte';
	import type { SocialAccount } from '#lib/api/client.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { getPlatformName } from '#lib/utils.ts';
	import ListSearch from '#lib/components/list-search.svelte';
	import InboxReadSwitch from './inbox-read-switch.svelte';
	import CommunicationsNavigation from './communications-navigation.svelte';
	import { accountName, type InboxFilters } from './inbox-shared.svelte.ts';
	import SocialAccountIdentity from '#lib/components/social-account-identity.svelte';
	import { Button } from '@openpost/ui/components/button';
	import { Checkbox } from '@openpost/ui/components/checkbox';
	import * as Popover from '@openpost/ui/components/popover';
	import * as Select from '@openpost/ui/components/select';

	let {
		active,
		filters,
		onchange,
		accounts,
		platformOptions,
		postFiltered,
		followUp,
		children
	}: {
		active: ComponentProps<typeof CommunicationsNavigation>['active'];
		filters: InboxFilters;
		onchange: (filters: InboxFilters) => void;
		accounts: SocialAccount[];
		platformOptions: string[];
		postFiltered?: boolean;
		/** Engagement only: the view of items flagged for follow-up. */
		followUp?: { active: boolean; onchange: (active: boolean) => void };
		children?: Snippet;
	} = $props();

	const selectedAccount = $derived(accounts.find((account) => account.id === filters.accountId));
	const activeFilterCount = $derived(
		[filters.platform, filters.accountId, filters.archived, postFiltered].filter(Boolean).length
	);
	function update(patch: Partial<InboxFilters>) {
		onchange({ ...filters, ...patch });
	}
	function selectPlatform(value: string) {
		const platform = value === 'all' ? '' : value;
		const clearAccount = platform && selectedAccount && selectedAccount.platform !== platform;
		update({ platform, accountId: clearAccount ? '' : filters.accountId });
	}
</script>

<div class="space-y-3">
	<CommunicationsNavigation {active} />
	<div class="flex min-w-0 flex-wrap items-center gap-2">
		<ListSearch
			label={active === 'messages' ? m.messages_search() : m.engagement_search_placeholder()}
			bind:value={() => filters.search, (search) => update({ search })}
			clearLabel={m.posts_clear_search()}
			onclear={() => update({ search: '' })}
			class="flex-1 basis-44 sm:max-w-72 [&_input]:h-11 sm:[&_input]:h-9"
		/>
		<div class="flex items-center gap-2">
			<InboxReadSwitch
				unreadOnly={filters.unreadOnly}
				onchange={(unreadOnly) => update({ unreadOnly })}
			/>
			{#if followUp}
				<Button
					variant="outline"
					class={[
						'h-11 max-sm:min-w-11 max-sm:px-3 sm:h-9',
						followUp.active && 'border-primary/40 bg-primary/10 text-primary hover:bg-primary/15'
					]}
					title={m.engagement_follow_up_filter()}
					aria-pressed={followUp.active}
					data-testid="inbox-follow-up-filter"
					onclick={() => followUp.onchange(!followUp.active)}
				>
					<ThemeIcon role="time" class="size-4" />
					<span class="max-[360px]:sr-only">{m.engagement_follow_up_filter()}</span>
				</Button>
			{/if}
			<Popover.Root>
				<Popover.Trigger>
					{#snippet child({ props })}
						<Button
							{...props}
							variant="outline"
							class="h-11 max-sm:min-w-11 max-sm:px-3 sm:h-9"
							aria-label={activeFilterCount
								? m.engagement_filter_button_active({ count: activeFilterCount })
								: m.common_filters()}
						>
							<ThemeIcon role="filter" class="size-4" />
							<span class="max-sm:sr-only">{m.common_filters()}</span>
							{#if activeFilterCount}
								<span
									class="min-w-5 rounded-full bg-muted px-1.5 text-xs text-foreground tabular-nums"
									aria-hidden="true">{activeFilterCount}</span
								>
							{/if}
						</Button>
					{/snippet}
				</Popover.Trigger>
				<Popover.Content align="start" class="w-80 max-w-[calc(100vw-1rem)]">
					<div class="grid gap-3">
						<div class="grid gap-1.5">
							<span class="text-xs font-medium text-muted-foreground" id="inbox-platform-label"
								>{m.engagement_filter_platform()}</span
							>
							<Select.Root value={filters.platform || 'all'} onValueChange={selectPlatform}>
								<Select.Trigger
									class="h-11 w-full text-sm sm:h-9"
									aria-labelledby="inbox-platform-label"
								>
									{filters.platform ? getPlatformName(filters.platform) : m.common_all_networks()}
								</Select.Trigger>
								<Select.Content>
									<Select.Item value="all">{m.common_all_networks()}</Select.Item>
									{#each platformOptions as provider (provider)}
										<Select.Item value={provider}>{getPlatformName(provider)}</Select.Item>
									{/each}
								</Select.Content>
							</Select.Root>
						</div>
						<div class="grid gap-1.5">
							<span class="text-xs font-medium text-muted-foreground">{m.common_account()}</span>
							<Select.Root
								value={filters.accountId || 'all'}
								onValueChange={(value: string) =>
									update({ accountId: value === 'all' ? '' : value })}
							>
								<Select.Trigger
									class="h-11 w-full text-sm sm:h-9"
									aria-label={selectedAccount
										? `${m.analytics_account_filter()}: ${accountName(selectedAccount)}, ${getPlatformName(selectedAccount.platform)}`
										: m.common_all_accounts()}
								>
									{#if selectedAccount}
										<SocialAccountIdentity
											name={accountName(selectedAccount)}
											platform={selectedAccount.platform}
											avatarUrl={selectedAccount.account_avatar_url}
											size="sm"
										/>
									{:else}
										{m.common_all_accounts()}
									{/if}
								</Select.Trigger>
								<Select.Content class="w-72 max-w-[calc(100vw-1rem)]">
									<Select.Item value="all" class="min-h-11">
										{m.common_all_accounts()}
									</Select.Item>
									{#each accounts.filter((account) => !filters.platform || account.platform === filters.platform) as account (account.id)}
										<Select.Item value={account.id} class="min-h-12 py-2">
											<SocialAccountIdentity
												name={accountName(account)}
												platform={account.platform}
												avatarUrl={account.account_avatar_url}
											/>
										</Select.Item>
									{/each}
								</Select.Content>
							</Select.Root>
						</div>

						{@render children?.()}
						<label
							tabindex="-1"
							class="flex min-h-11 items-center gap-2 border-t pt-2 text-sm sm:min-h-9"
						>
							<Checkbox
								checked={filters.archived}
								onCheckedChange={(archived) => update({ archived })}
							/>
							{m.engagement_archived()}
						</label>
					</div>
				</Popover.Content>
			</Popover.Root>
		</div>
		<Button
			href="/grow"
			variant="ghost"
			size="sm"
			class="ms-auto hidden h-11 sm:inline-flex sm:h-9"
			data-testid="inbox-find-people"
		>
			<ThemeIcon role="users" class="size-4" />
			{m.grow_find_people()}
		</Button>
	</div>
</div>
