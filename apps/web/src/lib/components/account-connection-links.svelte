<script lang="ts">
	import * as Dialog from '@openpost/ui/components/dialog';
	import { Button } from '@openpost/ui/components/button';
	import { createQuery } from '@tanstack/svelte-query';
	import { connectionLinksQueryOptions } from '@openpost/query-catalog';
	import { accountCatalogQueryAPI } from '#lib/query/accounts.ts';
	import { queryClient } from '#lib/query/client.ts';
	import { client } from '#lib/api/client.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { getPlatformName } from '#lib/utils.ts';
	import PlatformIcon from './platform-icon.svelte';
	import CopyButton from './copy-button.svelte';
	import SegmentedControl from '@openpost/ui/components/segmented-control';
	import InlineNotice from './inline-notice.svelte';
	import { formatDate } from '#lib/relative-time.ts';
	let { workspaceID, networks }: { workspaceID: string; networks: string[] } = $props();
	let open = $state(false);
	/** Earlier links load as the button is reached, so the dialog opens at its full size. */
	let near = $state(false);
	let selected = $state<string[]>([]);
	let days = $state(3);
	let url = $state('');
	let busy = $state(false);
	let error = $state('');
	const options = $derived([...new Set(networks)]);
	const history = createQuery(
		() => ({
			...connectionLinksQueryOptions(accountCatalogQueryAPI, workspaceID),
			enabled: open || near
		}),
		() => queryClient
	);
	const status = {
		open: m.common_pending,
		completed: m.common_completed,
		revoked: m.settings_invitation_status_revoked,
		expired: m.settings_invitation_status_expired
	};
	function changeOpen(next: boolean) {
		if (busy) return;
		open = next;
		selected = [];
		days = 3;
		url = error = '';
	}
	async function update(id?: string) {
		if (busy) return;
		busy = true;
		error = '';
		try {
			if (id) {
				const result = await client.POST('/connection-links/revoke', {
					body: { workspace_id: workspaceID, id }
				});
				if (result.error) throw result.error;
			} else {
				const { data } = await client.POST('/connection-links', {
					body: { workspace_id: workspaceID, platforms: selected, days },
					cache: 'no-store'
				});
				if (!data?.token) throw new Error();
				url = window.location.origin + '/connect#link=' + data.token;
			}
			await history.refetch();
		} catch {
			error = m.accounts_links_failed();
		} finally {
			busy = false;
		}
	}
</script>

{#if options.length}
	<Button
		size="sm"
		variant="ghost"
		class="-ms-2 text-muted-foreground"
		onpointerenter={() => (near = true)}
		onfocus={() => (near = true)}
		onclick={() => changeOpen(true)}>{m.accounts_links_title()}</Button
	>
{/if}
<Dialog.Root {open} onOpenChange={changeOpen}>
	<Dialog.Content mobileLayout="sheet" class="sm:max-w-md">
		<Dialog.Header>
			<Dialog.Title>{m.accounts_links_title()}</Dialog.Title>
			<Dialog.Description>{m.accounts_links_intro()}</Dialog.Description>
		</Dialog.Header>
		{#if error}<InlineNotice tone="error" message={error} />{/if}
		{#if url}
			<p class="text-sm">{m.accounts_links_ready()}</p>
			<CopyButton
				label={m.common_copy_link()}
				fallbackLabel={m.accounts_links_title()}
				scopeKey={workspaceID}
				value={url}
				errorMessage={m.interaction_copy_failed()}
			/>
			<Dialog.Footer
				><Button variant="outline" onclick={() => changeOpen(false)}>{m.common_done()}</Button
				></Dialog.Footer
			>
		{:else}
			<fieldset disabled={busy}>
				<legend class="mb-2 text-sm font-medium">{m.accounts_zernio_networks()}</legend>
				<div class="grid grid-cols-1 gap-2 min-[380px]:grid-cols-2">
					{#each options as network (network)}
						{@const active = selected.includes(network)}
						<Button
							variant={active ? 'secondary' : 'outline'}
							aria-pressed={active}
							multiline
							class="justify-start text-start {active ? 'border-primary ring-1 ring-primary' : ''}"
							onclick={() =>
								(selected = active
									? selected.filter((n) => n !== network)
									: [...selected, network])}
						>
							<PlatformIcon platform={network} class="size-4 shrink-0" />
							{getPlatformName(network)}
						</Button>
					{/each}
				</div>
			</fieldset>
			<fieldset disabled={busy}>
				<legend class="mb-2 text-sm font-medium">{m.accounts_links_expires()}</legend>
				<SegmentedControl
					label={m.accounts_links_expires()}
					value={String(days)}
					options={[1, 3, 7].map((count) => ({
						value: String(count),
						label: count === 1 ? m.public_profile_days_one() : m.public_profile_days_many({ count })
					}))}
					onchange={(value) => (days = Number(value))}
				/>
			</fieldset>
			{#if history.isError}
				<InlineNotice tone="error" size="compact" message={m.accounts_links_history_failed()}>
					{#snippet actions()}
						<Button
							variant="ghost"
							size="sm"
							disabled={history.isFetching}
							onclick={() => void history.refetch()}>{m.common_retry()}</Button
						>
					{/snippet}
				</InlineNotice>
			{:else if history.data?.length}
				<section class="space-y-2 border-t pt-3">
					<h3 class="text-sm font-medium">{m.accounts_links_history()}</h3>
					<ul class="max-h-44 space-y-3 overflow-y-auto">
						{#each history.data as item (item.id)}
							<li class="flex flex-wrap items-center justify-between gap-2 text-sm">
								<div class="min-w-0 flex-1">
									<p class="break-words">
										{(item.platforms ?? []).map((n) => getPlatformName(n)).join(', ')}
									</p>
									<p class="text-xs text-muted-foreground">
										{status[item.status]()}
										{#if item.status === 'open'}· {m.settings_expires()}
											{formatDate(item.expires_at)}{/if}
									</p>
								</div>
								{#if item.status === 'open'}<Button
										size="sm"
										variant="outline"
										disabled={busy}
										onclick={() => void update(item.id)}>{m.accounts_links_revoke()}</Button
									>{/if}
							</li>
						{/each}
					</ul>
				</section>
			{/if}
			<Dialog.Footer>
				<Button variant="outline" disabled={busy} onclick={() => changeOpen(false)}
					>{m.common_cancel()}</Button
				>
				<Button disabled={busy || !selected.length} onclick={() => void update()}
					>{m.links_create()}</Button
				>
			</Dialog.Footer>
		{/if}
	</Dialog.Content>
</Dialog.Root>
